import { t as uiText,useLocale as useUiLanguage } from './ui-preferences';
import { useState } from 'react'
import { X } from 'lucide-react'
import type { DiagnosticSection, NetworkEndpoint, NetworkPeer } from '../shared/api'
import { ResizableTable } from './column-widths'
import { DiagnosticDivider } from './diagnostic-divider'

const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare

function transferLabel(value: string) {
  if (value === '—') return value
  const bytes = Number(value)
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  const units = ['B', 'K', 'M', 'G', 'T', 'P']
  const index = Math.max(0, Math.min(units.length - 1, Math.floor(Math.log2(Math.max(1, bytes)) / 10)))
  return `${Number((bytes / 1024 ** index).toFixed(index ? 1 : 0))} ${units[index]}`
}

const addressLabel = (host: string, port: string) => `${host.includes(':') ? '[' + host + ']' : host}:${port}`
const endpointLabel = (endpoint: NetworkEndpoint) => endpoint.host && endpoint.port
  ? addressLabel(endpoint.host, endpoint.port) : `${endpoint.pid} · ${endpoint.name}`

export function NetworkTable({ section, disconnected, stale, onTrace, onProblem }: {
  section: DiagnosticSection; disconnected?: boolean; stale?: boolean; onTrace(host: string): void; onProblem(error: unknown): void
}) {
  useUiLanguage();
  const [sort, setSort] = useState({ column: 2, descending: false })
  const [selected, setSelected] = useState('')
  const [tabs, setTabs] = useState<NetworkEndpoint[]>([])
  const [active, setActive] = useState('')
  const [height, setHeight] = useState(34)
  const columns = section.columns ?? []
  const keyOf = (row: string[]) => JSON.stringify([row[0], row[2] === '—' ? null : row[2], row[3] === '—' ? null : row[3]])
  const endpoints = new Map(section.endpoints?.map(endpoint => [endpoint.key, endpoint]))
  const open = (row: string[]) => {
    const key = keyOf(row)
    const endpoint = endpoints.get(key) ?? { key, pid: row[0], name: row[1],
      host: row[2] === '—' ? undefined : row[2], port: row[3] === '—' ? undefined : row[3], connections: [] }
    setSelected(key); setActive(key)
    setTabs(previous => previous.some(item => item.key === key) ? previous : [...previous, endpoint])
  }
  const close = (key: string) => {
    const index = tabs.findIndex(tab => tab.key === key)
    const next = tabs[index + 1] ?? tabs[index - 1]
    setTabs(previous => previous.filter(tab => tab.key !== key))
    if (active === key) { setActive(next?.key ?? ''); setSelected(next?.key ?? '') }
  }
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

  return <section className="network-panel" aria-label={uiText("网络连接监控")}><div className="diagnostic-section endpoint-grid">
    <ResizableTable columnKey="network" label={uiText(section.title)} labels={columns}
      defaults={[15, 19, 16, 10, 9, 10, 10.5, 10.5].map(width => `${width}%`)}
      sorts={columns.map((_, column) => sort.column === column ? sort.descending ? 'descending' : 'ascending' : 'none')}
      titles={columns.map((_, column) => column === 4 ? '活动连接中的不同对端 IP 数' : column >= 6 ? '两次采样之间的 TCP 传输速度；首轮采样或系统未提供计数时显示 —' : undefined)}
      headers={columns.map((label, column) => <button key={uiText(label)} type="button" onClick={() => setSort({ column, descending: sort.column === column ? !sort.descending : false })}>
          {uiText(label)}{sort.column === column && <span aria-hidden="true">{sort.descending ? ' ↓' : ' ↑'}</span>}
        </button>)}>
      <tbody>{rows.map(row => {
        const key = keyOf(row)
        return <tr key={key} tabIndex={0} aria-selected={selected === key} onClick={() => open(row)} title={uiText("查看活动连接")}
          onContextMenu={event => { event.preventDefault(); void options(row) }} onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(row) }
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
    {tabs.length > 0 && <>
      <DiagnosticDivider direction="horizontal" label={uiText("调整网络连接详情高度")} value={height} onChange={setHeight} />
      <div className="network-details" style={{ flexBasis: `${height}%` }}>
        <div className="process-detail-tabs" role="tablist" aria-label={uiText("网络连接详情")}>
          {tabs.map(tab => <div className="process-detail-tab" key={tab.key}>
            <button type="button" role="tab" aria-selected={active === tab.key} aria-controls={'network-peer-' + encodeURIComponent(tab.key)}
              title={endpointLabel(endpoints.get(tab.key) ?? tab)} onClick={() => { setActive(tab.key); setSelected(tab.key) }}>
              {endpointLabel(endpoints.get(tab.key) ?? tab)}</button>
            <button className="icon-button" type="button" title={uiText("关闭 {0} 的连接详情",[endpointLabel(tab)])}
              aria-label={uiText("关闭 {0} 的连接详情",[endpointLabel(tab)])} onClick={() => close(tab.key)}><X size={13} /></button>
          </div>)}
        </div>
        {tabs.map(tab => <NetworkConnections key={tab.key} endpoint={endpoints.get(tab.key)} label={endpointLabel(tab)} panelKey={tab.key}
          active={active === tab.key} onTrace={onTrace} onProblem={onProblem}
          unavailable={disconnected ? uiText("此 SSH 会话已断开，连接详情已暂停。") : stale ? uiText("本次读取失败，等待下次刷新。") : !section.endpoints ? uiText("暂时无法读取连接详情。") : !endpoints.has(tab.key) ? uiText("此端口或进程已不在当前采样中，暂无活动连接。") : undefined} />)}
      </div>
    </>}
  </section>
}

const peerColumns = ['位置', 'IP', '端口', '上传', '下载']
function NetworkConnections({ endpoint, label, panelKey, active, unavailable, onTrace, onProblem }: {
  endpoint?: NetworkEndpoint; label: string; panelKey: string; active: boolean; unavailable?: string;
  onTrace(host: string): void; onProblem(error: unknown): void
}) {
  useUiLanguage();
  const [sort, setSort] = useState({ column: 3, descending: true })
  const [selected, setSelected] = useState('')
  const value = (peer: NetworkPeer, column: number) => [peer.location ?? '', peer.host, Number(peer.port), peer.upload, peer.download][column]
  const rows = active && !unavailable ? [...endpoint?.connections ?? []].sort((a, b) => {
    const left = value(a, sort.column), right = value(b, sort.column)
    if (left === undefined || right === undefined) return left === right ? compare(a.key, b.key) : left === undefined ? 1 : -1
    const order = typeof left === 'number' && typeof right === 'number' ? left - right : compare(String(left), String(right))
    return (sort.descending ? -order : order) || compare(a.key, b.key)
  }) : []
  async function options(peer: NetworkPeer) {
    setSelected(peer.key)
    try {
      const action = await window.workbench.networkMenu(true, Number(peer.port) > 0)
      if (action === 'ip') await window.workbench.copyProcessText(peer.host)
      if (action === 'port') await window.workbench.copyProcessText(peer.port)
      if (action === 'trace') onTrace(peer.host.split('%')[0])
    } catch (error) { onProblem(error) }
  }
  return <div className="diagnostic-section network-peer-list" role="tabpanel" aria-label={uiText("{0}的活动连接",[label])} hidden={!active}
    id={'network-peer-' + encodeURIComponent(panelKey)}>
    <ResizableTable columnKey="network-peers" label={uiText("{0}的连接列表",[label])} labels={peerColumns} defaults={['34%', '26%', '12%', '14%', '14%']}
      sorts={peerColumns.map((_, column) => column === sort.column ? sort.descending ? 'descending' : 'ascending' : 'none')}
      headers={peerColumns.map((label, column) => <button type="button" key={uiText(label)} onClick={() => setSort({ column,
        descending: sort.column === column ? !sort.descending : column >= 3 })}>
        {uiText(label)}{sort.column === column && <span aria-hidden="true">{sort.descending ? ' ↓' : ' ↑'}</span>}</button>)}>
      <tbody>{rows.map(peer => <tr key={peer.key} tabIndex={0} aria-selected={selected === peer.key} onClick={() => setSelected(peer.key)}
        title={uiText("本地 {0}",[addressLabel(peer.localHost, peer.localPort)])} onContextMenu={event => { event.preventDefault(); void options(peer) }}
        onKeyDown={event => { if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) { event.preventDefault(); void options(peer) } }}>
        <td title={peer.location}>{peer.location || '—'}</td><td>{peer.host}</td><td>{peer.port}</td>
        <td>{transferLabel(String(peer.upload ?? '—'))}</td><td>{transferLabel(String(peer.download ?? '—'))}</td>
      </tr>)}</tbody>
    </ResizableTable>
    {!rows.length && <p className="diagnostic-message muted" role="status">{unavailable ?? '暂无活动连接。'}</p>}
  </div>
}
