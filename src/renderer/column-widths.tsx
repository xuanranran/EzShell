import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'

const minimum = 40
const boundedWidth = (width: number) => Math.min(4000, Math.max(minimum, width))
const readWidths = (key: string, count: number): number[] | undefined => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem('column-widths:' + key) ?? 'null')
    if (Array.isArray(saved) && saved.length === count && saved.every(value => typeof value === 'number' && Number.isFinite(value) && value > 0)) return saved.map(boundedWidth)
  } catch { /* A missing or outdated preference uses the original layout. */ }
}

export function useColumnWidths(key: string, count: number) {
  const [widths, setWidths] = useState<number[] | undefined>(() => readWidths(key, count))
  const finish = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(() => {
    setWidths(readWidths(key, count))
    return () => finish.current?.()
  }, [key, count])
  useEffect(() => {
    const stop = () => finish.current?.()
    window.addEventListener('pagehide', stop); window.addEventListener('blur', stop)
    return () => { window.removeEventListener('pagehide', stop); window.removeEventListener('blur', stop) }
  }, [])
  const save = (next?: number[]) => {
    setWidths(next)
    try {
      if (next) localStorage.setItem('column-widths:' + key, JSON.stringify(next))
      else localStorage.removeItem('column-widths:' + key)
    } catch { /* Resizing still works when preferences cannot be written. */ }
  }
  const handle = (index: number, label: string) => <span className="column-resizer" role="separator" tabIndex={0}
    aria-label={`调整${label || '跳数'}列宽`} aria-orientation="vertical" aria-valuemin={minimum} aria-valuemax={4000} aria-valuenow={widths?.[index]}
    title="拖动调整列宽，双击恢复默认" onClick={event => event.stopPropagation()}
    onDoubleClick={event => { event.stopPropagation(); save() }}
    onPointerDown={event => {
      if (event.button !== 0) return
      event.preventDefault(); event.stopPropagation(); finish.current?.()
      const grip = event.currentTarget
      const row = grip.parentElement!.parentElement!
      const original = Array.from(row.children, cell => boundedWidth(cell.getBoundingClientRect().width))
      const start = event.clientX
      let next = original
      const previousCursor = document.body.style.cursor
      const previousSelection = document.body.style.userSelect
      document.body.style.cursor = 'col-resize'; document.body.style.userSelect = 'none'
      const move = (moveEvent: PointerEvent) => {
        next = original.map((width, column) => column === index ? Math.min(4000, Math.max(minimum, width + moveEvent.clientX - start)) : width)
        save(next)
      }
      const stop = () => {
        if (finish.current !== stop) return
        grip.removeEventListener('pointermove', move); grip.removeEventListener('lostpointercapture', stop)
        grip.removeEventListener('pointerup', stop); grip.removeEventListener('pointercancel', stop)
        document.body.style.cursor = previousCursor; document.body.style.userSelect = previousSelection
        finish.current = undefined
        save(next)
      }
      finish.current = stop
      grip.addEventListener('pointermove', move); grip.addEventListener('lostpointercapture', stop)
      grip.addEventListener('pointerup', stop); grip.addEventListener('pointercancel', stop)
      grip.setPointerCapture(event.pointerId)
    }} onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home'].includes(event.key)) return
      event.preventDefault(); event.stopPropagation()
      if (event.key === 'Home') { save(); return }
      const row = event.currentTarget.parentElement!.parentElement!
      const current = Array.from(row.children, cell => boundedWidth(cell.getBoundingClientRect().width))
      current[index] = Math.min(4000, Math.max(minimum, current[index] + (event.key === 'ArrowRight' ? 10 : -10)))
      save(current)
    }} />
  const total = widths?.reduce((sum, width) => sum + width, 0)
  return { widths, handle, tableStyle: total ? { width: total, minWidth: '100%' } : undefined,
    gridStyle: widths ? { '--file-columns': widths.map(width => `${width}px`).join(' '), '--file-width': `${total! + 39}px` } as CSSProperties : undefined }
}

export function ResizableTable({ columnKey, labels, headers = labels, defaults = [], sorts, titles, className = '', label, children }: {
  columnKey: string; labels: string[]; headers?: ReactNode[]; defaults?: (string | number | undefined)[]
  sorts?: ('ascending' | 'descending' | 'none')[]; titles?: (string | undefined)[]
  className?: string; label: string; children: ReactNode
}) {
  const columns = useColumnWidths(columnKey, labels.length)
  return <table className={`diagnostic-table resizable-table ${className}`} aria-label={label} style={columns.tableStyle}>
    <colgroup>{labels.map((_, index) => <col key={index} style={{ width: columns.widths?.[index] ?? defaults[index] }} />)}</colgroup>
    <thead><tr>{headers.map((header, index) => <th key={index} scope="col" aria-label={labels[index] || '跳数'}
      aria-sort={sorts?.[index]} title={titles?.[index]}>{header}{columns.handle(index, labels[index])}</th>)}</tr></thead>
    {children}
  </table>
}
