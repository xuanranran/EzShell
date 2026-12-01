import { t as uiText,useLocale as useUiLanguage } from './ui-preferences';
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ClipboardPaste, Code2, Copy, Maximize2, Minimize2, Search, Settings, X, Zap } from 'lucide-react'
import type { QuickCommand } from '../shared/api'
import type { Tab } from './terminal'

type Choice = { label: string; value: string }
type PathChoice = { name: string; directory: boolean; path?: string }
type Panel = { kind: 'history' | 'options' } | { kind: 'completion'; choices: Choice[] }
export type CommandBarControl = { toggleFocus(): void; toggleHistory(): void }

export function workbenchFocused() {
  return document.visibilityState === 'visible' && document.hasFocus()
}

type Dialect = 'posix' | 'powershell' | 'cmd'
function commandTokens(value: string, dialect: Dialect) {
  const tokens = dialect === 'posix' ? /(?:'[^']*'?|"[^"]*"?|\\.|[^\s'"\\])+/g :
    dialect === 'powershell' ? /(?:'(?:[^']|'')*'?|"[^"]*"?|[^\s'"])+/g : /(?:"[^"]*"?|[^\s"])+/g
  return [...value.matchAll(tokens)]
}

function pathCompletion(value: string, dialect: Dialect) {
  const last = commandTokens(value, dialect).at(-1)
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
  return { parent, prefix, format: ({ name, directory, path: absolute }: PathChoice): Choice | undefined => {
    const base = absolute ?? parent + name
    const path = base + (directory ? (base.includes('\\') ? '\\' : '/') : '')
    if (dialect === 'cmd' && /[%!"]/.test(path)) return
    return { label: path, value: value.slice(0, start) + quote(path) }
  } }
}

export const CommandBar = forwardRef<CommandBarControl, {
  tab: Tab; cwd?: string; value: string; onChange(value: string): void; onSend(value: string, returnFocus: boolean, clearAfterSend: boolean): void;
  history: string[]; quick: QuickCommand[]; onTerminalFocus(): void; onCopy(): void; onPaste(): void;
  onFind(): void; onConnectionProperties(): void; onConnectToggle(): void; onDockToggle(): void; dockVisible: boolean;
  onFullscreen(): void; fullscreen: boolean; searching: boolean;
}>(function CommandBar({ tab, cwd, value, onChange, onSend, history, quick, onTerminalFocus, onCopy, onPaste,
  onFind, onConnectionProperties, onConnectToggle, onDockToggle, dockVisible, onFullscreen, fullscreen, searching }, ref) {
  useUiLanguage();
  const root = useRef<HTMLFormElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const historySearch = useRef<HTMLInputElement>(null)
  const pending = useRef(0)
  const [panel, setPanel] = useState<Panel>()
  const [filter, setFilter] = useState('')
  const [selectedRow, setSelectedRow] = useState(0)
  const [selectedField, setSelectedField] = useState<number>()
  const [returnFocus, setReturnFocus] = useState(() => localStorage.getItem('command-return-focus') !== 'false')
  const [completion, setCompletion] = useState(() => localStorage.getItem('command-completion') !== 'false')
  const [clearAfterSend, setClearAfterSend] = useState(() => localStorage.getItem('command-clear-after-send') !== 'false')
  const [fullPath, setFullPath] = useState(() => localStorage.getItem('command-full-path') === 'true')
  const [showHidden, setShowHidden] = useState(() => localStorage.getItem('command-hidden-paths') === 'true')
  const [cacheMinutes, setCacheMinutes] = useState(() => Math.min(10, Math.max(0, Number(localStorage.getItem('command-path-cache') ?? '1') || 0)))
  const pathCache = useRef(new Map<string, { expires: number; items: PathChoice[] }>())
  const [cacheMessage, setCacheMessage] = useState('')
  const ready = tab.status === 'ready'
  const connected = ready || tab.status === 'opening'
  const dialect: Dialect = tab.address || (!navigator.platform.startsWith('Win') && tab.localShell !== 'pwsh') ||
    tab.localShell === 'wsl' || tab.localShell === 'git-bash' ? 'posix' : tab.localShell === 'cmd' ? 'cmd' : 'powershell'
  const toggle = (kind: 'history' | 'options') => {
    pending.current++
    setFilter('')
    setSelectedRow(0)
    setSelectedField(undefined)
    setCacheMessage('')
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
  useLayoutEffect(() => {
    const composer = root.current
    const terminal = composer?.previousElementSibling
    if (panel?.kind !== 'history' || !composer || !terminal?.classList.contains('terminal-area')) return
    const fit = () => composer.style.setProperty('--command-history-space',
      `${Math.max(104, composer.getBoundingClientRect().top - terminal.getBoundingClientRect().top - 8)}px`)
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(terminal)
    return () => { observer.disconnect(); composer.style.removeProperty('--command-history-space') }
  }, [panel?.kind])
  useEffect(() => { if (panel?.kind === 'history') historySearch.current?.focus() }, [panel?.kind])
  useEffect(() => {
    root.current?.querySelector('[data-active-choice=true]')?.scrollIntoView({ block: 'nearest' })
  }, [panel, selectedRow, filter])

  const pick = (text: string) => {
    if (!ready) return
    onChange(text)
    setPanel(undefined)
    input.current?.focus()
  }
  const complete = async () => {
    const request = ++pending.current
    setFilter('')
    setSelectedRow(0)
    const commands = [...new Set([...history, ...quick.map(item => item.command)])]
      .filter(command => command.length > value.length && command.startsWith(value)).slice(0, 30)
      .map(command => ({ label: command, value: command }))
    const suggestion = pathCompletion(value, dialect)
    let paths: Choice[] = []
    if (suggestion) {
      const key = JSON.stringify([cwd, suggestion.parent, suggestion.prefix, showHidden, fullPath])
      const cached = pathCache.current.get(key)
      let items = cached && cached.expires > Date.now() ? cached.items : undefined
      if (!items) {
        const fetched = await window.workbench.completePath(tab.id, suggestion.parent, suggestion.prefix, cwd, showHidden, fullPath)
          .catch(() => undefined)
        if (fetched && cacheMinutes && request === pending.current) {
          if (pathCache.current.size >= 100) pathCache.current.clear()
          pathCache.current.set(key, { expires: Date.now() + cacheMinutes * 60_000, items: fetched })
        }
        items = fetched ?? []
      }
      paths = items.flatMap(item => suggestion.format(item) ?? [])
    }
    if (request !== pending.current || !workbenchFocused() || document.activeElement !== input.current) return
    const choices = [...new Map([...paths, ...commands].map(choice => [choice.value, choice])).values()].filter(choice => choice.value !== value)
    if (choices.length === 1) pick(choices[0].value)
    else setPanel({ kind: 'completion', choices })
  }
  const rows = panel?.kind === 'history' ? history.map(value => ({ label: value, value })) :
    panel?.kind === 'completion' ? panel.choices : []
  const visibleRows = rows.filter(row => row.label.toLocaleLowerCase().includes(filter.toLocaleLowerCase()))
  const activeRow = Math.min(selectedRow, Math.max(0, visibleRows.length - 1))
  const currentChoice = visibleRows[activeRow]
  const fields = panel?.kind === 'history' && currentChoice ? commandTokens(currentChoice.value, dialect).map(match => match[0]) : []
  const titles = { history: '命令历史', options: '命令输入选项', completion: '补全建议' }
  const moveRow = (step: number) => {
    setSelectedRow(Math.max(0, Math.min(visibleRows.length - 1, activeRow + step)))
    setSelectedField(undefined)
  }
  const insertField = (field: string) => pick(value && !/\s$/.test(value) ? value + ' ' + field : value + field)

  return <form ref={root} className="composer" onSubmit={event => {
    event.preventDefault(); pending.current++; setPanel(undefined); onSend(value, returnFocus, clearAfterSend)
  }}>
    <Code2 size={15} />
    <input ref={input} aria-label={uiText("命令输入")} value={value} onChange={event => {
      pending.current++; setPanel(undefined); onChange(event.target.value)
    }} title={uiText("双击 Ctrl 切换焦点 · Alt 历史 · Tab 补全路径或命令")}
      placeholder={ready ? uiText("命令输入 · 双击 Ctrl 切换 · Alt 历史 · Tab 补全") : uiText("连接后可在这里输入命令")} disabled={!ready}
      onKeyDown={event => {
        if (panel?.kind === 'completion' && currentChoice && !event.nativeEvent.isComposing &&
          !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault(); moveRow(event.key === 'ArrowUp' ? -1 : 1); return
          }
          if (event.key === 'Enter') { event.preventDefault(); pick(currentChoice.value); return }
        }
        const field = event.currentTarget
        if (!completion || event.key !== 'Tab' || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey ||
          event.nativeEvent.isComposing || !workbenchFocused()) return
        event.preventDefault()
        if (event.repeat || !value.trim() || field.selectionStart !== value.length || field.selectionEnd !== value.length) return
        if (panel?.kind === 'completion' && visibleRows.length) setSelectedRow((activeRow + 1) % visibleRows.length)
        else void complete()
      }} />
    <button className="muted-button" disabled={!value.trim() || !ready} type="submit">{uiText("发送")}<span className="shortcut">↵</span></button>
    <div className="composer-actions" role="group" aria-label={uiText("终端工具")}>
      <button className="muted-button" type="button" aria-expanded={panel?.kind === 'history'} onClick={() => toggle('history')}>{uiText("历史")}</button>
      <button className="muted-button" type="button" aria-expanded={panel?.kind === 'options'} onClick={() => toggle('options')}>{uiText("选项")}</button>
      <button className="icon-button composer-connect" type="button" title={connected ? uiText("断开当前连接") : uiText("连接当前会话")}
        aria-label={connected ? uiText("断开当前连接") : uiText("连接当前会话")} aria-pressed={connected} onClick={onConnectToggle}><Zap size={15} /></button>
      <button className="icon-button" type="button" title={uiText("复制终端选区")} aria-label={uiText("复制终端选区")} onClick={onCopy}><Copy size={15} /></button>
      <button className="icon-button" type="button" title={uiText("粘贴到终端")} aria-label={uiText("粘贴到终端")} disabled={!ready} onClick={onPaste}><ClipboardPaste size={15} /></button>
      <button className="icon-button" type="button" title={uiText("查找终端内容")} aria-label={uiText("查找终端内容")} aria-pressed={searching} onClick={onFind}><Search size={15} /></button>
      <button className="icon-button" type="button" title={uiText("连接属性")} aria-label={uiText("连接属性")} onClick={onConnectionProperties}><Settings size={15} /></button>
      <button className="icon-button" type="button" title={dockVisible ? uiText("隐藏底栏") : uiText("显示底栏")} aria-label={dockVisible ? uiText("隐藏底栏") : uiText("显示底栏")}
        aria-expanded={dockVisible} disabled={fullscreen} onClick={onDockToggle}>{dockVisible ? <ArrowDown size={15} /> : <ArrowUp size={15} />}</button>
      <button className="icon-button" type="button" title={fullscreen ? uiText("退出终端全屏") : uiText("终端全屏")} aria-label={fullscreen ? uiText("退出终端全屏") : uiText("终端全屏")}
        onClick={onFullscreen}>{fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
    </div>
    {panel && <section className="composer-panel" data-panel={panel.kind} aria-label={titles[panel.kind]}>
      <header><strong>{titles[panel.kind]}</strong><button type="button" className="icon-button" title={uiText("关闭命令面板")} onClick={() => setPanel(undefined)}><X size={14} /></button></header>
      {panel.kind === 'options' ? <div className="composer-options">
        <label><input type="checkbox" checked={returnFocus} onChange={event => {
          setReturnFocus(event.target.checked); localStorage.setItem('command-return-focus', String(event.target.checked))
        }} />{uiText("发送后返回终端")}</label>
        <label><input type="checkbox" checked={completion} onChange={event => {
          setCompletion(event.target.checked); localStorage.setItem('command-completion', String(event.target.checked))
        }} />{uiText("使用 Tab 补全路径或命令")}</label>
        <label><input type="checkbox" checked={fullPath} onChange={event => {
          setFullPath(event.target.checked); localStorage.setItem('command-full-path', String(event.target.checked))
        }} />{uiText("补全为完整路径")}</label>
        <label><input type="checkbox" checked={showHidden} onChange={event => {
          setShowHidden(event.target.checked); localStorage.setItem('command-hidden-paths', String(event.target.checked))
        }} />{uiText("显示隐藏的文件和目录")}</label>
        <label><input type="checkbox" checked={clearAfterSend} onChange={event => {
          setClearAfterSend(event.target.checked); localStorage.setItem('command-clear-after-send', String(event.target.checked))
        }} />{uiText("发送后清空")}</label>
        <label>{uiText("路径缓存时间（分钟）")}<select value={cacheMinutes} onChange={event => {
          setCacheMinutes(Number(event.target.value)); localStorage.setItem('command-path-cache', event.target.value); pathCache.current.clear()
        }}>{[0, 1, 2, 5, 10].map(minutes => <option key={minutes} value={minutes}>{minutes || '关闭'}</option>)}</select></label>
        <button type="button" className="muted-button" onClick={() => {
          pathCache.current.clear(); pending.current++; setCacheMessage('路径缓存已清空。')
        }}>{uiText("清空路径缓存")}</button>
        {cacheMessage && <small role="status">{cacheMessage}</small>}
      </div> : <>
        {panel.kind === 'history' && <input ref={historySearch} className="composer-filter" aria-label={uiText("搜索命令历史")} placeholder={uiText("搜索历史")} value={filter}
          onChange={event => { setFilter(event.target.value); setSelectedRow(0); setSelectedField(undefined) }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault(); moveRow(event.key === 'ArrowUp' ? -1 : 1)
            } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && fields.length &&
              (selectedField !== undefined || event.currentTarget.selectionStart === (event.key === 'ArrowLeft' ? 0 : filter.length))) {
              event.preventDefault()
              const step = event.key === 'ArrowLeft' ? -1 : 1
              setSelectedField(selectedField === undefined ? (step < 0 ? fields.length - 1 : 0) :
                (selectedField + step + fields.length) % fields.length)
            } else if (event.key === 'Enter') {
              event.preventDefault()
              if (selectedField !== undefined && fields[selectedField]) insertField(fields[selectedField])
              else if (currentChoice) pick(currentChoice.value)
            }
          }} />}
        <div className="composer-picks">
          {visibleRows.map((row, index) =>
            <button type="button" key={row.value} className="mono" title={row.value} data-active-choice={index === activeRow}
              disabled={!ready} onClick={() => pick(row.value)}>{uiText(row.label)}</button>)}
          {!visibleRows.length && <p role="status">
            {panel.kind === 'history' ? uiText("没有匹配的历史命令。") : uiText("没有匹配的命令或路径。")}</p>}
        </div>
        {selectedField !== undefined && fields.length > 0 && <div className="composer-history-fields" aria-label={uiText("命令字段")}>
          {fields.map((field, index) => <button type="button" key={index} className="mono" aria-pressed={index === selectedField}
            disabled={!ready} onClick={() => insertField(field)}>{field}</button>)}
        </div>}
      </>}
    </section>}
  </form>
})
