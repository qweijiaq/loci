export type ThemeMode = 'system' | 'dark' | 'light'

export function cachedTheme(): ThemeMode {
  try {
    const value = localStorage.getItem('kg.theme')
    if (value === 'dark' || value === 'light' || value === 'system') return value
  } catch {
    /* ignore */
  }
  return 'system'
}

export function resolveTheme(mode: ThemeMode): 'dark' | 'light' {
  if (mode === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return mode
}

export function applyTheme(mode: ThemeMode): void {
  const resolved = resolveTheme(mode)
  document.documentElement.dataset.theme = resolved
  document.documentElement.style.colorScheme = resolved
  try {
    localStorage.setItem('kg.theme', mode)
  } catch {
    /* ignore */
  }
}
