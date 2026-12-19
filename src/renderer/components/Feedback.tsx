import type { ReactNode } from 'react'

/** Keep status text and its follow-up action in normal flow, including when a path wraps. */
export function Feedback({ message, children }: { message: string; children?: ReactNode }) {
  if (!message) return null
  return (
    <div className="view-feedback" role="status" aria-atomic="true">
      <span>{message}</span>
      {children}
    </div>
  )
}
