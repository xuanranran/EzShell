import { t as uiText,useLocale as useUiLanguage } from './ui-preferences';
import { useEffect, useState, type FormEvent } from 'react'
import { Cloud, RefreshCw } from 'lucide-react'
import type { FinalShellResult, FinalShellView, TermiusView } from '../shared/api'
import { Modal } from './app'
import { GitHubSyncDialog } from './github-sync'
import { cleanError } from './error-message'

const api = () => window.workbench
export function CloudSyncDialog({ onClose, onTermius, onFinalShell }: { onClose(): void; onTermius(): void; onFinalShell(): void }) {
  useUiLanguage();
  const [termius, setTermius] = useState<TermiusView>(), [finalShell, setFinalShell] = useState<FinalShellView>()
  const [error, setError] = useState('')
  useEffect(() => {
    let stopped = false, termiusUpdated = false, finalShellUpdated = false
    const stopTermius = api().onTermius(view => { termiusUpdated = true; if (!stopped) setTermius(view) })
    const stopFinalShell = api().onFinalShell(view => { finalShellUpdated = true; if (!stopped) setFinalShell(view) })
    void api().termiusView().then(view => { if (!stopped && !termiusUpdated) setTermius(view) }).catch(error => { if (!stopped) setError(cleanError(error)) })
    void api().finalShellView().then(view => { if (!stopped && !finalShellUpdated) setFinalShell(view) }).catch(error => { if (!stopped) setError(cleanError(error)) })
    return () => { stopped = true; stopTermius(); stopFinalShell() }
  }, [])
  return <Modal title={uiText("云同步")} className="cloud-sync-dialog" onClose={onClose}>
    <GitHubSyncDialog embedded onClose={onClose} />
    <section className="cloud-provider-section"><h3>{uiText("账号同步")}</h3><div className="cloud-provider-grid">
      <section className="cloud-provider-card" aria-label={uiText("Termius 同步")}>
        <Cloud size={19} /><div className="cloud-provider-details"><div className="cloud-provider-heading"><strong>Termius</strong><span className="muted">{!termius ? uiText("正在读取…") : termius.email ? uiText("已登入") : uiText("未登入")}</span></div>
          <p className="muted">{termius?.email || '个人 Vault · 独立连接目录'}</p></div>
        <button className="muted-button" disabled={!termius} onClick={onTermius}>{termius?.email ? uiText("管理与同步") : uiText("登入")}</button>
      </section>
      <section className="cloud-provider-card" aria-label={uiText("FinalShell 同步")}>
        <Cloud size={19} /><div className="cloud-provider-details"><div className="cloud-provider-heading"><strong>FinalShell</strong><span className="muted">{!finalShell ? uiText("正在读取…") : finalShell.username ? uiText("已登入") : uiText("未登入")}</span></div>
          <p className="muted">{finalShell?.username || '云端连接 · 独立 FinalShell 文件夹'}</p></div>
        <button className="muted-button" disabled={!finalShell} onClick={onFinalShell}>{finalShell?.username ? uiText("管理与同步") : uiText("登入")}</button>
      </section>
    </div></section>
    {error && <p className="field-error" role="alert">{uiText(error)}</p>}
  </Modal>
}

export function FinalShellDialog({ onClose, onSuccess }: { onClose(): void; onSuccess(result: FinalShellResult): Promise<void> }) {
  useUiLanguage();
  const [view, setView] = useState<FinalShellView>()
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
  useEffect(() => {
    let stopped = false, updated = false
    const stop = api().onFinalShell(value => { updated = true; if (!stopped) setView(value) })
    void api().finalShellView().then(value => { if (!stopped && !updated) setView(value) }).catch(error => { if (!stopped) setError(cleanError(error)) })
    return () => { stopped = true; stop() }
  }, [])
  async function run(action: () => Promise<FinalShellResult | void>) {
    if (busy) return
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await action()
      if (result) {
        await onSuccess(result)
        setNotice(`已同步到 FinalShell 文件夹，新增 ${result.added} 个连接、${result.commandsAdded} 条快捷命令。`)
      }
    } catch (error) { setError(cleanError(error)) }
    finally { setBusy(false) }
  }
  function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget, data = new FormData(form)
    const credentials = { username: String(data.get('username')), password: String(data.get('password')), syncPassword: String(data.get('syncPassword')) }
    form.reset()
    void run(() => api().finalShellPull(credentials))
  }
  return <Modal title={uiText("FinalShell 同步")} onClose={onClose} busy={busy || view?.syncing}>
    <p className="muted">{uiText("云端连接保存在独立的 FinalShell 文件夹，本机导入的连接仍进入默认文件夹。")}</p>
    {!view ? <p role="status">{uiText("正在读取账号状态…")}</p> : view.username ? <>
      <div className="github-sync-status"><Cloud size={24} /><div><strong>{view.username}</strong><p className="muted">{uiText("已登入")}{view.refreshed ? ` · ${new Date(view.refreshed).toLocaleString()}` : ''}</p></div>
        <button className="muted-button" disabled={busy || view.syncing} onClick={() => void run(async () => { setView(await api().finalShellLogout()) })}>{uiText("退出登入")}</button></div>
      <div className="dialog-actions"><button className="accent-button" disabled={busy || view.syncing} onClick={() => void run(() => api().finalShellRefresh())}><RefreshCw size={16} />{busy || view.syncing ? uiText("正在同步…") : uiText("立即同步")}</button></div>
    </> : <form onSubmit={login}>
      <label>{uiText("用户名")}<input name="username" autoComplete="username" maxLength={254} required disabled={busy} /></label>
      <label>{uiText("账号密码")}<input name="password" type="password" autoComplete="off" maxLength={4096} required disabled={busy} /></label>
      <label>{uiText("同步密码")}<input name="syncPassword" type="password" autoComplete="off" maxLength={4096} required disabled={busy} /></label>
      <p className="muted">{uiText("账号与同步密码由系统密钥库保存，并包含在 GitHub 的加密总同步中。")}</p>
      <div className="dialog-actions"><button type="button" className="muted-button" onClick={() => void api().openVendor().catch(error => setError(cleanError(error)))}>{uiText("官方说明")}</button>
        <button className="accent-button" disabled={busy}>{busy ? uiText("正在登入并同步…") : uiText("登入并同步")}</button></div>
    </form>}
    {notice && <p role="status">{notice}</p>}
    {(error || view?.error) && <p className="field-error" role="alert">{error || view?.error}</p>}
  </Modal>
}
