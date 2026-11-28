import { useEffect, useRef, useState, type DragEvent, type MouseEvent } from 'react'
import { ArrowDownToLine, ArrowUp, ArrowUpToLine, ChevronDown, ChevronRight, Folder, FolderPlus, Grip, RefreshCw, Search } from 'lucide-react'
import type { Directory, FileEntry, FileMenuAction, FileOpenPreferences, PermissionScope, Transfer } from '../shared/api'
import { Modal } from './app'
import { cleanError } from './terminal'
import { LocalFiles } from './desktop-files'
import { fileTypeName, SystemFileIcon, useFileTypeLabels } from './system-file-icon'

const api = () => window.workbench
const join = (folder: string, name: string) => (folder === '/' ? '' : folder) + '/' + name
const parent = (folder: string) => folder.replace(/\/[^/]+\/?$/, '') || '/'
type EditAction = { kind: 'mkdir' | 'createFile' | 'rename' | 'delete' | 'quickDelete' | 'permissions'; path: string; entry?: FileEntry; batch?: FileEntry[] }
type SortKey = 'name' | 'size' | 'type' | 'modified' | 'mode' | 'owner'

const columns: [SortKey, string][] = [['name', '文件名'], ['size', '大小'], ['type', '类型'], ['modified', '修改时间'], ['mode', '权限'], ['owner', '用户 / 用户组']]
const actionTitles = { mkdir: '新建文件夹', createFile: '新建文件', rename: '重命名', delete: '删除远程项目', quickDelete: '快速删除（rm 命令）', permissions: '修改文件权限' }
const deletionTargets = (action: EditAction) => action.batch?.map(item => join(parent(action.path), item.name)) ?? [action.path]
function fileOpenPreferences(): FileOpenPreferences {
  return { mode: localStorage.getItem('remote-file-open') === 'system' ? 'system' : 'text',
    editor: localStorage.getItem('remote-file-editor') === 'external' ? 'external' : 'builtIn' }
}
const permissionGroups = [['所有者', 6], ['组', 3], ['其他', 0]] as const
const permissionBits = [['读取', 4], ['写入', 2], ['执行', 1]] as const
const allPermissionBits = 0o7777
const octalPermission = /^[0-7]{3,4}$/
const remoteDragType = 'application/x-workbench-remote-files'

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

