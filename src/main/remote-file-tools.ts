import { t as uiText } from '../shared/i18n';
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { dialog, Menu, shell, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'
import type { FileEdit, FileEntry, FileMenuAction, FileOpenPreferences, NetworkMenuAction, ProcessMenuAction, TabMenuAction, TerminalMenuAction, TransferMenuAction } from '../shared/api'
import type { Sessions } from './sessions'
import { writeAtomic } from './store'
import { editableTextLimit, editableTextSizeMessage } from '../shared/text-editing'
import { encodeEditableText, readEditableText } from './editable-text'

export function fileMenu(window: BrowserWindow, kind?: FileEntry['kind'], tree = false, preferences: FileOpenPreferences = { mode: 'text', editor: 'builtIn' },
  selection: { count: number; exportable: boolean; paste: boolean; permissions?: boolean } = { count: kind ? 1 : 0, exportable: kind === 'file', paste: false }) {
  return new Promise<FileMenuAction | null>(resolve => {
    let picked: FileMenuAction | null = null
    const item = (label: string, action: FileMenuAction, enabled = true): MenuItemConstructorOptions =>
      ({ label, enabled, click: () => { picked = action; resolve(action) } })
    const separator: MenuItemConstructorOptions = { type: 'separator' }
    const radio = (label: string, action: FileMenuAction, checked: boolean): MenuItemConstructorOptions =>
      ({ ...item(label, action), type: 'radio', checked })
    const selected = selection.count > 0
    const single = selection.count === 1
    const transferActions = [item('剪切', 'cut', selected), item('移动到这里', 'paste', selection.paste)]
    const treeItems = [item('刷新', 'refresh'), item('新建文件夹', 'mkdir'), separator,
      item('重命名…', 'rename', selected), item('删除…', 'delete', selected), item('快速删除（rm 命令）', 'quickDelete', selected), separator,
      item('复制路径', 'copy'), ...transferActions, item('下载', 'download', selected), item('上传…', 'upload'), separator,
      item('重建目录树', 'rebuild'), item('文件权限…', 'permissions', selected)]
    Menu.buildFromTemplate(tree ? treeItems : [
      item('刷新', 'refresh'), separator,
      item('打开', 'open', single),
      { label: uiText("打开方式"), enabled: single && kind !== 'directory', submenu: [
        radio('文本编辑器', 'preferText', preferences.mode === 'text'), radio('系统关联', 'preferSystem', preferences.mode === 'system'),
      ] },
      { label: uiText("选择文本编辑器"), submenu: [
        radio('内置编辑器', 'preferBuiltIn', preferences.editor === 'builtIn'), radio('外部编辑器', 'preferExternal', preferences.editor === 'external'),
        separator, item('设置外部编辑器…', 'editor'),
      ] },
      separator, item('复制路径', 'copy'), ...transferActions, separator, item('下载', 'download', selected),
      item('上传…', 'upload'),
      item('打包传输…', 'archive', single), separator,
      { label: uiText("新建"), submenu: [item('文件夹', 'mkdir'), item('文件', 'createFile')] },
      item('重命名…', 'rename', single), item('删除…', 'delete', selected), item('快速删除（rm 命令）', 'quickDelete', selected),
      separator, item('文件权限…', 'permissions', selected && (selection.permissions ?? kind !== 'link')),
    ]).popup({ window, callback: () => setTimeout(() => resolve(picked), 0) })
  })
}

export function processMenu(window: BrowserWindow, hasCommand: boolean, hasExecutable: boolean) {
  return new Promise<ProcessMenuAction | null>(resolve => {
    Menu.buildFromTemplate([
      { label: uiText("查看进程详情"), click: () => resolve('details') }, { type: 'separator' },
      { label: uiText("复制 PID"), click: () => resolve('pid') },
      { label: uiText("复制命令行"), enabled: hasCommand, click: () => resolve('command') },
      { label: uiText("复制可执行路径"), enabled: hasExecutable, click: () => resolve('executable') },
    ]).popup({ window, callback: () => setTimeout(() => resolve(null), 0) })
  })
}

export function terminalMenu(window: BrowserWindow, selected: boolean, connected: boolean) {
  return new Promise<TerminalMenuAction | null>(resolve => {
    Menu.buildFromTemplate([
      { label: uiText("复制"), enabled: selected, click: () => resolve('copy') },
      { label: uiText("粘贴"), enabled: connected, click: () => resolve('paste') },
      { label: uiText("粘贴选中文本"), enabled: selected && connected, click: () => resolve('pasteSelection') },
      { type: 'separator' }, { label: uiText("查找"), click: () => resolve('find') },
      { type: 'separator' }, { label: uiText("清空缓存"), click: () => resolve('clear') },
      { type: 'separator' }, { label: uiText("重新连接"), enabled: !connected, click: () => resolve('reconnect') },
    ]).popup({ window, callback: () => setTimeout(() => resolve(null), 0) })
  })
}

export function networkMenu(window: BrowserWindow, hasIp: boolean, hasPort: boolean) {
  return new Promise<NetworkMenuAction | null>(resolve => {
    Menu.buildFromTemplate([
      { label: uiText("复制 IP"), enabled: hasIp, click: () => resolve('ip') },
      { label: uiText("复制端口"), enabled: hasPort, click: () => resolve('port') },
      { type: 'separator' }, { label: uiText("路由追踪"), enabled: hasIp, click: () => resolve('trace') },
    ]).popup({ window, callback: () => setTimeout(() => resolve(null), 0) })
  })
}

export function tabMenu(window: BrowserWindow, canDuplicate: boolean, canConnect: boolean, canConnectAll: boolean, canDisconnect: boolean, hasOthers: boolean) {
  return new Promise<TabMenuAction | null>(resolve => {
    Menu.buildFromTemplate([
      { label: uiText("复制标签"), enabled: canDuplicate, click: () => resolve('duplicate') }, { type: 'separator' },
      { label: uiText("连接"), enabled: canConnect, click: () => resolve('connect') },
      { label: uiText("连接全部"), enabled: canConnectAll, click: () => resolve('connectAll') },
      { label: uiText("断开"), enabled: canDisconnect, click: () => resolve('disconnect') }, { type: 'separator' },
      { label: uiText("关闭"), click: () => resolve('close') },
      { label: uiText("关闭其他"), enabled: hasOthers, click: () => resolve('closeOthers') },
      { label: uiText("关闭全部"), click: () => resolve('closeAll') },
    ]).popup({ window, callback: () => setTimeout(() => resolve(null), 0) })
  })
}

export function transferMenu(window: BrowserWindow, state: { retry: boolean; downloaded: boolean; removable: boolean; canClear: boolean }) {
  return new Promise<TransferMenuAction | null>(resolve => {
    Menu.buildFromTemplate([
      { label: uiText("重试"), enabled: state.retry, click: () => resolve('retry') },
      { label: uiText("打开"), enabled: state.downloaded, click: () => resolve('open') },
      { label: uiText("打开所在位置"), enabled: state.downloaded, click: () => resolve('reveal') },
      { type: 'separator' }, { label: uiText("删除记录"), enabled: state.removable, click: () => resolve('remove') },
      { label: uiText("清空记录"), enabled: state.canClear, click: () => resolve('clear') },
    ]).popup({ window, callback: () => setTimeout(() => resolve(null), 0) })
  })
}

type ExternalFile = { folder: string; local: string; session: string; file: FileEdit }
const safeExtensions = new Set(['.txt', '.log', '.json', '.csv', '.md', '.png', '.jpg', '.jpeg', '.bmp', '.gif', '.webp', '.pdf'])
const maxSystemPreviewBytes = 16 * 1024 * 1024

export class RemoteFileTools {
  private readonly drafts = new Map<string, ExternalFile>()
  private readonly views = new Set<string>()

  constructor(private readonly window: BrowserWindow, private readonly sessions: Sessions, private readonly config: string, private readonly temp: string) {}

  async chooseEditor() {
    const result = await dialog.showOpenDialog(this.window, { title: uiText("选择外部文本编辑器"), properties: ['openFile'],
      filters: process.platform === 'win32' ? [{ name: '应用程序', extensions: ['exe'] }] : undefined })
    const selected = result.filePaths[0]
    if (!selected) return null
    await writeAtomic(this.config, selected)
    return selected
  }

  async open(id: string, remote: string, mode: 'external' | 'system') {
    const extension = path.posix.extname(remote).toLowerCase()
    if (mode === 'system' && !safeExtensions.has(extension)) throw new Error('请先下载该类型的文件，或用文本编辑器打开。')
    let editor: string | null = null
    if (mode === 'external') {
      const stored = await readFile(this.config, 'utf8').then(text => JSON.parse(text) as unknown).catch(() => null)
      editor = typeof stored === 'string' && path.isAbsolute(stored) ? stored : await this.chooseEditor()
      if (!editor) return null
      if (this.drafts.size >= 16) throw new Error('请先处理已有的外部编辑文件。')
    } else {
      await this.sessions.verifyRegularFile(id, remote, maxSystemPreviewBytes)
      if (this.views.size >= 64) throw new Error('当前会话已打开过多系统预览文件。')
    }
    const folder = await mkdtemp(path.join(this.temp, 'workbench-file-'))
    const local = path.join(folder, 'remote' + (/^\.[a-z0-9]{1,12}$/.test(extension) ? extension : '.txt'))
    let editing: FileEdit | undefined
    try {
      if (!editor) {
        await this.sessions.transfer(id, local, remote, false)
        const problem = await shell.openPath(local)
        if (problem) throw new Error('系统没有可打开此文件的应用。')
        this.views.add(folder)
        return null
      }
      const file = editing = await this.sessions.readFile(id, remote)
      await writeFile(local, encodeEditableText(file.text, file.path, file.format), { mode: 0o600, flag: 'wx' })
      const child = spawn(editor, [local], { stdio: 'ignore', detached: true, windowsHide: false })
      await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
      child.unref()
      const handle = randomUUID()
      this.drafts.set(handle, { folder, local, session: id, file })
      return handle
    } catch (error) {
      if (editing) this.sessions.releaseFile(id, editing)
      await this.clearFolder(folder).catch(() => {})
      throw error
    }
  }

  async finish(handle: string, save: boolean) {
    const draft = this.drafts.get(handle)
    if (!draft) throw new Error('找不到该外部编辑文件。')
    if (save) {
      const descriptor = await open(draft.local, 'r')
      try {
        const limit = editableTextLimit(draft.file.path)
        const buffer = Buffer.alloc(limit + 1)
        let length = 0
        while (length < buffer.length) {
          const { bytesRead } = await descriptor.read(buffer, length, buffer.length - length, null)
          if (!bytesRead) break
          length += bytesRead
        }
        const content = buffer.subarray(0, length)
        if (length > limit) throw new Error(editableTextSizeMessage(draft.file.path))
        const text = readEditableText(content, draft.file.path, draft.file.format?.encoding).text
        if (text !== draft.file.text) await this.sessions.writeFile(draft.session, { ...draft.file, text })
      } finally { await descriptor.close() }
    }
    this.drafts.delete(handle)
    this.sessions.releaseFile(draft.session, draft.file)
    await this.clearFolder(draft.folder).catch(() => {})
  }

  private async clearFolder(folder: string) {
    const relative = path.relative(path.resolve(this.temp), path.resolve(folder))
    if (/^workbench-file-[a-z0-9]{6}$/i.test(relative)) await rm(folder, { recursive: true, force: true })
  }

  async dispose() {
    for (const draft of this.drafts.values()) this.sessions.releaseFile(draft.session, draft.file)
    const folders = [...this.views, ...[...this.drafts.values()].map(draft => draft.folder)]
    await Promise.allSettled(folders.map(folder => this.clearFolder(folder)))
  }
}
