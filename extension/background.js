const ENDPOINTS = [
  'http://127.0.0.1:47821/capture',
  'http://localhost:47821/capture',
]

function setBadge(text, color) {
  chrome.action.setBadgeBackgroundColor({ color })
  chrome.action.setBadgeText({ text })
  setTimeout(() => chrome.action.setBadgeText({ text: '' }), 1800)
}

async function getToken() {
  const { captureToken } = await chrome.storage.local.get('captureToken')
  return typeof captureToken === 'string' ? captureToken : ''
}

async function post(body) {
  const token = await getToken()
  for (const endpoint of ENDPOINTS) {
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-capture-token': token },
        body: JSON.stringify(body),
      })
      if (response.ok) {
        setBadge('✓', '#10b981')
        return
      }
      if (response.status === 401) {
        setBadge('key', '#f59e0b')
        return
      }
    } catch {
      /* 尝试下一个地址 */
    }
  }
  setBadge('×', '#ef4444')
}

function capturePage(tab) {
  const url = tab?.url ?? ''
  if (!/^https?:/i.test(url)) {
    setBadge('!', '#f59e0b')
    return
  }
  void post({ url, title: tab?.title ?? '' })
}

function captureSelection(text, tab) {
  const trimmed = (text ?? '').trim()
  if (trimmed.length < 2) {
    setBadge('!', '#f59e0b')
    return
  }
  void post({
    text: trimmed,
    title: `${tab?.title ?? '网页选中文字'} · 选中文字`,
  })
}

chrome.action.onClicked.addListener((tab) => {
  capturePage(tab)
})

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: 'capture-page',
    title: '存入 Second Brain',
    contexts: ['page'],
  })
  chrome.contextMenus.create({
    id: 'capture-selection',
    title: '存入选中文字',
    contexts: ['selection'],
  })
  chrome.contextMenus.create({
    id: 'capture-link',
    title: '存入这个链接',
    contexts: ['link'],
  })
})

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'capture-page') {
    capturePage(tab)
    return
  }
  if (info.menuItemId === 'capture-selection') {
    captureSelection(info.selectionText, tab)
    return
  }
  if (info.menuItemId === 'capture-link') {
    const url = info.linkUrl ?? ''
    if (!/^https?:/i.test(url)) {
      setBadge('!', '#f59e0b')
      return
    }
    void post({ url, title: info.selectionText || url })
  }
})

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'capture-page') return
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  if (tab) capturePage(tab)
})
