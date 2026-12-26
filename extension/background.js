const BASE = 'http://127.0.0.1:47821'
let lastRequest = 0
let clearTimer

function setBadge(text, color = '#62635f') {
  clearTimeout(clearTimer)
  chrome.action.setBadgeBackgroundColor({ color })
  chrome.action.setBadgeText({ text })
  clearTimer = setTimeout(() => chrome.action.setBadgeText({ text: '' }), 3000)
}

async function post(body) {
  const version = ++lastRequest
  const warning = '#ad412e'
  setBadge('…')
  let accepted = false
  try {
    const { captureToken } = await chrome.storage.local.get('captureToken')
    const headers = { 'content-type': 'application/json', 'x-capture-token': captureToken || '' }
    const response = await fetch(`${BASE}/capture`, {
      method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(9000),
    })
    const data = await response.json()
    if (version !== lastRequest) return
    if (!response.ok || !data.ok) {
      setBadge(response.status === 401 ? '口令' : '失败', warning)
      return
    }
    accepted = true
    setBadge('排队')
    if (!data.jobId) return
    for (let i = 0; i < 6; i++) {
      await new Promise(resolve => setTimeout(resolve, 1000))
      if (version !== lastRequest) return
      const progress = await fetch(`${BASE}/capture-status/${encodeURIComponent(data.jobId)}`, {
        headers, signal: AbortSignal.timeout(3000),
      })
      const result = await progress.json()
      if (version !== lastRequest || !progress.ok) return
      if (result.status === 'running') { setBadge('整理'); continue }
      if (result.status === 'queued') continue
      if (result.status === 'paused') setBadge('暂停')
      if (result.status === 'failed') setBadge('失败', warning)
      if (result.status === 'duplicate') setBadge('已有')
      if (result.status === 'done') setBadge('✓', '#47624b')
      return
    }
  } catch {
    if (version === lastRequest) setBadge(accepted ? '已收' : '?', accepted ? undefined : warning)
  }
}

function capturePage(tab) {
  const url = tab?.url ?? ''
  if (!/^https?:/i.test(url)) {
    setBadge('!', '#ad412e')
    return
  }
  void post({ url, title: tab?.title ?? '' })
}

function captureSelection(text, tab) {
  const trimmed = (text ?? '').trim()
  if (trimmed.length < 2) {
    setBadge('!', '#ad412e')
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
    title: '存入 Loci',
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
      setBadge('!', '#ad412e')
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
