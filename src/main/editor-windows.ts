import { t as uiText } from '../shared/i18n';
import { BrowserWindow, dialog, ipcMain, nativeTheme, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import path from 'node:path'
import { z } from 'zod'
import type { FileEdit } from '../shared/api'
import { rendererSource } from './renderer-source'
import type { Sessions } from './sessions'
import { editableTextLimit, editableTextSizeMessage, textEncodings } from '../shared/text-editing'

const editorPage = path.join(__dirname, '../renderer/editor.html')
const isEditorPage = rendererSource(editorPage)

type Editor = { window: BrowserWindow; session: string; path: string; file: FileEdit; dirty: boolean; saving: boolean; confirming: boolean }

export class EditorWindows {
  private readonly windows = new Set<Editor>()
  private readonly senders = new Map<number, Editor>()

  constructor(private readonly connections: Sessions, private readonly onEmpty: () => void) {
    connections.onFileMove(session => {
      for (const editor of this.windows) {
        if (editor.session !== session || editor.path === editor.file.path) continue
        editor.path = editor.file.path
        if (!editor.window.isDestroyed()) {
          editor.window.setTitle(`${path.posix.basename(editor.path)} · 远程文本编辑器`)
          editor.window.webContents.send('editor:path', editor.path)
        }
      }
    })
    ipcMain.handle('editor:document', event => {
      const { file } = this.authorize(event)
      return { path: file.path, text: file.text, format: file.format }
    })
    ipcMain.handle('editor:reopen', async (event, value: unknown) => {
      const editor = this.authorize(event)
      const encoding = z.union([z.literal('auto'), z.enum(textEncodings)]).parse(value)
      if (editor.saving) throw new Error('请等待当前编辑操作完成。')
      editor.saving = true
      try {
        if (editor.dirty) {
          const { response } = await dialog.showMessageBox(editor.window, {
            type: 'warning', title: uiText('重新打开文件'), message: uiText('切换读取编码会放弃未保存的修改。'),
            buttons: [uiText('继续编辑'), uiText('放弃修改并重新打开')], defaultId: 0, cancelId: 0,
          })
          if (response !== 1) return null
        }
        const file = await connections.readFile(editor.session, editor.file.path, encoding === 'auto' ? undefined : encoding)
        if (editor.window.isDestroyed()) { connections.releaseFile(editor.session, file); return null }
        connections.releaseFile(editor.session, editor.file)
        editor.file = file
        editor.dirty = false
        return { path: file.path, text: file.text, format: file.format }
      } finally { editor.saving = false }
    })
    ipcMain.handle('editor:save', async (event, text: unknown) => {
      const editor = this.authorize(event)
      if (editor.saving) return
      const content = z.string().max(editableTextLimit(editor.file.path), editableTextSizeMessage(editor.file.path)).parse(text)
      editor.saving = true
      try {
        editor.file = await connections.writeFile(editor.session, { ...editor.file, text: content })
        editor.dirty = false
      } finally { editor.saving = false }
    })
    ipcMain.on('editor:dirty', (event, dirty: unknown) => {
      const editor = this.from(event)
      if (editor && typeof dirty === 'boolean') editor.dirty = dirty
    })
    ipcMain.on('editor:close', (event) => { this.from(event)?.window.close() })
  }

  hasOpenWindows() { return this.windows.size > 0 }

  async open(session: string, remote: string, signal: AbortSignal) {
    const existing = [...this.windows].find(editor => editor.session === session && editor.file.path === remote)
    if (existing) { this.reveal(existing.window); return }
    const file = await this.connections.readFile(session, remote)
    if (signal.aborted) { this.connections.releaseFile(session, file); signal.throwIfAborted() }
    const pending = [...this.windows].find(editor => editor.session === session && editor.file.path === file.path)
    if (pending) { this.connections.releaseFile(session, file); this.reveal(pending.window); return }
    const title = `${path.posix.basename(file.path)} · 远程文本编辑器`
    const window = new BrowserWindow({
      width: 1050, height: 760, minWidth: 620, minHeight: 400, show: false, title, backgroundColor: nativeTheme.shouldUseDarkColors?'#242424':'#ffffff',
      titleBarStyle: 'hidden',
      ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 12, y: 11 } } :
        { titleBarOverlay: { color: nativeTheme.shouldUseDarkColors?'#161616':'#f2f2f2', symbolColor: nativeTheme.shouldUseDarkColors?'#d8d8d8':'#30343a', height: 36 } }),
      webPreferences: {
        preload: path.join(__dirname, 'editor-preload.js'), sandbox: true, nodeIntegration: false, contextIsolation: true,
      },
    })
    const updateLook=()=>{if(window.isDestroyed())return;const dark=nativeTheme.shouldUseDarkColors;window.setBackgroundColor(dark?'#242424':'#ffffff');if(process.platform!=='darwin')window.setTitleBarOverlay({color:dark?'#161616':'#f2f2f2',symbolColor:dark?'#d8d8d8':'#30343a',height:36})};
    nativeTheme.on('updated',updateLook);window.once('closed',()=>nativeTheme.off('updated',updateLook));
    const editor: Editor = { window, session, path: file.path, file, dirty: false, saving: false, confirming: false }
    const sender = window.webContents.id
    this.windows.add(editor)
    this.senders.set(sender, editor)
    window.removeMenu()
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', event => event.preventDefault())
    window.on('page-title-updated', event => event.preventDefault())
    window.on('close', event => {
      if (!editor.dirty && !editor.saving) return
      event.preventDefault()
      if (!editor.saving && !editor.confirming) void this.confirmDiscard(editor).catch(() => {})
    })
    window.once('closed', () => {
      this.windows.delete(editor)
      this.connections.releaseFile(session, editor.file)
      this.senders.delete(sender)
      if (!this.hasOpenWindows()) this.onEmpty()
    })
    window.once('ready-to-show', () => this.reveal(window))
    try { await window.loadFile(editorPage) }
    catch (error) {
      if (!window.isDestroyed()) window.destroy()
      throw error
    }
  }

  private reveal(window: BrowserWindow) {
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }

  private from(event: IpcMainEvent | IpcMainInvokeEvent) {
    const editor = this.senders.get(event.sender.id)
    return editor && event.senderFrame === event.sender.mainFrame && isEditorPage(event.senderFrame.url) ? editor : undefined
  }

  private authorize(event: IpcMainInvokeEvent) {
    const editor = this.from(event)
    if (!editor) throw new Error('不受信任的编辑器请求来源。')
    return editor
  }

  private async confirmDiscard(editor: Editor) {
    editor.confirming = true
    try {
      const { response } = await dialog.showMessageBox(editor.window, {
        type: 'warning', title: uiText("关闭远程文本编辑器"), message: uiText("文件有未保存的修改。"),
        buttons: ['继续编辑', '放弃修改'], defaultId: 0, cancelId: 0,
      })
      if (response === 1 && !editor.window.isDestroyed()) {
        editor.dirty = false
        editor.window.close()
      }
    } finally { editor.confirming = false }
  }
}
