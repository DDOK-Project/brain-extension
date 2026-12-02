(() => {
  if (globalThis.teamWorkspacePanelLoaded) return
  const panel = document.createElement('aside')
  panel.id = 'team-workspace-panel'

  function applyPanelTheme(value) {
    panel.dataset.twTheme = value === 'dark' ? 'dark' : 'light'
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.workspaceTheme) {
      applyPanelTheme(changes.workspaceTheme.newValue)
    }
  })

  void chrome.storage.local.get('workspaceTheme').then(({ workspaceTheme }) => {
    applyPanelTheme(workspaceTheme)
  })

  async function sendPanelMessage(message, timeoutMessage = 'The extension took too long to respond.') {
    let timer
    try {
      return await Promise.race([
        chrome.runtime.sendMessage(message),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(timeoutMessage)), 15000)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  let historyRequest = null
  let historyGeneration = 0
  let lastHistorySnapshot = ''

  function rememberContactHistory(history) {
    const snapshot = JSON.stringify([location.pathname, history])
    if (snapshot === lastHistorySnapshot) return

    renderContactHistory(history)
    lastHistorySnapshot = snapshot
  }

  async function refreshTeamHistory() {
    const path = location.pathname
    const generation = historyGeneration

    if (
      document.hidden ||
      !panel.isConnected ||
      memberControls.hidden ||
      activityPath !== path ||
      !/^\/in\/[^/]+\/?$/.test(path) ||
      (historyRequest?.path === path && historyRequest.generation === generation)
    ) {
      return
    }

    const request = { path, generation }
    historyRequest = request

    function isCurrent() {
      return historyRequest === request &&
        historyGeneration === generation &&
        location.pathname === path &&
        activityPath === path &&
        panel.isConnected &&
        !memberControls.hidden
    }

    try {
      const result = await sendPanelMessage({
        type: 'GET_TEAM_CONTACT_HISTORY',
        pageUrl: location.href,
      })

      if (!Array.isArray(result?.history)) throw new Error('History unavailable')
      if (isCurrent()) rememberContactHistory(result.history)
    } catch {
      if (isCurrent() && !lastHistorySnapshot) {
        renderContactHistory([], 'Could not load contact history.')
      }
    } finally {
      if (historyRequest === request) historyRequest = null
    }
  }

  const historyRefreshTimer = setInterval(() => void refreshTeamHistory(), 5000)

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refreshTeamHistory()
  })

  panel.setAttribute('aria-label', 'Team Workspace')
  const title = document.createElement('strong')
  title.textContent = 'Team Workspace'
  const memberLabel = document.createElement('p')
  panel.append(title, memberLabel)
  const connectButton = document.createElement('button')
  connectButton.type = 'button'
  connectButton.textContent = 'Log Connect'
  const actionStatus = document.createElement('p')
  actionStatus.setAttribute('role', 'status')
  const acceptButton = document.createElement('button')
  acceptButton.type = 'button'
  acceptButton.textContent = 'Log Accept'
  panel.append(connectButton, acceptButton, actionStatus)
  const profileActivity = document.createElement('p')
  const toolbar = document.createElement('header')
  toolbar.className = 'tw-toolbar'
  const body = document.createElement('div')
  body.className = 'tw-body'
  const profileSummary = document.createElement('h2')
  profileSummary.className = 'tw-profile-name'
  profileSummary.textContent = 'LinkedIn profile'
  const profileConnections = document.createElement('p')
  profileConnections.className = 'tw-profile-connections'
  profileConnections.hidden = true
  const profileHeadline = document.createElement('p')
  profileHeadline.className = 'tw-profile-headline'
  profileHeadline.hidden = true
  const profileLocationLine = document.createElement('p')
  profileLocationLine.className = 'tw-profile-location'
  profileLocationLine.hidden = true
  const signInPrompt = document.createElement('p')
  signInPrompt.textContent = 'Sign in from the extension icon to view and log activity.'
  const memberControls = document.createElement('div')
  memberControls.hidden = true
  memberControls.append(
    memberLabel, profileActivity, connectButton, acceptButton, actionStatus,
  )
  const chatButton = document.createElement('button')
  chatButton.type = 'button'
  chatButton.textContent = 'Mark as Chat'
  chatButton.addEventListener('click', () => void logAction('LOG_CHAT'))
  acceptButton.after(chatButton)
  const statusLabel = document.createElement('label')
  statusLabel.textContent = 'Update status '
  const statusSelect = document.createElement('select')
  for (const [value, label] of [
    ['', 'Choose a status'],
    ['LOG_ACCEPT', '✓ Accepted'],
    ['LOG_CHAT', '💬 Chat'],
    ['LOG_FAILED', '✕ Failed'],
    ['LOG_NOT_INTERESTED', '⊘ Not interested'],
  ]) {
    statusSelect.add(new Option(label, value))
  }
  const saveStatusButton = document.createElement('button')
  saveStatusButton.type = 'button'
  saveStatusButton.textContent = 'Save status'
  saveStatusButton.disabled = true
  statusLabel.append(statusSelect)
  acceptButton.before(statusLabel, saveStatusButton)
  acceptButton.hidden = true
  chatButton.hidden = true
  let activeAction = null

  function syncActionButtons() {
    const busy = activeAction !== null
    connectButton.disabled = busy
    acceptButton.disabled = busy
    chatButton.disabled = busy
    statusSelect.disabled = busy
    saveStatusButton.disabled = busy || !statusSelect.value
  }

  statusSelect.addEventListener('change', syncActionButtons)
  saveStatusButton.addEventListener('click', () => {
    if (statusSelect.value) void logAction(statusSelect.value)
  })
  const contactHistory = document.createElement('section')
  contactHistory.className = 'tw-contact-history'
  const contactHistoryTitle = document.createElement('h3')
  contactHistoryTitle.textContent = 'Contact history'
  const contactHistoryList = document.createElement('ul')
  const contactHistoryEmpty = document.createElement('p')
  contactHistoryEmpty.textContent = 'No contact history yet.'
  contactHistory.append(
    contactHistoryTitle,
    contactHistoryList,
    contactHistoryEmpty,
  )
  memberLabel.after(contactHistory)
  const contactStatusLabels = {
    pending: 'Pending',
    accept: 'Accepted',
    accepted: 'Accepted',
    chat: 'Chat',
    failed: 'Failed',
    not_interested: 'Not interested',
  }
  function renderOutreachControls(result) {
    const ready =
      typeof result?.hasOwnConnection === 'boolean' && !result.accountError && !result.error
    connectButton.hidden = !ready || result.hasOwnConnection
    statusLabel.hidden = !ready || !result.hasOwnConnection
    saveStatusButton.hidden = statusLabel.hidden
    const currentStatus = contactStatusLabels[result?.ownStatus] ?? 'Unknown status'
    statusLabel.firstChild.textContent = statusLabel.hidden
      ? 'Update status '
      : `Current status: ${currentStatus}. Update status `
  }
  renderOutreachControls()
  const contactDateFormatter = new Intl.DateTimeFormat('en', {
    dateStyle: 'medium',
    timeZone: 'Asia/Tokyo',
  })
  const timelineFormatter = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Tokyo',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  })
  const timelineLabels = {
    ...contactStatusLabels,
    connect_sent: 'Connect request sent',
    chat: 'Chat started',
  }

  function renderContactHistory(entries = [], message = 'No contact history yet.') {
    const expanded = new Set(
      [...contactHistoryList.querySelectorAll('details[open]')]
        .map((details) => details.dataset.outreachId),
    )
    const rows = entries.filter((entry) => entry && typeof entry === 'object').map((entry) => {
      const row = document.createElement('li')
      const contactedAt = new Date(entry.contactedAt ?? NaN)
      const date = Number.isFinite(contactedAt.getTime())
        ? contactDateFormatter.format(contactedAt)
        : ''
      const status = contactStatusLabels[entry.status] ?? 'Unknown status'
      const accountName = document.createElement('span')
      accountName.className = `tw-history-account--${entry.accountState}`
      accountName.textContent = `${entry.memberName} · ${entry.accountName}`
      const stateLabel = {
        active: 'Active',
        suspended: 'Suspended',
      }[entry.accountState]
      if (stateLabel) accountName.append(` (${stateLabel})`)
      const statusIcons = {
        pending: '◷',
        accept: '✓',
        accepted: '✓',
        chat: '💬',
        failed: '✕',
        not_interested: '⊘',
      }

      const statusBadge = document.createElement('span')
      statusBadge.className = 'tw-history-status'
      statusBadge.dataset.status = entry.status ?? 'unknown'

      const icon = document.createElement('span')
      icon.setAttribute('aria-hidden', 'true')
      icon.textContent = statusIcons[entry.status] ?? '•'

      statusBadge.append(icon, status)
      const details = document.createElement('details')
      details.className = 'tw-history-entry'
      if (entry.outreachId != null) {
        details.dataset.outreachId = String(entry.outreachId)
        details.open = expanded.has(details.dataset.outreachId)
      }

      const summary = document.createElement('summary')
      summary.className = 'tw-history-summary'
      summary.append(accountName, statusBadge)

      const metadata = document.createElement('dl')
      metadata.className = 'tw-history-metadata'

      for (const [label, value] of [
        ['Workspace member', entry.memberName],
        ['Account', entry.accountName],
        ['Account state', stateLabel],
        ['Contacted', date],
      ]) {
        if (!value) continue

        const term = document.createElement('dt')
        term.textContent = label

        const description = document.createElement('dd')
        description.textContent = value

        metadata.append(term, description)
      }

      details.append(summary, metadata)

      if (Array.isArray(entry.timeline) && entry.timeline.length > 0) {
        const timeline = document.createElement('ol')
        timeline.className = 'tw-history-timeline'

        for (const event of entry.timeline) {
          const date = new Date(event?.recordedAt ?? NaN)
          if (!Number.isFinite(date.getTime())) continue

          const item = document.createElement('li')
          const time = document.createElement('time')
          time.dateTime = date.toISOString()
          time.textContent = timelineFormatter.format(date)
          item.append(`${timelineLabels[event.stage] ?? 'Status updated'} · `, time)
          timeline.append(item)
        }

        if (timeline.childElementCount > 0) details.append(timeline)
      }
      row.append(details)
      return row
    })
    contactHistoryList.replaceChildren(...rows)
    contactHistoryList.hidden = rows.length === 0
    contactHistoryEmpty.hidden = rows.length > 0
    contactHistoryEmpty.textContent = message
  }
  const profileHeader = document.createElement('div')
  profileHeader.className = 'tw-profile-header'
  const profileAvatar = document.createElement('img')
  profileAvatar.className = 'tw-profile-avatar'
  profileAvatar.alt = ''
  profileAvatar.hidden = true
  profileHeader.append(profileAvatar, profileSummary)
  const profileDetails = document.createElement('div')
  profileDetails.className = 'tw-profile-details'
  profileSummary.replaceWith(profileDetails)
  profileDetails.append(
    profileSummary,
    profileConnections,
    profileHeadline,
    profileLocationLine,
  )
  body.append(profileHeader, signInPrompt, memberControls)
  function toolbarButton(label, symbol) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = symbol
    button.title = label
    button.setAttribute('aria-label', label)
    return button
  }
  const minimizeButton = toolbarButton('Minimize panel', '−')
  const closeButton = toolbarButton('Close panel', '×')
  toolbar.append(title, minimizeButton, closeButton)
  panel.replaceChildren(toolbar, body)
  let panelClosed = false
  minimizeButton.addEventListener('click', () => {
    body.hidden = !body.hidden
    panel.classList.toggle('tw-minimized', body.hidden)
    const label = body.hidden ? 'Restore panel' : 'Minimize panel'
    minimizeButton.textContent = body.hidden ? '□' : '−'
    minimizeButton.title = label
    minimizeButton.setAttribute('aria-label', label)
  })
  closeButton.addEventListener('click', () => {
    panelClosed = true
    panel.remove()
  })
  toolbar.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest('button')) return
    const rect = panel.getBoundingClientRect()
    const offsetX = event.clientX - rect.left
    const offsetY = event.clientY - rect.top
    toolbar.setPointerCapture(event.pointerId)
    function move(event) {
      const maxLeft = Math.max(0, window.innerWidth - panel.offsetWidth)
      const maxTop = Math.max(0, window.innerHeight - panel.offsetHeight)
      panel.style.left = `${Math.max(0, Math.min(maxLeft, event.clientX - offsetX))}px`
      panel.style.top = `${Math.max(0, Math.min(maxTop, event.clientY - offsetY))}px`
    }
    toolbar.addEventListener('pointermove', move)
    toolbar.addEventListener('lostpointercapture', () => {
      toolbar.removeEventListener('pointermove', move)
    }, { once: true })
  })
  let activityPath = null
  let activityRequest = 0
  async function loadProfileActivity(
    verifiedSenderProfileUrl,
    { quiet = false } = {},
  ) {
    const path = location.pathname
    const keepPanelVisible = quiet && activityPath === path
    const request = ++activityRequest
    activityPath = path

    if (!keepPanelVisible) {
      historyGeneration++
      lastHistorySnapshot = ''
      profileActivity.textContent = 'Loading activity status…'
      profileActivity.hidden = false
      renderOutreachControls()
      renderContactHistory([], 'Loading contact history…')
    }

    void refreshTeamHistory()

    try {
      const pageUrl = location.href
      const senderProfileUrl =
        verifiedSenderProfileUrl ?? await detectLinkedInSelfProfile()
      if (request !== activityRequest || location.pathname !== path) return

      const result = await sendPanelMessage({
        type: 'GET_PROFILE_ACTIVITY',
        pageUrl,
        senderProfileUrl,
      })
      if (request !== activityRequest || location.pathname !== path) return

      renderOutreachControls(result)
      const error = result?.error || result?.accountError ||
        (typeof result?.hasOwnConnection !== 'boolean'
          ? 'Could not verify the sending LinkedIn account.'
          : '')
      profileActivity.textContent = error
      profileActivity.hidden = !error
    } catch {
      if (request === activityRequest && location.pathname === path) {
        renderOutreachControls()
        profileActivity.textContent = 'Could not load activity status.'
        profileActivity.hidden = false
      }
    }
  }
  async function logAction(type) {
    if (activeAction || memberControls.hidden || !panel.isConnected) return

    const action = { pageUrl: location.href }
    const isCurrent = () => activeAction === action && location.href === action.pageUrl
    activeAction = action
    syncActionButtons()
    actionStatus.textContent = 'Checking LinkedIn account…'

    let senderProfileUrl
    let saveRequested = false

    try {
      senderProfileUrl = await detectLinkedInSelfProfile()
      if (!isCurrent()) return
      if (!senderProfileUrl) {
        actionStatus.textContent = 'Could not identify your active LinkedIn account.'
        return
      }

      const details = type === 'LOG_CONNECT' ? await updatePanel(true) : null
      if (!isCurrent()) return
      const candidateDetails = details ?? (
        type === 'LOG_CONNECT' && avatarProfilePath === location.pathname
          ? {
              profileUrl: action.pageUrl,
              display_name: profileSummary.textContent === 'LinkedIn profile'
                ? null
                : profileSummary.textContent.trim(),
              connection_count: profileConnections.textContent.trim()
                .replace(/\s+connections?$/i, ''),
              headline: profileHeadline.textContent.trim(),
              location: profileLocationLine.textContent.trim(),
              avatar_url: profileAvatar.hidden ? null : profileAvatar.getAttribute('src'),
            }
          : null
      )

      actionStatus.textContent = 'Saving…'
      saveRequested = true
      const result = await sendPanelMessage({
        type,
        pageUrl: action.pageUrl,
        senderProfileUrl,
        candidateDetails,
      }, 'No save confirmation received. Check Contact history before retrying.')

      if (!isCurrent()) return
      actionStatus.textContent = result?.message ?? 'No save confirmation received.'
      statusSelect.value = ''
    } catch (error) {
      if (isCurrent()) {
        actionStatus.textContent = error?.message || 'Could not reach the extension.'
      }
    } finally {
      if (activeAction === action) {
        if (isCurrent() && saveRequested) {
          historyGeneration++
          void loadProfileActivity(senderProfileUrl, { quiet: true })
        }
        activeAction = null
        syncActionButtons()
      }
    }
  }
  connectButton.addEventListener('click', () => void logAction('LOG_CONNECT'))
  acceptButton.addEventListener('click', () => void logAction('LOG_ACCEPT'))
  let avatarProfilePath = null
  function readConnectionCountText(element) {
    const paragraphs = [...element.querySelectorAll(':scope > p')]
    const rawText = paragraphs.length === 2
      ? paragraphs.map((part) => part.textContent.trim()).join(' ')
      : element.textContent

    const text = rawText.replace(/\s+/g, ' ').trim()
    const match = text.match(
      /^(?:\d[\d,.]*\+?\s+followers?\s*(?:[·•|]\s*)?)?(\d[\d,.]*\+?)\s*connections?$/i,
    )

    if (!match) return ''

    return `${match[1]} ${match[1] === '1' ? 'connection' : 'connections'}`
  }

  function readLocationBesideContactInfo(contactLink, profileCard) {
    const linkRect = contactLink.getBoundingClientRect()

    for (
      let element = contactLink;
      element && element !== profileCard && profileCard.contains(element);
      element = element.parentElement
    ) {
      for (let node = element.previousSibling; node; node = node.previousSibling) {
        const text = node.textContent?.trim().replace(/[\s·•|]+$/, '')
        if (!text) continue

        const range = document.createRange()
        range.selectNodeContents(node)
        const rect = range.getBoundingClientRect()

        const sameLine =
          rect.height > 0 &&
          rect.left < linkRect.left &&
          rect.top < linkRect.bottom &&
          rect.bottom > linkRect.top

        if (sameLine) return text

        // Stop at the first piece of text outside the contact-info line.
        break
      }
    }

    return null
  }

  let memberStatusRequest = null
  let sessionGeneration = 0

  function getMemberStatus() {
    if (!memberStatusRequest) {
      const request = sendPanelMessage({ type: 'GET_MEMBER_STATUS' })
        .finally(() => {
          if (memberStatusRequest === request) memberStatusRequest = null
        })
      memberStatusRequest = request
    }
    return memberStatusRequest
  }

  async function updatePanel(readOnly = false) {
    const path = location.pathname
    if (avatarProfilePath !== path) {
      historyGeneration++
      activityRequest++
      activityPath = null
      lastHistorySnapshot = ''

      renderOutreachControls()
      renderContactHistory([], 'Loading contact history…')
      profileActivity.textContent = ''
      profileActivity.hidden = true
      avatarProfilePath = path
      profileAvatar.hidden = true
      profileAvatar.removeAttribute('src')
      activeAction = null
      actionStatus.textContent = ''
      statusSelect.value = ''
      syncActionButtons()
    }
    if ((panelClosed && readOnly !== true) || !/^\/in\/[^/]+\/?$/.test(path)) {
      panel.remove()
      return
    }
    if (!panelClosed && !panel.isConnected) document.body.append(panel)
    const profilePath = path.replace(/\/$/, '')
    const contactLink = [...document.querySelectorAll('a[href]')].find((link) =>
      link.origin === location.origin &&
      link.pathname.replace(/\/$/, '') === `${profilePath}/overlay/contact-info` &&
      link.getClientRects().length > 0,
    )
    let profileHeading = null
    let profileCard = null
    for (
      let container = contactLink?.parentElement;
      container && container !== document.body;
      container = container.parentElement
    ) {
      const headings = [...container.querySelectorAll('h1, h2')].filter(
        (heading) => heading.getClientRects().length > 0 && heading.textContent.trim(),
      )
      if (headings.length === 1) {
        profileHeading = headings[0]
        profileCard = container
        break
      }
      if (headings.length > 1) break
    }
    profileHeading ??= document.querySelector(
      'h2:has(+ svg[id="shield-check-outline-medium"]), main h1, [role="main"] h1',
    )
    profileSummary.textContent =
      profileHeading?.textContent.trim() || 'LinkedIn profile'
    let connections
    for (
      let container = profileCard;
      container && container !== document.body;
      container = container.parentElement
    ) {
      const hasAnotherHeading = [...container.querySelectorAll('h1, h2')].some(
        (heading) => heading !== profileHeading &&
          heading.getClientRects().length > 0 &&
          heading.textContent.trim(),
      )
      if (hasAnotherHeading) break
      const countPattern = /^\d[\d,.]*\+?\s+connections?$/i
      connections = [...container.querySelectorAll('a[href*="connectionOf="]')]
        .filter((link) => link.getClientRects().length > 0)
        .map(readConnectionCountText)
        .find((text) => countPattern.test(text))
      if (!connections) {
        connections = [...container.querySelectorAll('p, span, div')]
          .filter((element) =>
            !panel.contains(element) &&
            element.getClientRects().length > 0,
          )
          .map(readConnectionCountText)
          .find((text) => countPattern.test(text))
      }
      if (connections) break
    }
    if (!connections && contactLink) {
      const profileArea =
        contactLink.closest('main, [role="main"]') ?? document.body
      const countPattern = /^\d[\d,.]*\+?\s+connections?$/i
      for (const element of profileArea.querySelectorAll(
        'h1, h2, h3, [role="heading"], a, p, span, div',
      )) {
        if (panel.contains(element) || !element.getClientRects().length) continue
        const followsContactLink = Boolean(
          contactLink.compareDocumentPosition(element) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        )
        if (!followsContactLink || contactLink.contains(element)) continue
        if (element.matches('h1, h2, h3, [role="heading"]')) break
        const text = readConnectionCountText(element)
        if (countPattern.test(text)) {
          connections = text
          break
        }
      }
    }
    let headline = profileCard
      ?.querySelector('p.ekfjwt.ekfewa')
      ?.textContent.trim()

    if (!headline && profileCard && profileHeading && contactLink) {
      const nameRect = profileHeading.getBoundingClientRect()
      const contactRect = contactLink.getBoundingClientRect()

      const headlineLine = [...profileCard.querySelectorAll('p, div, span')].find(
        (element) => {
          if (
            element.contains(profileHeading) ||
            profileHeading.contains(element) ||
            element.contains(contactLink) ||
            contactLink.contains(element) ||
            element.querySelector('p, div, span, a, button')
          ) {
            return false
          }

          const text = element.textContent.trim()
          if (!text || !element.getClientRects().length) return false

          const rect = element.getBoundingClientRect()
          return (
            rect.top >= nameRect.bottom - 2 &&
            rect.bottom <= contactRect.top + 2 &&
            Math.abs(rect.left - nameRect.left) < 16
          )
        },
      )

      headline = headlineLine?.textContent.trim()
    }
    profileConnections.textContent = connections ?? ''
    profileConnections.hidden = !connections
    profileHeadline.textContent = headline ?? ''
    profileHeadline.hidden = !headline
    let profileLocation
    for (
      let container = profileCard ? contactLink?.parentElement : null;
      container && profileCard.contains(container);
      container = container.parentElement
    ) {
      const candidates = [...container.querySelectorAll('p.ekfjwr.ekfexg')]
        .filter((element) =>
          element.getClientRects().length > 0 &&
          element.textContent.trim() &&
          Boolean(
            element.compareDocumentPosition(contactLink) &
              Node.DOCUMENT_POSITION_FOLLOWING,
          ),
        )
      if (candidates.length === 1) {
        profileLocation = candidates[0].textContent.trim()
        break
      }
      if (candidates.length > 1) break
    }
    if (!profileLocation && profileCard && contactLink) {
      profileLocation = readLocationBesideContactInfo(contactLink, profileCard)
    }
    profileLocationLine.textContent = profileLocation ?? ''
    profileLocationLine.hidden = !profileLocation
    if (contactLink && profileCard && profileHeading) {
      const nameRect = profileHeading.getBoundingClientRect()

      for (
        let container = profileCard;
        container && container !== document.body;
        container = container.parentElement
      ) {
        const photos = [...container.querySelectorAll('img')].filter((image) => {
          if (panel.contains(image)) return false

          const source = image.currentSrc || image.src
          if (!/^https:\/\/media\.licdn\.com\//i.test(source)) return false

          const photoPath = new URL(source).pathname
          if (!/profile-(?:displayphoto|framedphoto)[-_]/i.test(photoPath)) {
            return false
          }

          const rect = image.getBoundingClientRect()
          return (
            rect.width >= 64 &&
            rect.height >= 64 &&
            rect.width / rect.height >= 0.8 &&
            rect.width / rect.height <= 1.25 &&
            rect.bottom <= nameRect.top + 12 &&
            Math.abs(rect.left - nameRect.left) <= 80
          )
        })

        if (photos.length === 0) continue
        if (photos.length > 1) break

        const avatarUrl = photos[0].currentSrc || photos[0].src
        if (profileAvatar.getAttribute('src') !== avatarUrl) {
          profileAvatar.src = avatarUrl
        }

        profileAvatar.hidden = false
        break
      }
    }
    if (readOnly === true) {
      const displayName = profileHeading?.textContent.trim()
      if (!displayName || !contactLink || !profileCard) return null

      return {
        profileUrl: location.href,
        display_name: displayName,
        avatar_url: profileAvatar.hidden ? null : profileAvatar.getAttribute('src'),
        headline: headline || null,
        location: profileLocation || null,
        connection_count: connections?.replace(/\s+connections?$/i, '') || null,
      }
    }
    const generation = sessionGeneration
    try {
      const status = await getMemberStatus()
      if (panelClosed || location.pathname !== path || generation !== sessionGeneration) return
      const signedIn = status?.signedIn === true
      signInPrompt.textContent =
        'Sign in from the extension icon to view and log activity.'
      signInPrompt.hidden = signedIn
      memberControls.hidden = !signedIn
      if (signedIn) {
        memberLabel.textContent = `Signed in as ${status.name}`
        if (activityPath !== path) void loadProfileActivity()
      } else {
        activityPath = null
      }
    } catch (error) {
      if (error?.message?.includes('Extension context invalidated')) {
        clearInterval(panelUpdateTimer)
        clearInterval(historyRefreshTimer)
        clearInterval(routeTimer)
        panel.remove()
        return
      }
      if (panelClosed || location.pathname !== path || generation !== sessionGeneration) return
      console.error('Panel session check failed:', error)
      memberControls.hidden = true
      signInPrompt.hidden = false
      signInPrompt.textContent = 'Could not check your extension session.'
    }
  }
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'WORKSPACE_SESSION_CHANGED') {
      sessionGeneration++
      memberStatusRequest = null
      activeAction = null
      statusSelect.value = ''
      actionStatus.textContent = ''
      syncActionButtons()
      memberControls.hidden = true
      historyGeneration++
      activityRequest++
      activityPath = null
      void updatePanel()
    }
  })
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== 'SHOW_LINKEDIN_PANEL') return
    panelClosed = false
    void updatePanel()
    sendResponse({ ok: true })
  })
  function profileLinkInMenu(meButton) {
    const menuId = meButton.getAttribute('aria-controls')
    const isVisible = (element) => element.getClientRects().length > 0
    let menu = menuId ? document.getElementById(menuId) : null

    if (!menu) {
      const signOut = [...document.querySelectorAll('a, button, [role="menuitem"]')]
        .find((element) =>
          isVisible(element) && element.textContent.trim() === 'Sign out',
        )

      for (
        let parent = signOut?.parentElement;
        parent && !parent.matches('body, header, nav, main, [role="main"]');
        parent = parent.parentElement
      ) {
        if (parent.querySelector('a[href*="/in/"]')) {
          menu = parent
          break
        }
      }
    }

    if (!menu || !isVisible(menu)) return null

    const links = [...menu.querySelectorAll('a[href]')].filter((link) =>
      isVisible(link) &&
      link.origin === location.origin &&
      /^\/in\/[^/]+\/?$/.test(link.pathname),
    )

    const labeled = links.filter((link) => link.textContent.trim() === 'View profile')
    const urls = new Map(
      (labeled.length ? labeled : links).map((link) => [
        link.pathname.replace(/\/$/, ''),
        link.href,
      ]),
    )

    return urls.size === 1 ? urls.values().next().value : null
  }

  async function detectLinkedInSelfProfileFromMenu() {
    const buttons = [
      ...document.querySelectorAll(
        'button[aria-expanded], [role="button"][aria-expanded]',
      ),
    ].filter((button) =>
      button.getClientRects().length > 0 &&
      (button.getAttribute('aria-label')?.trim() === 'Me' ||
        button.textContent.trim() === 'Me'),
    )

    if (buttons.length !== 1) return null

    const meButton = buttons[0]
    const wasOpen = meButton.getAttribute('aria-expanded') === 'true'
    if (!wasOpen) meButton.click()

    try {
      for (let attempt = 0; attempt < 20; attempt++) {
        if (meButton.getAttribute('aria-expanded') === 'true') {
          const profileUrl = profileLinkInMenu(meButton)
          if (profileUrl) return profileUrl
        }

        await new Promise((resolve) => setTimeout(resolve, 75))
      }

      return null
    } finally {
      if (!wasOpen && meButton.getAttribute('aria-expanded') === 'true') {
        meButton.click()
      }
    }
  }
  let selfProfileLookup = null

  function detectLinkedInSelfProfile() {
    if (!selfProfileLookup) {
      selfProfileLookup = (async () => {
        const delays = [0, 250, 500, 1000, 2000]

        for (const delay of delays) {
          if (delay > 0) {
            await new Promise((resolve) => setTimeout(resolve, delay))
          }

          const profileUrl = await detectLinkedInSelfProfileFromMenu()
          if (profileUrl) return profileUrl
        }

        return null
      })().finally(() => {
        selfProfileLookup = null
      })
    }

    return selfProfileLookup
  }
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== 'GET_LINKEDIN_SELF_PROFILE') return

    detectLinkedInSelfProfile().then(
      (profileUrl) => {
        sendResponse({ profileUrl })

        if (profileUrl) {
          void loadProfileActivity(profileUrl, { quiet: true })
        }
      },
      () => sendResponse({ profileUrl: null }),
    )

    return true
  })
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'PING_LINKEDIN_PANEL') {
      sendResponse({ ready: true })
    }
  })
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== 'READ_LINKEDIN_ACCOUNT_DETAILS') return
    updatePanel(true).then(
      (details) => sendResponse({ details }),
      () => sendResponse({ details: null }),
    )
    return true
  })
  const panelUpdateTimer = setInterval(() => {
    if (!document.hidden && !panelClosed) void updatePanel()
  }, 3000)

  const routeTimer = setInterval(() => {
    if (!document.hidden && !panelClosed && avatarProfilePath !== location.pathname) {
      void updatePanel()
    }
  }, 250)

  void updatePanel()
  globalThis.teamWorkspacePanelLoaded = true
})()