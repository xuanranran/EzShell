import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, ArrowUp, ArrowUpToLine, ChevronDown, ChevronRight, Folder, FolderPlus, RefreshCw, Search } from 'lucide-react'
import type { Directory, FileEntry, FileMenuAction, Transfer } from '../shared/api'
import { Modal } from './app'
import type { FileOpen } from './inspector'
import { cleanError } from './terminal'
import { LocalFiles } from './desktop-files'
import { SystemFileIcon } from './system-file-icon'

const api = () => window.workbench
const join = (folder: string, name: string) => (folder === '/' ? '' : folder) + '/' + name
const parent = (folder: string) => folder.replace(/\/[^/]+\/?$/, '') || '/'
type EditAction = { kind: 'mkdir' | 'createFile' | 'rename' | 'delete' | 'recursive' | 'permissions'; path: string; entry?: FileEntry }
type SortKey = 'name' | 'size' | 'type' | 'modified' | 'mode' | 'owner'

const columns: [SortKey, string][] = [['name', '文件名'], ['size', '大小'], ['type', '类型'], ['modified', '修改时间'], ['mode', '权限'], ['owner', '用户 / 用户组']]
const actionTitles = { mkdir: '新建文件夹', createFile: '新建文件', rename: '重命名', delete: '删除远程项目', recursive: '递归删除文件夹', permissions: '修改文件权限' }
const permissionGroups = [['所有者', 6], ['组', 3], ['其他', 0]] as const
const permissionBits = [['读取', 4], ['写入', 2], ['执行', 1]] as const

function typeName(entry: FileEntry) {
  if (entry.kind === 'directory') return '文件夹'
  if (entry.kind === 'link') return '符号链接'
  const extension = entry.name.split('.').at(-1)
  return entry.name.includes('.') && extension && extension.length <= 14 ? `${extension.toUpperCase()} 文件` : '文件'
}

function permissions(entry: FileEntry) {
  if (entry.mode === undefined) return '—'
  const mode = entry.mode
  const chars = Array.from('rwxrwxrwx', (letter, i) => mode & (1 << (8 - i)) ? letter : '-')
  if (mode & 0o4000) chars[2] = chars[2] === 'x' ? 's' : 'S'
  if (mode & 0o2000) chars[5] = chars[5] === 'x' ? 's' : 'S'
  if (mode & 0o1000) chars[8] = chars[8] === 'x' ? 't' : 'T'
  return (entry.kind === 'directory' ? 'd' : entry.kind === 'link' ? 'l' : '-') + chars.join('')
}

const owner = (file: FileEntry) => `${file.user ?? '—'} / ${file.group ?? '—'}`
function bytes(size: number) {
  if (!Number.isFinite(size)) return '—'
  const unit = size > 0 ? Math.min(4, Math.max(0, Math.floor(Math.log(size) / Math.log(1024)))) : 0
  return `${Number((size / 1024 ** unit).toFixed(unit ? 1 : 0))} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit]}`
}

