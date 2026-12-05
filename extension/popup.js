const BASE = 'http://127.0.0.1:47821'

const statusEl = document.getElementById('status')
const dot = document.getElementById('dot')
const pageTitle = document.getElementById('page-title')
const pageUrl = document.getElementById('page-url')
const savePage = document.getElementById('save-page')
const saveSelection = document.getElementById('save-selection')
const recentList = document.getElementById('recent-list')
const refresh = document.getElementById('refresh')
const latest = document.getElementById('latest')
const latestTitle = document.getElementById('latest-title')
const latestTldr = document.getElementById('latest-tldr')
const latestLearnings = document.getElementById('latest-learnings')
const latestWorth = document.getElementById('latest-worth')
let recentItems = []

let tab = null
let selection = ''

function setStatus(text, state) {
  statusEl.textContent = text
  dot.className = state ? `dot ${state}` : 'dot'
}

function domain(url) {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

async function getSelection() {
  if (!tab?.id) return ''
  try {
    const result = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => window.getSelection()?.toString() ?? '',
    })
    return (result[0]?.result ?? '').trim()
  } catch {
    return ''
  }
}

async function getToken() {
  const { captureToken } = await chrome.storage.local.get('captureToken')
  return typeof captureToken === 'string' ? captureToken : ''
}

async function post(body) {
  const token = await getToken()
  const response = await fetch(`${BASE}/capture`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-capture-token': token },
    body: JSON.stringify(body),
  })
  const data = await response.json().catch(() => ({}))
  if (response.status === 401) {
    showTokenCard('访问 token 不对，请重新粘贴')
    throw new Error('token 不正确')
  }
  if (!response.ok) throw new Error(data.error || '存入失败')
}

function renderLatest(item) {
  if (!item) {
    latest.hidden = true
    return
  }
  latest.hidden = false
  latestTitle.textContent = item.title
  latestTldr.textContent = item.digest?.tldr || item.summary || '这条还没有生成导读。'
  latestWorth.textContent =
    item.digest?.worthReading === 'read_original'
      ? '建议读原文'
      : item.digest?.worthReading === 'summary_only'
        ? '摘要即可'
        : ''
  latestLearnings.innerHTML = (item.digest?.learnings ?? [])
    .map((entry) => `<li>${escapeHtml(entry)}</li>`)
    .join('')
}

const tokenCard = document.getElementById('token-card')
const tokenInput = document.getElementById('token-input')
const tokenSave = document.getElementById('token-save')

function showTokenCard(message) {
  tokenCard.hidden = false
  if (message) setStatus(message, 'off')
}

async function loadRecent() {
  try {
    const token = await getToken()
    const response = await fetch(`${BASE}/recent`, { headers: { 'x-capture-token': token } })
    if (response.status === 401) {
      showTokenCard('需要访问 token')
      recentList.innerHTML = '<div class="empty">填入 token 后可见</div>'
      renderLatest(null)
      return
    }
    const data = await response.json()
    recentItems = data.items ?? []
    if (recentItems.length === 0) {
      recentList.innerHTML = '<div class="empty">还没有内容</div>'
      renderLatest(null)
      return
    }
    recentList.innerHTML = recentItems
      .map(
        (item) =>
          `<button class="recent-item" data-id="${escapeHtml(item.id)}"><div class="recent-title">${escapeHtml(item.title)}</div>${item.summary ? `<div class="recent-summary">${escapeHtml(item.summary)}</div>` : ''}<div class="recent-meta">${escapeHtml(item.status)} · ${escapeHtml(domain(item.uri))}</div></button>`,
      )
      .join('')
    recentList.querySelectorAll('.recent-item').forEach((button) => {
      button.addEventListener('click', () => {
        const item = recentItems.find((entry) => entry.id === button.dataset.id)
        if (item) renderLatest(item)
      })
    })
    renderLatest(recentItems[0])
  } catch {
    recentList.innerHTML = '<div class="empty">读取失败</div>'
    renderLatest(null)
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

async function init() {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true })
  tab = active
  pageTitle.textContent = active?.title || '当前页面'
  pageUrl.textContent = active?.url ? domain(active.url) : ''
  selection = await getSelection()
  saveSelection.disabled = selection.length < 2

  try {
    const response = await fetch(`${BASE}/health`)
    if (!response.ok) throw new Error()
    setStatus('桌面应用已连接', 'on')
    await loadRecent()
  } catch {
    setStatus('桌面应用没有运行', 'off')
    savePage.disabled = true
    saveSelection.disabled = true
  }
}

savePage.addEventListener('click', async () => {
  if (!tab?.url || !/^https?:/i.test(tab.url)) {
    setStatus('这不是网页', 'off')
    return
  }
  savePage.disabled = true
  try {
    await post({ url: tab.url, title: tab.title || '' })
    setStatus('已存入收件箱', 'on')
    await loadRecent()
  } catch (error) {
    setStatus(error.message || '存入失败', 'off')
  } finally {
    savePage.disabled = false
  }
})

saveSelection.addEventListener('click', async () => {
  const text = selection || (await getSelection())
  if (text.length < 2) {
    setStatus('没有选中文字', 'off')
    return
  }
  saveSelection.disabled = true
  try {
    await post({ text, title: `${tab?.title ?? '网页'} · 选中文字` })
    setStatus('已存入选中文字', 'on')
    await loadRecent()
  } catch (error) {
    setStatus(error.message || '存入失败', 'off')
  } finally {
    saveSelection.disabled = false
  }
})

tokenSave.addEventListener('click', async () => {
  const token = tokenInput.value.trim()
  await chrome.storage.local.set({ captureToken: token })
  tokenCard.hidden = !token
  await loadRecent()
})

refresh.addEventListener('click', () => void loadRecent())

void (async () => {
  const { captureToken } = await chrome.storage.local.get('captureToken')
  tokenInput.value = captureToken ?? ''
  await init()
  if (!captureToken) showTokenCard('首次使用：从桌面应用设置页粘贴访问 token')
})()
