import { t as uiText,useLocale as useUiLanguage } from './ui-preferences';
import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import type { DiagnosticSection, HostRegistration } from '../shared/api'
import { DiagnosticDivider } from './diagnostic-divider'
import { ResizableTable } from './column-widths'

function HostDetails({ host, visible }: { host: string; visible: boolean }) {
  useUiLanguage();
  const [details, setDetails] = useState<HostRegistration | null>()
  useEffect(() => {
    let active = true
    void window.workbench.hostRegistration(host).then(
      result => { if (active) setDetails(result) },
      () => { if (active) setDetails(null) },
    )
    return () => { active = false }
  }, [host])
  return <div className="trace-host-body" role="tabpanel" aria-label={uiText("主机 {0}",[host])} hidden={!visible}>
    <dl>
      <div className="trace-host-ip"><dt>{details ? uiText("IP 地址") : uiText("主机")}</dt><dd>{details?.address ?? host}</dd></div>
      {details?.fields.map(([label, value], index) => <div key={index}><dt>{uiText(label)}</dt><dd>{value}</dd></div>)}
    </dl>
    {!details && <p role="status" className="muted">{details === null ? uiText("无法解析此主机的地址。") : uiText("正在读取主机资料…")}</p>}
    {details?.notice && <p role="status" className="muted">{details.notice}</p>}
  </div>
}

function hopAddresses(ip?: string) {
  return ip && ip !== '*' ? ip.split(', ') : []
}

export function RouteTraceResults({ host, report, status, error }: {
  host?: string; report?: DiagnosticSection[]; status?: string; error?: string
}) {
  useUiLanguage();
  const [hosts, setHosts] = useState(() => host ? [host] : [])
  const [selected, setSelected] = useState(host)
  const [detailsHeight, setDetailsHeight] = useState(37)
  const show = (address: string) => {
    setHosts(previous => previous.includes(address) ? previous : [...previous, address])
    setSelected(address)
  }
  const close = (address: string, index: number) => {
    setHosts(previous => previous.filter(item => item !== address))
    if (selected === address) setSelected(hosts[index + 1] ?? hosts[index - 1])
  }
  return <div className="route-trace-results">
    <div className="trace-hop-list">
      {error ? <p className="diagnostic-message field-error" role="alert">{uiText(error)}</p> : status && <p className="diagnostic-message muted" role="status">{status}</p>}
      {report?.map(section => <div className="diagnostic-section trace-grid" key={uiText(section.title)}>
        {section.columns ? <ResizableTable columnKey="route-trace" className="trace-hop-table" label={uiText(section.title)} labels={section.columns} defaults={[40, 250, 60, 60]}>
          <tbody>{section.rows?.map(([hop, ip, timings, loss, location], index) => {
            const addresses = hopAddresses(ip)
            const samples = timings && timings.split(' ')
            return <tr key={index}><td>{hop}</td><td className="trace-hop-address">
              {addresses.length ? addresses.map(address => <button type="button" key={address} title={uiText("查看主机 {0}",[address])}
                onClick={() => show(address)}>{address}</button>) : '*'}
            </td><td className="trace-hop-number" title={samples ? samples.map(sample => sample + ' ms').join(' / ') : undefined}>
              {samples && samples.at(-1)}</td><td className="trace-hop-number">{loss}</td><td title={location}>{location || (addresses.length ? '—' : '')}</td></tr>
          })}</tbody>
        </ResizableTable> : <p className="diagnostic-message muted">{section.text}</p>}
      </div>)}
    </div>
    {hosts.length > 0 && <>
      <DiagnosticDivider direction="horizontal" label={uiText("调整主机详情高度")} value={detailsHeight} onChange={setDetailsHeight} />
      <div className="trace-host-details" style={{ flexBasis: `${detailsHeight}%` }}>
      <div className="process-detail-tabs" role="tablist" aria-label={uiText("主机详情")}>
        {hosts.map((address, index) => <div className="process-detail-tab" key={address}>
          <button type="button" role="tab" title={uiText("主机 {0}",[address])} aria-selected={selected === address} onClick={() => setSelected(address)}>{uiText("主机")}{address}</button>
          <button type="button" className="icon-button" title={uiText("关闭主机 {0} 的详情",[address])} onClick={() => close(address, index)}><X size={13} /></button>
        </div>)}
      </div>
      {hosts.map(address => <HostDetails key={address} host={address} visible={selected === address} />)}
      </div>
    </>}
  </div>
}
