import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { dialog, Menu, shell, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'
import type { FileEdit, FileEntry, FileMenuAction, ProcessMenuAction, TerminalMenuAction } from '../shared/api'
import type { Sessions } from './sessions'
import { writeAtomic } from './store'

export function fileMenu(window: BrowserWindow, kind?: FileEntry['kind']) {
  return new Promise<FileMenuAction | null>(resolve => {
    let picked: FileMenuAction | null = null
    const item = (label: string, action: FileMenuAction, enabled = true): MenuItemConstructorOptions =>
      ({ label, enabled, click: () => { picked = action; resolve(action) } })
    const separator: MenuItemConstructorOptions = { type: 'separator' }
    const file = kind === 'file'
    const selected = kind !== undefined
    Menu.buildFromTemplate([
      item('刷新', 'refresh'), separator,
      item('打开', 'open', selected),
      { label: '打开方式', enabled: file, submenu: [item('内置文本编辑器', 'text'), item('系统关联程序', 'system')] },
      { label: '选择文本编辑器', submenu: [item('CodeMirror', 'text', file), item('外部编辑器', 'external', file), separator, item('设置外部编辑器…', 'editor')] },
      separator, item('复制路径', 'copy'), separator, item('下载', 'download', selected), item('上传…', 'upload'),
      item('打包下载…', 'archive', selected), separator,
      { label: '新建', submenu: [item('文件夹', 'mkdir'), item('文件', 'createFile')] },
      item('重命名…', 'rename', selected), item('删除…', 'delete', selected), item('递归删除…', 'recursive', kind === 'directory'),
      separator, item('文件权限…', 'permissions', file || kind === 'directory'),
    ]).popup({ window, callback: () => setTimeout(() => resolve(picked), 0) })
  })
}

export function processMenu(window: BrowserWindow, hasCommand: boolean, hasExecutable: boolean) {
  return new Promise<ProcessMenuAction | null>(resolve => {
    Menu.buildFromTemplate([
      { label: '查看进程详情', click: () => resolve('details') }, { type: 'separator' },
      { label: '复制 PID', click: () => resolve('pid') },
      { label: '复制命令行', enabled: hasCommand, click: () => resolve('command') },
      { label: '复制可执行路径', enabled: hasExecutable, click: () => resolve('executable') },
    ]).popup({ window, callback: () => setTimeout(() => resolve(null), 0) })
  })
}

export function terminalMenu(window: BrowserWindow, selected: boolean, connected: boolean) {
  return new Promise<TerminalMenuAction | null>(resolve => {
    Menu.buildFromTemplate([
      { label: '复制', enabled: selected, click: () => resolve('copy') },
      { label: '粘贴', enabled: connected, click: () => resolve('paste') },
      { label: '粘贴选中文本', enabled: selected && connected, click: () => resolve('pasteSelection') },
      { type: 'separator' }, { label: '查找', click: () => resolve('find') },
      { label: '清空缓存', click: () => resolve('clear') },
      { label: '重新连接', enabled: !connected, click: () => resolve('reconnect') },
    ]).popup({ window, callback: () => setTimeout(() => resolve(null), 0) })
  })
}

type ExternalFile = { folder: string; local: string; session: string; file: FileEdit }
const safeExtensions = new Set(['.txt', '.log', '.json', '.csv', '.md', '.png', '.jpg', '.jpeg', '.bmp', '.gif', '.webp', '.pdf'])
const maxText = 1024 * 1024

export class RemoteFileTools {
  private readonly drafts = new Map<string, ExternalFile>()
  private readonly views = new Set<string>()

  constructor(private readonly window: BrowserWindow, private readonly sessions: Sessions, private readonly config: string, private readonly temp: string) {}

  async chooseEditor() {
    const result = await dialog.showOpenDialog(this.window, { title: '选择外部文本编辑器', properties: ['openFile'],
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
      await this.sessions.verifyRegularFile(id, remote, 16 * maxText)
      if (this.views.size >= 64) throw new Error('当前会话已打开过多系统预览文件。')
    }
    const folder = await mkdtemp(path.join(this.temp, 'workbench-file-'))
    const local = path.join(folder, 'remote' + (/^\.[a-z0-9]{1,12}$/.test(extension) ? extension : '.txt'))
    try {
      if (!editor) {
        await this.sessions.transfer(id, local, remote, false)
        const problem = await shell.openPath(local)
        if (problem) throw new Error('系统没有可打开此文件的应用。')
        this.views.add(folder)
        return null
      }
      const file = await this.sessions.readFile(id, remote)
      await writeFile(local, file.text, { mode: 0o600, flag: 'wx' })
      const child = spawn(editor, [local], { stdio: 'ignore', detached: true, windowsHide: false })
      await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
      child.unref()
      const handle = randomUUID()
      this.drafts.set(handle, { folder, local, session: id, file })
      return handle
    } catch (error) {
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
        const buffer = Buffer.alloc(maxText + 1)
        let length = 0
        while (length < buffer.length) {
          const { bytesRead } = await descriptor.read(buffer, length, buffer.length - length, null)
          if (!bytesRead) break
          length += bytesRead
        }
        const content = buffer.subarray(0, length)
        if (length > maxText || content.includes(0)) throw new Error('外部文件超出 1 MB 文本范围。')
        const text = new TextDecoder('utf-8', { fatal: true }).decode(content)
        if (text !== draft.file.text) await this.sessions.writeFile(draft.session, { ...draft.file, text })
      } finally { await descriptor.close() }
    }
    this.drafts.delete(handle)
    await this.clearFolder(draft.folder).catch(() => {})
  }

  private async clearFolder(folder: string) {
    const relative = path.relative(path.resolve(this.temp), path.resolve(folder))
    if (/^workbench-file-[a-z0-9]{6}$/i.test(relative)) await rm(folder, { recursive: true, force: true })
  }

  async dispose() {
    const folders = [...this.views, ...[...this.drafts.values()].map(draft => draft.folder)]
    await Promise.allSettled(folders.map(folder => this.clearFolder(folder)))
  }
}
