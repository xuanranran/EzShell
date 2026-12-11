import { t as uiText,useLocale as useUiLanguage } from './ui-preferences';
import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, CloudUpload, LogOut, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import type { Host, LibraryItem, Resources, TermiusHost, TermiusHostEdit, TermiusHostInput, TermiusHostUpdate, TermiusItemKind, TermiusView } from '../shared/api'
import { Modal } from './app'
import { cleanError } from './terminal'

const api = () => window.workbench
const none: TermiusView = { hosts: [], keys: [], fingerprints: [] }
const labels: Record<TermiusItemKind, string> = { host: '连接', key: 'SSH 密钥', fingerprint: '主机指纹' }
const initialHost: TermiusHostInput = { name: '', host: '', port: 22, username: '', group: '' }
type Selection = { kind: TermiusItemKind; id: string; label: string; revision?: string }
export type TermiusTransfer = { direction: 'to'; source: LibraryItem; label: string } |
  { direction: 'from'; group: string; hostId?: string }

export function TermiusDialog({ hosts, resources, transfer, onTransferred, onClose, onCopied, onConnect }: {
  hosts: Host[]; resources: Resources; onClose(): void; onCopied(): Promise<unknown>;
  transfer?: TermiusTransfer; onTransferred?(count: number): void;
  onConnect?(host: TermiusView['hosts'][number]): void
}) {
  useUiLanguage();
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
  const [editing, setEditing] = useState<{ id: string; email: string }>()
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
    <button className="icon-button" title={uiText("复制到本地工作区")} aria-label={'复制到本地 ' + selection.label} disabled={busy}
      onClick={() => void execute(async () => {
        await api().termiusCopyOut(selection.kind, selection.id); await onCopied(); setMessage('已复制到本地工作区。')
      })}><ArrowDownToLine size={15} /></button>
    <button className="icon-button" title={uiText("从 Termius 云端删除")} aria-label={'删除云端条目 ' + selection.label} disabled={busy}
      onClick={() => setConfirm(selection)}><Trash2 size={15} /></button>
  </span>

  const transferTitle = transfer?.direction === 'to' ? '复制到 Termius' : '从 Termius 导入'
  return <><Modal title={view.email ? transfer ? transferTitle : uiText("Termius · 个人 Vault") : uiText("登录 Termius")}
    onClose={() => { if (!busy || !transfer) onClose() }} wide={!!view.email && !transfer}>
    {!loaded ? <p className="muted">{uiText("正在读取 Termius 状态…")}</p> : !view.email ? <form onSubmit={event => {
        event.preventDefault()
        const initialize = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('data-vault-action') === 'initialize'
        void execute(async () => {
          const result = await api().termiusLogin({ email: email.trim(), password, otp: otp.trim() || undefined, initialize })
          setView(result); setPassword(''); setOtp('')
        })
      }}>
        <p className="muted">{uiText("使用 Termius 账号打开独立的个人 Vault。")}</p>
        <label>{uiText("Termius 邮箱")}<input autoFocus autoComplete="username" required type="email" value={email} onChange={event => setEmail(event.target.value)} /></label>
        <label>{uiText("Termius 密码")}<input required autoComplete="current-password" type="password" value={password} onChange={event => setPassword(event.target.value)} /></label>
        <label>{uiText("验证码（账号启用双重验证时）")}<input autoComplete="one-time-code" value={otp} onChange={event => setOtp(event.target.value)} /></label>
        <div className="dialog-actions"><button disabled={busy} className="accent-button" data-vault-action={needsVault ? 'initialize' : 'login'}>
          {busy ? uiText("正在连接…") : needsVault ? uiText("初始化个人 Vault") : uiText("登录并读取 Vault")}
        </button></div>
    </form> : transfer ? <TermiusTransferPanel key={view.email} transfer={transfer} email={view.email} local={hosts} remote={view.hosts}
      busy={busy} execute={execute} onClose={onClose} onCopied={onCopied} onTransferred={onTransferred} /> : <>
      <div className="termius-toolbar">
        <div><strong>{view.email}</strong><span className="muted">{view.refreshed ? '上次同步 ' + new Date(view.refreshed).toLocaleTimeString('zh-CN') : uiText("等待同步")}</span></div>
        <button className="icon-button" title={uiText("立即同步")} disabled={busy} onClick={() => void execute(async () => { setView(await api().termiusRefresh()) })}><RefreshCw size={16} /></button>
        <button className="icon-button" title={uiText("退出 Termius")} disabled={busy} onClick={() => void execute(async () => { await api().termiusLogout(); setView(none); setDraft(undefined); setCopyIn(false); setConfirm(undefined) })}><LogOut size={16} /></button>
      </div>
      <div className="termius-switch" aria-label={uiText("Termius Vault 项目")}>
        {(Object.keys(labels) as TermiusItemKind[]).map(item => <button key={item} aria-pressed={kind === item} className="muted-button" onClick={() => {
          setKind(item); setDraft(undefined); setCopyIn(false); setConfirm(undefined)
        }}>{labels[item]}</button>)}
        <span />
        {kind === 'host' && <button className="muted-button" disabled={busy} onClick={() => { setDraft(initialHost); setCopyIn(false); setConfirm(undefined) }}><Plus size={15} />{uiText("新建连接")}</button>}
        <button className="muted-button" disabled={busy} onClick={() => {
          setDraft(undefined); setConfirm(undefined); setSource(''); setKeyPassphrase(''); setCopyIn(true)
          if (kind === 'fingerprint') void execute(async () => { setLocalFingerprints(await api().termiusLocalFingerprints()) })
        }}><CloudUpload size={15} />{uiText("从本地复制")}</button>
      </div>
      {view.error && <p className="field-error" role="status">{uiText(view.error)}</p>}
      {confirm && <div className="termius-action">
        <p>{uiText("从")}<strong>{uiText("Termius 云端")}</strong>{uiText("删除「")}{uiText(confirm.label)}{uiText("」？该删除会同步到其他 Termius 设备。")}</p>
        <div className="dialog-actions"><button className="muted-button" disabled={busy} onClick={() => setConfirm(undefined)}>{uiText("取消")}</button>
          <button className="danger-button" disabled={busy} onClick={() => void execute(async () => {
            setView(await api().termiusRemove(confirm.kind, confirm.id, confirm.revision)); setConfirm(undefined)
          })}>{uiText("确认云端删除")}</button></div>
      </div>}
      {copyIn && <form className="termius-action" onSubmit={event => {
        event.preventDefault()
        if (!source) return
        void execute(async () => {
          setView(await api().termiusCopyIn(kind, source, kind === 'key' ? keyPassphrase || undefined : undefined)); setKeyPassphrase(''); setCopyIn(false)
        })
      }}>
        <label>{uiText("选择本地")}{labels[kind]}<select required value={source} onChange={event => setSource(event.target.value)}>
          <option value="">{local.length ? uiText("请选择") : uiText("没有可复制的条目")}</option>
          {local.map(item => <option value={item.id} key={item.id}>{uiText(item.label)}</option>)}
        </select></label>
        {kind === 'key' && <label>{uiText("私钥口令（已加密的私钥）")}<input type="password" autoComplete="off" value={keyPassphrase}
          onChange={event => setKeyPassphrase(event.target.value)} /></label>}
        {kind !== 'fingerprint' && <small className="muted">{uiText("关联的密码和软件私钥会随所选条目进入当前 Termius 个人 Vault。")}</small>}
        <div className="dialog-actions"><button type="button" className="muted-button" onClick={() => setCopyIn(false)}>{uiText("取消")}</button>
          <button disabled={busy || !source} className="accent-button">{uiText("复制到 Termius")}</button></div>
      </form>}
      {draft && <form className="termius-action" onSubmit={event => {
        event.preventDefault()
        void execute(async () => { setView(await api().termiusSave(draft)); setDraft(undefined) })
      }}>
        <div className="termius-fields">
          <label>{uiText("名称")}<input required autoFocus value={draft.name} maxLength={160} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
          <label>{uiText("地址")}<input required value={draft.host} maxLength={253} onChange={event => setDraft({ ...draft, host: event.target.value })} /></label>
          <label>{uiText("用户名")}<input required value={draft.username} maxLength={160} onChange={event => setDraft({ ...draft, username: event.target.value })} /></label>
          <label>{uiText("端口")}<input required type="number" min={1} max={65535} value={draft.port} onChange={event => setDraft({ ...draft, port: Number(event.target.value) })} /></label>
          <label>{uiText("分组")}<input value={draft.group} maxLength={160} onChange={event => setDraft({ ...draft, group: event.target.value })} /></label>
          <label>{uiText("SSH 密钥")}<select value={draft.key ?? ''} onChange={event => setDraft({ ...draft, key: event.target.value || undefined, password: undefined })}>
            <option value="">{uiText("不选择")}</option>{view.keys.map(key => <option key={key.id} value={key.id}>{key.name}</option>)}
          </select></label>
          {!draft.key && <label>{uiText("SSH 密码（可选）")}<input type="password" autoComplete="new-password" value={draft.password ?? ''}
            onChange={event => setDraft({ ...draft, password: event.target.value || undefined })} /></label>}
        </div>
        <div className="dialog-actions"><button type="button" className="muted-button" onClick={() => setDraft(undefined)}>{uiText("取消")}</button>
          <button className="accent-button" disabled={busy}>{uiText("保存到 Termius")}</button></div>
      </form>}
      <div className="termius-list">
        {kind === 'host' && view.hosts.map(host => <div key={host.id} className="termius-row">
          <div><strong>{host.name}</strong><small>{host.group && host.group + ' · '}{host.username && host.username + '@'}{host.host}:{host.port}</small></div>
          {onConnect && host.username && <button className="muted-button" onClick={() => onConnect(host)}>{uiText("连接")}</button>}
          <button className="icon-button" title={uiText('编辑连接')} aria-label={uiText('编辑 {0}', [host.name])} disabled={busy}
            onClick={() => setEditing({ id: host.id, email: view.email! })}><Pencil size={15} /></button>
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
          <p className="muted">{uiText("这个 Vault 还没有")}{labels[kind]}。</p>}
      </div>
    </>}
    {message && <p className="muted" role="status">{message}</p>}
  </Modal>
    {editing && <TermiusHostEditor key={editing.email + ':' + editing.id} id={editing.id} email={editing.email}
      onClose={() => setEditing(undefined)} onSaved={next => {
        setView(next); setEditing(undefined); setMessage('连接已保存并同步到 Termius。')
      }} />}
  </>
}

export function TermiusHostEditor({ id, email, onClose, onSaved }: {
  id: string; email: string; onClose(): void; onSaved(view: TermiusView): void
}) {
  useUiLanguage()
  const [document, setDocument] = useState<TermiusHostEdit>()
  const [draft, setDraft] = useState<TermiusHostUpdate>()
  const [mode, setMode] = useState<TermiusHostUpdate['authentication']['mode']>('keep')
  const [password, setPassword] = useState('')
  const [key, setKey] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [discard, setDiscard] = useState<'close' | 'reload'>()
  const [validAccount, setValidAccount] = useState(true)
  const inFlight = useRef(false)
  const active = useRef(true)
  const dirty = !!draft && !!document && (mode !== 'keep' || (['name', 'host', 'port', 'username', 'group'] as const)
    .some(field => draft[field] !== document.host[field]))
  async function read() {
    if (inFlight.current) return
    inFlight.current = true
    setLoading(true); setError(''); setDiscard(undefined)
    try {
      const next = await api().termiusEdit(id, email)
      if (!active.current) return
      setDocument(next); setDraft({ ...next.host, email: next.email, authentication: { mode: 'keep' } })
      setPassword(''); setKey(next.key ?? ''); setMode('keep'); setValidAccount(true)
    } catch (error) { if (active.current) setError(cleanError(error)) }
    finally { inFlight.current = false; if (active.current) setLoading(false) }
  }
  useEffect(() => {
    active.current = true
    void read()
    const unsubscribe = api().onTermius(view => setValidAccount(view.email?.toLowerCase() === email.toLowerCase()))
    return () => { active.current = false; unsubscribe() }
  }, [id, email])
  function request(action: 'close' | 'reload') {
    if (inFlight.current) return
    if (dirty) setDiscard(action)
    else if (action === 'close') onClose()
    else void read()
  }
  const field = <K extends 'name' | 'host' | 'port' | 'username' | 'group',>(name: K, value: TermiusHostUpdate[K]) =>
    setDraft(current => current && { ...current, [name]: value })
  async function save() {
    if (!draft || inFlight.current || !validAccount) return
    inFlight.current = true; setSaving(true); setError('')
    const authentication: TermiusHostUpdate['authentication'] = mode === 'password' ? { mode, password } :
      mode === 'key' ? { mode, key } : { mode }
    try {
      const next = await api().termiusUpdate({ ...draft, authentication })
      setPassword('')
      onSaved(next)
    } catch (error) { if (active.current) setError(cleanError(error)) }
    finally { inFlight.current = false; if (active.current) setSaving(false) }
  }
  return <Modal title={uiText('编辑 Termius 连接')} className="ssh-host-dialog termius-host-editor" busy={saving || loading} onClose={() => request('close')}>
    <form onSubmit={event => { event.preventDefault(); void save() }}>
      <div className="ssh-host-body">
        <p className="muted termius-edit-summary">{email}<br />{uiText('保存后同步到 Termius，同账号其他设备刷新后可见。')}</p>
        {loading && <p role="status" className="muted termius-edit-summary">{uiText('正在读取 Termius 状态…')}</p>}
        {!validAccount && <p className="field-error" role="alert">{uiText('Termius 登录账号已变化，请确认后重试。')}</p>}
        {draft && <fieldset className="ssh-host-fields" disabled={loading || saving || !validAccount || !!discard}>
          <section className="ssh-form-section">
            <h3>{uiText('连接信息')}</h3>
            <div className="ssh-name-row">
              <label>{uiText('名称')}<input data-initial-focus required maxLength={160} value={draft.name} onChange={event => field('name', event.target.value)} /></label>
              <label>{uiText('分组')}<input list="termius-edit-groups" maxLength={160} value={draft.group} onChange={event => field('group', event.target.value)} placeholder={uiText('默认文件夹')} /></label>
              <datalist id="termius-edit-groups">{document?.groups.map(group => <option key={group} value={group} />)}</datalist>
            </div>
            <div className="ssh-address-row">
              <label>{uiText('主机')}<input required maxLength={253} value={draft.host} spellCheck={false} onChange={event => field('host', event.target.value)} /></label>
              <label>{uiText('端口')}<input required type="number" min={1} max={65535} value={draft.port || ''} onChange={event => field('port', Number(event.target.value))} /></label>
            </div>
          </section>
          <section className="ssh-form-section">
            <h3>{uiText('身份认证')}</h3>
            <div className="ssh-auth-grid">
              <label>{uiText('用户名')}<input required maxLength={160} value={draft.username} onChange={event => field('username', event.target.value)} autoComplete="off" /></label>
              <label>{uiText('认证方式')}<select aria-label={uiText('认证方式')} value={mode} onChange={event => { setMode(event.target.value as typeof mode); setPassword('') }}>
                <option value="keep">{uiText('保留原认证')}</option><option value="password">{uiText('密码')}</option>
                <option value="key">{uiText('私钥')}</option><option value="agent">SSH Agent</option>
              </select></label>
              {mode === 'password' && <label className="wide-field">{uiText('SSH 密码')}<input required type="password" autoComplete="new-password" maxLength={4096}
                value={password} onChange={event => setPassword(event.target.value)} /></label>}
              {mode === 'key' && <label className="wide-field">{uiText('SSH 密钥')}<select aria-label={uiText('SSH 密钥')} required value={key} onChange={event => setKey(event.target.value)}>
                <option value="">{uiText('请选择')}</option>{document?.keys.map(key => <option key={key.id} value={key.id}>{key.name}</option>)}
              </select></label>}
            </div>
            <p className="ssh-form-help">{mode === 'keep' ? uiText('保留云端已有密码和密钥，不回显密码。') :
              mode === 'agent' ? uiText('仅此连接移除已保存的密码和密钥，连接时使用本机 SSH Agent。') : uiText('凭据将加密同步到 Termius 个人 Vault。')}</p>
          </section>
        </fieldset>}
        {error && <p className="field-error" role="alert">{uiText(error)}</p>}
        {discard && <div className="termius-action" role="alert">
          <p>{uiText('连接有未保存的修改，是否放弃？')}</p>
          <div className="dialog-actions"><button type="button" className="muted-button" onClick={() => setDiscard(undefined)}>{uiText('继续编辑')}</button>
            <button type="button" className="danger-button" onClick={() => { if (discard === 'close') onClose(); else void read() }}>{uiText('放弃修改')}</button></div>
        </div>}
      </div>
      <div className="dialog-actions">
        <button type="button" className="text-button" disabled={saving || loading || !!discard} onClick={() => request('reload')}><RefreshCw size={14} />{uiText('重新读取')}</button>
        <button type="button" className="muted-button" disabled={saving || loading || !!discard} onClick={() => request('close')}>{uiText('取消')}</button>
        <button type="submit" className="accent-button" disabled={!dirty || saving || loading || !validAccount || !!discard}>{saving ? uiText('正在同步…') : uiText('保存并同步')}</button>
      </div>
    </form>
  </Modal>
}

function TermiusTransferPanel({ transfer, email, local, remote, busy, execute, onClose, onCopied, onTransferred }: {
  transfer: TermiusTransfer; email: string; local: Host[]; remote: TermiusHost[]; busy: boolean
  execute(task: () => Promise<unknown>): Promise<void>; onClose(): void; onCopied(): Promise<unknown>; onTransferred?(count: number): void
}) {
  useUiLanguage();
  const sending = transfer.direction === 'to'
  const candidates = sending ? local.filter(host => {
    const source = transfer.source
    return source.kind === 'host' ? host.id === source.id :
      !source.group || host.group === source.group || host.group.startsWith(source.group + ' / ')
  }) : remote.filter(host => !transfer.hostId || host.id === transfer.hostId)
  const [selected, setSelected] = useState(() => new Set(candidates.length === 1 || sending ? candidates.map(host => host.id) : []))
  const [completed, setCompleted] = useState(() => new Set<string>())
  const [failures, setFailures] = useState<string[]>([])
  const remaining = candidates.filter(host => !completed.has(host.id))
  const chosen = remaining.filter(host => selected.has(host.id))
  const allSelected = remaining.length > 0 && chosen.length === remaining.length
  const folder = sending ? transfer.label : transfer.group || '默认文件夹'

  async function send() {
    setFailures([])
    const errors: string[] = []
    let count = completed.size
    for (const host of chosen) {
      try {
        if (transfer.direction === 'to') await api().termiusCopyIn('host', host.id, undefined, email)
        else await api().termiusCopyOut('host', host.id, transfer.group, email)
        setCompleted(previous => new Set(previous).add(host.id))
        count++
      } catch (error) { errors.push(`${host.name}：${cleanError(error)}`) }
    }
    setFailures(errors)
    if (!sending && count > completed.size) await onCopied()
    if (!errors.length) onTransferred?.(count)
  }

  return <form className="termius-transfer" onSubmit={event => { event.preventDefault(); if (chosen.length) void execute(send) }}>
    <p className="termius-transfer-path">{sending ? folder : email} <span aria-hidden="true">→</span> {sending ? email : folder}</p>
    {sending && <p className="muted">{uiText("连接关联的已保存密码和软件私钥会一同复制到这个 Termius 个人 Vault。")}</p>}
    {candidates.length ? <>
      <label className="termius-transfer-choice">
        <input type="checkbox" checked={allSelected} disabled={busy || !remaining.length}
          onChange={event => setSelected(new Set(event.target.checked ? remaining.map(host => host.id) : []))} />{uiText("全选")}</label>
      <div className="termius-transfer-list">
        {candidates.map(host => <label className="termius-transfer-choice" key={host.id}>
          <input type="checkbox" checked={selected.has(host.id) || completed.has(host.id)} disabled={busy || completed.has(host.id)}
            onChange={event => {
              const checked = event.target.checked
              setSelected(previous => {
                const next = new Set(previous)
                if (checked) next.add(host.id)
                else next.delete(host.id)
                return next
              })
            }} />
          <span><strong>{host.name}</strong><small>{host.group && host.group + ' · '}{host.username && host.username + '@'}{host.host}:{host.port}</small></span>
          {completed.has(host.id) && <small>{uiText("已处理")}</small>}
        </label>)}
      </div>
    </> : <p className="muted">{uiText("这里没有可选的 SSH 连接。")}</p>}
    {failures.length > 0 && <ul className="termius-transfer-errors field-error" role="alert">{failures.map((error, index) => <li key={index}>{uiText(error)}</li>)}</ul>}
    <div className="dialog-actions">
      <button type="button" className="muted-button" onClick={onClose} disabled={busy}>{uiText("关闭")}</button>
      <button className="accent-button" disabled={busy || !chosen.length}>
        {busy ? uiText("正在传输…") : sending ? uiText("复制到 Termius（{0}）",[chosen.length]) : uiText("导入（{0}）",[chosen.length])}
      </button>
    </div>
  </form>
}
