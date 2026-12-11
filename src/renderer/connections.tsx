import { t as uiText,useLocale as useUiLanguage } from './ui-preferences';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { ChevronDown, ChevronRight, Cloud, Folder, FolderInput, FolderOpen, FolderPlus, Monitor, Pencil, Plus, Search, Server, SquareMinus, SquarePlus } from 'lucide-react'
import type { Host, ImportResult, ImportSource, LibraryChange, LibraryItem, LibraryView, TermiusHost, TermiusView } from '../shared/api'
import { Modal } from './app'
import { cleanError } from './terminal'
import type { TermiusTransfer } from './termius'

type Connection = Host | TermiusHost
type Source = 'local' | 'termius'
type FolderNode = { label: string; path: string; hosts: Host[]; folders: Map<string, FolderNode> }
const defaultLabel = '默认'
const api = () => window.workbench
type ContextTarget = { kind: 'folder'; group: string } | { kind: 'host'; host: Host } | { kind: 'cloud'; host: TermiusHost } |
  { kind: 'vault' } | { kind: 'trash'; id: string; name: string }
type Context = { x: number; y: number; target: ContextTarget; previousFocus: HTMLElement | null }
type Submenu = '新建' | '排序' | '导入' | '导出'
type Edit = { kind: 'new'; parent: string } | { kind: 'rename' | 'delete'; item: LibraryItem; label: string }
export type QuickConnection = { host: Connection; source: Source }
type TermiusClipboardEntry = Pick<TermiusHost, 'id' | 'name'>
export type ConnectionClipboard = { source: 'local'; item: LibraryItem; move: boolean } |
  { source: 'termius'; entries: TermiusClipboardEntry[]; account: string;
    retry?: { folder: string; pending: TermiusClipboardEntry[] } }
type TermiusSelection = { account: string; ids: Set<string>; anchor: string }
const inFolder = (group: string, parent: string) => group === parent || group.startsWith(parent + ' / ')
const contextShortcut = (event: KeyboardEvent) => event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)

function localFolders(hosts: Host[], groups: string[]) {
  const root: FolderNode = { label: defaultLabel, path: '', hosts: [], folders: new Map() }
  const get = (group: string) => {
    let node = root
    for (const part of group.split(' / ').filter(Boolean)) {
      let child = node.folders.get(part)
      if (!child) {
        child = { label: part, path: node.path ? node.path + ' / ' + part : part, hosts: [], folders: new Map() }
        node.folders.set(part, child)
      }
      node = child
    }
    return node
  }
  groups.forEach(get)
  hosts.forEach(host => get(host.group).hosts.push(host))
  return root
}

