import { t as uiText,useLocale as useUiLanguage } from './ui-preferences';
import { useState, type FormEvent } from 'react'
import { Cable, Clipboard, KeyRound, Pencil, Plus, Trash2 } from 'lucide-react'
import type { ProxyInput, Resources } from '../shared/api'
import { Modal } from './app'
import { cleanError } from './terminal'

const freshProxy: ProxyInput = { name: '', kind: 'socks5', host: '', port: 1080, username: '' }

export function ResourcesDialog({ mode, resources, onClose, onChange }: {
  mode: 'keys' | 'proxies'; resources: Resources; onClose(): void; onChange(): Promise<void>
}) {
  useUiLanguage();
  const keys = mode === 'keys'
  const api = window.workbench
  const [keyForm, setKeyForm] = useState<'import' | 'generate'>()
  const [proxyForm, setProxyForm] = useState<ProxyInput>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ error?: boolean; text: string }>()
  const run = async (action: () => Promise<void>) => {
    setMessage(undefined)
    setBusy(true)
    try { await action() }
    catch (error) { setMessage({ error: true, text: cleanError(error) }) }
    finally { setBusy(false) }
  }

  function submitKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!keyForm) return
    const data = new FormData(event.currentTarget)
    void run(async () => {
      if (await api.addKey(keyForm, String(data.get('name')), String(data.get('passphrase')))) {
        await onChange()
        setKeyForm(undefined)
      }
    })
  }

  function submitProxy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!proxyForm) return
    const password = String(new FormData(event.currentTarget).get('password'))
    void run(async () => {
      await api.saveProxy({ ...proxyForm, username: proxyForm.username || undefined }, password || undefined)
      await onChange()
      setProxyForm(undefined)
    })
  }

  return <Modal title={keys ? uiText("SSH 密钥管理") : uiText("代理服务器")} onClose={() => { if (!busy) onClose() }}>
    <div className="resource-list">
      {keys && resources.keys.map(key => <div className="resource-row" key={key.id}>
        <KeyRound size={17} /><div><strong>{key.name}</strong><small className="mono" title={key.path}>{key.fingerprint}</small></div>
        <button className="icon-button" disabled={busy} title={uiText("复制公钥")} onClick={() => void run(async () => {
          await api.copyPublicKey(key.id); setMessage({ text: '已复制公钥。' })
        })}><Clipboard size={15} /></button>
        <button className="icon-button" disabled={busy} title={uiText("从密钥管理移除")} onClick={() => void run(async () => { await api.removeKey(key.id); await onChange() })}><Trash2 size={15} /></button>
      </div>)}
      {!keys && resources.proxies.map(proxy => <div className="resource-row" key={proxy.id}>
        <Cable size={17} /><div><strong>{proxy.name}</strong><small className="mono">{proxy.kind.toUpperCase()} · {proxy.host}:{proxy.port}</small></div>
        <button className="icon-button" disabled={busy} title={uiText("编辑代理")} onClick={() => setProxyForm(proxy)}><Pencil size={15} /></button>
        <button className="icon-button" disabled={busy} title={uiText("移除代理")} onClick={() => void run(async () => { await api.removeProxy(proxy.id); await onChange() })}><Trash2 size={15} /></button>
      </div>)}
      {keys && !resources.keys.length && <p className="muted">{uiText("导入已有私钥，或生成 Ed25519 密钥。")}</p>}
      {!keys && !resources.proxies.length && <p className="muted">{uiText("添加 SOCKS5 或 HTTP CONNECT 代理后，可在 SSH 连接里选择。")}</p>}
    </div>
    {keyForm && <form className="resource-form" key={keyForm} onSubmit={submitKey}>
      <div className="form-grid">
        <label>{uiText("密钥名称")}<input autoFocus required name="name" maxLength={160} disabled={busy} /></label>
        <label>{uiText("私钥口令")}<input type="password" name="passphrase" autoComplete="off" placeholder={uiText("可选")} disabled={busy} /></label>
      </div>
      <div className="dialog-actions">
        <button type="button" className="muted-button" disabled={busy} onClick={() => setKeyForm(undefined)}>{uiText("取消")}</button>
        <button type="submit" className="accent-button" disabled={busy}>{keyForm === 'import' ? uiText("选择私钥文件") : uiText("生成密钥")}</button>
      </div>
    </form>}
    {proxyForm && <form className="resource-form" key={proxyForm.id ?? 'new'} onSubmit={submitProxy}>
      <div className="form-grid">
        <label>{uiText("名称")}<input required autoFocus value={proxyForm.name} onChange={event => setProxyForm({ ...proxyForm, name: event.target.value })} /></label>
        <label>{uiText("协议")}<select value={proxyForm.kind} onChange={event => {
          const kind = event.target.value as ProxyInput['kind']
          setProxyForm({ ...proxyForm, kind, port: proxyForm.id ? proxyForm.port : kind === 'socks5' ? 1080 : 8080 })
        }}><option value="socks5">SOCKS5</option><option value="http">HTTP CONNECT</option></select></label>
        <label>{uiText("主机")}<input required value={proxyForm.host} onChange={event => setProxyForm({ ...proxyForm, host: event.target.value })} /></label>
        <label>{uiText("端口")}<input required type="number" min={1} max={65535} value={proxyForm.port || ''} onChange={event => setProxyForm({ ...proxyForm, port: Number(event.target.value) })} /></label>
        <label>{uiText("认证用户名")}<input value={proxyForm.username ?? ''} onChange={event => setProxyForm({ ...proxyForm, username: event.target.value })} /></label>
        <label>{uiText("认证密码")}<input name="password" type="password" autoComplete="off" placeholder={proxyForm.id ? uiText("留空保留现有密码") : uiText("可选")} /></label>
      </div>
      <div className="dialog-actions">
        <button type="button" className="muted-button" disabled={busy} onClick={() => setProxyForm(undefined)}>{uiText("取消")}</button>
        <button type="submit" className="accent-button" disabled={busy}>{uiText("保存代理")}</button>
      </div>
    </form>}
    {message && <p role={message.error ? 'alert' : 'status'} className={message.error ? 'field-error' : 'muted'}>{message.text}</p>}
    {!keyForm && !proxyForm && <div className="dialog-actions">
      <button className="muted-button" onClick={onClose} disabled={busy}>{uiText("返回设置")}</button>
      {keys && <button className="muted-button" disabled={busy} onClick={() => setKeyForm('import')}>{uiText("导入密钥")}</button>}
      <button className="accent-button" disabled={busy} onClick={() => keys ? setKeyForm('generate') : setProxyForm(freshProxy)}><Plus size={15} /> {keys ? uiText("生成密钥") : uiText("添加代理")}</button>
    </div>}
  </Modal>
}
