export function Landscape() {
  return (
    <div className="landscape" aria-hidden="true">
      <svg viewBox="0 0 720 200" preserveAspectRatio="xMaxYMid slice">
        <path fill="currentColor" opacity=".045" d="M240 200 440 0h120L360 200Z" />
        <path fill="currentColor" opacity=".09" d="M360 200 560 0h60L420 200Z" />
        <rect x="620" y="76" width="48" height="48" fill="var(--accent)" />
      </svg>
    </div>
  )
}
