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
let recentVersion = 0
let submission = 0
let connected = false
let sending = false

function updateActions() {
  const unavailable = !connected || sending || !tokenCard.hidden
  savePage.disabled = unavailable || !/^https?:/i.test(tab?.url || '')
  saveSelection.disabled = unavailable || selection.length < 2
}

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
    signal: AbortSignal.timeout(12000),
    headers: { 'content-type': 'application/json', 'x-capture-token': token },
    body: JSON.stringify(body),
  })
  const data = await response.json().catch(() => ({}))
  if (response.status === 401) {
    showTokenCard('访问口令不正确')
    throw new Error('访问口令不正确')
  }
  if (!response.ok || !data.ok) throw new Error(data.error || '提交失败')
  return data.jobId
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
  updateActions()
  if (message) setStatus(message, 'off')
}

async function loadRecent(candidate) {
  const version = ++recentVersion
  refresh.disabled = true
  refresh.textContent = '读取中…'
  try {
    const token = candidate ?? (await getToken())
    const response = await fetch(`${BASE}/recent`, {
      headers: { 'x-capture-token': token }, signal: AbortSignal.timeout(6000),
    })
    const data = await response.json()
    if (version !== recentVersion) return
    if (response.status === 401) {
      showTokenCard(token ? '口令不对，请从设置页重新复制' : '请粘贴桌面应用设置里的访问口令')
      recentList.innerHTML = '<div class="empty">验证口令后可见</div>'
      renderLatest(null)
      tokenInput.focus()
      tokenInput.select()
      return
    }
    if (!response.ok || !Array.isArray(data.items)) throw new Error()
    if (candidate) {
      try {
        await chrome.storage.local.set({ captureToken: candidate })
      } catch {
        showTokenCard('口令验证通过，但浏览器未保存，请重试')
        return
      }
      tokenInput.value = ''
      setStatus('已连接到桌面应用', 'on')
    }
    tokenCard.hidden = true
    connected = true
    recentItems = data.items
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
    if (version !== recentVersion) return
    recentList.innerHTML = '<div class="empty">暂时无法读取，请刷新</div>'
    renderLatest(null)
    if (candidate) showTokenCard('暂时无法验证，请确认桌面应用正在运行')
  } finally {
    if (version === recentVersion) {
      refresh.disabled = false
      refresh.textContent = '刷新'
      updateActions()
    }
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

async function connect() {
  refresh.disabled = true
  updateActions()
  try {
    const response = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(4500) })
    if (!response.ok || (await response.json()).name !== 'loci') throw new Error()
    connected = true
    setStatus('桌面应用已连接', 'on')
    await loadRecent()
  } catch {
    connected = false
    setStatus('未连接，请打开桌面应用后刷新', 'off')
    recentList.innerHTML = '<div class="empty">桌面应用未连接</div>'
    renderLatest(null)
    refresh.disabled = false
    updateActions()
  }
}

async function follow(jobId, version) {
  const labels = {
    queued: '已加入采集队列', running: '正在电脑上整理', paused: '采集队列已暂停',
    done: '已存入资料库', duplicate: '资料库中已有相同内容', failed: '采集失败，可在电脑的资料页重试',
  }
  for (let i = 0; i < 25 && version === submission; i++) {
    try {
      await new Promise(resolve => setTimeout(resolve, i < 4 ? 600 : 2000))
      if (version !== submission) return
      const response = await fetch(`${BASE}/capture-status/${encodeURIComponent(jobId)}`, {
        headers: { 'x-capture-token': await getToken() }, signal: AbortSignal.timeout(5000),
      })
      const data = await response.json()
      if (version !== submission) return
      if (!response.ok || !Object.hasOwn(labels, data.status)) break
      setStatus(labels[data.status], data.status === 'failed' ? 'off' : 'on')
      if (!['running', 'queued', 'paused'].includes(data.status)) {
        if (data.status !== 'failed') await loadRecent()
        return
      }
    } catch { break }
  }
  if (version === submission) setStatus('已接收，请在电脑上查看结果', 'on')
}

async function submit(body) {
  if (sending) return
  const version = ++submission
  sending = true
  updateActions()
  setStatus('正在提交…')
  try {
    const jobId = await post(body)
    setStatus('已加入采集队列', 'on')
    if (jobId) void follow(jobId, version)
  } catch (error) {
    if (error instanceof TypeError || error.name === 'TimeoutError') {
      connected = false
      setStatus('连接中断，请在电脑上确认是否收到', 'off')
    } else setStatus(error.message || '提交失败', 'off')
  } finally {
    sending = false
    updateActions()
  }
}

savePage.addEventListener('click', () => void submit({ url: tab.url, title: tab.title || '' }))
saveSelection.addEventListener('click', () => void submit({ text: selection, title: `${tab?.title ?? '网页'} · 选中文字` }))

tokenSave.addEventListener('click', async () => {
  const token = tokenInput.value.replace(/\s+/g, '')
  if (!token) {
    showTokenCard('请先粘贴访问口令')
    tokenInput.focus()
    return
  }
  tokenSave.disabled = true
  tokenInput.disabled = true
  tokenSave.textContent = '验证中…'
  try {
    await loadRecent(token)
  } finally {
    tokenSave.disabled = false
    tokenInput.disabled = false
    tokenSave.textContent = '连接'
    if (tokenCard.hidden) (savePage.disabled ? refresh : savePage).focus()
    else { tokenInput.focus(); tokenInput.select() }
  }
})
tokenInput.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing) tokenSave.click()
})
refresh.addEventListener('click', () => void (connected ? loadRecent() : connect()))

void (async () => {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true })
  tab = active
  pageTitle.textContent = active?.title || '当前页面'
  pageUrl.textContent = active?.url ? domain(active.url) : ''
  selection = await getSelection()
  if (!/^https?:/i.test(active?.url || '')) pageUrl.textContent = '仅支持存入 HTTP 或 HTTPS 网页'
  await connect()
})().catch(() => setStatus('读取当前页面失败，请重新打开扩展', 'off'))
