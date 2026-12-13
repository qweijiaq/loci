import type { DigestItem, ReportDoc, SourceDigest } from '../../shared/models.js'
import { TextArea, TextField } from './controls.js'

function splitParagraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean)
}

function splitLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

function ItemListEditor({
  items,
  onChange,
  placeholder,
}: {
  items: DigestItem[]
  onChange: (items: DigestItem[]) => void
  placeholder: string
}) {
  return (
    <div className="form-items">
      {items.map((item, index) => (
        <div className="form-item-row" key={index}>
          <TextField
            value={item.text}
            onChange={(text) =>
              onChange(items.map((entry, i) => (i === index ? { ...entry, text } : entry)))
            }
            placeholder={placeholder}
          />
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => onChange(items.filter((_, i) => i !== index))}
          >
            删除
          </button>
        </div>
      ))}
      <button
        type="button"
        className="btn btn-small"
        onClick={() => onChange([...items, { text: '', claimIds: [] }])}
      >
        + 添加一条
      </button>
    </div>
  )
}

function LineListEditor({
  lines,
  onChange,
  placeholder,
}: {
  lines: string[]
  onChange: (lines: string[]) => void
  placeholder: string
}) {
  return (
    <div className="form-items">
      {lines.map((line, index) => (
        <div className="form-item-row" key={index}>
          <TextField
            value={line}
            onChange={(value) =>
              onChange(lines.map((entry, i) => (i === index ? value : entry)))
            }
            placeholder={placeholder}
          />
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => onChange(lines.filter((_, i) => i !== index))}
          >
            删除
          </button>
        </div>
      ))}
      <button
        type="button"
        className="btn btn-small"
        onClick={() => onChange([...lines, ''])}
      >
        + 添加一条
      </button>
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="form-field">
      <span className="form-label">{label}</span>
      {children}
    </label>
  )
}

export function DigestForm({
  value,
  onChange,
}: {
  value: SourceDigest
  onChange: (value: SourceDigest) => void
}) {
  return (
    <div className="digest-form">
      <Field label="一句话导读">
        <TextArea
          value={value.tldr}
          onChange={(tldr) => onChange({ ...value, tldr })}
          minHeight={80}
        />
      </Field>

      <Field label="值得学习">
        <ItemListEditor
          items={value.learnings}
          onChange={(learnings) => onChange({ ...value, learnings })}
          placeholder="一条学到的要点"
        />
      </Field>

      <Field label="事实 / 数据">
        <ItemListEditor
          items={value.facts}
          onChange={(facts) => onChange({ ...value, facts })}
          placeholder="一个事实或数字"
        />
      </Field>

      <Field label="作者观点">
        <ItemListEditor
          items={value.opinions}
          onChange={(opinions) => onChange({ ...value, opinions })}
          placeholder="作者的主张"
        />
      </Field>

      <Field label="局限">
        <LineListEditor
          lines={value.limitations}
          onChange={(limitations) => onChange({ ...value, limitations })}
          placeholder="这篇的局限或前提"
        />
      </Field>

      <Field label="可以继续追问">
        <LineListEditor
          lines={value.suggestedQuestions}
          onChange={(suggestedQuestions) => onChange({ ...value, suggestedQuestions })}
          placeholder="一个值得追问的问题"
        />
      </Field>
    </div>
  )
}

export function ReportForm({
  value,
  onChange,
}: {
  value: ReportDoc
  onChange: (value: ReportDoc) => void
}) {
  function updateSection(index: number, patch: Partial<ReportDoc['sections'][number]>) {
    onChange({
      ...value,
      sections: value.sections.map((section, i) =>
        i === index ? { ...section, ...patch } : section,
      ),
    })
  }

  return (
    <div className="report-form">
      <Field label="标题">
        <TextField value={value.title} onChange={(title) => onChange({ ...value, title })} />
      </Field>
      <Field label="导语（读完这段就知道全文在讲什么）">
        <TextArea
          value={value.dek}
          onChange={(dek) => onChange({ ...value, dek })}
          minHeight={90}
        />
      </Field>

      <div className="form-section-head">
        <span className="form-label">正文小节</span>
      </div>
      {value.sections.map((section, index) => (
        <div className="form-section" key={index}>
          <div className="form-item-row">
            <TextField
              value={section.title}
              onChange={(title) => updateSection(index, { title })}
              placeholder="小节标题"
            />
            <button
              type="button"
              className="btn btn-small btn-ghost"
              onClick={() =>
                onChange({ ...value, sections: value.sections.filter((_, i) => i !== index) })
              }
            >
              删除小节
            </button>
          </div>
          <TextArea
            value={section.paragraphs.join('\n\n')}
            onChange={(text) => updateSection(index, { paragraphs: splitParagraphs(text) })}
            minHeight={140}
            placeholder="段落之间空一行分段"
          />
        </div>
      ))}
      <button
        type="button"
        className="btn btn-small"
        onClick={() =>
          onChange({ ...value, sections: [...value.sections, { title: '新小节', paragraphs: [] }] })
        }
      >
        + 添加小节
      </button>

      <Field label="收束（每段空一行）">
        <TextArea
          value={value.closing.join('\n\n')}
          onChange={(text) => onChange({ ...value, closing: splitParagraphs(text) })}
          minHeight={100}
        />
      </Field>

      <Field label="待核实（每行一条）">
        <TextArea
          value={value.uncertain.join('\n')}
          onChange={(text) => onChange({ ...value, uncertain: splitLines(text) })}
          minHeight={70}
        />
      </Field>
    </div>
  )
}
