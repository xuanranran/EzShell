import { useEffect, useState } from 'react'
import type { SessionConnection } from '../shared/api'

const endpoint = (host: string, port: number) => `${host.includes(':') ? `[${host}]` : host}:${port}`
const milliseconds = (value: number) => `${value < 1 ? '<1' : Math.round(value)} ms`

export function ConnectionStatus({ id, active, disconnected }: { id: string; active: boolean; disconnected?: boolean }) {
  const [state, setState] = useState<{ id: string; info?: SessionConnection; failed?: boolean }>()
  useEffect(() => {
    if (!active || disconnected) return
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async () => {
      try {
        const info = await window.workbench.sessionConnection(id)
        if (current) setState({ id, info })
      } catch {
        if (current) setState(previous => ({ ...(previous?.id === id ? previous : { id }), failed: true }))
      } finally {
        if (current) timer = setTimeout(refresh, 5000)
      }
    }
    void refresh()
    return () => { current = false; clearTimeout(timer) }
  }, [id, active, disconnected])
  const info = state?.id === id ? state.info : undefined
  const failed = state?.id === id && state.failed
  const proxy = info?.hops.find(hop => hop.kind === 'proxy')
  const jump = info?.hops.some(hop => hop.kind === 'jump')
  const stale = disconnected || failed
  const responseStale = stale || !info?.responseAt || Date.now() - info.responseAt > 15000
  const status = disconnected ? '会话已断开' : failed ? '连接信息暂不可用' :
    !info ? '正在读取连接路径…' : proxy ? '代理已生效' : jump ? '通过跳板连接' : '直接连接'

  return <section className="connection-status" aria-label="实际 SSH 连接">
    <div className="connection-status-heading"><span>实际 SSH 连接</span><strong className={info && !stale ? 'connection-ready' : 'muted'}>{status}</strong></div>
    {info && <>
      <ol className="connection-path" aria-label={stale ? '上次 SSH 连接路径' : '当前 SSH 连接路径'}>
        <li>本机</li>
        {info.hops.map((hop, index) => <li key={index} title={`${hop.name} · ${endpoint(hop.host, hop.port)}`}>
          <span className="connection-hop-kind">{hop.kind === 'proxy' ? hop.protocol : hop.kind === 'jump' ? '跳板' : 'SSH'}</span>
          <span className="connection-hop-name">{hop.name}</span><span className="mono connection-hop-address">{endpoint(hop.host, hop.port)}</span>
        </li>)}
      </ol>
      <div className="connection-timings">
        {proxy && <div title="本机到代理地址的 TCP 建连耗时（含域名解析），每 30 秒最多探测一次；不含代理到目标的耗时，也不代表代理认证状态。">
          <span>{stale ? '上次代理延迟' : '代理延迟'}</span>
          <strong className="mono">{info.proxyLatency?.status === 'ok' && info.proxyLatency.milliseconds !== undefined ? milliseconds(info.proxyLatency.milliseconds) : '暂不可测'}</strong>
          <small>本机 → 代理 · TCP 建连</small>
        </div>}
        <div title="当前 SSH 会话请求到首个响应的时间，包含代理或跳板链路及远端处理耗时。">
          <span>{responseStale && info.responseMs !== undefined ? '上次 SSH 响应' : 'SSH 响应'}</span>
          <strong className="mono">{info.responseMs === undefined ? stale ? '—' : '采集中…' : milliseconds(info.responseMs)}</strong>
          <small>{proxy || jump ? '经过当前代理 / 跳板链路' : '本机 → SSH 主机'}</small>
        </div>
      </div>
    </>}
    <p className="connection-explanation">{stale && info ? '以上保留上次连接信息。' : '按当前会话实际使用的端点显示。'}{proxy && '代理内部出口与分流由代理服务器决定。'}</p>
  </section>
}