export function Files({ id, cwd, onProblem, onEdit }: { id: string; cwd?: string; onProblem(error: unknown): void; onEdit(file: FileOpen): void }) {
  const [directory, setDirectory] = useState<Directory>()
  const [typed, setTyped] = useState('.')
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [transfer, setTransfer] = useState<Transfer>()
  const [uploadTarget, setUploadTarget] = useState<string>()
  const [action, setAction] = useState<EditAction>()
  const [name, setName] = useState('')
  const [mode, setMode] = useState<number>()
  const [following, setFollowing] = useState(false)
  const [external, setExternal] = useState<{ handle: string; path: string }>()
  const [error, setError] = useState('')
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({ key: 'name', descending: false })
  const [tree, setTree] = useState<Record<string, string[]>>({})
  const [open, setOpen] = useState(() => new Set(['/']))
  const expanding = useRef(new Set<string>())
  const request = useRef(0)
  const current = directory?.path

  async function enter(path: string) {
    const sequence = ++request.current
    setBusy(true)
    setError('')
    try {
      const result = await api().directory(id, path)
      if (sequence !== request.current) return
      setDirectory(result)
      setTyped(result.path)
      setSelected(undefined)
      cacheBranch(result)
    } catch (error) {
      if (sequence === request.current) setError(cleanError(error))
    } finally { if (sequence === request.current) setBusy(false) }
  }

  function cacheBranch(result: Directory, key = result.path) {
    setTree(previous => ({ ...previous, [key]: result.entries.filter(item => item.kind === 'directory').map(item => item.name) }))
  }

  async function branch(path: string) {
    if (expanding.current.has(path)) return
    expanding.current.add(path)
    try { cacheBranch(await api().directory(id, path), path) }
    catch (error) { onProblem(error) }
    finally { expanding.current.delete(path) }
  }

  useEffect(() => { void enter('.'); void branch('/') }, [id])
  useEffect(() => api().onTransfer(event => { if (event.sessionId === id) setTransfer(event) }), [id])
  useEffect(() => { if (following && cwd && cwd !== current) void enter(cwd) }, [cwd, following])
  useEffect(() => {
    if (!current?.startsWith('/') || current === '/') return
    const visible: string[] = []
    for (let up = parent(current); up !== '/'; up = parent(up)) visible.push(up)
    if (!visible.length) return
    setOpen(previous => new Set([...previous, ...visible]))
    for (const item of visible) if (!Object.hasOwn(tree, item)) void branch(item)
  }, [current])

  function openItem(entry: FileEntry, path: string) {
    if (entry.kind === 'file') void api().readFile(id, path).then(file => onEdit({ ...file, id })).catch(onProblem)
    else void enter(path)
  }

  async function menu(entry?: FileEntry, folder = current) {
    if (!folder || busy) return
    const path = entry ? join(folder, entry.name) : folder
    if (entry) setSelected(entry.name)
    try {
      const picked = await api().fileMenu(entry?.kind)
      if (picked) await applyMenu(picked, folder, path, entry)
    } catch (error) { onProblem(error) }
  }

  async function applyMenu(picked: FileMenuAction, folder: string, path: string, entry?: FileEntry) {
    switch (picked) {
      case 'refresh': await enter(folder); break
      case 'open': case 'text': if (entry) openItem(entry, path); break
      case 'copy': await api().copyRemotePath(path); break
      case 'download':
        if (entry?.kind === 'directory') await api().archive(id, path)
        else if (entry) await api().download(id, path)
        break
      case 'archive': await api().archive(id, path); break
      case 'upload': setUploadTarget(entry?.kind === 'directory' ? path : folder); break
      case 'editor': await api().chooseEditor(); break
      case 'system': await api().openRemote(id, path, 'system'); break
      case 'external': {
        const handle = await api().openRemote(id, path, 'external')
        if (handle) setExternal({ handle, path })
        break
      }
      default:
        setName(picked === 'rename' ? entry?.name ?? '' : '')
        setMode(entry?.mode === undefined ? undefined : entry.mode & 0o7777)
        setAction({ kind: picked, path: picked === 'mkdir' || picked === 'createFile' ? folder : path, entry })
    }
  }

  async function mutate() {
    if (!action || busy) return
    setBusy(true)
    try {
      const { kind, path, entry } = action
      if (kind === 'mkdir') await api().mkdir(id, path, name)
      else if (kind === 'createFile') await api().createFile(id, path, name)
      else if (kind === 'rename' && entry) await api().rename(id, parent(path), entry.name, name)
      else if (kind === 'permissions') {
        if (mode === undefined) return
        await api().chmod(id, path, mode)
      }
      else if (kind === 'recursive') await api().removeTree(id, path)
      else if (kind === 'delete' && entry) await api().removeFile(id, path, entry.kind === 'directory')
      setAction(undefined)
      await enter(kind === 'mkdir' || kind === 'createFile' ? path : parent(path))
    } catch (error) { onProblem(error) }
    finally { setBusy(false) }
  }

  async function finishExternal(save: boolean) {
    if (!external || busy) return
    setBusy(true)
    try { await api().finishExternal(external.handle, save); setExternal(undefined); if (save && current) await enter(current) }
    catch (error) { onProblem(error) }
    finally { setBusy(false) }
  }

  function treeNode(path: string, label: string, depth: number) {
    const expanded = open.has(path)
    return <div key={path}>
      <div className={path === current ? 'tree-node current' : 'tree-node'} style={{ paddingLeft: `${depth * 12}px` }}
        onContextMenu={event => {
          event.preventDefault()
          if (path === '/') void menu(undefined, '/')
          else void menu({ name: label, kind: 'directory', size: 0, modified: 0 }, parent(path))
        }}>
        <button title={expanded ? '折叠' : '展开'} aria-expanded={expanded} className="tree-expand" onClick={() => {
          setOpen(previous => { const next = new Set(previous); if (expanded) next.delete(path); else next.add(path); return next })
          if (!expanded && !Object.hasOwn(tree, path)) void branch(path)
        }}>{expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</button>
        <button className="tree-label" title={path} aria-current={path === current ? 'true' : undefined} onClick={() => void enter(path)}>
          <SystemFileIcon name={label} kind="directory" opened={expanded} /><span>{label}</span>
        </button>
      </div>
      {depth < 24 && expanded && tree[path]?.map(child => treeNode(join(path, child), child, depth + 1))}
    </div>
  }

  const entries = directory?.entries.filter(entry => entry.name.toLowerCase().includes(search.trim().toLowerCase())).sort((a, b) => {
    const dirs = Number(b.kind === 'directory') - Number(a.kind === 'directory')
    if (dirs) return dirs
    const val = (file: FileEntry) => sort.key === 'type' ? typeName(file) : sort.key === 'owner' ? owner(file) : file[sort.key] ?? ''
    const left = val(a), right = val(b)
    const order = typeof left === 'number' && typeof right === 'number' ? left - right : String(left).localeCompare(String(right), undefined, { numeric: true })
    return order * (sort.descending ? -1 : 1)
  })
  const info = directory?.entries.find(entry => entry.name === selected)
  const deleting = action?.kind === 'delete' || action?.kind === 'recursive'

  return <div className="files-pane">
    <div className="file-tools">
      <form className="remote-path" onSubmit={event => { event.preventDefault(); void enter(typed) }}><Folder size={14} />
        <input className="mono" aria-label="远程目录" value={typed} onChange={event => setTyped(event.target.value)} /></form>
      <div className="pane-toolbar">
        <button className="icon-button" title="上级目录" disabled={!current || current === '/' || busy} onClick={() => current && void enter(parent(current))}><ArrowUp size={15} /></button>
        <button className="icon-button" title="刷新目录" onClick={() => void enter(current || typed)} disabled={busy}><RefreshCw size={14} /></button>
        <button className="icon-button" title="上传文件" disabled={!current || busy} onClick={() => current && void applyMenu('upload', current, current).catch(onProblem)}><ArrowUpToLine size={15} /></button>
        <button className="icon-button" title="新建目录" disabled={!current || busy} onClick={() => current && void applyMenu('mkdir', current, current)}><FolderPlus size={15} /></button>
        <button className="icon-button" title="下载选中项" disabled={!current || !info || busy} onClick={() => current && info &&
          void applyMenu('download', current, join(current, info.name), info).catch(onProblem)}><ArrowDownToLine size={15} /></button>
      </div>
      <label className="remote-filter"><Search size={14} /><input placeholder="筛选文件" aria-label="筛选文件" value={search} onChange={event => setSearch(event.target.value)} /></label>
      <label className="follow"><input type="checkbox" checked={following} onChange={event => setFollowing(event.target.checked)} />跟随终端目录</label>
    </div>
    {error && <p className="file-note field-error" role="alert">{error}</p>}
    <div className="file-split">
      <nav className="remote-tree" aria-label="远程目录树">{treeNode('/', '/', 0)}</nav>
      <div className="file-list" onContextMenu={event => { event.preventDefault(); void menu() }}>
        <div className="file-columns">{columns.map(([key, label]) => <button key={key}
          onClick={() => setSort({ key, descending: sort.key === key && !sort.descending })}>{label}{sort.key === key ? sort.descending ? ' ↓' : ' ↑' : ''}</button>)}</div>
        {entries?.map(entry => <button className={entry.name === selected ? 'file-entry selected' : 'file-entry'} title={entry.name} key={entry.name}
          onClick={() => setSelected(entry.name)} onDoubleClick={() => current && openItem(entry, join(current, entry.name))}
          onContextMenu={event => { event.preventDefault(); event.stopPropagation(); void menu(entry) }}
          onKeyDown={event => {
            if (!current) return
            if (event.key === 'Enter') { event.preventDefault(); openItem(entry, join(current, entry.name)) }
            if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) { event.preventDefault(); void menu(entry) }
          }}>
          <span className="file-name"><SystemFileIcon name={entry.name} kind={entry.kind} />
            <span>{entry.name}</span></span>
          <span>{entry.kind === 'file' ? bytes(entry.size) : '—'}</span><span>{typeName(entry)}</span>
          <span>{entry.modified > 0 ? new Date(entry.modified).toLocaleString('zh-CN', { hour12: false }) : '—'}</span>
          <span className="mono">{permissions(entry)}</span><span>{owner(entry)}</span>
        </button>)}
        {!busy && entries?.length === 0 && <p className="muted file-note">{search ? '没有匹配的文件。' : '目录为空。'}</p>}
      </div>
    </div>
    {transfer && <div className="transfer" role="status" title={transfer.error}><span>{transfer.name}</span>
      <strong>{transfer.status === 'done' ? '完成' : transfer.status === 'error' ? '失败' : transfer.total ? Math.round(100 * transfer.bytes / transfer.total) + '%' : '正在传输…'}</strong>
      {transfer.status === 'running' && <progress max={transfer.total || undefined} value={transfer.total ? transfer.bytes : undefined} />}
    </div>}
    {uploadTarget && <LocalFiles mode="upload" onClose={() => setUploadTarget(undefined)} onChoose={async paths => {
      if (await api().upload(id, uploadTarget, paths)) await enter(uploadTarget)
    }} />}
    {action && <Modal title={actionTitles[action.kind]} className={action.kind === 'permissions' ? 'permission-dialog' : undefined} onClose={() => { if (!busy) setAction(undefined) }}>
      <form onSubmit={event => { event.preventDefault(); void mutate() }}>
        {deleting ? <p>{action.kind === 'recursive' ? '删除该目录和目录内所有内容？' : '删除此远程项目？'}</p> :
          action.kind === 'permissions' ? mode === undefined ? <p className="field-error">远端未提供当前权限。请刷新后重试。</p> : <>
            <p className="permission-name"><SystemFileIcon name={action.entry?.name ?? ''} kind={action.entry?.kind ?? 'file'} />{action.entry?.name}
              <code>{mode.toString(8).padStart(3, '0')}</code></p>
            {permissionGroups.map(([group, shift]) => <fieldset className="permission-group" key={group}>
              <legend>{group}</legend>
              {permissionBits.map(([label, bit]) => <label key={bit}>
                <input type="checkbox" checked={!!(mode & bit << shift)} disabled={busy} onChange={event =>
                  setMode(event.target.checked ? mode | bit << shift : mode & ~(bit << shift))} />{label}
              </label>)}
            </fieldset>)}
          </> : <label>名称<input required value={name} data-initial-focus onChange={event => setName(event.target.value)} /></label>}
        <p className="mono file-target">{action.path}</p>
        <div className="dialog-actions"><button type="button" className="muted-button" disabled={busy} onClick={() => setAction(undefined)}>取消</button>
          <button type="submit" disabled={busy || (action.kind === 'permissions' && mode === undefined)}
            className={deleting ? 'danger-button' : 'accent-button'}>{deleting ? '删除' : '确认'}</button></div>
      </form>
    </Modal>}
    {external && <Modal title="外部编辑器" onClose={() => void finishExternal(false)}>
      <p className="mono file-target">{external.path}</p><p>在外部编辑器保存后，点击写回远端。</p>
      <div className="dialog-actions"><button className="muted-button" disabled={busy} onClick={() => void finishExternal(false)}>放弃</button>
        <button className="accent-button" disabled={busy} onClick={() => void finishExternal(true)}>写回远端</button></div>
    </Modal>}
  </div>
}