export function ConnectionManager({ hosts, termius, sources, clip, pasting, onClip, onPaste, onClose, onNew, onImport, onImportSource,
  onImportText, onLocal, onTermius, onTermiusEdit, onTermiusTransfer, onVault, onEdit, onTrace, onChanged }: {
  hosts: Host[]; termius?: TermiusView; sources?: ImportSource[]; clip?: ConnectionClipboard; pasting: boolean
  onClip(value: ConnectionClipboard): void; onPaste(destination: string): Promise<{ library?: LibraryView; error?: string } | undefined>
  onClose(): void; onNew(group?: string): void; onImport(group: string): void; onImportText(group: string): void
  onImportSource(kind: 'folder' | 'backup', group: string, detectedPath?: string): Promise<ImportResult | null>
  onLocal(host: Host, keepOpen: boolean): void; onTermius(host: TermiusHost, keepOpen: boolean): void
  onTermiusEdit(host: TermiusHost): void
  onTermiusTransfer(transfer: TermiusTransfer, clipboard?: ConnectionClipboard): void
  onVault(): void; onEdit(host: Host): void; onTrace(host: string): void; onChanged(): Promise<unknown>
}) {
  useUiLanguage();
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<'all' | Source>('all')
  const [collapsed, setCollapsed] = useState(() => new Set<string>())
  const [selected, setSelected] = useState('')
  const [termiusSelection, setTermiusSelection] = useState<TermiusSelection>()
  const [library, setLibrary] = useState<LibraryView>({ groups: [], trash: [] })
  const [showTrash, setShowTrash] = useState(false)
  const [sortKey, setSortKey] = useState<'name' | 'host' | 'port' | 'username'>('name')
  const [descending, setDescending] = useState(false)
  const [context, setContext] = useState<Context>()
  const [submenu, setSubmenu] = useState<Submenu>()
  const contextPanel = useRef<HTMLDivElement>(null)
  const submenuPanel = useRef<HTMLDivElement>(null)
  const focusSubmenu = useRef(false)
  const [edit, setEdit] = useState<Edit>()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fail = (error: unknown) => setError(cleanError(error))
  useEffect(() => {
    let active = true
    const refresh = () => { void api().library().then(next => { if (active) setLibrary(next) }, error => { if (active) fail(error) }) }
    refresh(); window.addEventListener('ezshell-library-changed', refresh)
    return () => { active = false; window.removeEventListener('ezshell-library-changed', refresh) }
  }, [hosts])
  useEffect(() => {
    if (!context) return
    const outside = (event: PointerEvent) => { if (!(event.target instanceof Element && event.target.closest('.manager-context'))) setContext(undefined) }
    window.addEventListener('pointerdown', outside)
    return () => window.removeEventListener('pointerdown', outside)
  }, [context])
  useLayoutEffect(() => {
    const panel = contextPanel.current
    if (!context || !panel) return
    const position = () => {
      const margin = 6
      const fit = (start: number, size: number, limit: number) => Math.max(margin, Math.min(start, limit - size - margin))
      panel.style.left = fit(context.x, panel.offsetWidth, window.innerWidth) + 'px'
      panel.style.top = fit(context.y, panel.offsetHeight, window.innerHeight) + 'px'
      const flyout = submenuPanel.current
      const trigger = panel.querySelector('[aria-expanded="true"]')
      if (!flyout || !trigger) return
      const anchor = trigger.getBoundingClientRect()
      const bounds = panel.getBoundingClientRect()
      const right = bounds.right - 1
      const left = bounds.left - flyout.offsetWidth + 1
      flyout.style.left = fit(right + flyout.offsetWidth + margin <= window.innerWidth ? right : left,
        flyout.offsetWidth, window.innerWidth) + 'px'
      flyout.style.top = fit(anchor.top - 4, flyout.offsetHeight, window.innerHeight) + 'px'
    }
    position()
    if (submenu && focusSubmenu.current) {
      submenuPanel.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
      focusSubmenu.current = false
    }
    window.addEventListener('resize', position)
    return () => window.removeEventListener('resize', position)
  }, [context, submenu])
  useLayoutEffect(() => {
    if (context) contextPanel.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
  }, [context])
  const sort = (left: Connection, right: Connection) => (descending ? -1 : 1) *
    String(left[sortKey]).localeCompare(String(right[sortKey]), 'zh-CN', { numeric: true })
  const [closeOnConnect, setCloseOnConnect] = useState(() => localStorage.getItem('close-connection-manager') !== 'false')
  const term = query.trim().toLocaleLowerCase()
  const matches = (host: Connection) => [host.name, host.host, host.username, host.group, host.port]
    .some(value => String(value).toLocaleLowerCase().includes(term))
  const root = localFolders(hosts.filter(matches).sort(sort), library.groups.filter(group => !term || group.toLowerCase().includes(term)))
  const finalShellRoot = root.folders.get('FinalShell')
  root.folders.delete('FinalShell')
  const termiusAccount = termius?.email?.toLowerCase()
  const visibleScope = !termiusAccount && scope === 'termius' ? 'all' : scope
  const cloud = termiusAccount && visibleScope !== 'local'
  const cloudHosts = cloud ? termius?.hosts.filter(matches).sort(sort) ?? [] : []
  const cloudSelection = selected.startsWith('termius:') && termiusSelection?.account === termiusAccount
    ? termiusSelection : undefined
  const local = visibleScope !== 'termius'
  const currentGroup = selected.startsWith('folder:') ? selected.slice('folder:'.length) :
    hosts.find(host => 'local:' + host.id === selected)?.group ?? ''
  const groupExists = (group: string) => !group || library.groups.some(value => inFolder(value, group)) ||
    hosts.some(host => inFolder(host.group, group))
  const activeGroup = groupExists(currentGroup) ? currentGroup : ''
  const keys = (node: FolderNode): string[] => ['local:' + node.path, ...[...node.folders.values()].flatMap(keys)]
  const toggle = (key: string) => setCollapsed(previous => {
    const next = new Set(previous)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })
  const expanded = (key: string) => !!term || !collapsed.has(key)
  function openMenu(event: MouseEvent | KeyboardEvent, target: ContextTarget) {
    event.preventDefault(); event.stopPropagation(); setError('')
    const bounds = event.currentTarget.getBoundingClientRect()
    setSubmenu(undefined)
    focusSubmenu.current = false
    const previousFocus = context?.previousFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    const x = 'clientX' in event ? event.clientX : 0
    const y = 'clientY' in event ? event.clientY : 0
    if (target.kind === 'folder') setSelected('folder:' + target.group)
    setContext({ x: x || bounds.left + 12, y: y || bounds.bottom, target, previousFocus })
  }
  function openSubmenu(label: Submenu, focus: boolean) {
    if (focus && submenu === label) {
      submenuPanel.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
      return
    }
    focusSubmenu.current = focus
    setSubmenu(label)
  }
  function navigateMenu(event: KeyboardEvent<HTMLDivElement>) {
    if (!(event.target instanceof HTMLElement)) return
    const panel = event.target.closest('.manager-context-panel')
    if (event.key === 'Escape' || (event.key === 'ArrowLeft' && panel === submenuPanel.current)) {
      event.preventDefault(); event.stopPropagation()
      if (submenu) {
        contextPanel.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus()
        setSubmenu(undefined)
      } else {
        setContext(undefined)
        context?.previousFocus?.focus()
      }
    } else if (event.key === 'ArrowRight' && event.target.getAttribute('aria-haspopup') === 'menu') {
      event.preventDefault(); event.stopPropagation()
      event.target.click()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); event.stopPropagation()
      const items = [...panel?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []]
      const index = items.findIndex(item => item === event.target)
      if (panel === contextPanel.current) setSubmenu(undefined)
      items[(index + items.length + (event.key === 'ArrowDown' ? 1 : -1)) % items.length]?.focus()
    }
  }
  async function change(change: LibraryChange) {
    setLibrary(await api().changeLibrary(change))
    await onChanged()
  }
  function editItem(next: Edit) {
    setError('')
    setEdit(next); setName(next.kind === 'rename' ? next.label : '')
  }
  const run = (action: () => void | Promise<unknown>) => {
    setContext(undefined)
    context?.previousFocus?.focus({ preventScroll: true })
    void Promise.resolve().then(action).catch(fail)
  }
  function revealGroup(group: string) {
    setSelected('folder:' + group)
    setCollapsed(previous => new Set([...previous].filter(key => {
      if (!key.startsWith('local:')) return true
      const parent = key.slice('local:'.length)
      return !!parent && !inFolder(group, parent)
    })))
  }
  const folderHeader = (key: string, label: string, depth: number, target: ContextTarget, action?: () => void) =>
    <div className={'manager-folder' + (target.kind === 'folder' && selected === 'folder:' + target.group ? ' selected' : '')}
      style={{ paddingInlineStart: 8 + depth * 16 }} onContextMenu={event => openMenu(event, target)}>
    <button type="button" aria-expanded={expanded(key)} onClick={() => {
      if (target.kind === 'folder') setSelected('folder:' + target.group)
      else setSelected('')
      toggle(key)
    }} onKeyDown={event => { if (contextShortcut(event)) openMenu(event, target) }}>
      {expanded(key) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      {expanded(key) ? <FolderOpen size={16} /> : <Folder size={16} />}<strong>{uiText(label)}</strong>
    </button>
    {action && <button className="text-button manager-vault" type="button" onClick={action}><Cloud size={14} />{uiText("打开 Vault")}</button>}
  </div>

  function selectTermius(id: string, event?: MouseEvent) {
    if (!termiusAccount) return
    const extend = event?.ctrlKey || event?.metaKey
    const anchor = event?.shiftKey ? cloudSelection?.anchor : undefined
    const start = anchor ? cloudHosts.findIndex(host => host.id === anchor) : -1
    const end = cloudHosts.findIndex(host => host.id === id)
    const ids = new Set(extend ? cloudSelection?.ids : undefined)
    if (start >= 0 && end >= 0) {
      for (const host of cloudHosts.slice(Math.min(start, end), Math.max(start, end) + 1)) ids.add(host.id)
    } else if (extend && ids.has(id)) ids.delete(id)
    else ids.add(id)
    setTermiusSelection({ account: termiusAccount, ids, anchor: start >= 0 && anchor ? anchor : id })
    setSelected('termius:' + id)
  }

  function connectionRow(host: Connection, source: Source, depth: number, connect: () => void, edit?: () => void) {
    const key = source + ':' + host.id
    const target: ContextTarget = source === 'local' ? { kind: 'host', host: host as Host } : { kind: 'cloud', host: host as TermiusHost }
    const isSelected = source === 'termius' ? !!cloudSelection?.ids.has(host.id) : selected === key
    const contextMenu = (event: MouseEvent | KeyboardEvent) => {
      if (source === 'local') setSelected(key)
      else if (!isSelected) selectTermius(host.id)
      openMenu(event, target)
    }
    return <div key={key} className={'manager-row manager-columns' + (isSelected ? ' selected' : '')}
      onClick={source === 'termius' ? event => {
        if (event.target instanceof Element && !event.target.closest('.manager-row-actions')) selectTermius(host.id, event)
      } : undefined}
      onDoubleClick={event => { if (source === 'local' || !(event.ctrlKey || event.metaKey || event.shiftKey)) connect() }}
      onContextMenu={contextMenu}>
      <button className="manager-name" type="button" style={{ paddingInlineStart: 8 + depth * 16 }} aria-pressed={isSelected}
        onClick={source === 'local' ? () => setSelected(key) : undefined} onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); connect() }
          if (contextShortcut(event)) contextMenu(event)
        }}>
        <Server size={14} /><span title={host.name}>{host.name}</span>
      </button>
      <span className="mono" title={host.host}>{host.host}</span>
      <span className="mono">{host.port}</span><span title={host.username}>{host.username || '—'}</span>
      <div className="manager-row-actions">
        <button type="button" className="icon-button" title={'连接 ' + host.name} onClick={connect} onDoubleClick={event => event.stopPropagation()}><Monitor size={14} /></button>
        {edit && <button type="button" className="icon-button" title={'编辑 ' + host.name} onClick={edit} onDoubleClick={event => event.stopPropagation()}><Pencil size={14} /></button>}
      </div>
    </div>
  }

  const tree = (node: FolderNode, depth: number) => <section key={node.path}
    onContextMenu={event => openMenu(event, { kind: 'folder', group: node.path })}>
    {folderHeader('local:' + node.path, node.label, depth, { kind: 'folder', group: node.path })}
    {expanded('local:' + node.path) && <>
      {node.hosts.map(host => connectionRow(host, 'local', depth + 1, () => onLocal(host, !closeOnConnect), () => onEdit(host)))}
      {[...node.folders.values()].sort((a, b) => (sortKey === 'name' && descending ? -1 : 1) *
        a.label.localeCompare(b.label, 'zh-CN', { numeric: true })).map(child => tree(child, depth + 1))}
      {!node.hosts.length && !node.folders.size && <p className="manager-empty">{term ? uiText("没有匹配的本地连接。") : uiText("默认文件夹暂无连接。")}</p>}
    </>}
  </section>

  const menuTarget = context?.target
  const target = !termiusAccount && (menuTarget?.kind === 'cloud' || menuTarget?.kind === 'vault') ? undefined : menuTarget
  const cloudMenuHosts = target?.kind === 'cloud'
    ? cloudSelection?.ids.has(target.host.id) ? cloudHosts.filter(host => cloudSelection.ids.has(host.id)) : [target.host]
    : []
  const menuHost = target?.kind === 'host' ? target.host : cloudMenuHosts.length === 1 ? cloudMenuHosts[0] : undefined
  const menuItem: LibraryItem | undefined = target?.kind === 'host' ? { kind: 'host', id: target.host.id } :
    target?.kind === 'folder' && target.group ? { kind: 'folder', group: target.group } : undefined
  const group = target?.kind === 'folder' ? target.group : target?.kind === 'host' ? target.host.group : undefined
  const localClip = clip?.source === 'local' ? clip : undefined
  const copiedItem = localClip?.item
  const copiedHost = copiedItem?.kind === 'host' ? hosts.find(host => host.id === copiedItem.id) : undefined
  const copiedFolder = copiedItem?.kind === 'folder' ? copiedItem.group : undefined
  const cloudClip = clip?.source === 'termius' && clip.account === termiusAccount ? clip : undefined
  const copiedCloudLabel = cloudClip && (cloudClip.entries.length === 1 ? cloudClip.entries[0].name : `${cloudClip.entries.length} 个 Termius 连接`)
  const clipboardName = copiedCloudLabel ?? copiedHost?.name ??
    (copiedFolder && groupExists(copiedFolder) ? copiedFolder.split(' / ').at(-1) : undefined)
  const sourceGroup = copiedFolder ? copiedFolder.split(' / ').slice(0, -1).join(' / ') : copiedHost?.group
  const canPaste = group !== undefined && !!clipboardName && !pasting && (!localClip?.move || group !== sourceGroup) &&
    (!copiedFolder || !inFolder(group, copiedFolder))
  const label = menuHost?.name ?? (target?.kind === 'folder' ? target.group.split(' / ').at(-1) ?? defaultLabel : '')
  const cloudSource = menuItem ?? (target?.kind === 'folder' ? { kind: 'folder' as const, group: target.group } : undefined)
  const hasCloudSource = target?.kind === 'host' || (target?.kind === 'folder' &&
    hosts.some(host => !target.group || inFolder(host.group, target.group)))
  const canPasteToTermius = !!localClip && !localClip.move && !pasting &&
    (copiedHost || (copiedFolder && hosts.some(host => inFolder(host.group, copiedFolder))))
  const pasteToTermius = () => {
    if (localClip && clipboardName && canPasteToTermius) {
      onTermiusTransfer({ direction: 'to', source: localClip.item, label: clipboardName }, localClip)
    }
  }
  const importFromTermius = (folder: string, hostId?: string) => {
    revealGroup(folder)
    onTermiusTransfer({ direction: 'from', group: folder, hostId })
  }
  const option = (label: string, action: () => void | Promise<unknown>, disabled = false) =>
    <button type="button" role="menuitem" disabled={disabled} onClick={() => run(action)}>{uiText(label)}</button>
  const importSource = async (kind: 'folder' | 'backup', group: string, detectedPath?: string) => {
    if (await onImportSource(kind, group, detectedPath)) revealGroup(group)
  }
  const menus = group === undefined ? undefined : {
    新建: <>{option('SSH 连接', () => onNew(group))}{option('文件夹', () => editItem({ kind: 'new', parent: group }))}</>,
    排序: ([['name', '名称'], ['host', '主机'], ['port', '端口'], ['username', '用户']] as const)
      .map(([key, label]) => <button type="button" role="menuitem" key={key} onClick={() => run(() => {
        setDescending(sortKey === key ? !descending : false); setSortKey(key)
      })}>{uiText(label)}{sortKey === key ? descending ? ' ↓' : ' ↑' : ''}</button>),
    导入: <>{option('Workbench 备份…', () => importSource('backup', group))}
      {option('FinalShell 目录…', () => importSource('folder', group))}
      {sources?.[0] && option('本机 FinalShell', () => importSource('folder', group, sources[0].path))}
      {option('从文本…', () => { revealGroup(group); onImportText(group) })}
      {termiusAccount && option('从 Termius 导入…', () => importFromTermius(group))}</>,
    导出: <>{option('选中…', () => menuItem && api().exportWorkspace(menuItem), !menuItem)}
      {option('全部…', () => api().exportWorkspace())}</>,
  }

  return <Modal title={uiText("连接管理器")} onClose={onClose} wide className="connection-manager">
    <div className="manager-toolbar">
      <button className="muted-button" onClick={() => onNew(activeGroup)}><Plus size={15} />{uiText("新建连接")}</button>
      <button className="icon-button" title={uiText("新建文件夹")} onClick={() => editItem({ kind: 'new', parent: activeGroup })}><FolderPlus size={16} /></button>
      <button className="muted-button" title={uiText("导入连接")} onClick={() => onImport(activeGroup)}><FolderInput size={15} />{uiText("导入")}</button>
      <button className="icon-button" title={uiText("折叠全部文件夹")} onClick={() => setCollapsed(new Set([...keys(root), ...(finalShellRoot ? keys(finalShellRoot) : []), 'termius']))}><SquareMinus size={16} /></button>
      <button className="icon-button" title={uiText("展开全部文件夹")} onClick={() => setCollapsed(new Set())}><SquarePlus size={16} /></button>
      <div className="manager-search"><Search size={15} /><input data-initial-focus aria-label={uiText("搜索连接")} placeholder={uiText("名称、地址或用户名")}
        value={query} onChange={event => setQuery(event.target.value)} /></div>
      <select aria-label={uiText("筛选连接来源")} value={visibleScope} onChange={event => setScope(event.target.value as 'all' | Source)}>
        <option value="all">{uiText("全部")}</option><option value="local">{uiText("本地")}</option>{termius?.email && <option value="termius">Termius</option>}
      </select>
      <label className="manager-trash-toggle"><input type="checkbox" checked={showTrash} onChange={event => setShowTrash(event.target.checked)} />{uiText("显示已删除")}</label>
    </div>
    {!!sources?.length && <div className="manager-detected">
      <span>{uiText("已检测到本机 FinalShell 配置")}</span><button className="text-button" onClick={() => run(() => importSource('folder', '', sources[0].path))}>{uiText("导入到默认文件夹")}</button>
    </div>}
    {error && !edit && <p className="field-error" role="alert">{uiText(error)}</p>}
    <div className="manager-list" onContextMenu={event => {
      if (local) openMenu(event, { kind: 'folder', group: activeGroup })
    }}>
      <div className="manager-columns manager-header"><span>{uiText("名称")}</span><span>{uiText("主机")}</span><span>{uiText("端口")}</span><span>{uiText("用户")}</span><span /></div>
      {local && tree(root, 0)}
      {local && finalShellRoot && tree(finalShellRoot, 0)}
      {cloud && <section>
        {folderHeader('termius', 'Termius', 0, { kind: 'vault' }, onVault)}
        {expanded('termius') && (cloudHosts.length ? cloudHosts
          .map(host => connectionRow(host, 'termius', 1, () => onTermius(host, !closeOnConnect), () => onTermiusEdit(host))) :
          <p className="manager-empty">{term ? uiText("没有匹配的 Termius 连接。") : uiText("此 Vault 暂无连接。")}</p>)}
      </section>}
      {local && showTrash && <section className="manager-trash">
        <h3>{uiText("已删除")}</h3>
        {library.trash.map(item => <div key={item.id} onContextMenu={event => openMenu(event, { kind: 'trash', id: item.id, name: item.name })}>
          <span>{item.name} <small>{item.count}{uiText("个连接")}</small></span>
          <button className="text-button" onClick={() => run(() => change({ action: 'restore', id: item.id }))}>{uiText("恢复")}</button>
        </div>)}
        {!library.trash.length && <p className="manager-empty">{uiText("暂无已删除项目。")}</p>}
      </section>}
    </div>
    <footer className="manager-footer">
      <label><input type="checkbox" checked={closeOnConnect} onChange={event => {
        setCloseOnConnect(event.target.checked)
        localStorage.setItem('close-connection-manager', String(event.target.checked))
      }} />{uiText("连接后关闭窗口")}</label>
      {clipboardName && <span className="manager-clipboard" role="status" title={clipboardName}>
        {pasting ? uiText("正在粘贴…") : cloudClip?.retry ? uiText("还有 {0} 个连接待粘贴",[cloudClip.retry.pending.length]) : uiText("{0}「{1}」",[localClip?.move ? '已剪切' : '已复制',clipboardName])}</span>}
    </footer>
    {context && target && <div className="manager-context"
      onContextMenu={event => { event.preventDefault(); event.stopPropagation() }}
      onKeyDown={navigateMenu}>
      <div className="manager-context-panel" ref={contextPanel} role="menu" aria-label={uiText("连接管理操作")} onScroll={() => setSubmenu(undefined)}>
        <div role="group" onPointerEnter={() => setSubmenu(undefined)}>
          {target.kind === 'host' && <>
            {option('连接', () => onLocal(target.host, !closeOnConnect))}
            <div role="separator" className="manager-menu-divider" />
            {option('编辑', () => onEdit(target.host))}
          </>}
          {target.kind === 'cloud' && termiusAccount && <>
            {cloudMenuHosts.length === 1 && <>
              {option('连接', () => onTermius(target.host, !closeOnConnect))}
              {option('编辑', () => onTermiusEdit(cloudMenuHosts[0]))}
              <div role="separator" className="manager-menu-divider" />
            </>}
            {option('复制', () => onClip({ source: 'termius', account: termiusAccount,
              entries: cloudMenuHosts.map(({ id, name }) => ({ id, name })) }), !cloudMenuHosts.length)}
          </>}
          {menuItem && <>
            {option('重命名', () => editItem({ kind: 'rename', item: menuItem, label }))}
            <div role="separator" className="manager-menu-divider" />
            {option('复制', () => onClip({ source: 'local', item: menuItem, move: false }))}
            {option('剪切', () => onClip({ source: 'local', item: menuItem, move: true }))}
          </>}
          {group !== undefined && option('粘贴', async () => {
            const next = await onPaste(group)
            if (!next) return
            if (next.library) setLibrary(next.library)
            revealGroup(group)
            if (next.error) setError(next.error)
            await onChanged()
          }, !canPaste)}
          {termiusAccount && cloudSource && option('复制到 Termius…', () => onTermiusTransfer({ direction: 'to', source: cloudSource, label: label || '默认文件夹' }), !hasCloudSource)}
          {termiusAccount && (target.kind === 'vault' || (target.kind === 'folder' && !target.group)) &&
            option('粘贴到 Termius…', pasteToTermius, !canPasteToTermius)}
          {target.kind === 'cloud' && cloudMenuHosts.length === 1 && option('导入到默认文件夹…', () => importFromTermius('', target.host.id))}
          {menuItem && <>
            <div role="separator" className="manager-menu-divider" />
            {option('删除', () => editItem({ kind: 'delete', item: menuItem, label }))}
            <button type="button" role="menuitem" disabled>{uiText("恢复")}</button>
          </>}
          {target.kind === 'trash' && option('恢复', () => change({ action: 'restore', id: target.id }))}
          {menuHost && <>
            <div role="separator" className="manager-menu-divider" />
            {option('复制地址', () => api().copyRemotePath(menuHost.port === 22 ? menuHost.host : menuHost.host.includes(':') ?
              `[${menuHost.host}]:${menuHost.port}` : `${menuHost.host}:${menuHost.port}`))}
            {option('路由追踪', () => onTrace(menuHost.host))}
          </>}
          {(target.kind === 'cloud' || target.kind === 'vault') && option('打开 Termius Vault', onVault)}
        </div>
        {menus && <div className="manager-context-branches" role="group">
            {(Object.keys(menus) as Submenu[]).map(label =>
              <button key={uiText(label)} type="button" role="menuitem" aria-haspopup="menu" aria-expanded={submenu === label}
                onPointerEnter={event => { if (event.pointerType === 'mouse') openSubmenu(label, false) }}
                onClick={event => openSubmenu(label, event.detail === 0)}>
                {uiText(label)}<ChevronRight size={13} />
              </button>)}
        </div>}
      </div>
      {menus && submenu && <div ref={submenuPanel} role="menu" aria-label={submenu}
        className="manager-context-panel manager-context-submenu">{menus[submenu]}</div>}
    </div>}
    {edit && <Modal title={edit.kind === 'new' ? uiText("新建连接文件夹") : edit.kind === 'rename' ? uiText("重命名") : uiText("删除项目")}
      onClose={() => { if (!busy) { setEdit(undefined); setError('') } }}>
      <form onSubmit={event => {
        event.preventDefault()
        if (busy) return
        setBusy(true); setError('')
        const request: LibraryChange = edit.kind === 'new' ? { action: 'folder', parent: edit.parent, name } :
          edit.kind === 'rename' ? { action: 'rename', item: edit.item, name } : { action: 'delete', item: edit.item }
        void change(request).then(() => {
          if (edit.kind === 'new') revealGroup(edit.parent)
          setEdit(undefined)
        }).catch(fail).finally(() => setBusy(false))
      }}>
        {edit.kind === 'delete' ? <p>{uiText("将「")}{uiText(edit.label)}{uiText("」移入已删除项目？")}</p> : <label>{uiText("名称")}<input required maxLength={160} data-initial-focus value={name} onChange={event => setName(event.target.value)} /></label>}
        {error && <p className="field-error" role="alert">{uiText(error)}</p>}
        <div className="dialog-actions"><button type="button" className="muted-button" disabled={busy} onClick={() => { setEdit(undefined); setError('') }}>{uiText("取消")}</button>
          <button type="submit" className={edit.kind === 'delete' ? 'danger-button' : 'accent-button'} disabled={busy}>{edit.kind === 'delete' ? uiText("删除") : uiText("保存")}</button></div>
      </form>
    </Modal>}
  </Modal>
}

