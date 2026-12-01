import { t as uiText,useLocale as useUiLanguage } from './ui-preferences';
import { useEffect, useState } from 'react'
import { Cable, Folder, History, SquareTerminal, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import type { Forward, QuickCommand } from '../shared/api'
import { Files } from './file-browser'
import type { Tab } from './terminal'

type Panel = 'files' | 'commands' | 'forward'

const api = () => window.workbench

export function Inspector({ tab, cwd, commands, history, onProblem, onRun, onFill, onCommand }: {
  tab?: Tab; cwd?: string; commands: QuickCommand[]; history: string[]; onProblem(error: unknown): void
  onRun(command: string): void; onFill(command: string): void
  onCommand(command?: QuickCommand): void
}) {
  useUiLanguage();
  const [panel, setPanel] = useState<Panel>('files')
  const ssh = (tab?.hostId || tab?.termiusHostId) && tab.status === 'ready' ? tab.id : undefined
  const isReady = tab?.status === 'ready'
  return <aside className="inspector" aria-label={uiText("会话工具")}>
    <nav className="inspector-tabs" aria-label={uiText("会话工具类型")}>
      <button className={panel === 'files' ? 'selected' : ''} onClick={() => setPanel('files')}><Folder size={15} />{uiText("文件")}</button>
      <button className={panel === 'commands' ? 'selected' : ''} onClick={() => setPanel('commands')}><SquareTerminal size={15} />{uiText("命令")}</button>
      <button className={panel === 'forward' ? 'selected' : ''} onClick={() => setPanel('forward')}><Cable size={15} />{uiText("转发")}</button>
    </nav>
    {panel === 'files' && (ssh ? <Files key={ssh} id={ssh} cwd={cwd} onProblem={onProblem} />
      : <PanelEmpty icon={<Folder size={25} />} title={uiText("远程文件")} detail={tab?.status === 'opening' ? uiText("正在建立 SSH 连接…") : uiText("连接 SSH 后浏览文件、传输和编辑。")} />)}
    {panel === 'commands' && <div className="pane-content command-pane">
      <div className="pane-heading"><h2>{uiText("快捷命令")}</h2><button className="icon-button" title={uiText("添加快捷命令")} onClick={() => onCommand()}><Plus size={16} /></button></div>
      {!commands.length && <p className="muted">{uiText("添加常用命令，便于下次执行。")}</p>}
      {commands.map(command => <div className="inspector-row" key={command.id}>
        <button title={command.command} className="row-text" onClick={() => onFill(command.command)}>
          <span>{command.name}</span><small className="mono">{command.command}</small></button>
        <button className="icon-button" title={uiText("执行命令")} disabled={!isReady} onClick={() => onRun(command.command)}><Play size={14} /></button>
        <button className="icon-button" title={uiText("编辑快捷命令")} onClick={() => onCommand(command)}><Pencil size={13} /></button>
      </div>)}
      <div className="pane-heading secondary-heading"><h2><History size={15} />{uiText("执行历史")}</h2></div>
      {!history.length && <p className="muted">{uiText("在终端或命令栏提交的命令会显示在这里。")}</p>}
      {history.slice(0, 60).map(command => <button key={command} className="history-command mono" title={command} onClick={() => onFill(command)}>{command}</button>)}
    </div>}
    {panel === 'forward' && (ssh ? <ForwardPanel key={ssh} id={ssh} onProblem={onProblem} />
      : <PanelEmpty icon={<Cable size={25} />} title={uiText("SSH 工具")} detail={uiText("连接 SSH 后管理端口转发。")} />)}
  </aside>
}


function PanelEmpty({ icon, title, detail }: { icon: React.ReactNode; title: string; detail: string }) {
  useUiLanguage();
  return <div className="pane-empty"><span>{icon}</span><strong>{uiText(title)}</strong><p>{detail}</p></div>
}


function ForwardPanel({ id, onProblem }: { id: string; onProblem(error: unknown): void }) {
  useUiLanguage();
  const [forwards, setForwards] = useState<Forward[]>([])
  const [port, setPort] = useState('')
  const [target, setTarget] = useState('127.0.0.1')
  const [targetPort, setTargetPort] = useState('')
  const [pending, setPending] = useState(false)
  const refresh = () => api().forwards(id).then(setForwards)
  useEffect(() => { void refresh().catch(onProblem) }, [id])
  return <div className="pane-content">
    <div className="pane-heading"><h2><Cable size={15} />{uiText("本地端口转发")}</h2></div>
    <form className="forward-form" onSubmit={event => {
      event.preventDefault(); setPending(true)
      api().addForward(id, Number(port || 0), target, Number(targetPort)).then(refresh).catch(onProblem).finally(() => setPending(false))
    }}>
      <label>{uiText("本地端口")}<input type="number" min={0} max={65535} value={port} onChange={event => setPort(event.target.value)} placeholder={uiText("自动分配")} /></label>
      <label>{uiText("目标主机")}<input required value={target} onChange={event => setTarget(event.target.value)} /></label>
      <label>{uiText("目标端口")}<input required type="number" min={1} max={65535} value={targetPort} onChange={event => setTargetPort(event.target.value)} /></label>
      <button className="muted-button" disabled={pending} type="submit"><Plus size={15} />{uiText("添加转发")}</button>
    </form>
    {forwards.map(forward => <div key={forward.id} className="inspector-row">
      <span className="row-text mono"><span>{forward.address}:{forward.port}</span><small>→ {forward.target}:{forward.targetPort}</small></span>
      <button className="icon-button" title={uiText("移除转发")} onClick={() => api().removeForward(id, forward.id).then(refresh).catch(onProblem)}><Trash2 size={14} /></button>
    </div>)}
  </div>
}