export function Files({ id, cwd, onProblem }: { id: string; cwd?: string; onProblem(error: unknown): void }) {
  const [directory, setDirectory] = useState<Directory>()
  const [typed, setTyped] = useState('.')
  const [history, setHistory] = useState<string[]>([])
  const [historyOpen, setHistoryOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [cut, setCut] = useState<string[]>([])
  const [dropTarget, setDropTarget] = useState<string>()
  const [prepared, setPrepared] = useState<{ files: string; token: string }>()
  const [preparing, setPreparing] = useState(false)
  const [changing, setChanging] = useState(false)
  const anchor = useRef<string | undefined>(undefined)
  const dragged = useRef<string[] | undefined>(undefined)
  const changePending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [transfer, setTransfer] = useState<Transfer>()
  const [uploadTarget, setUploadTarget] = useState<string>()
  const [action, setAction] = useState<EditAction>()
  const [name, setName] = useState('')
  const [mode, setMode] = useState<number>()
  const [permissionMask, setPermissionMask] = useState(allPermissionBits)
  const [permissionText, setPermissionText] = useState('')
  const [recursive, setRecursive] = useState(false)
  const [scope, setScope] = useState<PermissionScope>('all')
  const [following, setFollowing] = useState(false)
  const [external, setExternal] = useState<{ handle: string; path: string }>()
  const [error, setError] = useState('')
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({ key: 'name', descending: false })
  const [tree, setTree] = useState<Record<string, FileEntry[]>>({})
  const [open, setOpen] = useState(() => new Set(['/']))
  const expanding = useRef(new Set<string>())
  const request = useRef(0)
  const treeView = useRef<HTMLElement>(null)
  const current = directory?.path
  const currentPath = useRef(current)
  const typeLabels = useFileTypeLabels(directory?.entries)
  const partialPermission = permissionMask !== allPermissionBits
  const invalidPermission = !!permissionText && !octalPermission.test(permissionText)
  const validPermission = permissionMask !== 0 && (partialPermission ? !permissionText : octalPermission.test(permissionText))

  function updatePermission(next?: number, mask = next === undefined ? 0 : allPermissionBits) {
    setMode(next)
    setPermissionMask(mask)
    setPermissionText(mask === allPermissionBits ? next?.toString(8).padStart(3, '0') ?? '' : '')
  }

  function cyclePermission(bit: number) {
    const value = mode ?? 0
    if (!(permissionMask & bit)) updatePermission(value | bit, permissionMask | bit)
    else if (value & bit) updatePermission(value & ~bit, permissionMask)
    else updatePermission(value, permissionMask & ~bit)
  }

  async function enter(path: string) {
    const sequence = ++request.current
    setBusy(true)
    setError('')
    try {
      const result = await api().directory(id, path)
      if (sequence !== request.current) return
      setDirectory(result)
      setTyped(result.path)
      setHistory(previous => [result.path, ...previous.filter(path => path !== result.path)].slice(0, 20))
      currentPath.current = result.path
      setSelected([])
      setPrepared(undefined)
      anchor.current = undefined
      cacheBranch(result)
    } catch (error) {
      if (sequence === request.current) setError(cleanError(error))
    } finally { if (sequence === request.current) setBusy(false) }
  }

  function cacheBranch(result: Directory, key = result.path) {
    setTree(previous => ({ ...previous, [key]: result.entries.filter(item => item.kind === 'directory') }))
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
  useEffect(() => {
    if (transfer?.status !== 'done') return
    const timer = setTimeout(() => setTransfer(current => current === transfer ? undefined : current), 2000)
    return () => clearTimeout(timer)
  }, [transfer])
  useEffect(() => {
    if (following && cwd && cwd !== currentPath.current) void enter(cwd.startsWith('~') ? '.' + cwd.slice(1) : cwd)
  }, [cwd, following])
  useEffect(() => {
    if (!current?.startsWith('/') || current === '/') return
    const visible: string[] = []
    for (let up = parent(current); up !== '/'; up = parent(up)) visible.push(up)
    if (!visible.length) return
    setOpen(previous => new Set([...previous, ...visible]))
    for (const item of visible) if (!Object.hasOwn(tree, item)) void branch(item)
  }, [current])
  useEffect(() => {
    if (following) treeView.current?.querySelector('.tree-label[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [current, following, open, tree])

  async function openItem(entry: FileEntry, path: string) {
    if (entry.kind !== 'file') { await enter(path); return }
    setPrepared(undefined)
    const preferences = fileOpenPreferences()
    if (preferences.mode === 'system') await api().openRemote(id, path, 'system')
    else if (preferences.editor === 'external') await openInExternalEditor(path)
    else await api().openEditor(id, path)
  }

  async function openInExternalEditor(path: string) {
    const handle = await api().openRemote(id, path, 'external')
    if (handle) setExternal({ handle, path })
  }

  async function changeFiles(change: () => Promise<unknown>, affected: string[]) {
    if (changePending.current) return
    changePending.current = true
    setChanging(true)
    setPrepared(undefined)
    let refresh = true
    try {
      const result = await change()
      refresh = result !== false && result !== 0
    }
    catch (error) { onProblem(error) }
    finally {
      if (refresh) {
        const folder = currentPath.current
        if (folder && affected.includes(folder)) await enter(folder)
        await Promise.all([...new Set(affected)].filter(path => path !== folder && Object.hasOwn(tree, path)).map(branch))
      }
      changePending.current = false
      setChanging(false)
    }
  }

  function move(paths: string[], folder: string, fromCut = false) {
    if (!paths.length) return
    if (paths.length > 500) { onProblem('一次最多可移动 500 项。'); return }
    void changeFiles(async () => {
      try { return await api().moveRemoteFiles(id, paths, folder) }
      finally {
        if (fromCut) setCut([])
        const movedPaths = paths.flatMap(source => [source, join(folder, source.slice(source.lastIndexOf('/') + 1))])
        const stale = (path: string) => movedPaths.some(source => path === source || path.startsWith(source + '/'))
        setTree(previous => Object.fromEntries(Object.entries(previous).filter(([path]) => !stale(path))))
        setOpen(previous => new Set([...previous].filter(path => !stale(path))))
      }
    }, [folder, ...paths.map(parent)])
  }

  async function prepareDrag(paths: string[]) {
    if (preparing || !paths.length) return
    if (paths.length > 50) { onProblem('一次最多可拖出 50 个文件。'); return }
    setPreparing(true)
    setPrepared(undefined)
    try { setPrepared({ files: JSON.stringify(paths), token: await api().prepareFileDrag(id, paths) }) }
    catch (error) { onProblem(error) }
    finally { setPreparing(false) }
  }

  function startRemoteDrag(event: DragEvent, paths: string[]) {
    if (busy || changing || !paths.length) { event.preventDefault(); return }
    dragged.current = paths
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData(remoteDragType, '1')
    const preview = document.createElement('div')
    preview.className = 'file-drag-preview'
    preview.textContent = paths.length > 1 ? `${paths.length} 个项目` : paths[0].split('/').at(-1)!
    document.body.append(preview)
    event.dataTransfer.setDragImage(preview, 12, 12)
    requestAnimationFrame(() => preview.remove())
  }

  function endDrag() { dragged.current = undefined; setDropTarget(undefined) }

  function dropHandlers(path: string, file = false) {
    const canMove = (sources: string[]) => !file && sources.some(source => parent(source) !== path) &&
      !sources.some(source => path === source || path.startsWith(source + '/'))
    return {
      onDragOver(event: DragEvent) {
        if (busy || changing) return
        const internal = event.dataTransfer.types.includes(remoteDragType) && dragged.current
        const local = event.dataTransfer.types.includes('Files')
        if (!internal && !local) return
        if (internal && !canMove(internal)) {
          event.stopPropagation()
          setDropTarget(undefined)
          return
        }
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = internal ? 'move' : 'copy'
        setDropTarget(path)
      },
      onDragLeave(event: DragEvent) {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
        setDropTarget(previous => previous === path ? undefined : previous)
      },
      onDrop(event: DragEvent) {
        const internal = event.dataTransfer.types.includes(remoteDragType) && dragged.current
        const local = event.dataTransfer.types.includes('Files')
        if (!internal && !local) return
        event.preventDefault()
        event.stopPropagation()
        endDrag()
        if (busy || changing) return
        if (internal) {
          if (canMove(internal)) move(internal, path)
          return
        }
        try {
          const files = Array.from(event.dataTransfer.files, item => api().droppedFilePath(item)).filter(Boolean)
          if (files.length > 50) throw new Error('一次最多可拖入 50 个文件。')
          if (!files.length) return
          const destination = file ? parent(path) : path
          void changeFiles(() => file && files.length === 1 ? api().replaceDroppedFile(id, path, files[0]) : api().upload(id, destination, files, 'drop'), [destination])
        } catch (error) { onProblem(error) }
      },
    }
  }

  async function menu(entry?: FileEntry, folder = current, treeMenu = false) {
    if (!folder || busy || changing) return
    const path = entry ? join(folder, entry.name) : folder
    const targets = entry && (treeMenu || !selected.includes(entry.name)) ? [entry] : entry ? selectedEntries : []
    if (entry && !treeMenu && !selected.includes(entry.name)) { setSelected([entry.name]); anchor.current = entry.name }
    try {
      const picked = await api().fileMenu(entry?.kind, treeMenu, fileOpenPreferences(),
        { count: targets.length, exportable: targets.length > 0 && targets.every(item => item.kind === 'file'), paste: cut.length > 0 })
      if (picked) await applyMenu(picked, folder, path, entry, treeMenu, targets)
    } catch (error) { onProblem(error) }
  }

  async function applyMenu(picked: FileMenuAction, folder: string, path: string, entry?: FileEntry, treeMenu = false, targets = entry ? [entry] : []) {
    const paths = targets.map(item => join(folder, item.name))
    switch (picked) {
      case 'refresh': await enter(treeMenu ? path : folder); break
      case 'rebuild': setTree({}); setOpen(new Set(['/'])); await Promise.all([enter(path), branch('/')]); break
      case 'open': if (entry) await openItem(entry, path); break
      case 'copy':
        if (paths.length > 1) await api().writeTerminalClipboard(paths.join('\n'))
        else await api().copyRemotePath(path)
        break
      case 'cut': setCut(paths); break
      case 'paste': move(cut, entry?.kind === 'directory' ? path : folder, true); break
      case 'dragOut': await prepareDrag(paths); break
      case 'download':
        for (const item of targets) {
          const name = join(folder, item.name)
          if (item.kind === 'directory') await api().archive(id, name)
          else await api().download(id, name)
        }
        break
      case 'archive': await api().archive(id, path); break
      case 'upload': setUploadTarget(entry?.kind === 'directory' ? path : folder); break
      case 'editor': await api().chooseEditor(); break
      case 'preferText': case 'preferSystem': {
        const mode = picked === 'preferSystem' ? 'system' : 'text'
        localStorage.setItem('remote-file-open', mode)
        if (entry?.kind === 'file' && targets.length === 1) await openItem(entry, path)
        break
      }
      case 'preferBuiltIn': case 'preferExternal': {
        const editor = picked === 'preferExternal' ? 'external' : 'builtIn'
        localStorage.setItem('remote-file-editor', editor)
        if (entry?.kind === 'file' && targets.length === 1) {
          localStorage.setItem('remote-file-open', 'text')
          await openItem(entry, path)
        }
        break
      }
      default:
        setRecursive(false)
        setScope('all')
        setName(picked === 'rename' ? entry?.name ?? '' : '')
        updatePermission(entry?.mode === undefined ? undefined : entry.mode & allPermissionBits)
        setAction({ kind: picked, path: picked === 'mkdir' || picked === 'createFile' ? (treeMenu ? path : folder) : path,
          entry, batch: (picked === 'delete' || picked === 'quickDelete') && targets.length > 1 ? targets : undefined })
    }
  }

  async function mutate() {
    if (!action || busy) return
    setBusy(true)
    try {
      const { kind, path, entry, batch } = action
      if (kind === 'mkdir') await api().mkdir(id, path, name)
      else if (kind === 'createFile') await api().createFile(id, path, name)
      else if (kind === 'rename' && entry) await api().rename(id, parent(path), entry.name, name)
      else if (kind === 'permissions') {
        if (!validPermission || mode === undefined) return
        await api().chmod(id, path, mode, recursive ? scope : undefined, permissionMask)
      }
      else if (kind === 'quickDelete') {
        const targets = deletionTargets(action)
        try { await api().removeTree(id, targets) }
        finally {
          setAction(undefined)
          const removed = (folder: string) => targets.some(target => folder === target || folder.startsWith(target + '/'))
          setTree(previous => Object.fromEntries(Object.entries(previous).filter(([folder]) => !removed(folder))))
          setOpen(previous => new Set([...previous].filter(folder => !removed(folder))))
          await enter(parent(path))
        }
        return
      }
      else if (kind === 'delete' && batch) {
        let removed = 0
        const failures: string[] = []
        for (const item of batch) {
          try { await api().removeFile(id, join(parent(path), item.name), item.kind === 'directory'); removed++ }
          catch { failures.push(item.name) }
        }
        if (failures.length) onProblem(`已删除 ${removed} 项，${failures.length} 项未删除：${failures.slice(0, 3).join('、')}`)
      }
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

  function treeNode(path: string, label: string, depth: number, entry?: FileEntry) {
    const expanded = open.has(path)
    return <div key={path}>
      <div className={`tree-node${path === current ? ' current' : ''}${path === dropTarget ? ' drag-target' : ''}`}
        style={{ paddingLeft: `${depth * 12}px` }} {...dropHandlers(path)}
        onContextMenu={event => {
          event.preventDefault()
          void menu(entry, path === '/' ? '/' : parent(path), true)
        }}>
        <button title={expanded ? '折叠' : '展开'} aria-expanded={expanded} className="tree-expand" onClick={() => {
          setOpen(previous => { const next = new Set(previous); if (expanded) next.delete(path); else next.add(path); return next })
          if (!expanded && !Object.hasOwn(tree, path)) void branch(path)
        }}>{expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</button>
        <button className="tree-label" title={path} aria-current={path === current ? 'true' : undefined} onClick={() => void enter(path)}
          draggable={path !== '/'} onDragStart={event => startRemoteDrag(event, [path])} onDragEnd={endDrag}>
          <SystemFileIcon name={label} kind="directory" opened={expanded} /><span>{label}</span>
        </button>
      </div>
      {depth < 24 && expanded && tree[path]?.map(child => treeNode(join(path, child.name), child.name, depth + 1, child))}
    </div>
  }

  const entries = directory?.entries.filter(entry => entry.name.toLowerCase().includes(search.trim().toLowerCase())).sort((a, b) => {
    const dirs = Number(b.kind === 'directory') - Number(a.kind === 'directory')
    if (dirs) return dirs
    const val = (file: FileEntry) => sort.key === 'type' ? fileTypeName(file, typeLabels) : sort.key === 'owner' ? owner(file) : file[sort.key] ?? ''
    const left = val(a), right = val(b)
    const order = typeof left === 'number' && typeof right === 'number' ? left - right : String(left).localeCompare(String(right), undefined, { numeric: true })
    return order * (sort.descending ? -1 : 1)
  })
  const selectedNames = new Set(selected)
  const cutPaths = new Set(cut)
  const selectedEntries = (entries ?? []).filter(entry => selectedNames.has(entry.name))
  const selectedPaths = current ? selectedEntries.map(entry => join(current, entry.name)) : []
  const dragKey = JSON.stringify(selectedPaths)
  const dragToken = prepared?.files === dragKey ? prepared.token : undefined
  const exportable = !!selectedPaths.length && selectedEntries.every(entry => entry.kind === 'file')
  function selectRow(event: MouseEvent, name: string) {
    const names = entries?.map(entry => entry.name) ?? []
    const first = anchor.current === undefined ? -1 : names.indexOf(anchor.current)
    const last = names.indexOf(name)
    const additive = event.ctrlKey || event.metaKey
    if (event.shiftKey && first >= 0 && last >= 0) {
      const range = names.slice(Math.min(first, last), Math.max(first, last) + 1)
      setSelected(previous => additive ? [...new Set([...previous, ...range])] : range)
      return
    }
    anchor.current = name
    setSelected(previous => additive ? previous.includes(name) ? previous.filter(item => item !== name) : [...previous, name] : [name])
  }
  const deleting = action?.kind === 'delete' || action?.kind === 'quickDelete'

  return <div className="files-pane">
    <div className="file-tools">
      <form className="remote-path" onSubmit={event => { event.preventDefault(); void enter(typed) }}><Folder size={14} />
        <input className="mono" aria-label="远程目录" value={typed} onChange={event => setTyped(event.target.value)} /></form>
      <div className="file-history">
        <button type="button" className="muted-button" aria-expanded={historyOpen} disabled={!history.length}
          onClick={() => setHistoryOpen(value => !value)}>历史</button>
        {historyOpen && <div className="file-history-list" aria-label="远程目录历史">{history.map(path =>
          <button type="button" className="text-button mono" key={path} title={path} onClick={() => { setHistoryOpen(false); void enter(path) }}>{path}</button>)}</div>}
      </div>
      <div className="pane-toolbar">
        <button className="icon-button" title="上级目录" disabled={!current || current === '/' || busy} onClick={() => current && void enter(parent(current))}><ArrowUp size={15} /></button>
        <button className="icon-button" title="刷新目录" onClick={() => void enter(current || typed)} disabled={busy}><RefreshCw size={14} /></button>
        <button className="icon-button" title="上传文件" disabled={!current || busy} onClick={() => current && void applyMenu('upload', current, current).catch(onProblem)}><ArrowUpToLine size={15} /></button>
        <button className="icon-button" title="新建目录" disabled={!current || busy} onClick={() => current && void applyMenu('mkdir', current, current)}><FolderPlus size={15} /></button>
        <button className="icon-button" title="下载选中项" disabled={!selectedPaths.length || busy || changing} onClick={() => current &&
          void applyMenu('download', current, current, undefined, false, selectedEntries).catch(onProblem)}><ArrowDownToLine size={15} /></button>
        <button type="button" className="icon-button" title="准备拖出到本机" aria-label="准备拖出到本机"
          disabled={!exportable || preparing || changing} onClick={() => void prepareDrag(selectedPaths)}><Grip size={15} /></button>
      </div>
      <label className="remote-filter"><Search size={14} /><input placeholder="筛选文件" aria-label="筛选文件" value={search}
        onChange={event => { setSearch(event.target.value); setSelected([]); anchor.current = undefined }} /></label>
      <label className="follow"><input type="checkbox" checked={following} onChange={event => setFollowing(event.target.checked)} />跟随终端目录</label>
    </div>
    {error && <p className="file-note field-error" role="alert">{error}</p>}
    {(dragToken || preparing || cut.length > 0) && <div className="file-selection-tools">
      {cut.length > 0 && <span>已剪切 {cut.length} 项</span>}
      {preparing && <span role="status">正在准备拖出…</span>}
      {dragToken && <button type="button" className="muted-button" draggable onDragStart={event => {
        event.preventDefault(); api().startFileDrag(dragToken)
      }} title="拖到资源管理器或桌面"><Grip size={14} />拖到本机</button>}
    </div>}
    <div className="file-split">
      <nav className="remote-tree" aria-label="远程目录树" ref={treeView}>{treeNode('/', '/', 0)}</nav>
      <div className={dropTarget === current && current ? 'file-list drag-target' : 'file-list'}
        {...(current ? dropHandlers(current) : {})} onContextMenu={event => { event.preventDefault(); void menu() }}
        onKeyDown={event => {
          if (!current || busy || changing || !(event.ctrlKey || event.metaKey) || event.altKey) return
          switch (event.key.toLowerCase()) {
            case 'a': event.preventDefault(); setSelected(entries?.map(entry => entry.name) ?? []); break
            case 'x': event.preventDefault(); if (selectedPaths.length) setCut(selectedPaths); break
            case 'v': event.preventDefault(); move(cut, current, true); break
            case 'c': event.preventDefault(); if (selectedPaths.length) void api().writeTerminalClipboard(selectedPaths.join('\n')).catch(onProblem); break
          }
        }}>
        <div className="file-columns">{columns.map(([key, label]) => <button key={key}
          onClick={() => setSort({ key, descending: sort.key === key && !sort.descending })}>{label}{sort.key === key ? sort.descending ? ' ↓' : ' ↑' : ''}</button>)}</div>
        {entries?.map(entry => {
          const path = join(current!, entry.name)
          const isSelected = selectedNames.has(entry.name)
          return <button className={`file-entry${isSelected ? ' selected' : ''}${path === dropTarget ? ' drag-target' : ''}${cutPaths.has(path) ? ' cut' : ''}`}
          title={entry.name} key={entry.name} aria-pressed={isSelected} draggable
          {...(entry.kind === 'link' ? {} : dropHandlers(path, entry.kind === 'file'))}
          onDragStart={event => { if (!isSelected) setSelected([entry.name]); startRemoteDrag(event, isSelected ? selectedPaths : [path]) }}
          onDragEnd={endDrag}
          onClick={event => selectRow(event, entry.name)} onDoubleClick={() => void openItem(entry, path).catch(onProblem)}
          onContextMenu={event => { event.preventDefault(); event.stopPropagation(); void menu(entry) }}
          onKeyDown={event => {
            if (!current) return
            if (event.key === 'Enter') { event.preventDefault(); void openItem(entry, path).catch(onProblem) }
            if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) { event.preventDefault(); void menu(entry) }
          }}>
          <span className="file-name"><SystemFileIcon name={entry.name} kind={entry.kind} />
            <span>{entry.name}</span></span>
          <span>{entry.kind === 'file' ? bytes(entry.size) : '—'}</span><span title={fileTypeName(entry, typeLabels)}>{fileTypeName(entry, typeLabels)}</span>
          <span>{entry.modified > 0 ? new Date(entry.modified).toLocaleString('zh-CN', { hour12: false }) : '—'}</span>
          <span className="mono">{permissions(entry)}</span><span>{owner(entry)}</span>
        </button>})}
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
        {action.kind === 'quickDelete' ? <>
          <p>使用 rm 删除以下远程项目？文件夹内的内容也会删除。</p>
          <ul className="quick-delete-targets">{deletionTargets(action).map(target => <li key={target}>{target}</li>)}</ul>
        </> : deleting ? <p>{action.batch ? `删除选中的 ${action.batch.length} 个远程项目？` : '删除此远程项目？'}</p> :
          action.kind === 'permissions' ? <>
            <p className="permission-name" title={action.path}><SystemFileIcon name={action.entry?.name ?? ''} kind={action.entry?.kind ?? 'file'} />
              <span>{action.entry?.name}</span></p>
            {permissionGroups.map(([group, shift]) => <fieldset className="permission-group" key={group}>
              <legend>{group}</legend>
              {permissionBits.map(([label, bit]) => {
                const flag = bit << shift
                const keep = !(permissionMask & flag)
                const checked = !keep && !!((mode ?? 0) & flag)
                const state = keep ? '保留原值' : checked ? '启用' : '关闭'
                return <label key={bit} className="permission-bit" title={`${group}${label}：${state}`}>
                  <input type="checkbox" aria-label={`${group}${label}`} checked={checked} disabled={busy}
                    ref={element => { if (element) element.indeterminate = keep }} onChange={() => cyclePermission(flag)} />{label}
                </label>
              })}
            </fieldset>)}
            <p className="permission-hint">空框关闭，方块保留原值，勾选启用。</p>
            <label className="permission-value">数值
              <input type="text" inputMode="numeric" className="mono" value={permissionText} maxLength={4}
                aria-label="八进制权限" aria-invalid={invalidPermission} disabled={busy} placeholder={partialPermission ? '部分权限保留' : '644'}
                onChange={event => {
                  const value = event.target.value
                  setPermissionText(value)
                  if (octalPermission.test(value)) {
                    setMode(Number.parseInt(value, 8))
                    setPermissionMask(allPermissionBits)
                  }
                }} />
            </label>
            {invalidPermission && <p className="field-error" role="status">请输入 3 或 4 位八进制数字（0–7）。</p>}
            {action.entry?.kind === 'directory' && <fieldset className="permission-recursion" disabled={busy}>
              <legend>子目录</legend>
              <label><input type="checkbox" checked={recursive} onChange={event => setRecursive(event.target.checked)} />递归设置子目录</label>
              {recursive && ([['all', '应用到文件和目录'], ['files', '只应用到文件'], ['directories', '只应用到目录']] as const).map(([value, label]) =>
                <label key={value}><input type="radio" name="permission-scope" checked={scope === value} onChange={() => setScope(value)} />{label}</label>)}
            </fieldset>}
          </> : <label>名称<input required value={name} data-initial-focus onChange={event => setName(event.target.value)} /></label>}
        {action.kind !== 'permissions' && <p className="mono file-target">{action.batch ? parent(action.path) : action.path}</p>}
        <div className="dialog-actions"><button type="button" className="muted-button" disabled={busy} onClick={() => setAction(undefined)}>取消</button>
          <button type="submit" disabled={busy || (action.kind === 'permissions' && !validPermission)}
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
