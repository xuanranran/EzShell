import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { ArrowDownToLine, ArrowUp, ArrowUpToLine, ChevronDown, ChevronRight, Folder, FolderPlus, RefreshCw, Search } from 'lucide-react'
import type { Directory, FileEntry, FileMenuAction, FileOpenPreferences, PermissionScope, Transfer } from '../shared/api'
import { Modal } from './app'
import { LocalFiles } from './desktop-files'
import { fileTypeName, SystemFileIcon, useFileTypeLabels } from './system-file-icon'
import { nextFileMatch, selectFile, type FileSelection } from './file-selection'
import { relocateRemotePath, topLevelRemotePaths, type RemotePathChange } from '../shared/remote-paths'

const api = () => window.workbench
const join = (folder: string, name: string) => (folder === '/' ? '' : folder) + '/' + name
const parent = (folder: string) => folder.replace(/\/[^/]+\/?$/, '') || '/'
type EditAction = { kind: 'mkdir' | 'createFile' | 'rename' | 'delete' | 'quickDelete' | 'permissions'; path: string; entry?: FileEntry; batch?: FileEntry[] }
type SortKey = 'name' | 'size' | 'type' | 'modified' | 'mode' | 'owner'
type FileSort = { key: SortKey; descending: boolean }
type DirectoryPosition = FileSelection & { top: number; left: number; search: string; sort: FileSort }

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
  const [focused, setFocused] = useState<string>()
  const selection = useRef<FileSelection>({ selected: [] })
  const selectedAt = useRef(0)
  const renameTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [renaming, setRenaming] = useState<{ path: string; entry: FileEntry; value: string; tree?: boolean }>()
  const renamePending = useRef(false)
  const typeAhead = useRef({ prefix: '', at: 0 })
  const [cut, setCut] = useState<string[]>([])
  const [dropTarget, setDropTarget] = useState<string>()
  const [changing, setChanging] = useState(false)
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
  const [sort, setSort] = useState<FileSort>({ key: 'name', descending: false })
  const [tree, setTree] = useState<Record<string, FileEntry[]>>({})
  const [treeSelection, setTreeSelection] = useState<FileSelection>({ selected: [] })
  const [open, setOpen] = useState(() => new Set(['/']))
  const expanding = useRef(new Set<string>())
  const request = useRef(0)
  const treeView = useRef<HTMLElement>(null)
  const fileView = useRef<HTMLDivElement>(null)
  const positions = useRef(new Map<string, DirectoryPosition>())
  const current = directory?.path
  const currentPath = useRef(current)
  const typeLabels = useFileTypeLabels(directory?.entries)
  const partialPermission = permissionMask !== allPermissionBits
  const invalidPermission = !!permissionText && !octalPermission.test(permissionText)
  const validPermission = permissionMask !== 0 && (partialPermission ? !permissionText : octalPermission.test(permissionText))
  const receiveMoves = useRef<(changes: RemotePathChange[]) => void>(() => {})
  receiveMoves.current = changes => {
    rememberPosition()
    for (const change of changes) {
      const rebase = (value: string) => relocateRemotePath(value, change)
      const nextPositions = new Map<string, DirectoryPosition>()
      for (const [folder, saved] of positions.current) {
        const nextFolder = rebase(folder)
        const remap = (name?: string) => {
          if (!name) return undefined
          const next = rebase(join(folder, name))
          return parent(next) === nextFolder ? next.slice(next.lastIndexOf('/') + 1) : undefined
        }
        nextPositions.set(nextFolder, { ...saved, selected: saved.selected.flatMap(name => remap(name) ?? []),
          anchor: remap(saved.anchor), focused: remap(saved.focused) })
      }
      positions.current = nextPositions
      if (currentPath.current) currentPath.current = rebase(currentPath.current)
      setTree(previous => Object.fromEntries(Object.entries(previous).map(([folder, items]) => {
        const nextFolder = rebase(folder)
        return [nextFolder, items.flatMap(item => {
          const next = rebase(join(folder, item.name))
          return parent(next) === nextFolder ? [{ ...item, name: next.slice(next.lastIndexOf('/') + 1) }] : []
        })]
      })))
      setOpen(previous => new Set([...previous].map(rebase)))
      setTreeSelection(previous => ({ selected: previous.selected.map(rebase),
        anchor: previous.anchor && rebase(previous.anchor), focused: previous.focused && rebase(previous.focused) }))
      setCut(previous => previous.map(rebase))
      setExternal(previous => previous && { ...previous, path: rebase(previous.path) })
      setHistory(previous => [...new Set(previous.map(rebase))])
      setDirectory(previous => previous && { path: rebase(previous.path), entries: previous.entries.flatMap(item => {
        const next = rebase(join(previous.path, item.name))
        return parent(next) === rebase(previous.path) ? [{ ...item, name: next.slice(next.lastIndexOf('/') + 1) }] : []
      }) })
    }
    const folder = currentPath.current
    if (folder) {
      setTyped(folder)
      const saved = positions.current.get(folder)
      choose(saved ?? { selected: [] })
      if (!changePending.current && !renamePending.current && !busy) void enter(folder)
    }
  }

  function cancelRenameTimer() { clearTimeout(renameTimer.current); renameTimer.current = undefined }

  function choose(next: FileSelection) {
    cancelRenameTimer()
    if (next.selected.join('\0') !== selection.current.selected.join('\0')) selectedAt.current = Date.now()
    selection.current = next
    setSelected(next.selected)
    setFocused(next.focused)
  }

  function rememberPosition() {
    const previous = currentPath.current
    if (!previous || !fileView.current) return
    positions.current.delete(previous)
    positions.current.set(previous, { top: fileView.current.scrollTop, left: fileView.current.scrollLeft,
      ...selection.current, search, sort })
    if (positions.current.size > 100) positions.current.delete(positions.current.keys().next().value!)
  }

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
    rememberPosition()
    cancelRenameTimer()
    setRenaming(undefined)
    const sequence = ++request.current
    setBusy(true)
    try {
      const result = await api().directory(id, path)
      if (sequence !== request.current) return
      setDirectory(result)
      setTyped(result.path)
      setHistory(previous => [result.path, ...previous.filter(path => path !== result.path)].slice(0, 20))
      currentPath.current = result.path
      setTreeSelection({ selected: [result.path], anchor: result.path, focused: result.path })
      const saved = positions.current.get(result.path)
      const names = new Set(result.entries.map(entry => entry.name))
      choose({ selected: saved?.selected.filter(name => names.has(name)) ?? [],
        anchor: saved?.anchor && names.has(saved.anchor) ? saved.anchor : undefined,
        focused: saved?.focused && names.has(saved.focused) ? saved.focused : undefined })
      setSearch(saved?.search ?? '')
      setSort(saved?.sort ?? { key: 'name', descending: false })
      cacheBranch(result)
    } catch (error) {
      if (sequence === request.current) onProblem(error)
    } finally { if (sequence === request.current) setBusy(false) }
  }

  useLayoutEffect(() => {
    if (!directory || !fileView.current) return
    const saved = positions.current.get(directory.path)
    fileView.current.scrollTop = saved?.top ?? 0
    fileView.current.scrollLeft = saved?.left ?? 0
  }, [directory])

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

  useEffect(() => {
    positions.current.clear(); currentPath.current = undefined
    choose({ selected: [] }); setCut([]); setTree({}); setOpen(new Set(['/']))
    setTreeSelection({ selected: [] })
    void enter('.'); void branch('/')
    return () => { ++request.current; cancelRenameTimer() }
  }, [id])
  useEffect(() => api().onTransfer(event => { if (event.sessionId === id) setTransfer(event) }), [id])
  useEffect(() => api().onSession(event => {
    if (event.id === id && event.kind === 'filesMoved') receiveMoves.current(event.changes)
  }), [id])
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
    const kind = entry.kind === 'link' ? await api().remoteKind(id, path) : entry.kind
    if (kind === 'directory') { await enter(path); return }
    const preferences = fileOpenPreferences()
    if (preferences.mode === 'system') await api().openRemote(id, path, 'system')
    else if (preferences.editor === 'external') await openInExternalEditor(path)
    else await api().openEditor(id, path)
  }

  async function openInExternalEditor(path: string) {
    const handle = await api().openRemote(id, path, 'external')
    if (handle) setExternal({ handle, path })
  }

  async function changeFiles(change: () => Promise<unknown>, affected: string[], refreshFailure = true) {
    if (changePending.current) return
    changePending.current = true
    setChanging(true)
    let refresh = true
    let succeeded = false
    try {
      const result = await change()
      succeeded = true
      refresh = result !== false && result !== 0
    }
    catch (error) { refresh = refreshFailure; onProblem(error) }
    finally {
      if (refresh) {
        const folder = currentPath.current
        if (folder && affected.includes(folder)) await enter(folder)
        await Promise.all([...new Set(affected)].filter(path => path !== folder && Object.hasOwn(tree, path)).map(branch))
      }
      changePending.current = false
      setChanging(false)
    }
    return succeeded
  }

  function move(paths: string[], folder: string, fromCut = false) {
    if (!paths.length) return
    if (paths.length > 500) { onProblem('一次最多可移动 500 项。'); return }
    void changeFiles(async () => {
      const result = await api().moveRemoteFiles(id, paths, folder)
      if (fromCut) setCut([])
      return result
    }, [folder, ...paths.map(parent)])
  }

  function startRemoteDrag(event: DragEvent, paths: string[]) {
    cancelRenameTimer()
    paths = topLevelRemotePaths(paths)
    if (busy || changing || !paths.length) { event.preventDefault(); return }
    if (!event.shiftKey) {
      event.preventDefault()
      endDrag()
      if (paths.length > 50) { onProblem('一次最多可拖出 50 个文件或文件夹。'); return }
      void api().dragRemoteFiles(id, paths).catch(onProblem)
      return
    }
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
          void changeFiles(() => api().upload(id, destination, files, 'drop'), [destination])
        } catch (error) { onProblem(error) }
      },
    }
  }

  async function menu(entry?: FileEntry, folder = current, treeMenu = false) {
    if (!folder || busy || changing) return
    const path = entry ? join(folder, entry.name) : folder
    const targets = entry && (treeMenu || !selected.includes(entry.name)) ? [entry] : entry ? selectedEntries : []
    cancelRenameTimer()
    if (treeMenu && !treeSelection.selected.includes(path)) setTreeSelection({ selected: [path], anchor: path, focused: path })
    if (entry && !treeMenu && !selected.includes(entry.name)) choose({ selected: [entry.name], anchor: entry.name, focused: entry.name })
    if (!entry && !treeMenu) choose({ selected: [] })
    try {
      const picked = await api().fileMenu(entry?.kind, treeMenu, fileOpenPreferences(),
        { count: targets.length, exportable: targets.length > 0 && targets.every(item => item.kind === 'file'),
          paste: cut.length > 0, permissions: targets.every(item => item.kind !== 'link') })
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
      case 'rename': if (entry && targets.length === 1) beginRename(entry, path, treeMenu); break
      case 'preferText': case 'preferSystem': {
        const mode = picked === 'preferSystem' ? 'system' : 'text'
        localStorage.setItem('remote-file-open', mode)
        if (entry && entry.kind !== 'directory' && targets.length === 1) await openItem(entry, path)
        break
      }
      case 'preferBuiltIn': case 'preferExternal': {
        const editor = picked === 'preferExternal' ? 'external' : 'builtIn'
        localStorage.setItem('remote-file-editor', editor)
        if (entry && entry.kind !== 'directory' && targets.length === 1) {
          localStorage.setItem('remote-file-open', 'text')
          await openItem(entry, path)
        }
        break
      }
      default:
        setRecursive(false)
        setScope('all')
        setName('')
        const modes = targets.map(item => item.mode)
        const firstMode = modes[0] ?? 0
        const common = modes.reduce<number>((mask, value) => value === undefined ? 0 : mask & ~(firstMode ^ value), allPermissionBits)
        updatePermission(firstMode & allPermissionBits, common & allPermissionBits)
        setAction({ kind: picked, path: picked === 'mkdir' || picked === 'createFile' ? (treeMenu ? path : folder) : path,
          entry, batch: ['delete', 'quickDelete', 'permissions'].includes(picked) && targets.length > 1 ? targets : undefined })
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
        for (const target of batch?.map(item => join(parent(path), item.name)) ?? [path]) {
          await api().chmod(id, target, mode, recursive ? scope : undefined, permissionMask)
        }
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
      if ((kind === 'mkdir' || kind === 'createFile') && currentPath.current === path) {
        choose({ selected: [name], anchor: name, focused: name })
        fileView.current?.focus({ preventScroll: true })
        requestAnimationFrame(() => focusRow(name))
      }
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

  function beginRename(entry: FileEntry, path: string, tree = false) {
    if (busy || changing || path === '/') return
    cancelRenameTimer()
    setRenaming({ path, entry, value: entry.name, tree })
  }

  async function finishRename() {
    if (!renaming || renamePending.current) return
    const next = renaming.value.trim()
    if (!next || next === '.' || next === '..' || /[/\\\0]/.test(next)) { onProblem('请输入有效的文件名。'); return }
    if (next === renaming.entry.name) { setRenaming(undefined); return }
    renamePending.current = true
    const folder = parent(renaming.path)
    let succeeded = false
    try {
      succeeded = !!await changeFiles(() => api().rename(id, folder, renaming.entry.name, next), [folder], false)
      if (succeeded) setRenaming(undefined)
    } finally { renamePending.current = false; if (succeeded) fileView.current?.focus({ preventScroll: true }) }
  }

  function renameInput() {
    return <input className="file-rename" aria-label="重命名" value={renaming!.value} autoFocus disabled={changing || busy}
      ref={element => { if (element && document.activeElement !== element) { element.focus({ preventScroll: true }); element.select() } }}
      onChange={event => setRenaming(previous => previous && { ...previous, value: event.target.value })}
      onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onBlur={() => { if (!renamePending.current) setRenaming(undefined) }}
      onKeyDown={event => {
        event.stopPropagation()
        if (event.key === 'Enter') { event.preventDefault(); void finishRename() }
        if (event.key === 'Escape') { event.preventDefault(); setRenaming(undefined); fileView.current?.focus({ preventScroll: true }) }
      }} />
  }

  function treeNode(path: string, label: string, depth: number, entry?: FileEntry) {
    const expanded = open.has(path)
    return <div key={path}>
      <div className={`tree-node${treeSelection.selected.includes(path) || (!treeSelection.selected.length && path === current) ? ' current' : ''}${path === dropTarget ? ' drag-target' : ''}`}
        style={{ paddingLeft: `${depth * 12}px` }} {...dropHandlers(path)}
        onContextMenu={event => {
          event.preventDefault()
          void menu(entry, path === '/' ? '/' : parent(path), true)
        }}>
        <button title={expanded ? '折叠' : '展开'} aria-expanded={expanded} className="tree-expand" onClick={() => {
          setOpen(previous => { const next = new Set(previous); if (expanded) next.delete(path); else next.add(path); return next })
          if (!expanded && !Object.hasOwn(tree, path)) void branch(path)
        }}>{expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</button>
        {renaming?.tree && renaming.path === path ? renameInput() : <button className="tree-label" title={path} aria-current={path === current ? 'true' : undefined}
          aria-pressed={treeSelection.selected.includes(path)} onClick={event => {
          setTreeSelection(selectFile(visibleTreePaths, treeSelection, path, event.ctrlKey || event.metaKey, event.shiftKey))
          if (event.ctrlKey || event.metaKey || event.shiftKey) return
          if (path === currentPath.current) choose({ selected: [] })
          else void enter(path)
        }}
          onKeyDown={event => treeKey(event, path, entry)}
          draggable={path !== '/' && !renaming} onDragStart={event => {
            const paths = treeSelection.selected.includes(path) ? treeSelection.selected : [path]
            if (paths.includes('/')) { event.preventDefault(); return }
            startRemoteDrag(event, paths)
          }} onDragEnd={endDrag}>
          <SystemFileIcon name={label} kind="directory" opened={expanded} /><span>{label}</span>
        </button>}
      </div>
      {depth < 24 && expanded && tree[path]?.map(child => treeNode(join(path, child.name), child.name, depth + 1, child))}
    </div>
  }

  const visibleTreePaths: string[] = []
  function collectTree(path: string, depth = 0) {
    visibleTreePaths.push(path)
    if (depth < 24 && open.has(path)) for (const entry of tree[path] ?? []) collectTree(join(path, entry.name), depth + 1)
  }
  collectTree('/')

  function treeKey(event: KeyboardEvent, path: string, entry?: FileEntry) {
    if (busy || changing || event.altKey) return
    if (event.key === 'F2' && entry) { event.preventDefault(); beginRename(entry, path, true); return }
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault(); void menu(entry, path === '/' ? '/' : parent(path), true); return
    }
    let next: string | undefined
    const index = visibleTreePaths.indexOf(path)
    if (event.key === 'ArrowDown') next = visibleTreePaths[Math.min(index + 1, visibleTreePaths.length - 1)]
    else if (event.key === 'ArrowUp') next = visibleTreePaths[Math.max(0, index - 1)]
    else if (event.key === 'Home') next = '/'
    else if (event.key === 'End') next = visibleTreePaths.at(-1)
    else if (event.key === 'ArrowLeft') {
      if (open.has(path)) setOpen(previous => new Set([...previous].filter(value => value !== path)))
      else next = parent(path)
    } else if (event.key === 'ArrowRight') {
      if (!open.has(path)) { setOpen(previous => new Set(previous).add(path)); void branch(path) }
      else next = tree[path]?.[0] && join(path, tree[path][0].name)
    } else if (event.key === 'Enter') { event.preventDefault(); void enter(path); return }
    else return
    event.preventDefault()
    if (next) {
      setTreeSelection(selectFile(visibleTreePaths, treeSelection, next, event.ctrlKey || event.metaKey, event.shiftKey))
      treeView.current?.querySelector<HTMLButtonElement>(`.tree-label[title="${CSS.escape(next)}"]`)?.focus({ preventScroll: true })
      if (!event.ctrlKey && !event.metaKey && !event.shiftKey) void enter(next)
    }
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
  function selectRow(event: MouseEvent, name: string) {
    const names = entries?.map(entry => entry.name) ?? []
    const stable = selection.current.selected.length === 1 && selection.current.selected[0] === name && Date.now() - selectedAt.current > 10
    choose(selectFile(names, selection.current, name, event.ctrlKey || event.metaKey, event.shiftKey))
    fileView.current?.focus({ preventScroll: true })
    if (stable && event.detail === 1 && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
      (event.target as HTMLElement).closest('.file-name')) {
      const folder = currentPath.current
      renameTimer.current = setTimeout(() => {
        if (folder !== currentPath.current || selection.current.selected.length !== 1 || selection.current.selected[0] !== name) return
        const entry = directory?.entries.find(item => item.name === name)
        if (entry && folder) beginRename(entry, join(folder, name))
      }, 300)
    }
  }

  function focusRow(name: string) {
    fileView.current?.querySelector<HTMLElement>(`.file-entry[data-name="${CSS.escape(name)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  function listKey(event: KeyboardEvent<HTMLDivElement>) {
    if (!current || busy || changing || (event.target as HTMLElement).closest('input, textarea, .file-columns')) return
    cancelRenameTimer()
    const names = entries?.map(entry => entry.name) ?? []
    const state = selection.current
    const lead = state.focused ?? state.selected[0]
    const item = entries?.find(entry => entry.name === lead)
    const modifier = event.ctrlKey || event.metaKey
    const command = event.key.toLowerCase()
    if (modifier && !event.altKey) {
      if (command === 'a') { event.preventDefault(); choose({ ...state, selected: names, anchor: state.anchor ?? names[0], focused: lead ?? names[0] }); return }
      if (command === 'x') { event.preventDefault(); if (selectedPaths.length) setCut(selectedPaths); return }
      if (command === 'v') { event.preventDefault(); move(cut, current, true); return }
      if (command === 'c') { event.preventDefault(); if (selectedPaths.length) void api().writeTerminalClipboard(selectedPaths.join('\n')).catch(onProblem); return }
    }
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault(); void menu(item); return
    }
    if (event.key === 'F2' && state.selected.length === 1) {
      const selectedItem = entries?.find(entry => entry.name === state.selected[0])
      if (selectedItem) { event.preventDefault(); beginRename(selectedItem, join(current, selectedItem.name)) }
      return
    }
    if (event.key === 'Enter' && item) { event.preventDefault(); void openItem(item, join(current, item.name)).catch(onProblem); return }
    if (event.key === 'Delete' && selectedEntries.length) {
      event.preventDefault(); void applyMenu('delete', current, selectedPaths[0], selectedEntries[0], false, selectedEntries); return
    }
    if (event.key === 'F5') { event.preventDefault(); void enter(current); return }
    if (event.key === 'Backspace' || (event.key === 'ArrowUp' && event.altKey)) {
      event.preventDefault(); if (current !== '/') void enter(parent(current)); return
    }
    if (event.key === 'Escape') { event.preventDefault(); choose({ selected: [], focused: lead }); return }
    if (event.altKey) return
    let next: string | undefined
    const index = names.indexOf(lead ?? '')
    const page = Math.max(1, Math.floor((fileView.current?.clientHeight ?? 260) /
      (fileView.current?.querySelector('.file-entry')?.getBoundingClientRect().height || 26)) - 1)
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : event.key === 'PageDown' ? page : event.key === 'PageUp' ? -page : 0
    if (event.key === 'Home') next = names[0]
    else if (event.key === 'End') next = names.at(-1)
    else if (step) next = names[Math.min(names.length - 1, Math.max(0, index < 0 ? 0 : index + step))]
    else if (event.key === ' ' && lead) {
      event.preventDefault(); choose(selectFile(names, state, lead, modifier, event.shiftKey)); return
    } else if (!modifier && event.key.length === 1 && !event.nativeEvent.isComposing) {
      const now = Date.now()
      let prefix = now - typeAhead.current.at < 700 ? typeAhead.current.prefix + event.key : event.key
      if ([...prefix].every(character => character === event.key)) prefix = event.key
      next = nextFileMatch(names, lead, prefix)
      if (!next && prefix.length > 1) { prefix = event.key; next = nextFileMatch(names, lead, prefix) }
      typeAhead.current = { prefix, at: now }
    } else return
    event.preventDefault()
    if (next) {
      choose(modifier && !event.shiftKey ? { ...state, focused: next } : selectFile(names, state, next, modifier, event.shiftKey))
      focusRow(next)
    }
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
      </div>
      <label className="remote-filter"><Search size={14} /><input placeholder="筛选文件" aria-label="筛选文件" value={search}
        onChange={event => { cancelRenameTimer(); setSearch(event.target.value); choose({ selected: [] }) }} /></label>
      <label className="follow"><input type="checkbox" checked={following} onChange={event => setFollowing(event.target.checked)} />跟随终端目录</label>
    </div>
    <div className="file-split">
      <nav className="remote-tree" aria-label="远程目录树" ref={treeView}>{treeNode('/', '/', 0)}</nav>
      <div ref={fileView} className={dropTarget === current && current ? 'file-list drag-target' : 'file-list'}
        role="grid" aria-label="远程文件列表" aria-multiselectable="true" tabIndex={0}
        aria-activedescendant={focused && entries?.some(entry => entry.name === focused) ? `${id}-file-${encodeURIComponent(focused)}` : undefined}
        {...(current ? dropHandlers(current) : {})} onContextMenu={event => { event.preventDefault(); void menu() }}
        onKeyDown={listKey}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) cancelRenameTimer() }}
        onMouseDown={event => {
          if ((event.target as HTMLElement).closest('.file-entry, .file-columns')) return
          cancelRenameTimer(); setRenaming(undefined); choose({ selected: [] }); fileView.current?.focus({ preventScroll: true })
        }}>
        <div className="file-columns" role="row">{columns.map(([key, label]) => <button key={key} role="columnheader"
          aria-sort={sort.key === key ? sort.descending ? 'descending' : 'ascending' : 'none'}
          onClick={() => { cancelRenameTimer(); setSort({ key, descending: sort.key === key && !sort.descending }) }}>{label}{sort.key === key ? sort.descending ? ' ↓' : ' ↑' : ''}</button>)}</div>
        {entries?.map(entry => {
          const path = join(current!, entry.name)
          const isSelected = selectedNames.has(entry.name)
          return <div className={`file-entry${isSelected ? ' selected' : ''}${focused === entry.name ? ' focused' : ''}${path === dropTarget ? ' drag-target' : ''}${cutPaths.has(path) ? ' cut' : ''}`}
          id={`${id}-file-${encodeURIComponent(entry.name)}`} data-name={entry.name} role="row" aria-selected={isSelected}
          title={entry.name + ' · 拖到本机；Shift 拖动可移动到远程目录'} key={entry.name} draggable={!renaming}
          {...(entry.kind === 'link' ? {} : dropHandlers(path, entry.kind === 'file'))}
          onDragStart={event => { if (!isSelected) choose({ selected: [entry.name], anchor: entry.name, focused: entry.name }); startRemoteDrag(event, isSelected ? selectedPaths : [path]) }}
          onDragEnd={endDrag}
          onClick={event => selectRow(event, entry.name)} onDoubleClick={() => { cancelRenameTimer(); void openItem(entry, path).catch(onProblem) }}
          onContextMenu={event => { event.preventDefault(); event.stopPropagation(); void menu(entry) }}
          >
          <span className="file-name" role="gridcell"><SystemFileIcon name={entry.name} kind={entry.kind} />
            {renaming?.path === path && !renaming.tree ? renameInput() : <span>{entry.name}</span>}</span>
          <span role="gridcell">{entry.kind === 'file' ? bytes(entry.size) : '—'}</span><span role="gridcell" title={fileTypeName(entry, typeLabels)}>{fileTypeName(entry, typeLabels)}</span>
          <span role="gridcell">{entry.modified > 0 ? new Date(entry.modified).toLocaleString('zh-CN', { hour12: false }) : '—'}</span>
          <span role="gridcell" className="mono">{permissions(entry)}</span><span role="gridcell">{owner(entry)}</span>
        </div>})}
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
              <span>{action.batch ? `选中的 ${action.batch.length} 个项目` : action.entry?.name}</span></p>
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
            {(action.entry?.kind === 'directory' || action.batch?.some(item => item.kind === 'directory')) && <fieldset className="permission-recursion" disabled={busy}>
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
