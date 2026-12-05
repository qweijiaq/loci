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
  const [tech, setTech] = useState(true)
  const [growth, setGrowth] = useState(true)
  const [health, setHealth] = useState(true)
  const [saving, setSaving] = useState(false)

  function finish() {
    localStorage.setItem('kg.onboarded', '1')
    onDone()
  }

  async function saveInterests() {
    setSaving(true)
    try {
      await window.kg.saveSettings({
        interestTech: tech,
        interestGrowth: growth,
        interestHealth: health,
        discoveryCategories: [
          ...(tech ? ['tech'] : []),
          ...(growth ? ['growth'] : []),
          ...(health ? ['health'] : []),
        ],
      })
    } catch {
      /* 设置失败也不挡住进入应用 */
    } finally {
      setSaving(false)
      setStep(2)
    }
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
          {[0, 1, 2].map((index) => (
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
            <div className="onboarding-kicker">阅读偏好</div>
            <h2 className="onboarding-title">你最近更想读什么？</h2>
            <p className="onboarding-copy">
              不是分类标签，只影响「推荐」和自动发现的方向。以后可以在设置里改。
            </p>
            <div className="onboarding-interests">
              {[
                ['技术深度', tech, setTech],
                ['个人成长', growth, setGrowth],
                ['健康', health, setHealth],
              ].map(([label, active, setter]) => (
                <button
                  key={label as string}
                  className={active ? 'onboarding-interest active' : 'onboarding-interest'}
                  onClick={() => (setter as (value: (current: boolean) => boolean) => void)((value) => !value)}
                >
                  {label as string}
                </button>
              ))}
            </div>
            <div className="onboarding-actions">
              <button className="btn btn-small btn-ghost" onClick={() => setStep(0)}>
                上一步
              </button>
              <button
                className="btn btn-primary"
                disabled={saving}
                onClick={() => void saveInterests()}
              >
                {saving ? '保存中…' : '就这些'}
              </button>
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <div className="onboarding-kicker">最后一步</div>
            <h2 className="onboarding-title">
              {hasConnection ? '先存一篇你一直没读完的' : '先连接一个模型'}
            </h2>
            <p className="onboarding-copy">
              {hasConnection
                ? '明天打开「今天」，它会先推荐值得读的；你存过的也不会丢。'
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
