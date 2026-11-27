import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Search, X } from 'lucide-react'
import '@xterm/xterm/css/xterm.css'
import type { Secret } from '../shared/api'

export type Tab = { id: string; title: string; hostId?: string; detail: string; secret?: Secret; status: 'opening' | 'ready' | 'closed' | 'error' }
export type TermControl = { write(data: Uint8Array | string): void; focus(): void }

const themes = {
  graphite: { background: '#0a0a0a', foreground: '#e7e7e7', cursor: '#f4a171', selectionBackground: '#654336',
    black: '#0a0a0a', red: '#ec7e83', green: '#a9d486', yellow: '#efc878', blue: '#89baf9', magenta: '#db9ff1',
    cyan: '#8fdbd7', white: '#ddd', brightBlack: '#767676', brightRed: '#ff9fa3', brightGreen: '#c1ec9d',
    brightYellow: '#ffe29d', brightBlue: '#a3cbff', brightMagenta: '#eabcfb', brightCyan: '#b7f6f1', brightWhite: '#fff' },
  paper: { background: '#f2eee7', foreground: '#252525', cursor: '#794122', selectionBackground: '#ddcbb9',
    black: '#252525', red: '#a73238', green: '#2b683a', yellow: '#785417', blue: '#234b9a', magenta: '#723683',
    cyan: '#1a676c', white: '#6d6864', brightBlack: '#635c57', brightRed: '#b02f35', brightGreen: '#266332',
    brightYellow: '#805310', brightBlue: '#294d97', brightMagenta: '#823090', brightCyan: '#12626b', brightWhite: '#363636' },
}
export type TerminalTheme = keyof typeof themes

export const TerminalPane = forwardRef<TermControl, {
  tab: Tab; active: boolean; theme: TerminalTheme; size: number; search: boolean; onSearchClose(): void;
  onCwd(path: string): void; onError(message: string): void;
}>(function TerminalPane({ tab, active, theme, size, search, onSearchClose, onCwd, onError }, ref) {
  const mount = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)
  const finder = useRef<SearchAddon | null>(null)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState(true)
  const initial = useRef({ tab, theme, size, onCwd, onError })
  useImperativeHandle(ref, () => ({ write: data => term.current?.write(data), focus: () => term.current?.focus() }), [])
  useEffect(() => {
    if (!mount.current) return
    const { tab, theme, size, onCwd, onError } = initial.current
    const termInstance = new Terminal({
      cursorBlink: true, allowProposedApi: true, scrollback: 10000, fontSize: size, lineHeight: 1.15,
      fontFamily: '"Cascadia Mono", Consolas, "Workbench Symbols", monospace',
      theme: themes[theme], convertEol: false, minimumContrastRatio: 4,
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
      id: tab.id, hostId: tab.hostId, secret: tab.secret, cols: termInstance.cols, rows: termInstance.rows,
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
  useEffect(() => { if (term.current) term.current.options.theme = themes[theme] }, [theme])
  useEffect(() => {
    if (term.current) term.current.options.fontSize = size
    if (active) fit.current?.fit()
  }, [size, active])
  useEffect(() => { if (active && tab.status === 'ready') term.current?.focus() }, [active, tab.status])

  const find = (next: string, backwards = false) => {
    setQuery(next)
    setFound(!next || (backwards ? finder.current?.findPrevious(next) : finder.current?.findNext(next)) === true)
  }

  return (
    <section className="terminal-pane" hidden={!active} aria-label={tab.title}>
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
      <div className="terminal-mount" ref={mount} />
      {!['opening', 'ready'].includes(tab.status) && <div className="terminal-ended">会话已结束。关闭此标签页或重新连接。</div>}
    </section>
  )
})

export function cleanError(error: unknown) {
  const value = error instanceof Error ? error.message : String(error)
  return value.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}
