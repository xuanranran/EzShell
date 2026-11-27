import { useEffect, useState, type MouseEvent } from 'react'
import { ChevronDown, ChevronRight, Cloud, Folder, FolderInput, FolderOpen, FolderPlus, Monitor, Pencil, Plus, Search, Server, SquareMinus, SquarePlus } from 'lucide-react'
import type { Host, ImportSource, LibraryChange, LibraryItem, LibraryView, TermiusHost, TermiusView } from '../shared/api'
import { Modal } from './app'
import { cleanError } from './terminal'

type Connection = Host | TermiusHost
type Source = 'local' | 'termius'
type FolderNode = { label: string; path: string; hosts: Host[]; folders: Map<string, FolderNode> }
const defaultLabel = '默认'
const api = () => window.workbench
type ContextTarget = { kind: 'folder'; group: string } | { kind: 'host'; host: Host } | { kind: 'cloud'; host: TermiusHost } |
  { kind: 'vault' } | { kind: 'trash'; id: string; name: string }
type Context = { x: number; y: number; target: ContextTarget }
type Edit = { kind: 'new'; parent: string } | { kind: 'rename' | 'delete'; item: LibraryItem; label: string }
export type QuickConnection = { host: Connection; source: Source }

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

export function ConnectionManager({ hosts, termius, sources, onClose, onNew, onImport, onLocal, onTermius, onVault, onEdit, onTrace, onChanged }: {
  hosts: Host[]; termius?: TermiusView; sources?: ImportSource[]
  onClose(): void; onNew(group?: string): void; onImport(): void
  onLocal(host: Host, keepOpen: boolean): void; onTermius(host: TermiusHost, keepOpen: boolean): void
  onVault(): void; onEdit(host: Host): void; onTrace(host: string): void; onChanged(): Promise<unknown>
}) {
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<'all' | Source>('all')
  const [collapsed, setCollapsed] = useState(() => new Set<string>())
  const [selected, setSelected] = useState('')
  const [library, setLibrary] = useState<LibraryView>({ groups: [], trash: [] })
  const [showTrash, setShowTrash] = useState(false)
  const [sortKey, setSortKey] = useState<'name' | 'host' | 'port' | 'username'>('name')
  const [descending, setDescending] = useState(false)
  const [context, setContext] = useState<Context>()
  const [clip, setClip] = useState<{ item: LibraryItem; move: boolean }>()
  const [edit, setEdit] = useState<Edit>()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fail = (error: unknown) => setError(cleanError(error))
  useEffect(() => { void api().library().then(setLibrary).catch(fail) }, [])
  useEffect(() => {
    if (!context) return
    const outside = (event: PointerEvent) => { if (!(event.target instanceof Element && event.target.closest('.manager-context'))) setContext(undefined) }
    window.addEventListener('pointerdown', outside)
    return () => window.removeEventListener('pointerdown', outside)
  }, [context])
  const sort = (left: Connection, right: Connection) => (descending ? -1 : 1) *
    String(left[sortKey]).localeCompare(String(right[sortKey]), 'zh-CN', { numeric: true })
  const [closeOnConnect, setCloseOnConnect] = useState(() => localStorage.getItem('close-connection-manager') !== 'false')
  const term = query.trim().toLocaleLowerCase()
  const matches = (host: Connection) => [host.name, host.host, host.username, host.group, host.port]
    .some(value => String(value).toLocaleLowerCase().includes(term))
  const root = localFolders(hosts.filter(matches).sort(sort), library.groups.filter(group => !term || group.toLowerCase().includes(term)))
  const visibleScope = !termius?.email && scope === 'termius' ? 'all' : scope
  const cloud = termius?.email && visibleScope !== 'local'
  const cloudHosts = cloud ? termius.hosts.filter(matches).sort(sort) : []
  const local = visibleScope !== 'termius'
  const keys = (node: FolderNode): string[] => ['local:' + node.path, ...[...node.folders.values()].flatMap(keys)]
  const toggle = (key: string) => setCollapsed(previous => {
    const next = new Set(previous)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })
  const expanded = (key: string) => !!term || !collapsed.has(key)
  function openMenu(event: MouseEvent, target: ContextTarget) {
    event.preventDefault(); event.stopPropagation(); setError('')
    const bounds = event.currentTarget.getBoundingClientRect()
    setContext({ x: Math.max(4, Math.min(event.clientX || bounds.left + 12, window.innerWidth - 212)),
      y: Math.max(4, Math.min(event.clientY || bounds.bottom, window.innerHeight - 355)), target })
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
    void Promise.resolve().then(action).catch(fail)
  }
  const folderHeader = (key: string, label: string, depth: number, target: ContextTarget, action?: () => void) =>
    <div className="manager-folder" style={{ paddingInlineStart: 8 + depth * 16 }} onContextMenu={event => openMenu(event, target)}>
    <button type="button" aria-expanded={expanded(key)} onClick={() => toggle(key)}>
      {expanded(key) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      {expanded(key) ? <FolderOpen size={16} /> : <Folder size={16} />}<strong>{label}</strong>
    </button>
    {action && <button className="text-button manager-vault" type="button" onClick={action}><Cloud size={14} /> 打开 Vault</button>}
  </div>

  function connectionRow(host: Connection, source: Source, depth: number, connect: () => void, edit?: () => void) {
    const key = source + ':' + host.id
    const target: ContextTarget = source === 'local' ? { kind: 'host', host: host as Host } : { kind: 'cloud', host: host as TermiusHost }
    return <div key={key} className={'manager-row manager-columns' + (selected === key ? ' selected' : '')} onDoubleClick={connect}
      onContextMenu={event => { setSelected(key); openMenu(event, target) }}>
      <button className="manager-name" type="button" style={{ paddingInlineStart: 8 + depth * 16 }} aria-pressed={selected === key}
        onClick={() => setSelected(key)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); connect() } }}>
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

  const tree = (node: FolderNode, depth: number) => <section key={node.path}>
    {folderHeader('local:' + node.path, node.label, depth, { kind: 'folder', group: node.path })}
    {expanded('local:' + node.path) && <>
      {node.hosts.map(host => connectionRow(host, 'local', depth + 1, () => onLocal(host, !closeOnConnect), () => onEdit(host)))}
      {[...node.folders.values()].sort((a, b) => a.label.localeCompare(b.label, 'zh-CN')).map(child => tree(child, depth + 1))}
      {!node.hosts.length && !node.folders.size && <p className="manager-empty">{term ? '没有匹配的本地连接。' : '默认文件夹暂无连接。'}</p>}
    </>}
  </section>

  const target = context?.target
  const menuHost = target?.kind === 'host' || target?.kind === 'cloud' ? target.host : undefined
  const menuItem: LibraryItem | undefined = target?.kind === 'host' ? { kind: 'host', id: target.host.id } :
    target?.kind === 'folder' && target.group ? { kind: 'folder', group: target.group } : undefined
  const group = target?.kind === 'folder' ? target.group : target?.kind === 'host' ? target.host.group : undefined
  const label = menuHost?.name ?? (target?.kind === 'folder' ? target.group.split(' / ').at(-1) ?? defaultLabel : '')
  const option = (label: string, action: () => void | Promise<unknown>, disabled = false) =>
    <button type="button" role="menuitem" disabled={disabled} onClick={() => run(action)}>{label}</button>

  return <Modal title="连接管理器" onClose={onClose} wide className="connection-manager">
    <div className="manager-toolbar">
      <button className="muted-button" onClick={() => onNew()}><Plus size={15} /> 新建连接</button>
      <button className="icon-button" title="新建文件夹" onClick={() => editItem({ kind: 'new', parent: '' })}><FolderPlus size={16} /></button>
      <button className="muted-button" title="导入连接" onClick={onImport}><FolderInput size={15} /> 导入</button>
      <button className="icon-button" title="折叠全部文件夹" onClick={() => setCollapsed(new Set([...keys(root), 'termius']))}><SquareMinus size={16} /></button>
      <button className="icon-button" title="展开全部文件夹" onClick={() => setCollapsed(new Set())}><SquarePlus size={16} /></button>
      <div className="manager-search"><Search size={15} /><input data-initial-focus aria-label="搜索连接" placeholder="名称、地址或用户名"
        value={query} onChange={event => setQuery(event.target.value)} /></div>
      <select aria-label="筛选连接来源" value={visibleScope} onChange={event => setScope(event.target.value as 'all' | Source)}>
        <option value="all">全部</option><option value="local">本地</option>{termius?.email && <option value="termius">Termius</option>}
      </select>
      <label className="manager-trash-toggle"><input type="checkbox" checked={showTrash} onChange={event => setShowTrash(event.target.checked)} />显示已删除</label>
    </div>
    {!!sources?.length && <div className="manager-detected">
      <span>已检测到本机 FinalShell 配置</span><button className="text-button" onClick={onImport}>导入到默认文件夹</button>
    </div>}
    {error && !edit && <p className="field-error" role="alert">{error}</p>}
    <div className="manager-list" onContextMenu={event => openMenu(event, { kind: 'folder', group: '' })}>
      <div className="manager-columns manager-header"><span>名称</span><span>主机</span><span>端口</span><span>用户</span><span /></div>
      {local && tree(root, 0)}
      {cloud && <section>
        {folderHeader('termius', 'Termius', 0, { kind: 'vault' }, onVault)}
        {expanded('termius') && (cloudHosts.length ? cloudHosts
          .map(host => connectionRow(host, 'termius', 1, () => onTermius(host, !closeOnConnect))) :
          <p className="manager-empty">{term ? '没有匹配的 Termius 连接。' : '此 Vault 暂无连接。'}</p>)}
      </section>}
      {local && showTrash && <section className="manager-trash">
        <h3>已删除</h3>
        {library.trash.map(item => <div key={item.id} onContextMenu={event => openMenu(event, { kind: 'trash', id: item.id, name: item.name })}>
          <span>{item.name} <small>{item.count} 个连接</small></span>
          <button className="text-button" onClick={() => run(() => change({ action: 'restore', id: item.id }))}>恢复</button>
        </div>)}
        {!library.trash.length && <p className="manager-empty">暂无已删除项目。</p>}
      </section>}
    </div>
    <footer className="manager-footer">
      <label><input type="checkbox" checked={closeOnConnect} onChange={event => {
        setCloseOnConnect(event.target.checked)
        localStorage.setItem('close-connection-manager', String(event.target.checked))
      }} />连接后关闭窗口</label>
      {!termius?.email && <button className="text-button" onClick={onVault}><Cloud size={15} /> 登录 Termius</button>}
    </footer>
    {context && target && <div className="manager-context" role="menu" aria-label="连接管理操作" style={{ left: context.x, top: context.y }}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation() }}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setContext(undefined) } }}>
      {target.kind === 'host' && <>
        {option('连接', () => onLocal(target.host, !closeOnConnect))}
        {option('编辑', () => onEdit(target.host))}
      </>}
      {target.kind === 'cloud' && option('连接', () => onTermius(target.host, !closeOnConnect))}
      {menuItem && <>
        {option('重命名', () => editItem({ kind: 'rename', item: menuItem, label }))}
        {option('复制', () => setClip({ item: menuItem, move: false }))}
        {option('剪切', () => setClip({ item: menuItem, move: true }))}
      </>}
      {group !== undefined && option('粘贴', async () => {
        if (!clip) return
        await change({ action: 'paste', item: clip.item, move: clip.move, parent: group })
        if (clip.move) setClip(undefined)
      }, !clip)}
      {menuItem && option('删除', () => editItem({ kind: 'delete', item: menuItem, label }))}
      {target.kind === 'trash' && option('恢复', () => change({ action: 'restore', id: target.id }))}
      {menuHost && <>
        {option('复制地址', () => api().copyRemotePath(menuHost.port === 22 ? menuHost.host : menuHost.host.includes(':') ?
          `[${menuHost.host}]:${menuHost.port}` : `${menuHost.host}:${menuHost.port}`))}
        {option('路由追踪', () => onTrace(menuHost.host))}
      </>}
      {(target.kind === 'cloud' || target.kind === 'vault') && option('打开 Termius Vault', onVault)}
      {group !== undefined && <>
        <details><summary>新建</summary>{option('SSH 连接', () => onNew(group))}{option('文件夹', () => editItem({ kind: 'new', parent: group }))}</details>
        <details><summary>排序</summary>{([['name', '名称'], ['host', '主机'], ['port', '端口'], ['username', '用户']] as const)
          .map(([key, label]) => <button type="button" role="menuitem" key={key} onClick={() => run(() => {
            setDescending(sortKey === key ? !descending : false); setSortKey(key)
          })}>{label}{sortKey === key ? descending ? ' ↓' : ' ↑' : ''}</button>)}</details>
        {option('导入连接…', onImport)}
        {option(menuItem ? '导出所选…' : '导出全部…', () => api().exportWorkspace(menuItem))}
      </>}
    </div>}
    {edit && <Modal title={edit.kind === 'new' ? '新建连接文件夹' : edit.kind === 'rename' ? '重命名' : '删除项目'}
      onClose={() => { if (!busy) { setEdit(undefined); setError('') } }}>
      <form onSubmit={event => {
        event.preventDefault()
        if (busy) return
        setBusy(true); setError('')
        const request: LibraryChange = edit.kind === 'new' ? { action: 'folder', parent: edit.parent, name } :
          edit.kind === 'rename' ? { action: 'rename', item: edit.item, name } : { action: 'delete', item: edit.item }
        void change(request).then(() => setEdit(undefined)).catch(fail).finally(() => setBusy(false))
      }}>
        {edit.kind === 'delete' ? <p>将「{edit.label}」移入已删除项目？</p> :
          <label>名称<input required maxLength={160} data-initial-focus value={name} onChange={event => setName(event.target.value)} /></label>}
        {error && <p className="field-error" role="alert">{error}</p>}
        <div className="dialog-actions"><button type="button" className="muted-button" disabled={busy} onClick={() => { setEdit(undefined); setError('') }}>取消</button>
          <button type="submit" className={edit.kind === 'delete' ? 'danger-button' : 'accent-button'} disabled={busy}>{edit.kind === 'delete' ? '删除' : '保存'}</button></div>
      </form>
    </Modal>}
  </Modal>
}

