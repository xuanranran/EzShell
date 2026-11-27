import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { Terminal, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Search, X } from 'lucide-react'
import '@xterm/xterm/css/xterm.css'
import type { LocalShell, Secret } from '../shared/api'
import type { MouseAction } from './terminal-input'

const scrollbarTheme = { scrollbarSliderBackground: '#646464', scrollbarSliderHoverBackground: '#929292', scrollbarSliderActiveBackground: '#bba99f' }
export type Tab = { id: string; title: string; hostId?: string; termiusHostId?: string; termiusAccount?: string; address?: string; viaRelay?: boolean; detail: string; localShell?: LocalShell; secret?: Secret; rememberSecret?: boolean; status: 'opening' | 'ready' | 'closed' | 'error' }
export type TermControl = { write(data: Uint8Array | string): void; focus(): void; copy(): Promise<void>; paste(): Promise<void>; scrollToBottom(): void }

export const TerminalPane = forwardRef<TermControl, {
  tab: Tab; active: boolean; theme: ITheme; size: number; search: boolean; onSearchClose(): void;
  onCwd(path: string): void; onError(message: string): void;
  middle: MouseAction; right: MouseAction; onFind(): void; onReconnect(): void;
}>(function TerminalPane({ tab, active, theme, size, search, onSearchClose, onCwd, onError, middle, right, onFind, onReconnect }, ref) {
  const mount = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)
  const finder = useRef<SearchAddon | null>(null)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState(true)
  const initial = useRef({ tab, theme, size, onCwd, onError })
  const copy = async (text = term.current?.getSelection() ?? '') => { if (text) await window.workbench.writeTerminalClipboard(text.slice(0, 1024 * 1024)) }
  const paste = async () => {
    if (tab.status !== 'ready') return
    const text = await window.workbench.readTerminalClipboard()
    if (text) term.current?.paste(text)
  }
  useImperativeHandle(ref, () => ({ write: data => term.current?.write(data), focus: () => term.current?.focus(), copy: () => copy(), paste,
    scrollToBottom: () => term.current?.scrollToBottom() }), [tab.status])
  useEffect(() => {
    if (!mount.current) return
    const { tab, theme, size, onCwd, onError } = initial.current
    const termInstance = new Terminal({
      cursorBlink: true, allowProposedApi: true, scrollback: 10000, fontSize: size, lineHeight: 1.15,
      fontFamily: '"Cascadia Mono", Consolas, "Workbench Symbols", "Segoe UI Emoji", "Microsoft YaHei UI", monospace',
      theme: { ...theme, ...scrollbarTheme }, convertEol: false, minimumContrastRatio: 4, rightClickSelectsWord: false,
    })
    const sizer = new FitAddon()
    const searcher = new SearchAddon()
    term.current = termInstance
    fit.current = sizer
    finder.current = searcher
    termInstance.loadAddon(sizer)
    termInstance.loadAddon(searcher)
    termInstance.open(mount.current)
    sizer.fit()
    const observer = new ResizeObserver(() => {
      if (mount.current && mount.current.offsetWidth > 0) sizer.fit()
    })
    observer.observe(mount.current)
    const input = termInstance.onData(data => window.workbench.sessionData(tab.id, data))
    const resize = termInstance.onResize(({ cols, rows }) => window.workbench.resizeSession(tab.id, cols, rows))
    const cwd = termInstance.parser.registerOscHandler(7, value => {
      try {
        const url = new URL(value)
        if (url.protocol === 'file:') {
          const path = decodeURIComponent(url.pathname)
          if (path.startsWith('/') && !path.includes('\0')) onCwd(path)
        }
      } catch { /* Ignore malformed terminal metadata. */ }
      return true
    })
    const request = window.workbench.createSession({
      id: tab.id, hostId: tab.hostId, termiusHostId: tab.termiusHostId, localShell: tab.localShell, secret: tab.secret,
      rememberSecret: tab.rememberSecret, cols: termInstance.cols, rows: termInstance.rows,
    })
    let disposed = false
    request.catch(error => { if (!disposed) onError(cleanError(error)) })
    return () => {
      disposed = true
      observer.disconnect()
      cwd.dispose()
      input.dispose()
      resize.dispose()
      termInstance.dispose()
      term.current = null
      fit.current = null
      finder.current = null
    }
  }, [])
  useEffect(() => { if (term.current) term.current.options.theme = { ...theme, ...scrollbarTheme } }, [theme])
  useEffect(() => {
    if (term.current) term.current.options.fontSize = size
    if (active) fit.current?.fit()
  }, [size, active])
  useEffect(() => { if (active && tab.status === 'ready') term.current?.focus() }, [active, tab.status])

  const find = (next: string, backwards = false) => {
    setQuery(next)
    setFound(!next || (backwards ? finder.current?.findPrevious(next) : finder.current?.findNext(next)) === true)
  }

  async function runMouse(action: MouseAction) {
    const selected = term.current?.getSelection() ?? ''
    try {
      const picked = action === 'menu' ? await window.workbench.terminalMenu(!!selected, tab.status === 'ready') : action
      if (picked === 'copy') await copy(selected)
      else if (picked === 'paste') await paste()
      else if (picked === 'pasteSelection' && selected && tab.status === 'ready') term.current?.paste(selected)
      else if (picked === 'find') onFind()
      else if (picked === 'clear') {
        finder.current?.clearDecorations()
        term.current?.clearSelection()
        term.current?.clear()
        term.current?.focus()
        setFound(true)
      }
      else if (picked === 'reconnect') onReconnect()
    } catch (error) { onError(cleanError(error)) }
  }

  return (
    <section className="terminal-pane" hidden={!active} aria-label={tab.title} style={{ background: theme.background }}>
      {active && search && <div className="terminal-search">
        <Search size={15} />
        <input aria-label="查找终端内容" autoFocus value={query} onChange={event => find(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); find(query, event.shiftKey) }
            if (event.key === 'Escape') onSearchClose()
          }} placeholder="查找终端内容" />
        {!found && <span>没有匹配</span>}
        <button className="icon-button" title="关闭查找" onClick={onSearchClose}><X size={15} /></button>
      </div>}
      <div className="terminal-mount" ref={mount} onMouseDownCapture={event => {
        if (event.button === 1) { event.preventDefault(); event.stopPropagation(); void runMouse(middle) }
      }} onAuxClick={event => { if (event.button === 1) event.preventDefault() }} onContextMenuCapture={event => {
        event.preventDefault(); event.stopPropagation(); void runMouse(right)
      }} />
      {!['opening', 'ready'].includes(tab.status) && <div className="terminal-ended">会话已结束。<button onClick={onReconnect}>重新连接</button></div>}
    </section>
  )
})

export function cleanError(error: unknown) {
  const value = error instanceof Error ? error.message : String(error)
  return value.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}
