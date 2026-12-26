export interface ModelOption {
  value: string
  label: string
  group?: string
}

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/[\s._:/-]+/g, '')
}

export function filterModels(options: ModelOption[], query: string) {
  const words = query.trim().split(/\s+/).map(normalize).filter(Boolean)
  if (!words.length) return options
  const exact: ModelOption[] = []
  const matches: ModelOption[] = []
  const key = words.join('')
  for (const option of options) {
    if (option.value === '__custom__') continue
    const id = option.value.slice(option.value.indexOf(':') + 1)
    const fields = [option.value, option.label, option.group ?? ''].map(normalize)
    if (normalize(id) === key || fields[0] === key) exact.push(option)
    else if (words.every(word => fields.some(field => field.includes(word)))) matches.push(option)
  }
  return [...exact, ...matches]
}
