import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './App.js'
import { ErrorBoundary } from './components/ErrorBoundary.js'
import './styles.css'
import { applyTheme, cachedTheme } from './theme.js'

applyTheme(cachedTheme())

const root = document.getElementById('root')
if (!root) throw new Error('root not found')

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
