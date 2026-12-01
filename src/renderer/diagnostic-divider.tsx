import { t as uiText,useLocale as useUiLanguage } from './ui-preferences';
export function DiagnosticDivider({ direction, label, value, onChange }: {
  direction: 'horizontal' | 'vertical'; label: string; value: number; onChange(value: number): void
}) {
  useUiLanguage();
  const horizontal = direction === 'horizontal'
  const resize = (size: number) => onChange(Math.max(20, Math.min(65, Math.round(size))))
  return <div className={`process-divider process-divider-${direction}`} role="separator" tabIndex={0}
    aria-label={uiText(label)} aria-orientation={direction} aria-valuemin={20} aria-valuemax={65} aria-valuenow={value}
    onPointerDown={event => { if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId) }}
    onPointerMove={event => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
      const bounds = event.currentTarget.parentElement?.getBoundingClientRect()
      if (bounds) resize(horizontal ? (bounds.bottom - event.clientY) / bounds.height * 100 : (bounds.right - event.clientX) / bounds.width * 100)
    }}
    onKeyDown={event => {
      const grow = horizontal ? 'ArrowUp' : 'ArrowLeft'
      const shrink = horizontal ? 'ArrowDown' : 'ArrowRight'
      if (event.key !== grow && event.key !== shrink) return
      event.preventDefault()
      resize(value + (event.key === grow ? 3 : -3))
    }}><span /></div>
}
