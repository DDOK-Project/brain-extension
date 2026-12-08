(() => {
  const titleBar = document.querySelector('.workspace-window-title')
  if (!titleBar) return

  function moveThemeButton() {
    const themeButton = [...document.querySelectorAll('button')].find((button) => {
      const label = button.textContent.replace(/\s+/g, ' ').trim()
      return /(?:^|\s)(?:light|dark) mode$/i.test(label)
    })

    if (!themeButton) return false

    if (!titleBar.contains(themeButton)) {
      titleBar.append(themeButton)
    }

    return true
  }

  if (moveThemeButton()) return

  const observer = new MutationObserver(() => {
    if (moveThemeButton()) observer.disconnect()
  })

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  })
})()