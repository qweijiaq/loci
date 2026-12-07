import { useState } from 'react'

export function Onboarding({
  hasConnection,
  onDone,
  onOpenSettings,
}: {
  hasConnection: boolean
  onDone: () => void
  onOpenSettings: () => void
}) {
  const [step, setStep] = useState(0)

  function finish() {
    localStorage.setItem('kg.onboarded', '1')
    onDone()
  }

  return (
    <div
      className="onboarding-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="使用引导"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onDone?.()
      }}
      tabIndex={-1}
    >
      <div className="onboarding">
        <div className="onboarding-dots">
          {[0, 1].map((index) => (
            <span className={index === step ? 'on' : ''} key={index} />
          ))}
        </div>

        {step === 0 && (
          <>
            <div className="onboarding-kicker">每天 10 分钟的深读</div>
            <h2 className="onboarding-title">今天读什么，读完记住什么</h2>
            <p className="onboarding-copy">
              不用维护知识库。每天读一篇值得读的，读完带走三句话；有问题再深挖，
              周末看看这一周串起了什么。
            </p>
            <div className="onboarding-steps">
              <span>今天读什么</span>
              <span>读完带走</span>
              <span>这周串起来</span>
            </div>
            <button className="btn btn-primary onboarding-next" onClick={() => setStep(1)}>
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
                : '整理、翻译和问答需要模型。也可以先在设置里看看界面，之后再补 Key。'}
            </p>
            <div className="onboarding-actions">
              {!hasConnection && (
                <button
                  className="btn btn-small"
                  onClick={() => {
                    finish()
                    onOpenSettings()
                  }}
                >
                  去设置连接
                </button>
              )}
              <button className="btn btn-primary" onClick={finish}>
                进入今天
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
