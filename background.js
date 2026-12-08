const supabaseUrl = 'https://ohmtyyizfvvavnewjzgq.supabase.co'
const publishableKey = 'sb_publishable_jI_N_JamWFEKF3QenOXEkQ_P9ocpUiu'
function parseLinkedInProfile(value) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    if (
      url.protocol !== 'https:' ||
      !['www.linkedin.com', 'linkedin.com'].includes(url.hostname)
    ) {
      return null
    }
    const match = url.pathname.match(/^\/in\/([^/]+)\/?$/i)
    if (!match) return null
    return {
      key: decodeURIComponent(match[1]).toLowerCase(),
      url: `https://www.linkedin.com/in/${match[1]}/`,
    }
  } catch {
    return null
  }
}
let refreshInFlight = null
let sessionWrites = Promise.resolve()

function writeSession(change) {
  const result = sessionWrites.then(change)
  sessionWrites = result.catch(() => {})
  return result
}

async function getWorkspaceSession() {
  if (!refreshInFlight) {
    refreshInFlight = loadWorkspaceSession().finally(() => {
      refreshInFlight = null
    })
  }

  return refreshInFlight
}

async function loadWorkspaceSession() {
  const { workspaceSession: saved } =
    await chrome.storage.session.get('workspaceSession')

  if (!saved?.accessToken || !saved.memberId) return null
  if (saved.expiresAt > Date.now() + 30_000) return saved
  if (!saved.refreshToken) return saved.expiresAt > Date.now() ? saved : null

  let response
  try {
    response = await fetch(
      new URL('/auth/v1/token?grant_type=refresh_token', supabaseUrl),
      {
        method: 'POST',
        headers: { apikey: publishableKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: saved.refreshToken }),
      },
    )
  } catch {
    if (saved.expiresAt > Date.now()) return saved
    throw new Error('Could not renew your session. Try reopening the popup.')
  }

  const data = await response.json().catch(() => ({}))

  return writeSession(async () => {
    const { workspaceSession: current } =
      await chrome.storage.session.get('workspaceSession')
    if (
      !current ||
      current.loginId !== saved.loginId ||
      current.refreshToken !== saved.refreshToken
    ) return null

    if (!response.ok) {
      if ([
        'refresh_token_not_found',
        'refresh_token_already_used',
        'session_not_found',
        'session_expired',
      ].includes(data.code)) {
        await chrome.storage.session.remove('workspaceSession')
        return null
      }
      if (saved.expiresAt > Date.now()) return saved
      throw new Error('Could not renew your session. Try reopening the popup.')
    }

    const expiresIn = Number(data.expires_in)
    if (!data.access_token || !data.refresh_token ||
        !Number.isFinite(expiresIn) || expiresIn <= 0) {
      throw new Error('Could not renew your session. Try reopening the popup.')
    }

    const renewed = {
      ...saved,
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: Date.now() + expiresIn * 1000,
    }
    await chrome.storage.session.set({ workspaceSession: renewed })
    return renewed
  })
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.tab || sender.url !== chrome.runtime.getURL('popup.html')) return

  async function handlePopupSession() {
    switch (message?.type) {
      case 'GET_POPUP_SESSION': {
        const session = await getWorkspaceSession()
        return {
          session: session ? {
            accessToken: session.accessToken,
            memberId: session.memberId,
            name: session.name,
            expiresAt: session.expiresAt,
          } : null,
        }
      }
      case 'SET_POPUP_SESSION':
        await writeSession(() =>
          chrome.storage.session.set({ workspaceSession: message.session }),
        )
        return { ok: true }
      case 'CLEAR_POPUP_SESSION':
        await writeSession(() => chrome.storage.session.remove('workspaceSession'))
        return { ok: true }
    }
  }

  if (!['GET_POPUP_SESSION', 'SET_POPUP_SESSION', 'CLEAR_POPUP_SESSION'].includes(message?.type)) return
  handlePopupSession().then(sendResponse, () => {
    sendResponse({ error: 'Could not complete the session request. Try again.' })
  })
  return true
})

