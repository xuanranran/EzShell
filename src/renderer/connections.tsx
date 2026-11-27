import { useState } from 'react'
import { ChevronDown, ChevronRight, Cloud, Folder, FolderInput, FolderOpen, Monitor, Pencil, Plus, Search, Server, SquareMinus, SquarePlus } from 'lucide-react'
import type { Host, ImportSource, TermiusHost, TermiusView } from '../shared/api'
import { Modal } from './app'

type Connection = Host | TermiusHost
type Source = 'local' | 'termius'
type FolderNode = { label: string; path: string; hosts: Host[]; folders: Map<string, FolderNode> }
const defaultLabel = '默认'
const byName = (left: Connection, right: Connection) => left.name.localeCompare(right.name, 'zh-CN', { numeric: true })

function localFolders(hosts: Host[]) {
  const root: FolderNode = { label: defaultLabel, path: '', hosts: [], folders: new Map() }
  for (const host of [...hosts].sort(byName)) {
    let node = root
    for (const part of host.group.split(' / ').filter(Boolean)) {
      let child = node.folders.get(part)
      if (!child) {
        child = { label: part, path: node.path ? node.path + ' / ' + part : part, hosts: [], folders: new Map() }
        node.folders.set(part, child)
      }
      node = child
    }
    node.hosts.push(host)
  }
  return root
}

