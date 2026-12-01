import { t as uiText,useLocale as useUiLanguage } from './ui-preferences';
import { useEffect, useState } from 'react'

export function UpdateNotes({ version }: { version: string }) {
  useUiLanguage();
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<{ version: string; status: 'loading' | 'ready' | 'error'; notes: string[] }>()
  useEffect(() => {
    let current = true
    setState({ version, status: 'loading', notes: [] })
    void window.workbench.appUpdateNotes().then(notes => {
      if (current) setState({ version, status: 'ready', notes })
    }, () => { if (current) setState({ version, status: 'error', notes: [] }) })
    return () => { current = false }
  }, [version, attempt])
  const status = state?.version === version ? state.status : 'loading'
  const notes = state?.version === version ? state.notes : []
  return <section className="app-update-notes" aria-label={uiText("更新日志")}>
    <div className="app-update-notes-heading"><h3>{uiText("更新内容")}</h3><span>v{version}</span></div>
    {status === 'loading' ? <p className="muted" role="status">{uiText("正在加载更新日志…")}</p> : status === 'error' ? <div className="app-update-notes-status"><p role="status">{uiText("更新日志暂时无法加载，可重试或打开完整更新日志。")}</p>
        <button type="button" className="text-button" onClick={() => setAttempt(value => value + 1)}>{uiText("重试加载")}</button></div> : !notes.length ? <p className="muted" role="status">{uiText("此版本暂未提供更新说明，可打开完整更新日志查看。")}</p> : <div className="app-update-notes-body"><ul>{notes.slice(0, 6).map((note, index) => <li key={index}>{note}</li>)}</ul>
        {notes.length > 6 && <details><summary>{uiText("展开其余")}{notes.length - 6}{uiText("条")}</summary>
          <ul>{notes.slice(6).map((note, index) => <li key={index}>{note}</li>)}</ul></details>}
      </div>}
  </section>
}