function supabaseHeaders(session) {
  return {
    apikey: publishableKey,
    Authorization: `Bearer ${session.accessToken}`,
  }
}
async function resolveSenderAccount(session, senderProfileUrl) {
  const profile = parseLinkedInProfile(senderProfileUrl)
  if (!profile || !session.memberId) {
    return { error: 'Could not identify your active LinkedIn account.' }
  }
  const url = new URL(`${supabaseUrl}/rest/v1/linkedin_accounts`)
  url.searchParams.set('select', 'id,profile_url')
  url.searchParams.set('member_id', `eq.${session.memberId}`)
  url.searchParams.set('archived_at', 'is.null')
  const response = await fetch(url, { headers: supabaseHeaders(session) })
  if (!response.ok) {
    return { error: 'Could not load your registered LinkedIn accounts.' }
  }
  const accounts = await response.json()
  const matches = accounts.filter(
    (account) => parseLinkedInProfile(account.profile_url)?.key === profile.key,
  )
  if (matches.length !== 1) {
    return {
      error: 'Your active LinkedIn profile must match exactly one account on the Account page.',
    }
  }
  return { accountId: matches[0].id }
}
async function logLinkedInEvent(pageUrl, action, senderProfileUrl, candidateDetails) {
  const session = await getWorkspaceSession()
  if (!session) {
    return { message: 'Sign in from the extension icon first.' }
  }
  const target = parseLinkedInProfile(pageUrl)
  if (!target) {
    return { message: 'Open a LinkedIn profile first.' }
  }
  const sender = await resolveSenderAccount(session, senderProfileUrl)
  if (sender.error) return { message: sender.error }
    const statusChangedAt = new Date().toISOString()
    if (action !== 'connect') {
      const updateUrl = new URL(`${supabaseUrl}/rest/v1/linkedin_events`)
      updateUrl.searchParams.set('member_id', `eq.${session.memberId}`)
      updateUrl.searchParams.set('profile_url', `eq.${target.url}`)
      updateUrl.searchParams.set('sender_account_id', `eq.${sender.accountId}`)
      updateUrl.searchParams.set('action', 'eq.connect')
      updateUrl.searchParams.set('select', 'accepted_at')
      if (action === 'accept') {
        updateUrl.searchParams.set('accepted_at', 'is.null')
      } else if (action === 'chat') {
        updateUrl.searchParams.set('accepted_at', 'not.is.null')
      }
      const status = action === 'accept' ? 'accepted' : action
      updateUrl.searchParams.set('or', `(status.is.null,status.neq.${status})`)
    const updateResponse = await fetch(updateUrl, {
      method: 'PATCH',
      headers: {
        ...supabaseHeaders(session),
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify({
        status,
        status_updated_at: statusChangedAt,
        ...(action === 'accept' ? { accepted_at: statusChangedAt } : {}),
      }),
    })
    if (!updateResponse.ok) {
      const error = await updateResponse.json().catch(() => ({}))
      console.error('LinkedIn status update failed', {
        status: updateResponse.status,
        code: error.code,
        message: error.message,
      })
      return { message: 'Could not update the connection status.' }
    }
    const updatedRows = await updateResponse.json()
    return {
      message: updatedRows.length > 0
        ? 'Status updated.'
        : 'No eligible connection found, or this status is already saved.',
    }
  }
  const details = parseLinkedInProfile(candidateDetails?.profileUrl)?.key === target.key
    ? candidateDetails
    : null
  const readCandidateField = (field) => {
    const value = details?.[field]
    return typeof value === 'string' ? value.trim() || null : null
  }
  const response = await fetch(`${supabaseUrl}/rest/v1/linkedin_events`, {
    method: 'POST',
    headers: {
      ...supabaseHeaders(session),
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify({
      profile_url: target.url,
      action: 'connect',
      sender_account_id: sender.accountId,
      status: 'pending',
      status_updated_at: statusChangedAt,
      candidate_name: readCandidateField('display_name'),
      candidate_connection_count: readCandidateField('connection_count'),
      candidate_headline: readCandidateField('headline'),
      candidate_location: readCandidateField('location'),
      candidate_avatar_url: readCandidateField('avatar_url'),
    }),
  })
  if (response.ok) {
    return {
      message: action === 'accept' ? 'Acceptance logged.' : 'Connection logged.',
    }
  }
  const error = await response.json().catch(() => ({}))
  if (error.code === '23505') {
    return { message: 'This action is already logged for this profile.' }
  }
  console.error('LinkedIn event insert failed', {
    status: response.status,
    code: error.code,
    message: error.message,
  })
  return { message: 'Could not save the action. Check your workspace access.' }
}
async function readProfileActivity(pageUrl, senderProfileUrl) {
  const target = parseLinkedInProfile(pageUrl)
  if (!target) return { error: 'Open a LinkedIn profile first.' }
  const session = await getWorkspaceSession()
  if (!session) return { error: 'Sign in from the extension icon first.' }
  const query = new URL(`${supabaseUrl}/rest/v1/linkedin_events`)
  query.searchParams.set(
    'select',
    'action,accepted_at,status,occurred_at,member_id,sender_account_id,hide_from_contact_history,' +
      'sender:linkedin_accounts!linkedin_events_sender_account_member_fkey(display_name,archived_at)',
  )
  query.searchParams.set('order', 'occurred_at.desc')
  query.searchParams.set('profile_url', `eq.${target.url}`)
  const response = await fetch(query, {
    headers: supabaseHeaders(session),
  })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    console.error('Activity lookup failed', {
      status: response.status,
      code: error.code,
      message: error.message,
    })
    return { error: `Could not load activity status (HTTP ${response.status}).` }
  }
    const rows = (await response.json()).filter((row) => !row.hide_from_contact_history)
    const connections = rows.filter((row) => row.action === 'connect')
    const sender = await resolveSenderAccount(session, senderProfileUrl)
    const ownConnection = sender.accountId
      ? connections.find((row) =>
          row.member_id === session.memberId &&
          row.sender_account_id === sender.accountId
        )
      : null
    const historyResponse = await fetch(
      `${supabaseUrl}/rest/v1/rpc/workspace_candidate_contact_history`,
      {
        method: 'POST',
        headers: {
          ...supabaseHeaders(session),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ p_profile_url: target.url }),
      },
    )

    if (!historyResponse.ok) {
      console.error('Team contact history lookup failed', historyResponse.status)
      return { error: 'Could not load team contact history.' }
    }

    const history = await historyResponse.json()
    return {
      connected: Boolean(ownConnection),
      accepted: Boolean(
        ownConnection?.accepted_at ||
        (sender.accountId && rows.some((row) =>
          row.action === 'accept' &&
          row.member_id === session.memberId &&
          row.sender_account_id === sender.accountId
        ))
      ),
      history,
      accountError: sender.error ?? null,
      hasOwnConnection: Boolean(ownConnection),
      ownStatus: ownConnection
        ? ownConnection.status ?? (ownConnection.accepted_at ? 'accepted' : 'unknown')
        : null,
    }
}
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'GET_MEMBER_STATUS') return
  getWorkspaceSession().then(
    (session) => sendResponse({
      signedIn: Boolean(session),
      name: session?.name ?? null,
    }),
    () => sendResponse({ signedIn: false, name: null }),
  )
  return true
})
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const actions = new Map([
    ['LOG_CONNECT', 'connect'],
    ['LOG_ACCEPT', 'accept'],
    ['LOG_CHAT', 'chat'],
    ['LOG_FAILED', 'failed'],
    ['LOG_NOT_INTERESTED', 'not_interested'],
  ])
  const action = actions.get(message?.type)
  if (!action) return
  if (!sender.tab || !parseLinkedInProfile(sender.url)) {
    sendResponse({ message: 'Open a LinkedIn profile first.' })
    return
  }
  logLinkedInEvent(
    message.pageUrl,
    action,
    message.senderProfileUrl,
    message.candidateDetails,
  ).then(
    sendResponse,
    (error) => {
      console.error('LinkedIn event save failed:', error)
      sendResponse({ message: 'Could not log the action. Try again.' })
    },
  )
  return true
})
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== 'GET_PROFILE_ACTIVITY') return
  if (!sender.tab || !parseLinkedInProfile(sender.url)) {
    sendResponse({ error: 'Open a LinkedIn profile first.' })
    return
  }
  readProfileActivity(message.pageUrl, message.senderProfileUrl).then(
    sendResponse,
    (error) => {
      console.error('Activity lookup threw:', error)
      sendResponse({ error: 'Could not load activity status. Check the extension console.' })
    },
  )
  return true
})
let accountImportInProgress = false
async function importCurrentLinkedInAccount(tabId) {
  const session = await getWorkspaceSession()
  if (!session?.memberId) throw new Error('Sign in to Team Workspace first.')
  const tab = await chrome.tabs.get(tabId)
  const origin = tab.url && new URL(tab.url).origin
  if (!['https://www.linkedin.com', 'https://linkedin.com'].includes(origin)) {
    throw new Error('Open LinkedIn and try again.')
  }
  const reply = await chrome.tabs.sendMessage(tabId, { type: 'GET_LINKEDIN_SELF_PROFILE' })
  const self = parseLinkedInProfile(reply?.profileUrl)
  if (!self) throw new Error('Could not identify your signed-in LinkedIn account.')
  const query = new URL('/rest/v1/linkedin_accounts', supabaseUrl)
  query.searchParams.set('select', 'profile_url,archived_at')
  query.searchParams.set('member_id', 'eq.' + session.memberId)
  const existingResponse = await fetch(query, { headers: supabaseHeaders(session) })
  if (!existingResponse.ok) throw new Error('Could not check your saved accounts.')
  const existingAccounts = await existingResponse.json()
  const saved = existingAccounts.find((account) =>
    parseLinkedInProfile(account.profile_url)?.key === self.key,
  )
  if (saved) {
    throw new Error(saved.archived_at
      ? 'This LinkedIn account is archived.'
      : 'This LinkedIn account is already added.')
  }
  let temporaryTabId
  try {
    if (parseLinkedInProfile(tab.url)?.key !== self.key) {
      const profileTab = await chrome.tabs.create({
        url: self.url,
        windowId: tab.windowId,
        active: false,
      })
      temporaryTabId = profileTab.id
      if (!Number.isInteger(temporaryTabId)) {
        throw new Error('Could not open your LinkedIn profile.')
      }
    }
    const profileTabId = temporaryTabId ?? tabId
    let details = null
    let listenerReady = false
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const profileTab = await chrome.tabs.get(profileTabId)
      if (profileTab.status === 'complete' && parseLinkedInProfile(profileTab.url)?.key === self.key) {
        try {
          if (!listenerReady) {
            const ping = await chrome.tabs.sendMessage(profileTabId, { type: 'PING_LINKEDIN_PANEL' })
            listenerReady = Boolean(ping?.ready)
          }
          const result = await chrome.tabs.sendMessage(profileTabId, {
            type: 'READ_LINKEDIN_ACCOUNT_DETAILS',
          })
          if (result?.details?.display_name &&
              parseLinkedInProfile(result.details.profileUrl)?.key === self.key) {
            details = result.details
            if (details.avatar_url || attempt >= 10) break
          }
        } catch {
          if (!listenerReady) {
            const target = { tabId: profileTabId }
            await chrome.scripting.insertCSS({ target, files: ['linkedin-panel.css'] })
            await chrome.scripting.executeScript({ target, files: ['linkedin-panel.js'] })
            listenerReady = true
          }
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 600))
    }
    if (!details) throw new Error('Could not read your profile. Open your own profile and try again.')
    const currentSession = await getWorkspaceSession()
    if (!currentSession || currentSession.memberId !== session.memberId ||
        currentSession.loginId !== session.loginId) {
      throw new Error('Your workspace session changed. Sign in and try again.')
    }
    const row = {
      member_id: session.memberId,
      profile_url: 'https://www.linkedin.com/in/' + encodeURIComponent(self.key) + '/',
      display_name: details.display_name,
      headline: details.headline,
      location: details.location,
      connection_count: details.connection_count,
    }
    if (details.avatar_url) {
      const avatar = new URL(details.avatar_url)
      if (avatar.protocol === 'https:' &&
          (avatar.hostname === 'licdn.com' || avatar.hostname.endsWith('.licdn.com'))) {
        row.avatar_url = avatar.href
      }
    }
    const response = await fetch(new URL('/rest/v1/linkedin_accounts', supabaseUrl), {
      method: 'POST',
      headers: {
        ...supabaseHeaders(currentSession),
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(row),
    })
    if (!response.ok) {
      const issue = await response.json().catch(() => ({}))
      if (issue.code === '23505') throw new Error('This LinkedIn account is already added.')
      console.error('LinkedIn account insert failed', response.status, issue.code)
      throw new Error('Could not save the account. Check your workspace access.')
    }
    return { ok: true }
  } finally {
    if (temporaryTabId !== undefined) {
      await chrome.tabs.remove(temporaryTabId).catch(() => {})
    }
  }
}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== 'IMPORT_CURRENT_LINKEDIN_ACCOUNT') return
  if (sender.url !== chrome.runtime.getURL('popup.html')) return
  if (accountImportInProgress || !Number.isInteger(message.tabId)) {
    sendResponse({ error: 'An import is already running, or no LinkedIn tab was found.' })
    return
  }
  accountImportInProgress = true
  importCurrentLinkedInAccount(message.tabId)
    .then(sendResponse, (error) => sendResponse({ error: error.message }))
    .finally(() => { accountImportInProgress = false })
  return true
})
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== 'GET_TEAM_CONTACT_HISTORY') return

  let senderOrigin

  try {
    senderOrigin = new URL(sender.url).origin
  } catch {
    sendResponse({ error: 'Open a LinkedIn profile first.' })
    return
  }

  const target = parseLinkedInProfile(message.pageUrl)

  if (
    !sender.tab ||
    !['https://www.linkedin.com', 'https://linkedin.com'].includes(senderOrigin) ||
    !target ||
    new URL(message.pageUrl).origin !== senderOrigin
  ) {
    sendResponse({ error: 'Open a LinkedIn profile first.' })
    return
  }

  async function loadTeamHistory() {
    const session = await getWorkspaceSession()
    if (!session) return { error: 'Sign in to Team Workspace first.' }

    const response = await fetch(
      `${supabaseUrl}/rest/v1/rpc/workspace_candidate_contact_history`,
      {
        method: 'POST',
        headers: {
          ...supabaseHeaders(session),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ p_profile_url: target.url }),
      },
    )

    if (!response.ok) return { error: 'Could not refresh contact history.' }

    const history = await response.json()
    return Array.isArray(history)
      ? { history }
      : { error: 'Could not refresh contact history.' }
  }

  loadTeamHistory().then(sendResponse, () => {
    sendResponse({ error: 'Could not refresh contact history.' })
  })
  return true
})