import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { ArrowDown, ClipboardPaste, Code2, Copy, Maximize2, Minimize2, Search, Settings, X, Zap } from 'lucide-react'
import type { QuickCommand } from '../shared/api'
import type { Tab } from './terminal'

type Choice = { label: string; value: string }
type Panel = { kind: 'history' | 'quick' | 'options' } | { kind: 'completion'; choices: Choice[] }
export type CommandBarControl = { toggleFocus(): void; toggleHistory(): void }

export function workbenchFocused() {
  return document.visibilityState === 'visible' && document.hasFocus()
}

function pathCompletion(value: string, dialect: 'posix' | 'powershell' | 'cmd') {
  const tokens = dialect === 'posix' ? /(?:'[^']*'?|"[^"]*"?|\\.|[^\s'"\\])+/g :
    dialect === 'powershell' ? /(?:'(?:[^']|'')*'?|"[^"]*"?|[^\s'"])+/g : /(?:"[^"]*"?|[^\s"])+/g
  const last = [...value.matchAll(tokens)].at(-1)
  if (!last) return
  const endsInToken = last.index + last[0].length === value.length
  const start = endsInToken ? last.index : value.length
  const word = endsInToken ? last[0] : ''
  const path = dialect === 'posix' ? word.replace(/'([^']*)'?|"([^"]*)"?|\\(.)/g, (_, single, double, escaped) => single ?? double ?? escaped) :
    dialect === 'powershell' ? word.replace(/'((?:[^']|'')*)'?|"([^"]*)"?/g, (_, single, double) => single?.replaceAll("''", "'") ?? double) :
    word.replaceAll('"', '')
  const separator = Math.max(path.lastIndexOf('/'), dialect === 'posix' ? -1 : path.lastIndexOf('\\'))
  if (start === value.search(/\S/) && separator < 0) return
  const parent = path.slice(0, separator + 1)
  const prefix = path.slice(separator + 1)
  const quote = (text: string) => {
    if (/^[\w.~/\\:\-]+$/u.test(text) && (dialect !== 'posix' || !text.includes('\\'))) return text
    if (dialect === 'cmd') return `"${text}"`
    if (dialect === 'powershell') return `'${text.replaceAll("'", "''")}'`
    const home = text.startsWith('~/') ? '~/' : ''
    return `${home}'${text.slice(home.length).replaceAll("'", "'\\''")}'`
  }
  return { parent, prefix, format: (name: string, directory: boolean): Choice | undefined => {
    const path = parent + name + (directory ? (parent.includes('\\') ? '\\' : '/') : '')
    if (dialect === 'cmd' && /[%!"]/.test(path)) return
    return { label: path, value: value.slice(0, start) + quote(path) }
  } }
}

export const CommandBar = forwardRef<CommandBarControl, {
  tab: Tab; cwd?: string; value: string; onChange(value: string): void; onSend(value: string, returnFocus: boolean): void;
  history: string[]; quick: QuickCommand[]; onTerminalFocus(): void; onCopy(): void; onPaste(): void;
  onFind(): void; onSettings(): void; onBottom(): void; onFullscreen(): void; fullscreen: boolean; searching: boolean;
}>(function CommandBar({ tab, cwd, value, onChange, onSend, history, quick, onTerminalFocus, onCopy, onPaste,
  onFind, onSettings, onBottom, onFullscreen, fullscreen, searching }, ref) {
  const root = useRef<HTMLFormElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef(0)
  const [panel, setPanel] = useState<Panel>()
  const [filter, setFilter] = useState('')
  const [returnFocus, setReturnFocus] = useState(() => localStorage.getItem('command-return-focus') !== 'false')
  const [completion, setCompletion] = useState(() => localStorage.getItem('command-completion') !== 'false')
  const ready = tab.status === 'ready'
  const toggle = (kind: 'history' | 'quick' | 'options') => {
    pending.current++
    setFilter('')
    setPanel(previous => previous?.kind === kind ? undefined : { kind })
  }
  useImperativeHandle(ref, () => ({
    toggleFocus() {
      if (!ready) return
      pending.current++
      setPanel(undefined)
      if (document.activeElement === input.current) onTerminalFocus()
      else input.current?.focus()
    },
    toggleHistory: () => toggle('history'),
  }))
  useEffect(() => {
    const close = () => { pending.current++; setPanel(undefined) }
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !root.current?.contains(event.target)) close() }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('blur', close)
    return () => { pending.current++; window.removeEventListener('pointerdown', outside); window.removeEventListener('blur', close) }
  }, [])
  useEffect(() => { pending.current++ }, [value, ready])

  const pick = (text: string) => {
    if (!ready) return
    onChange(text)
    setPanel(undefined)
    input.current?.focus()
  }
  const complete = async () => {
    const request = ++pending.current
    setFilter('')
    const commands = [...new Set([...history, ...quick.map(item => item.command)])]
      .filter(command => command.length > value.length && command.startsWith(value)).slice(0, 30)
      .map(command => ({ label: command, value: command }))
    const dialect = tab.address || (!navigator.platform.startsWith('Win') && tab.localShell !== 'pwsh') ||
      tab.localShell === 'wsl' || tab.localShell === 'git-bash' ? 'posix' : tab.localShell === 'cmd' ? 'cmd' : 'powershell'
    const suggestion = pathCompletion(value, dialect)
    const paths = suggestion ? await window.workbench.completePath(tab.id, suggestion.parent, suggestion.prefix, cwd)
      .then(items => items.flatMap(item => suggestion.format(item.name, item.directory) ?? []), () => []) : []
    if (request !== pending.current || !workbenchFocused() || document.activeElement !== input.current) return
    const choices = [...new Map([...paths, ...commands].map(choice => [choice.value, choice])).values()].filter(choice => choice.value !== value)
    if (choices.length === 1) pick(choices[0].value)
    else setPanel({ kind: 'completion', choices })
  }
  const rows = panel?.kind === 'history' ? history.map(value => ({ label: value, value })) :
    panel?.kind === 'quick' ? quick.map(item => ({ label: item.name, value: item.command })) : panel?.kind === 'completion' ? panel.choices : []
  const visibleRows = rows.filter(row => row.label.toLocaleLowerCase().includes(filter.toLocaleLowerCase()))
  const titles = { history: '命令历史', quick: '快捷命令', options: '命令输入选项', completion: '补全建议' }

  return <form ref={root} className="composer" onSubmit={event => {
    event.preventDefault(); pending.current++; setPanel(undefined); onSend(value, returnFocus)
  }}>
    <Code2 size={15} />
    <input ref={input} aria-label="命令输入" value={value} onChange={event => {
      pending.current++; setPanel(undefined); onChange(event.target.value)
    }} title="双击 Ctrl 切换焦点 · Alt 历史 · Tab 补全路径或命令"
      placeholder={ready ? '命令输入 · 双击 Ctrl 切换 · Alt 历史 · Tab 补全' : '连接后可在这里输入命令'} disabled={!ready}
      onKeyDown={event => {
        const field = event.currentTarget
        if (!completion || !value.trim() || panel?.kind === 'completion' || event.key !== 'Tab' || event.ctrlKey || event.altKey ||
          event.shiftKey || event.metaKey || event.nativeEvent.isComposing || !workbenchFocused() || field.selectionStart !== value.length ||
          field.selectionEnd !== value.length) return
        event.preventDefault()
        if (!event.repeat) void complete()
      }} />
    <button className="muted-button" disabled={!value.trim() || !ready} type="submit">发送 <span className="shortcut">↵</span></button>
    <div className="composer-actions" role="group" aria-label="终端工具">
      <button className="muted-button" type="button" aria-expanded={panel?.kind === 'history'} onClick={() => toggle('history')}>历史</button>
      <button className="muted-button" type="button" aria-expanded={panel?.kind === 'options'} onClick={() => toggle('options')}>选项</button>
      <button className="icon-button composer-quick" type="button" title="快捷命令" aria-label="快捷命令" aria-expanded={panel?.kind === 'quick'} onClick={() => toggle('quick')}><Zap size={15} /></button>
      <button className="icon-button" type="button" title="复制终端选区" aria-label="复制终端选区" onClick={onCopy}><Copy size={15} /></button>
      <button className="icon-button" type="button" title="粘贴到终端" aria-label="粘贴到终端" disabled={!ready} onClick={onPaste}><ClipboardPaste size={15} /></button>
      <button className="icon-button" type="button" title="查找终端内容" aria-label="查找终端内容" aria-pressed={searching} onClick={onFind}><Search size={15} /></button>
      <button className="icon-button" type="button" title="工作台设置" aria-label="工作台设置" onClick={onSettings}><Settings size={15} /></button>
      <button className="icon-button" type="button" title="滚动到底部" aria-label="滚动到底部" onClick={onBottom}><ArrowDown size={15} /></button>
      <button className="icon-button" type="button" title={fullscreen ? '退出终端全屏' : '终端全屏'} aria-label={fullscreen ? '退出终端全屏' : '终端全屏'}
        onClick={onFullscreen}>{fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
    </div>
    {panel && <section className="composer-panel" data-panel={panel.kind} aria-label={titles[panel.kind]}>
      <header><strong>{titles[panel.kind]}</strong><button type="button" className="icon-button" title="关闭命令面板" onClick={() => setPanel(undefined)}><X size={14} /></button></header>
      {panel.kind === 'options' ? <div className="composer-options">
        <label><input type="checkbox" checked={returnFocus} onChange={event => {
          setReturnFocus(event.target.checked); localStorage.setItem('command-return-focus', String(event.target.checked))
        }} />发送后返回终端</label>
        <label><input type="checkbox" checked={completion} onChange={event => {
          setCompletion(event.target.checked); localStorage.setItem('command-completion', String(event.target.checked))
        }} />使用 Tab 补全路径或命令</label>
      </div> : <>
        {panel.kind === 'history' && <input className="composer-filter" aria-label="搜索命令历史" placeholder="搜索历史" value={filter} onChange={event => setFilter(event.target.value)} />}
        <div className="composer-picks">
          {visibleRows.map((row, index) =>
            <button type="button" key={index} className="mono" title={row.value} disabled={!ready} onClick={() => pick(row.value)}>{row.label}</button>)}
          {!visibleRows.length && <p role="status">
            {panel.kind === 'history' ? '没有匹配的历史命令。' : panel.kind === 'quick' ? '暂无快捷命令。' : '没有匹配的命令或路径。'}</p>}
        </div>
      </>}
    </section>}
  </form>
})
