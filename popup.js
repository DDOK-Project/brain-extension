const supabaseUrl = 'https://ohmtyyizfvvavnewjzgq.supabase.co'
const publishableKey = 'sb_publishable_jI_N_JamWFEKF3QenOXEkQ_P9ocpUiu'
const signInForm = document.getElementById('sign-in-form')
const signInButton = signInForm.querySelector('button[type="submit"]')
const authStatus = document.getElementById('auth-status')
const themeButton = document.createElement('button')
themeButton.type = 'button'
themeButton.className = 'tw-theme-toggle'
themeButton.textContent = '☾ Dark mode'
authStatus.before(themeButton)

function applyPopupTheme(value) {
  const dark = value === 'dark'
  document.documentElement.dataset.twTheme = dark ? 'dark' : 'light'
  themeButton.textContent = dark ? '☀ Light mode' : '☾ Dark mode'
  themeButton.setAttribute('aria-pressed', String(dark))
}

themeButton.addEventListener('click', async () => {
  const nextTheme =
    document.documentElement.dataset.twTheme === 'dark' ? 'light' : 'dark'
  await chrome.storage.local.set({ workspaceTheme: nextTheme })
  applyPopupTheme(nextTheme)
})

void chrome.storage.local.get('workspaceTheme').then(({ workspaceTheme }) => {
  applyPopupTheme(workspaceTheme)
})
const logoutButton = document.getElementById('extension-logout')
const showPanelButton = document.getElementById('show-linkedin-panel')
const accountsSection = document.getElementById('linkedin-accounts')
const accountList = document.getElementById('linkedin-account-list')
const addAccountButton = document.createElement('button')
addAccountButton.type = 'button'
addAccountButton.textContent = 'Add this LinkedIn account'
addAccountButton.hidden = true

const importStatus = document.createElement('p')
importStatus.setAttribute('role', 'status')
importStatus.hidden = true
accountList.after(addAccountButton, importStatus)

function showImportStatus(message) {
  importStatus.textContent = message
  importStatus.hidden = !message
}

const linkedinOrigins = new Set(['https://www.linkedin.com', 'https://linkedin.com'])
let accountsRequest = 0

function profileKey(value) {
  try {
    const url = new URL(value)
    if (!linkedinOrigins.has(url.origin)) return null
    const match = url.pathname.match(/^\/in\/([^/]+)\/?$/i)
    return match ? decodeURIComponent(match[1]).toLowerCase() : null
  } catch {
    return null
  }
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({
    active: true,
    lastFocusedWindow: true,
    windowType: 'normal',
  })
  return tab
}

async function ensureLinkedInPanel(tab) {
  if (!Number.isInteger(tab?.id)) throw new Error('No active browser tab.')
  try {
    const reply = await chrome.tabs.sendMessage(tab.id, { type: 'PING_LINKEDIN_PANEL' })
    if (reply?.ready) return
  } catch (error) {
    if (!String(error).includes('Receiving end does not exist')) throw error
  }

  if (!tab.url || !linkedinOrigins.has(new URL(tab.url).origin)) {
    throw new Error('The active tab is not LinkedIn.')
  }

  const target = { tabId: tab.id }
  await chrome.scripting.insertCSS({ target, files: ['linkedin-panel.css'] })
  await chrome.scripting.executeScript({ target, files: ['linkedin-panel.js'] })
}

async function getSelfProfileKey() {
  try {
    const tab = await getActiveTab()
    await ensureLinkedInPanel(tab)
    const result = await chrome.tabs.sendMessage(tab.id, {
      type: 'GET_LINKEDIN_SELF_PROFILE',
    })
    return profileKey(result?.profileUrl)
  } catch {
    return null
  }
}

async function notifyLinkedInPanel() {
  try {
    const tab = await getActiveTab()
    if (Number.isInteger(tab?.id)) {
      await chrome.tabs.sendMessage(tab.id, { type: 'WORKSPACE_SESSION_CHANGED' })
    }
  } catch {
    // A newly loaded panel reads the session from storage.
  }
}

