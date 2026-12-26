import { useStarterPack } from './useStarterPack.js'
import { useModalFocus } from './useModalFocus.js'
import { Landscape } from './Landscape.js'
import { useEffect, useState } from 'react'

export function Onboarding({
  hasConnection,
  onCapture, onDone,
  onOpenSettings,
  onLoadStarterPack,
}: {
  hasConnection: boolean
  onCapture: () => void
  onDone: () => void
  onOpenSettings: () => void
  onLoadStarterPack?: () => Promise<void>
}) {
  const dialog = useModalFocus(true, '.btn-primary')
  const [step, setStep] = useState(0)
  const starter = useStarterPack(onLoadStarterPack, finish)

  function finish() {
    localStorage.setItem('kg.onboarded', '1')
    onDone()
  }

  // 导入事务结束前保持引导可见，失败后可重试。
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.isComposing || starter.busy) return
      if (event.key === 'Escape') {
        event.preventDefault()
        finish()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [starter.busy])

  return (
    <div
      ref={dialog}
      tabIndex={-1}
      className="onboarding-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="使用引导"
    >
      <div className="onboarding">
        <div className="onboarding-art"><Landscape /></div>
        <div className="onboarding-dots">
          {[0, 1].map((index) => (
            <span className={index === step ? 'on' : ''} key={index} />
          ))}
        </div>

        {step === 0 && (
          <>
            <div className="onboarding-kicker">Loci · 忆所</div>
            <h2 className="onboarding-title">欢迎来到忆所</h2>
            <p className="onboarding-copy">
              在这里收藏文章，记下想法。每天挑一篇细读，周末回顾这一周的阅读与发现。
            </p>
            <button autoFocus className="btn btn-primary onboarding-next" onClick={() => setStep(1)}>
              开始
            </button>
          </>
        )}

        {step === 1 && (
          <>
            <div className="onboarding-kicker">最后一步</div>
            <h2 className="onboarding-title">
              {hasConnection ? '先存一篇你一直没读完的' : '先连接一个模型'}
            </h2>
            <p className="onboarding-copy">
              {hasConnection
                ? '存进来的内容会自动整理成中文导读和精读报告；你存过的也不会丢。'
                : '整理、翻译和问答需要模型。也可以先逛逛界面，之后在设置里补上 Key。'}
            </p>
            <p className="hint">添加链接或文件后，打开资料，选择「原文」开始阅读。选中一句话就能记笔记。</p>
            {starter.error && <p className="error" role="alert">{starter.error}</p>}
            <div className="onboarding-actions">
              <button disabled={starter.busy} className="btn" onClick={() => { finish(); onCapture() }}>添加第一篇</button>
              {onLoadStarterPack && (
                <button
                  className="btn"
                  ref={starter.button}
                  disabled={starter.busy}
                  aria-busy={starter.busy}
                  onClick={starter.start}
                >
                  {starter.busy ? '加载中…' : starter.error ? '重新加载示例' : '体验内置示例（3 篇）'}
                </button>
              )}
              {!hasConnection ? (
                <>
                  <button
                    disabled={starter.busy} className="btn btn-ghost"
                    onClick={() => {
                      finish()
                    }}
                  >
                    稍后再说
                  </button>
                  <button
                    autoFocus disabled={starter.busy} className="btn btn-primary"
                    onClick={() => {
                      finish()
                      onOpenSettings()
                    }}
                  >
                    去设置连接
                  </button>
                </>
              ) : (
                <button autoFocus disabled={starter.busy} className="btn btn-primary" onClick={finish}>
                  进入今天
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
