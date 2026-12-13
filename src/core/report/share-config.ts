export interface QiniuConfig {
  accessKey: string
  secretKey: string
  bucket: string
  domain: string
  prefix: string
}

export function normalizeQiniu(raw: Partial<QiniuConfig>): QiniuConfig {
  return {
    accessKey: String(raw.accessKey ?? '').trim(),
    secretKey: String(raw.secretKey ?? '').trim(),
    bucket: String(raw.bucket ?? '').trim(),
    domain: String(raw.domain ?? '')
      .trim()
      .replace(/\/+$/, ''),
    prefix:
      String(raw.prefix ?? 'loci')
        .trim()
        .replace(/^\/+|\/+$/g, '')
        .replace(/[^a-zA-Z0-9/_-]/g, '') || 'loci',
  }
}

export function qiniuReady(cfg: QiniuConfig): boolean {
  return Boolean(cfg.accessKey && cfg.secretKey && cfg.bucket && cfg.domain)
}

export function publicBase(domain: string): string {
  return /^https?:\/\//i.test(domain)
    ? domain.replace(/\/+$/, '')
    : `https://${domain.replace(/\/+$/, '')}`
}

export function safeKey(prefix: string, key: string): string {
  return `${prefix}/${key}`.replace(/[^a-zA-Z0-9/._-]/g, '_')
}
