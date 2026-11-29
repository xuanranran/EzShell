import { useState } from 'react'
import type { DiagnosticSection } from '../shared/api'
import { ResizableTable } from './column-widths'

const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare

function transferLabel(value: string) {
  if (value === '—') return value
  const bytes = Number(value)
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  const units = ['B', 'K', 'M', 'G', 'T', 'P']
  const index = Math.max(0, Math.min(units.length - 1, Math.floor(Math.log2(Math.max(1, bytes)) / 10)))
  return `${Number((bytes / 1024 ** index).toFixed(index ? 1 : 0))} ${units[index]}`
}

export function NetworkTable({ section, onTrace, onProblem }: {
  section: DiagnosticSection; onTrace(host: string): void; onProblem(error: unknown): void
}) {
  const [sort, setSort] = useState({ column: 2, descending: false })
  const [selected, setSelected] = useState('')
  const columns = section.columns ?? []
  const keyOf = (row: string[]) => JSON.stringify([row[0], row[2], row[3]])
  const rows = [...section.rows ?? []].sort((a, b) => {
    const left = a[sort.column]
    const right = b[sort.column]
    if (left === '—' || right === '—') return left === right ? 0 : left === '—' ? 1 : -1
    const order = sort.column < 1 || sort.column > 2 ? Number(left) - Number(right) : compare(left, right)
    return sort.descending ? -order : order
  })

  async function options(row: string[]) {
    setSelected(keyOf(row))
    const [, , host, port] = row
    const address = host.split('%')[0]
    const hasIp = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(address) || (address.includes(':') && /^[\da-f:.]+$/i.test(address))
    const hasPort = /^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) <= 65535
    try {
      const action = await window.workbench.networkMenu(hasIp, hasPort)
      if (action === 'ip') await window.workbench.copyProcessText(host)
      if (action === 'port') await window.workbench.copyProcessText(port)
      if (action === 'trace') onTrace(address)
    } catch (error) { onProblem(error) }
  }

  return <div className="diagnostic-section endpoint-grid">
    {!!rows.length && section.text && <p className="diagnostic-message muted" role="status">{section.text}</p>}
    <ResizableTable columnKey="network" label={section.title} labels={columns}
      defaults={[15, 19, 16, 10, 9, 10, 10.5, 10.5].map(width => `${width}%`)}
      sorts={columns.map((_, column) => sort.column === column ? sort.descending ? 'descending' : 'ascending' : 'none')}
      titles={columns.map((_, column) => column === 4 ? '活动连接中的不同对端 IP 数' : column >= 6 ? '两次采样之间的 TCP 传输速度；首轮采样或系统未提供计数时显示 —' : undefined)}
      headers={columns.map((label, column) => <button key={label} type="button" onClick={() => setSort({ column, descending: sort.column === column ? !sort.descending : false })}>
          {label}{sort.column === column && <span aria-hidden="true">{sort.descending ? ' ↓' : ' ↑'}</span>}
        </button>)}>
      <tbody>{rows.map(row => {
        const key = keyOf(row)
        return <tr key={key} tabIndex={0} aria-selected={selected === key} onClick={() => setSelected(key)}
          onContextMenu={event => { event.preventDefault(); void options(row) }} onKeyDown={event => {
            if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
              event.preventDefault()
              void options(row)
            }
          }}>{row.map((cell, column) => <td key={column} title={column === 1 || column === 2 ? cell : undefined}>
            {column >= 6 ? transferLabel(cell) : cell}
          </td>)}</tr>
      })}{!rows.length && <tr><td colSpan={columns.length}>{section.text ?? '暂无监听端口或活动连接。'}</td></tr>}</tbody>
    </ResizableTable>
  </div>
}
