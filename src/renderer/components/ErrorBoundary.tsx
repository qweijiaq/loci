import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
}

/** 兜底：任何组件渲染抛错时显示可恢复的中文提示，而不是整页白屏。 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[Loci] render error', error, info.componentStack)
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children
    return (
      <div className="crash-screen">
        <div className="crash-card">
          <h1>页面出了点问题</h1>
          <p className="crash-message">{this.state.error.message || '未知错误'}</p>
          <p className="crash-hint">数据都还在本机。重新加载一般就能恢复。</p>
          <div className="crash-actions">
            <button className="btn btn-primary" onClick={() => window.location.reload()}>
              重新加载
            </button>
            <button className="btn btn-ghost" onClick={() => this.setState({ error: null })}>
              返回上一页
            </button>
          </div>
        </div>
      </div>
    )
  }
}