export function QuickConnect({ hosts, sources, onOpen, onClear, onManage, onLocal, onImport }: {
  hosts: QuickConnection[]; sources?: ImportSource[]; onOpen(connection: QuickConnection): void
  onClear(): void; onManage(): void; onLocal(): void; onImport(): void
}) {
  return <section className="quick-connect" aria-label="快速连接">
    <header><h2>快速连接</h2><button className="text-button" disabled={!hosts.length} onClick={onClear}>清空记录</button></header>
    {hosts.length ? <div className="quick-list">{hosts.map(connection => {
      const { host, source } = connection
      return <button type="button" key={source + ':' + host.id} onClick={() => onOpen(connection)}>
      <span><Server size={15} /><strong title={host.name}>{host.name}</strong></span>
      <span title={host.group || defaultLabel}>{host.group || (source === 'termius' ? 'Termius' : defaultLabel)}</span><span className="mono" title={host.username}>{host.username}</span>
    </button>})}</div> : <p className="muted quick-empty">暂无快速连接记录。</p>}
    <div className="quick-actions">
      <button className="muted-button" onClick={onManage}><FolderOpen size={15} /> 连接管理器</button>
      <button className="text-button" onClick={onLocal}><Monitor size={15} /> 本地终端</button>
      {sources?.length ? <button className="text-button" onClick={onImport}><FolderInput size={15} /> 导入本机 FinalShell</button> : null}
    </div>
  </section>
}