export function QuickConnect({ hosts, sources, onOpen, onClear, onManage, onLocal, onImport }: {
  hosts: QuickConnection[]; sources?: ImportSource[]; onOpen(connection: QuickConnection): void
  onClear(): void; onManage(): void; onLocal(): void; onImport(): void
}) {
  useUiLanguage();
  return <section className="quick-connect" aria-label={uiText("快速连接")}>
    <header><h2>{uiText("快速连接")}</h2><button className="text-button" disabled={!hosts.length} onClick={onClear}>{uiText("清空记录")}</button></header>
    {hosts.length ? <div className="quick-list">{hosts.map(connection => {
      const { host, source } = connection
      return <button type="button" key={source + ':' + host.id} onClick={() => onOpen(connection)}>
      <span><Server size={15} /><strong title={host.name}>{host.name}</strong></span>
      <span title={host.group || defaultLabel}>{host.group || (source === 'termius' ? 'Termius' : defaultLabel)}</span><span className="mono" title={host.username}>{host.username}</span>
    </button>})}</div> : <p className="muted quick-empty">{uiText("暂无快速连接记录。")}</p>}
    <div className="quick-actions">
      <button className="muted-button" onClick={onManage}><FolderOpen size={15} />{uiText("连接管理器")}</button>
      <button className="text-button" onClick={onLocal}><Monitor size={15} />{uiText("本地终端")}</button>
      {sources?.length ? <button className="text-button" onClick={onImport}><FolderInput size={15} />{uiText("导入本机 FinalShell")}</button> : null}
    </div>
  </section>
}