export function ConnectionManager({ hosts, termius, sources, onClose, onNew, onImport, onLocal, onTermius, onVault, onEdit }: {
  hosts: Host[]; termius?: TermiusView; sources?: ImportSource[]
  onClose(): void; onNew(): void; onImport(): void
  onLocal(host: Host, keepOpen: boolean): void; onTermius(host: TermiusHost, keepOpen: boolean): void
  onVault(): void; onEdit(host: Host): void
}) {
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<'all' | Source>('all')
  const [collapsed, setCollapsed] = useState(() => new Set<string>())
  const [selected, setSelected] = useState('')
  const [closeOnConnect, setCloseOnConnect] = useState(() => localStorage.getItem('close-connection-manager') !== 'false')
  const term = query.trim().toLocaleLowerCase()
  const matches = (host: Connection) => [host.name, host.host, host.username, host.group, host.port]
    .some(value => String(value).toLocaleLowerCase().includes(term))
  const root = localFolders(hosts.filter(matches))
  const visibleScope = !termius?.email && scope === 'termius' ? 'all' : scope
  const cloud = termius?.email && visibleScope !== 'local'
  const cloudHosts = cloud ? termius.hosts.filter(matches).sort(byName) : []
  const local = visibleScope !== 'termius'
  const keys = (node: FolderNode): string[] => ['local:' + node.path, ...[...node.folders.values()].flatMap(keys)]
  const toggle = (key: string) => setCollapsed(previous => {
    const next = new Set(previous)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })
  const expanded = (key: string) => !!term || !collapsed.has(key)
  const folderHeader = (key: string, label: string, depth: number, action?: () => void) => <div className="manager-folder" style={{ paddingInlineStart: 8 + depth * 16 }}>
    <button type="button" aria-expanded={expanded(key)} onClick={() => toggle(key)}>
      {expanded(key) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      {expanded(key) ? <FolderOpen size={16} /> : <Folder size={16} />}<strong>{label}</strong>
    </button>
    {action && <button className="text-button manager-vault" type="button" onClick={action}><Cloud size={14} /> 打开 Vault</button>}
  </div>

  function connectionRow(host: Connection, source: Source, depth: number, connect: () => void, edit?: () => void) {
    const key = source + ':' + host.id
    return <div key={key} className={'manager-row manager-columns' + (selected === key ? ' selected' : '')} onDoubleClick={connect}>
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
    {folderHeader('local:' + node.path, node.label, depth)}
    {expanded('local:' + node.path) && <>
      {node.hosts.map(host => connectionRow(host, 'local', depth + 1, () => onLocal(host, !closeOnConnect), () => onEdit(host)))}
      {[...node.folders.values()].sort((a, b) => a.label.localeCompare(b.label, 'zh-CN')).map(child => tree(child, depth + 1))}
      {!node.hosts.length && !node.folders.size && <p className="manager-empty">{term ? '没有匹配的本地连接。' : '默认文件夹暂无连接。'}</p>}
    </>}
  </section>

  return <Modal title="连接管理器" onClose={onClose} wide className="connection-manager">
    <div className="manager-toolbar">
      <button className="muted-button" onClick={onNew}><Plus size={15} /> 新建连接</button>
      <button className="muted-button" title="导入连接" onClick={onImport}><FolderInput size={15} /> 导入</button>
      <button className="icon-button" title="折叠全部文件夹" onClick={() => setCollapsed(new Set([...keys(root), 'termius']))}><SquareMinus size={16} /></button>
      <button className="icon-button" title="展开全部文件夹" onClick={() => setCollapsed(new Set())}><SquarePlus size={16} /></button>
      <div className="manager-search"><Search size={15} /><input data-initial-focus aria-label="搜索连接" placeholder="名称、地址或用户名"
        value={query} onChange={event => setQuery(event.target.value)} /></div>
      <select aria-label="筛选连接来源" value={visibleScope} onChange={event => setScope(event.target.value as 'all' | Source)}>
        <option value="all">全部</option><option value="local">本地</option>{termius?.email && <option value="termius">Termius</option>}
      </select>
    </div>
    {!!sources?.length && <div className="manager-detected">
      <span>已检测到本机 FinalShell 配置</span><button className="text-button" onClick={onImport}>导入到默认文件夹</button>
    </div>}
    <div className="manager-list">
      <div className="manager-columns manager-header"><span>名称</span><span>主机</span><span>端口</span><span>用户</span><span /></div>
      {local && tree(root, 0)}
      {cloud && <section>
        {folderHeader('termius', 'Termius', 0, onVault)}
        {expanded('termius') && (cloudHosts.length ? cloudHosts
          .map(host => connectionRow(host, 'termius', 1, () => onTermius(host, !closeOnConnect))) :
          <p className="manager-empty">{term ? '没有匹配的 Termius 连接。' : '此 Vault 暂无连接。'}</p>)}
      </section>}
    </div>
    <footer className="manager-footer">
      <label><input type="checkbox" checked={closeOnConnect} onChange={event => {
        setCloseOnConnect(event.target.checked)
        localStorage.setItem('close-connection-manager', String(event.target.checked))
      }} />连接后关闭窗口</label>
      {!termius?.email && <button className="text-button" onClick={onVault}><Cloud size={15} /> 登录 Termius</button>}
    </footer>
  </Modal>
}

export function QuickConnect({ hosts, sources, onOpen, onClear, onManage, onLocal, onImport }: {
  hosts: Host[]; sources?: ImportSource[]; onOpen(host: Host): void
  onClear(): void; onManage(): void; onLocal(): void; onImport(): void
}) {
  return <section className="quick-connect" aria-label="快速连接">
    <header><h2>快速连接</h2><button className="text-button" disabled={!hosts.length} onClick={onClear}>清空记录</button></header>
    {hosts.length ? <div className="quick-list">{hosts.map(host => <button type="button" key={host.id} onClick={() => onOpen(host)}>
      <span><Server size={15} /><strong title={host.name}>{host.name}</strong></span>
      <span title={host.group || defaultLabel}>{host.group || defaultLabel}</span><span className="mono" title={host.username}>{host.username}</span>
    </button>)}</div> : <p className="muted quick-empty">暂无快速连接记录。</p>}
    <div className="quick-actions">
      <button className="muted-button" onClick={onManage}><FolderOpen size={15} /> 连接管理器</button>
      <button className="text-button" onClick={onLocal}><Monitor size={15} /> 本地终端</button>
      {sources?.length ? <button className="text-button" onClick={onImport}><FolderInput size={15} /> 导入本机 FinalShell</button> : null}
    </div>
  </section>
}
