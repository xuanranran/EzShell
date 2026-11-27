import { useEffect, useState } from 'react'
import { ArrowDownToLine, CloudUpload, LogOut, Plus, RefreshCw, Trash2 } from 'lucide-react'
import type { Host, Resources, TermiusHostInput, TermiusItemKind, TermiusView } from '../shared/api'
import { Modal } from './app'
import { cleanError } from './terminal'

const api = () => window.workbench
const none: TermiusView = { hosts: [], keys: [], fingerprints: [] }
const labels: Record<TermiusItemKind, string> = { host: '连接', key: 'SSH 密钥', fingerprint: '主机指纹' }
const initialHost: TermiusHostInput = { name: '', host: '', port: 22, username: '', group: '' }
type Selection = { kind: TermiusItemKind; id: string; label: string; revision?: string }

export function TermiusDialog({ hosts, resources, onClose, onCopied, onConnect }: {
  hosts: Host[]; resources: Resources; onClose(): void; onCopied(): Promise<unknown>;
  onConnect?(host: TermiusView['hosts'][number]): void
}) {
  const [view, setView] = useState(none)
  const [loaded, setLoaded] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [otp, setOtp] = useState('')
  const [message, setMessage] = useState('')
  const needsVault = message.includes('Termius 个人 Vault 缺少加密密钥')
  const [busy, setBusy] = useState(false)
  const [kind, setKind] = useState<TermiusItemKind>('host')
  const [draft, setDraft] = useState<TermiusHostInput>()
  const [copyIn, setCopyIn] = useState(false)
  const [source, setSource] = useState('')
  const [keyPassphrase, setKeyPassphrase] = useState('')
  const [localFingerprints, setLocalFingerprints] = useState<{ id: string; label: string }[]>([])
  const [confirm, setConfirm] = useState<Selection>()
  useEffect(() => {
    let active = true
    const unlisten = api().onTermius(setView)
    void api().termiusView().then(value => { if (active) setView(value) })
      .catch(error => { if (active) setMessage(cleanError(error)) }).finally(() => { if (active) setLoaded(true) })
    return () => { active = false; unlisten() }
  }, [])

  async function execute(task: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setMessage('')
    try { await task() }
    catch (error) { setMessage(cleanError(error)) }
    finally { setBusy(false) }
  }

  const local = kind === 'host' ? hosts.map(host => ({ id: host.id, label: host.name }))
    : kind === 'key' ? resources.keys.map(key => ({ id: key.id, label: key.name })) : localFingerprints
  const selectionActions = (selection: Selection) => <span className="termius-row-actions">
    <button className="icon-button" title="复制到本地工作区" aria-label={'复制到本地 ' + selection.label} disabled={busy}
      onClick={() => void execute(async () => {
        await api().termiusCopyOut(selection.kind, selection.id); await onCopied(); setMessage('已复制到本地工作区。')
      })}><ArrowDownToLine size={15} /></button>
    <button className="icon-button" title="从 Termius 云端删除" aria-label={'删除云端条目 ' + selection.label} disabled={busy}
      onClick={() => setConfirm(selection)}><Trash2 size={15} /></button>
  </span>

  return <Modal title={view.email ? 'Termius · 个人 Vault' : '登录 Termius'} onClose={onClose} wide={!!view.email}>
    {!loaded ? <p className="muted">正在读取 Termius 状态…</p> : !view.email ?
      <form onSubmit={event => {
        event.preventDefault()
        const initialize = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('data-vault-action') === 'initialize'
        void execute(async () => {
          const result = await api().termiusLogin({ email: email.trim(), password, otp: otp.trim() || undefined, initialize })
          setView(result); setPassword(''); setOtp('')
        })
      }}>
        <p className="muted">使用 Termius 账号打开独立的个人 Vault。</p>
        <label>Termius 邮箱<input autoFocus autoComplete="username" required type="email" value={email} onChange={event => setEmail(event.target.value)} /></label>
        <label>Termius 密码<input required autoComplete="current-password" type="password" value={password} onChange={event => setPassword(event.target.value)} /></label>
        <label>验证码（账号启用双重验证时）<input autoComplete="one-time-code" value={otp} onChange={event => setOtp(event.target.value)} /></label>
        <div className="dialog-actions"><button disabled={busy} className="accent-button" data-vault-action={needsVault ? 'initialize' : 'login'}>
          {busy ? '正在连接…' : needsVault ? '初始化个人 Vault' : '登录并读取 Vault'}
        </button></div>
      </form> : <>
      <div className="termius-toolbar">
        <div><strong>{view.email}</strong><span className="muted">{view.refreshed ? '上次同步 ' + new Date(view.refreshed).toLocaleTimeString('zh-CN') : '等待同步'}</span></div>
        <button className="icon-button" title="立即同步" disabled={busy} onClick={() => void execute(async () => { setView(await api().termiusRefresh()) })}><RefreshCw size={16} /></button>
        <button className="icon-button" title="退出 Termius" disabled={busy} onClick={() => void execute(async () => { await api().termiusLogout(); setView(none); setDraft(undefined); setCopyIn(false); setConfirm(undefined) })}><LogOut size={16} /></button>
      </div>
      <div className="termius-switch" aria-label="Termius Vault 项目">
        {(Object.keys(labels) as TermiusItemKind[]).map(item => <button key={item} aria-pressed={kind === item} className="muted-button" onClick={() => {
          setKind(item); setDraft(undefined); setCopyIn(false); setConfirm(undefined)
        }}>{labels[item]}</button>)}
        <span />
        {kind === 'host' && <button className="muted-button" disabled={busy} onClick={() => { setDraft(initialHost); setCopyIn(false); setConfirm(undefined) }}><Plus size={15} /> 新建连接</button>}
        <button className="muted-button" disabled={busy} onClick={() => {
          setDraft(undefined); setConfirm(undefined); setSource(''); setKeyPassphrase(''); setCopyIn(true)
          if (kind === 'fingerprint') void execute(async () => { setLocalFingerprints(await api().termiusLocalFingerprints()) })
        }}><CloudUpload size={15} /> 从本地复制</button>
      </div>
      {view.error && <p className="field-error" role="status">{view.error}</p>}
      {confirm && <div className="termius-action">
        <p>从 <strong>Termius 云端</strong> 删除「{confirm.label}」？该删除会同步到其他 Termius 设备。</p>
        <div className="dialog-actions"><button className="muted-button" disabled={busy} onClick={() => setConfirm(undefined)}>取消</button>
          <button className="danger-button" disabled={busy} onClick={() => void execute(async () => {
            setView(await api().termiusRemove(confirm.kind, confirm.id, confirm.revision)); setConfirm(undefined)
          })}>确认云端删除</button></div>
      </div>}
      {copyIn && <form className="termius-action" onSubmit={event => {
        event.preventDefault()
        if (!source) return
        void execute(async () => {
          setView(await api().termiusCopyIn(kind, source, kind === 'key' ? keyPassphrase || undefined : undefined)); setKeyPassphrase(''); setCopyIn(false)
        })
      }}>
        <label>选择本地{labels[kind]}<select required value={source} onChange={event => setSource(event.target.value)}>
          <option value="">{local.length ? '请选择' : '没有可复制的条目'}</option>
          {local.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
        </select></label>
        {kind === 'key' && <label>私钥口令（已加密的私钥）<input type="password" autoComplete="off" value={keyPassphrase}
          onChange={event => setKeyPassphrase(event.target.value)} /></label>}
        {kind !== 'fingerprint' && <small className="muted">关联的密码和软件私钥会随所选条目进入当前 Termius 个人 Vault。</small>}
        <div className="dialog-actions"><button type="button" className="muted-button" onClick={() => setCopyIn(false)}>取消</button>
          <button disabled={busy || !source} className="accent-button">复制到 Termius</button></div>
      </form>}
      {draft && <form className="termius-action" onSubmit={event => {
        event.preventDefault()
        void execute(async () => { setView(await api().termiusSave(draft)); setDraft(undefined) })
      }}>
        <div className="termius-fields">
          <label>名称<input required autoFocus value={draft.name} maxLength={160} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
          <label>地址<input required value={draft.host} maxLength={253} onChange={event => setDraft({ ...draft, host: event.target.value })} /></label>
          <label>用户名<input required value={draft.username} maxLength={160} onChange={event => setDraft({ ...draft, username: event.target.value })} /></label>
          <label>端口<input required type="number" min={1} max={65535} value={draft.port} onChange={event => setDraft({ ...draft, port: Number(event.target.value) })} /></label>
          <label>分组<input value={draft.group} maxLength={160} onChange={event => setDraft({ ...draft, group: event.target.value })} /></label>
          <label>SSH 密钥<select value={draft.key ?? ''} onChange={event => setDraft({ ...draft, key: event.target.value || undefined, password: undefined })}>
            <option value="">不选择</option>{view.keys.map(key => <option key={key.id} value={key.id}>{key.name}</option>)}
          </select></label>
          {!draft.key && <label>SSH 密码（可选）<input type="password" autoComplete="new-password" value={draft.password ?? ''}
            onChange={event => setDraft({ ...draft, password: event.target.value || undefined })} /></label>}
        </div>
        <div className="dialog-actions"><button type="button" className="muted-button" onClick={() => setDraft(undefined)}>取消</button>
          <button className="accent-button" disabled={busy}>保存到 Termius</button></div>
      </form>}
      <div className="termius-list">
        {kind === 'host' && view.hosts.map(host => <div key={host.id} className="termius-row">
          <div><strong>{host.name}</strong><small>{host.group && host.group + ' · '}{host.username && host.username + '@'}{host.host}:{host.port}</small></div>
          {onConnect && host.username && <button className="muted-button" onClick={() => onConnect(host)}>连接</button>}
          {selectionActions({ kind, id: host.id, label: host.name, revision: host.revision })}
        </div>)}
        {kind === 'key' && view.keys.map(key => <div key={key.id} className="termius-row">
          <div><strong>{key.name}</strong><small className="mono">{key.fingerprint}</small></div>
          {selectionActions({ kind, id: key.id, label: key.name })}
        </div>)}
        {kind === 'fingerprint' && view.fingerprints.map(key => <div key={key.id} className="termius-row">
          <div><strong>{key.hosts}</strong><small className="mono">{key.fingerprint}</small></div>
          {selectionActions({ kind, id: key.id, label: key.hosts })}
        </div>)}
        {(kind === 'host' ? view.hosts : kind === 'key' ? view.keys : view.fingerprints).length === 0 &&
          <p className="muted">这个 Vault 还没有{labels[kind]}。</p>}
      </div>
    </>}
    {message && <p className="muted" role="status">{message}</p>}
  </Modal>
}