function headers(accessToken) {
  return {
    apikey: publishableKey,
    Authorization: 'Bearer ' + accessToken,
  }
}

function isValidSession(session) {
  return Boolean(session?.accessToken && session.memberId && session.expiresAt > Date.now())
}

function accountMessage(message) {
  const item = document.createElement('li')
  item.textContent = message
  accountList.replaceChildren(item)
}

async function showAccounts(session, successMessage = '') {
  const request = ++accountsRequest
  accountsSection.hidden = false
  addAccountButton.hidden = true
  showImportStatus('')
  accountMessage('Loading LinkedIn accounts…')

  try {
    const url = new URL('/rest/v1/linkedin_accounts', supabaseUrl)
    url.searchParams.set('select', 'display_name,profile_url,archived_at')
    url.searchParams.set('member_id', 'eq.' + session.memberId)
    url.searchParams.set('order', 'display_name.asc')

    const response = await fetch(url, { headers: headers(session.accessToken) })
    if (!response.ok) throw new Error('Account lookup failed (' + response.status + ')')
    const accounts = await response.json()
    if (request !== accountsRequest) return

    const activeAccounts = accounts.filter((account) => account.archived_at === null)
    const items = activeAccounts.map((account) => {
      const item = document.createElement('li')
      item.textContent = account.display_name
      return item
    })

    if (items.length) {
      accountList.replaceChildren(...items)
    } else {
      accountMessage('No active LinkedIn accounts registered.')
    }

    const key = await getSelfProfileKey()
    if (request !== accountsRequest) return
    if (!key) {
      showImportStatus(successMessage || 'Open LinkedIn and try again.')
      return
    }

    const index = activeAccounts.findIndex((account) => profileKey(account.profile_url) === key)
    if (index >= 0) {
      const name = activeAccounts[index].display_name
      items[index].textContent = '✓ ' + name
      items[index].setAttribute('aria-label', name + ', active LinkedIn account')
      accountList.prepend(items[index])
      accountList.scrollTop = 0
      showImportStatus(successMessage)
      return
    }

    const archived = accounts.some((account) =>
      account.archived_at !== null && profileKey(account.profile_url) === key,
    )
    if (archived) {
      showImportStatus('This LinkedIn account is archived.')
    } else {
      addAccountButton.hidden = false
      showImportStatus(successMessage)
    }
  } catch (error) {
    if (request !== accountsRequest) return
    console.error('Could not load LinkedIn accounts:', error)
    accountMessage('Could not load LinkedIn accounts. Try reopening the popup.')
  }
}

function showSignedIn(session) {
  signInForm.reset()
  signInForm.hidden = true
  logoutButton.hidden = false
  authStatus.textContent = 'Signed in as ' + session.name + '.'
  void showAccounts(session)
}

function showSignedOut(message) {
  accountsRequest += 1
  accountList.replaceChildren()
  accountsSection.hidden = true
  addAccountButton.hidden = true
  showImportStatus('')
  signInForm.hidden = false
  logoutButton.hidden = true
  authStatus.textContent = message
}

signInForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (signInButton.disabled) return
  signInButton.disabled = true
  authStatus.textContent = 'Signing in…'

  try {
    const fields = new FormData(signInForm)
    const response = await fetch(new URL('/auth/v1/token?grant_type=password', supabaseUrl), {
      method: 'POST',
      headers: { apikey: publishableKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: String(fields.get('email') ?? '').trim(),
        password: String(fields.get('password') ?? ''),
      }),
    })
    const session = await response.json()
    if (!response.ok || !session.access_token || !session.user?.id) {
      authStatus.textContent = 'Sign-in failed. Check your workspace email and password.'
      return
    }

    const url = new URL('/rest/v1/team_members', supabaseUrl)
    url.searchParams.set('select', 'name,role')
    url.searchParams.set('id', 'eq.' + session.user.id)
    const membershipResponse = await fetch(url, { headers: headers(session.access_token) })
    if (!membershipResponse.ok) {
      authStatus.textContent = 'Could not verify your workspace membership. Try again.'
      return
    }

    const [membership] = await membershipResponse.json()
    if (membership?.role !== 'member') {
      signInForm.reset()
      authStatus.textContent = membership?.role === 'admin'
        ? 'Use the Team Workspace website for admin access.'
        : 'This login has no member access to the extension.'
      return
    }

    const workspaceSession = {
      accessToken: session.access_token,
      refreshToken: session.refresh_token,
      loginId: crypto.randomUUID(),
      memberId: session.user.id,
      name: membership.name,
      expiresAt: Date.now() + session.expires_in * 1000,
    }
    if (!isValidSession(workspaceSession) || !workspaceSession.refreshToken) {
      authStatus.textContent = 'Sign-in did not return a valid session. Try again.'
      return
    }

    await sessionRequest('SET_POPUP_SESSION', workspaceSession)
    showSignedIn(workspaceSession)
    void notifyLinkedInPanel()
  } catch (error) {
    console.error('Extension sign-in failed:', error)
    authStatus.textContent = 'Could not complete sign-in. Try again.'
  } finally {
    signInButton.disabled = false
  }
})

logoutButton.addEventListener('click', async () => {
  logoutButton.disabled = true
  try {
    await sessionRequest('CLEAR_POPUP_SESSION')
    showSignedOut('Logged out of the extension.')
    void notifyLinkedInPanel()
  } catch (error) {
    console.error('Extension logout failed:', error)
    authStatus.textContent = 'Could not log out. Try again.'
  } finally {
    logoutButton.disabled = false
  }
})

addAccountButton.addEventListener('click', async () => {
  if (addAccountButton.disabled) return
  const request = accountsRequest
  addAccountButton.disabled = true
  showImportStatus('Importing your LinkedIn profile…')

  try {
    const tab = await getActiveTab()
    await ensureLinkedInPanel(tab)
    if (request !== accountsRequest) return

    const result = await chrome.runtime.sendMessage({
      type: 'IMPORT_CURRENT_LINKEDIN_ACCOUNT',
      tabId: tab.id,
    })
    if (request !== accountsRequest) return
    if (!result?.ok) throw new Error(result?.error || 'Could not import the account.')

    const { session: workspaceSession } = await sessionRequest('GET_POPUP_SESSION')
    if (request !== accountsRequest) return
    if (isValidSession(workspaceSession)) {
      await showAccounts(workspaceSession, 'LinkedIn account added.')
    }
  } catch (error) {
    if (request === accountsRequest) showImportStatus(error.message || 'Could not import the account.')
  } finally {
    addAccountButton.disabled = false
  }
})

showPanelButton.addEventListener('click', async () => {
  try {
    const tab = await getActiveTab()
    if (!Number.isInteger(tab?.id) || !profileKey(tab.url)) {
      authStatus.textContent = 'Open a LinkedIn profile to show the panel.'
      return
    }
    await ensureLinkedInPanel(tab)
    await chrome.tabs.sendMessage(tab.id, { type: 'SHOW_LINKEDIN_PANEL' })
  } catch {
    authStatus.textContent = 'Refresh the LinkedIn profile and try again.'
  }
})

async function sessionRequest(type, session) {
  const result = await chrome.runtime.sendMessage({ type, session })
  if (!result || result.error) {
    throw new Error(result?.error ?? 'Could not check your extension session.')
  }
  return result
}

async function initializePopup() {
  signInButton.disabled = true
  try {
    const { session } = await sessionRequest('GET_POPUP_SESSION')
    if (isValidSession(session)) {
      showSignedIn(session)
    } else {
      showSignedOut('Sign in to Team Workspace.')
    }
  } catch {
    showSignedOut('Could not check your session. Try reopening the popup.')
  } finally {
    signInButton.disabled = false
  }
}

void initializePopup()
