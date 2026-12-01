import { t as uiText,useLocale as useUiLanguage } from './ui-preferences';
import { useEffect, useRef, useState } from 'react'
import { ChevronRight, Github, LockKeyhole, RefreshCw } from 'lucide-react'
import type { GitHubSyncView, SyncPreferences } from '../shared/github-sync'
import { isSyncPreference } from '../shared/github-sync'
import { Modal } from './app'
import { cleanError } from './error-message'

const api = () => window.workbench
const preferences = () => Object.fromEntries(Object.keys(localStorage).filter(isSyncPreference).sort().map(key => [key, localStorage.getItem(key)!]))

function GitHubAccountIcon({ login, url }: { login?: string; url?: string }) {
  useUiLanguage();
  const [failed, setFailed] = useState<string>()
  return <span className="github-account-avatar">{login && url && failed !== url ? <img src={url} width={36} height={36} alt={uiText("{0} 的 GitHub 头像",[login])} crossOrigin="anonymous" referrerPolicy="no-referrer" onError={() => setFailed(url)} /> : <Github size={24} />}</span>
}
export function useGitHubSyncPreferences(apply: () => void) {
  const latest = useRef(apply); latest.current = apply
  useEffect(() => {
    let previous = '', stopped = false, pending = false
    const receive = (values: SyncPreferences) => {
      for (const key of Object.keys(localStorage).filter(isSyncPreference)) if (!Object.hasOwn(values, key)) localStorage.removeItem(key)
      for (const [key, value] of Object.entries(values)) if (isSyncPreference(key)) localStorage.setItem(key, value)
      previous = JSON.stringify(preferences()); latest.current()
    }
    const unsubscribe = api().onGitHubSyncApplied(receive)
    const publish = () => {
      if (pending || stopped) return
      const value = preferences(), serialized = JSON.stringify(value)
      if (previous === serialized) return
      pending = true
      void api().githubSyncPreferences(value).then(() => { if (!stopped) previous = serialized }).catch(() => {})
        .finally(() => { pending = false })
    }
    publish(); const timer = setInterval(publish, 500)
    return () => { stopped = true; clearInterval(timer); unsubscribe() }
  }, [])
}
export function GitHubSyncDialog({ onClose, embedded = false }: { onClose(): void; embedded?: boolean }) {
  useUiLanguage();
  const [view, setView] = useState<GitHubSyncView>()
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [password, setPassword] = useState(''), [confirm, setConfirm] = useState(''), [remember, setRemember] = useState(true)
  const [clientId, setClientId] = useState(''), [slug, setSlug] = useState('')
  const [prepareRepository, setPrepareRepository] = useState(true)
  const [tokenForm, setTokenForm] = useState(false), [token, setToken] = useState('')
  useEffect(() => { if (view?.login) { setToken(''); setTokenForm(false) } }, [view?.login])
  const [confirmUpload, setConfirmUpload] = useState(false), [confirmDownload, setConfirmDownload] = useState(false)
  useEffect(() => { setConfirmUpload(false); setConfirmDownload(false) }, [view?.login, view?.unlocked, view?.lastSync])
  useEffect(() => {
    let stopped = false
    const receive = (next: GitHubSyncView) => { if (!stopped) setView(next) }
    const unsubscribe = api().onGitHubSync(receive)
    void api().githubSyncView().then(next => { receive(next); if (!stopped) { setClientId(next.clientId); setSlug(next.appSlug) } }).catch(error => setError(cleanError(error)))
    return () => { stopped = true; unsubscribe() }
  }, [])
  async function run(action: () => Promise<GitHubSyncView | void>) {
    if (busy) return
    setBusy(true); setError('')
    try { const next = await action(); if (next) setView(next) }
    catch (error) { setError(cleanError(error)) }
    finally { setBusy(false) }
  }
  const authorizing = view?.phase === 'authorizing'
  const syncing = busy || view?.phase === 'syncing'
  const content = <>
    <p className="muted github-sync-intro">{uiText("设备、凭据、账号登入与历史记录，在 Windows 和 Mac 之间同步。")}</p>
    <div className="github-sync-status"><GitHubAccountIcon key={view?.login ?? 'signed-out'} login={view?.login} url={view?.avatarUrl} /><div><strong>{view?.login ? view.login : uiText("GitHub 账号")}</strong>
      <p className="muted github-sync-account-meta"><span>{view?.login ? view.unlocked ? uiText("保险库已解锁") : uiText("保险库已锁定") : uiText("数据加密后保存在你自己的私有仓库中。")}</span>
        {view?.login && view.authMethod && <span>{view.authMethod === 'token' ? uiText("令牌登入") : uiText("一键登入")}</span>}
        {view?.login && <span className="github-sync-last">{uiText("上次成功同步：")}{view.lastSync ? <time dateTime={new Date(view.lastSync).toISOString()}>{new Date(view.lastSync).toLocaleString()}</time> : uiText("尚未同步")}</span>}</p></div>
      {view?.login ? <button className="muted-button" disabled={syncing} onClick={() => void run(() => api().githubSyncDisconnect())}>{uiText("退出同步")}</button> : view && !authorizing && <div className="github-login-actions" role="group" aria-label={uiText("GitHub 登录方式")}>
          <button className="primary-button github-sign-in" disabled={busy || !view.configured} onClick={() => {
            setToken(''); setTokenForm(false); void run(() => api().githubSyncLogin(prepareRepository))
          }}>{uiText("一键登入")}</button>
          <button className="muted-button" aria-expanded={tokenForm} disabled={busy} onClick={() => { setTokenForm(value => !value); setToken(''); setError('') }}>{uiText("令牌登入")}</button>
        </div>}</div>
    {!view && !error && <p role="status">{uiText("正在读取同步状态…")}</p>}
    {view && !view.configured && !view.login && !tokenForm && <p className="muted">{uiText("一键登入暂未配置，仍可使用令牌登入。")}</p>}
    {view && !view.login && !authorizing && tokenForm && <form className="github-token-login" aria-label={uiText("GitHub 令牌登录")} onSubmit={event => {
      event.preventDefault()
      const value = token.trim(); setToken('')
      void run(() => api().githubSyncTokenLogin(value, prepareRepository))
    }}>
      <label>{uiText("个人访问令牌")}<input type="password" aria-label={uiText("GitHub 个人访问令牌")} aria-describedby="github-token-help" autoFocus autoComplete="off" spellCheck={false}
        value={token} onChange={event => setToken(event.target.value)} maxLength={8192} required disabled={busy} placeholder={uiText("粘贴 GitHub Token，自动识别账号")} /></label>
      <p className="muted" id="github-token-help">{uiText("建议使用细粒度令牌，仅授权 ezshell-private-sync 私有仓库，Contents 选择读写。令牌加密保存在本机，不上传到同步仓库。")}</p>
      <div className="github-token-actions"><button className="text-button" type="button" disabled={busy} onClick={() => void run(() => api().githubSyncOpen('tokens'))}>{uiText("一键创建令牌")}</button>
        <button className="text-button" type="button" disabled={busy} onClick={() => void run(() => api().githubSyncOpen('create'))}>{uiText("创建私有仓库")}</button>
        <button className="muted-button" type="button" onClick={() => {
          setToken(''); setTokenForm(false)
          if (busy) void api().githubSyncCancelLogin().then(setView).catch(error => setError(cleanError(error)))
        }}>{uiText("取消")}</button>
        <button className="primary-button" type="submit" disabled={busy || !token.trim()}>{busy ? uiText("验证中…") : uiText("使用令牌登入")}</button></div>
    </form>}
    {view && !view.login && !authorizing && <section className="github-sync-preparation">
      <label className="checkbox-label"><input type="checkbox" checked={prepareRepository} disabled={busy}
        onChange={event => setPrepareRepository(event.target.checked)} />{uiText("登入后准备私有仓库")}</label>
      <p className="muted">{uiText("仅检查仓库与授权，不上传或下载配置。")}</p>
    </section>}
    {authorizing && view.device && <section className="github-device-code" aria-label={uiText("GitHub 设备授权")}>
      <p>{uiText("验证码已自动复制，请在 GitHub 页面粘贴并批准 EzShell：")}</p><strong className="mono">{view.device.code}</strong>
      <div className="dialog-actions"><button className="muted-button" onClick={() => void run(() => api().githubSyncCancelLogin())}>{uiText("取消登录")}</button>
        <button className="primary-button" onClick={() => void run(async () => { await api().writeTerminalClipboard(view.device!.code); await api().githubSyncOpen('device') })}>{uiText("复制验证码并打开 GitHub")}</button></div>
      <p className="muted" role="status">{uiText("正在等待 GitHub 授权，完成后会自动返回同步设置。")}</p>
    </section>}
    {view?.phase === 'setup' && <section className="github-sync-setup"><p>{view.authMethod === 'token' ? uiText("请确认 ezshell-private-sync 是本人拥有的私有仓库，并给令牌授权该仓库的 Contents 读写权限。令牌登入无需安装 GitHub 应用。") : uiText("已尝试自动创建专用私有仓库。请将 EzShell 应用安装并授权到 ezshell-private-sync，然后重试同步；若仓库尚不存在，可先手动创建。")}</p>
      <div className="dialog-actions"><button className="muted-button" onClick={() => void run(() => api().githubSyncOpen('create'))}>{uiText("创建私有仓库")}</button>
        <button className="muted-button" disabled={busy} onClick={() => void run(() => api().githubSyncPrepare())}>{uiText("重新检查")}</button>
        <button className="primary-button" onClick={() => void run(() => api().githubSyncOpen(view.authMethod === 'token' ? 'tokenSettings' : 'install'))}>{view.authMethod === 'token' ? uiText("管理令牌") : uiText("安装 GitHub 应用")}</button></div>
      <p className="muted">{view.authMethod === 'token' ? uiText("完成权限设置后，返回 EzShell 重新检查。") : uiText("完成 GitHub 安装确认后，返回 EzShell 会自动重新检查。")}</p></section>}
    {view?.login && !view.unlocked && view.phase !== 'setup' && <form className="github-unlock" onSubmit={event => {
      event.preventDefault()
      if (!view.lastSync && password !== confirm) { setError('两次输入的同步密码不一致。'); return }
      const value = password; setPassword(''); setConfirm('')
      void run(() => api().githubSyncUnlock(value, remember))
    }}>
      <div className={'github-password-fields' + (view.lastSync ? ' single' : '')}>
        <label>{uiText("同步密码")}<input aria-label={uiText("同步密码")} aria-describedby="github-password-help" type="password" minLength={12} maxLength={1024} autoComplete="off" required value={password} onChange={event => setPassword(event.target.value)} /></label>
        {!view.lastSync && <label>{uiText("确认密码")}<input aria-label={uiText("确认同步密码")} aria-describedby="github-password-help" type="password" minLength={12} maxLength={1024} autoComplete="off" required value={confirm} onChange={event => setConfirm(event.target.value)} /></label>}
      </div>
      <p className="muted" id="github-password-help">{view.lastSync ? uiText("输入同步密码解锁。") : uiText("设置至少 12 个字符的密码，其他设备使用同一密码。")}{uiText("GitHub 登入无法找回此密码。")}</p>
      <div className="github-unlock-actions"><label className="checkbox-label"><input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} />{uiText("在此设备记住解锁状态")}</label>
        <button className="primary-button" disabled={busy}><LockKeyhole size={16} />{uiText("解锁")}</button></div>
      <p className="muted github-unlock-note">{uiText("解锁只验证密码，不上传或下载配置。")}</p>
    </form>}
    {view?.login && <>
      <section className="github-sync-options" aria-label={uiText("同步设置")}>
        <div><label className="checkbox-label"><input type="checkbox" checked={view.automatic} disabled={busy || (!view.automatic && (!view.unlocked || !view.lastSync || view.phase !== 'ready'))}
          onChange={event => void run(() => api().githubSyncAutomatic(event.target.checked))} />{uiText("自动同步")}</label>
          <p className="muted">{view.automaticPaused ? uiText("已暂停，请检查后手动同步") : !view.lastSync ? uiText("默认关闭，首次请先手动同步") : view.automatic ? uiText("合并本机与其他设备的更改") : uiText("当前为手动同步，可按需开启")}</p></div>
        {view.unlocked && <button className="primary-button" disabled={syncing} onClick={() => void run(() => api().githubSyncNow())}><RefreshCw size={16} />{syncing ? uiText("正在同步…") : uiText("立即同步")}</button>}
      </section>
      {view.unlocked && <details className="github-overwrite-controls"><summary><ChevronRight size={14} /><span>{uiText("手动覆盖")}</span><small className="muted">{uiText("上传或下载完整配置")}</small></summary>
      <div className="github-overwrite-grid" aria-label={uiText("手动覆盖同步")}>
        <section><div><strong>{uiText("上传到 GitHub")}</strong><p className="muted">{uiText("以本机配置覆盖云端")}</p></div>
          <label className="checkbox-label"><input type="checkbox" checked={confirmUpload} disabled={syncing || !view.unlocked}
            onChange={event => setConfirmUpload(event.target.checked)} />{uiText("确认覆盖云端")}</label>
          <button className="muted-button" disabled={syncing || !view.unlocked || !confirmUpload} onClick={() => {
            setConfirmUpload(false); void run(() => api().githubSyncOverwrite('upload', confirmUpload))
          }}>{uiText("上传覆盖")}</button></section>
        <section><div><strong>{uiText("下载到本机")}</strong><p className="muted">{uiText("以云端配置覆盖本机，保留恢复副本")}</p></div>
          <label className="checkbox-label"><input type="checkbox" checked={confirmDownload} disabled={syncing || !view.unlocked}
            onChange={event => setConfirmDownload(event.target.checked)} />{uiText("确认覆盖本机")}</label>
          <button className="muted-button" disabled={syncing || !view.unlocked || !confirmDownload} onClick={() => {
            setConfirmDownload(false); void run(() => api().githubSyncOverwrite('download', confirmDownload))
          }}>{uiText("下载覆盖")}</button></section>
      </div></details>}
      {view.phase === 'conflict' && <section className="github-conflicts" aria-label={uiText("同步冲突")}><p>{uiText("这些记录在多台设备上分别修改过，请选择冲突记录使用哪个版本。其他更改会正常合并。")}</p>
        <ul>{view.conflicts?.map(item => <li key={item.key}>{uiText(item.label)}</li>)}</ul>
        <div className="dialog-actions"><button className="muted-button" disabled={syncing} onClick={() => void run(() => api().githubSyncNow('remote'))}>{uiText("冲突使用云端版本")}</button>
          <button className="primary-button" disabled={syncing} onClick={() => void run(() => api().githubSyncNow('local'))}>{uiText("冲突保留本机版本")}</button></div></section>}
    </>}
    {view && <div className="github-sync-footer">
      {view.login && <button className="text-button" onClick={() => void run(() => api().githubSyncOpen('repository'))}>{uiText("查看私有仓库")}</button>}
      <button className="text-button" onClick={() => void run(() => api().githubSyncOpen('backups'))}>{uiText("查看本机备份")}</button>
      {view.unlocked && <button className="text-button" disabled={syncing} onClick={() => void run(() => api().githubSyncLock())}><LockKeyhole size={14} />{uiText("锁定保险库")}</button>}
    </div>}
    {(error || view?.error) && <p className="field-error" role="alert">{error || view?.error}</p>}
    {view && !view.login && !authorizing && !tokenForm && <details className="github-application-settings"><summary>{uiText("专用 GitHub 应用配置")}</summary>
      <p className="muted">{uiText("仅填写应用的公开 Client ID 和应用标识，不填写 Client Secret、应用私钥或个人 Token。")}</p>
      <form onSubmit={event => { event.preventDefault(); void run(() => api().githubSyncConfigure(clientId.trim(), slug.trim())) }}>
        <label>Client ID<input aria-label="GitHub App Client ID" value={clientId} onChange={event => setClientId(event.target.value)} required /></label>
        <label>{uiText("应用标识")}<input aria-label={uiText("GitHub App 标识")} value={slug} onChange={event => setSlug(event.target.value)} required /></label>
        <div className="dialog-actions"><button className="muted-button" type="button" onClick={() => void run(() => api().githubSyncOpen('register'))}>{uiText("打开 GitHub 应用设置")}</button>
          <button className="primary-button" disabled={busy}>{uiText("保存应用配置")}</button></div></form>
    </details>}
  </>
  return embedded ? <section className="github-sync-dialog github-sync-panel" aria-label={uiText("GitHub 总同步")}><h3>{uiText("GitHub 总同步")}</h3>{content}</section>
    : <Modal title={uiText("GitHub 私密同步")} className="github-sync-dialog" onClose={onClose}>{content}</Modal>
}
