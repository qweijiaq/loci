import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { watchActivity } from './activity.js'
import { App } from './App.js'
import { ErrorBoundary } from './components/ErrorBoundary.js'
import './styles.css'
import { applyTheme, cachedTheme } from './theme.js'

applyTheme(cachedTheme())
const unsubscribe = watchActivity()
window.addEventListener('pagehide', unsubscribe, { once: true })

const root = document.getElementById('root')
if (!root) throw new Error('root not found')

const renderer = createRoot(root)
const progress = setTimeout(() => {
  renderer.render(
    <main className="library-opening" role="status">
      <strong>正在检查资料库</strong>
      <span>如需修复，会先备份数据库和原文。请稍候。</span>
    </main>,
  )
}, 150)
void window.kg
  .work('repairStatus', null)
  .then((report) => {
    clearTimeout(progress)
    renderer.render(
      <StrictMode>
        <ErrorBoundary>
          <App initialRepair={report} />
        </ErrorBoundary>
      </StrictMode>,
    )
  })
  .catch(() => {
    clearTimeout(progress)
    renderer.render(
      <main className="library-opening" role="alert">
        无法读取资料库状态，请重新启动忆所。
      </main>,
    )
  })
