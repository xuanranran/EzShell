import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { hostSchema, quickSchema, secretSchema, type Secret } from '../shared/api'
import { Sessions } from './sessions'
import { readBackup, readFinalShell, Store, writeAtomic } from './store'

const rendererPath = path.join(__dirname, '../renderer/index.html')
const rendererUrl = pathToFileURL(rendererPath).href
const uuid = z.string().uuid()
const localPort = z.number().int().min(0).max(65535)
const remotePort = localPort.min(1)
const cols = z.number().int().min(2).max(1000)
const rows = z.number().int().min(1).max(600)
const sshHost = hostSchema.shape.host
const remotePath = z.string().min(1).max(4096).refine(value => !value.includes('\0'))
const basename = z.string().min(1).max(255).refine(value => !/[\/\\\0]/.test(value) && !['.', '..'].includes(value))
const request = z.object({ id: uuid, hostId: uuid.optional(), secret: secretSchema.optional(), cols, rows })
const fileEdit = z.object({ path: remotePath, text: z.string().max(1048576), version: z.string().regex(/^[a-f0-9]{64}$/) })

let mainWindow: BrowserWindow | undefined
let sessions: Sessions | undefined

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore()
    mainWindow?.focus()
  })
  app.whenReady().then(start).catch(error => {
    dialog.showErrorBox('Shell Workbench', error instanceof Error ? error.message : String(error))
    app.exit(1)
  })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', () => sessions?.closeAll())
}

async function start() {
  const store = new Store(path.join(app.getPath('userData'), 'workspace.json'))
  await store.load()
  mainWindow = new BrowserWindow({
    width: 1390, height: 860, minWidth: 970, minHeight: 610, backgroundColor: '#000000',
    title: 'Shell Workbench',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#161616', symbolColor: '#d8d8d8', height: 46 },
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), sandbox: true, nodeIntegration: false, contextIsolation: true,
    },
  })
  const window = mainWindow
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  window.once('ready-to-show', () => window.show())
  window.once('closed', () => {
    sessions?.closeAll()
    mainWindow = undefined
  })
  const send = (name: string, payload: unknown) => {
    if (!window.isDestroyed()) window.webContents.send('workbench:' + name, payload)
  }
  const connections = new Sessions(
    store,
    async id => {
      const encoded = store.secret(id)
      if (!encoded) return {}
      const decrypted = await safeStorage.decryptStringAsync(Buffer.from(encoded, 'base64'))
      return secretSchema.parse(JSON.parse(decrypted.result))
    },
    async ({ host, fingerprint }) => {
      const confirm = await dialog.showMessageBox(window, {
        type: 'warning', title: 'SSH 主机指纹', message: `首次连接 ${host.host}:${host.port}`,
        detail: `请与服务器提供的指纹核对后再信任。\n\n${fingerprint}`,
        buttons: ['取消', '信任并连接'], defaultId: 0, cancelId: 0, noLink: true,
      })
      return confirm.response === 1
    },
    event => send('session', event),
    event => send('transfer', event),
  )
  sessions = connections
  const isRenderer = (event: IpcMainInvokeEvent | IpcMainEvent) =>
    event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame && event.senderFrame.url === rendererUrl
  const handle = <T extends z.ZodTuple, R>(name: string, schema: T, action: (...args: z.output<T>) => R) => {
    ipcMain.handle('workbench:' + name, (event, ...args: unknown[]) => {
      if (!isRenderer(event)) throw new Error('不受信任的请求来源。')
      return action(...schema.parse(args))
    })
  }
  const listen = <T extends z.ZodTuple>(name: string, schema: T, action: (...args: z.output<T>) => void) => {
    ipcMain.on('workbench:' + name, (event, ...args: unknown[]) => {
      const parsed = schema.safeParse(args)
      if (isRenderer(event) && parsed.success) action(...parsed.data)
    })
  }
  const empty = z.tuple([])
  const id = z.tuple([uuid])
  const at = z.tuple([uuid, remotePath])

  handle('workspace', empty, () => store.workspace)
  handle('saveHost', z.tuple([hostSchema, secretSchema.optional()]), async (host, secret?: Secret) => {
    if (secret && (secret.password || secret.passphrase)) {
      if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
        throw new Error('系统密钥库不可用。请不保存密码，连接时临时输入。')
      }
      const cipher = await safeStorage.encryptStringAsync(JSON.stringify(secret))
      return store.saveHost(host, cipher.toString('base64'))
    }
    return store.saveHost(host)
  })
  handle('removeHost', id, value => store.removeHost(value))
  handle('saveCommand', z.tuple([quickSchema]), command => store.saveCommand(command))
  handle('removeCommand', id, value => store.removeCommand(value))
  handle('recordCommand', z.tuple([z.string().trim().min(1).max(8192)]), command => store.record(command))
  handle('keyFile', empty, async () => {
    const selected = await dialog.showOpenDialog(window, { title: '选择 SSH 私钥', properties: ['openFile', 'showHiddenFiles'] })
    return selected.canceled ? null : selected.filePaths[0]
  })
  handle('importWorkspace', empty, async () => {
    const choice = await dialog.showMessageBox(window, {
      type: 'question', title: '导入连接', message: '选择导入来源',
      detail: 'FinalShell 云端资料可先在官方客户端同步，再选择它的安装目录或 conn 目录。',
      buttons: ['取消', 'FinalShell 连接目录', 'Workbench 备份'], cancelId: 0, defaultId: 1, noLink: true,
    })
    if (!choice.response) return null
    const isFinalShell = choice.response === 1
    const result = await dialog.showOpenDialog(window, isFinalShell
      ? { title: '选择 FinalShell 或 conn 目录', properties: ['openDirectory'] }
      : { title: '打开 Workbench 备份', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] })
    if (result.canceled) return null
    const selected = result.filePaths[0]
    const imported = isFinalShell ? await readFinalShell(selected) : { backup: await readBackup(selected), invalid: 0 }
    const merged = await store.merge(imported.backup)
    return { added: merged.added, skipped: merged.skipped + imported.invalid, name: path.basename(selected) }
  })
  handle('exportWorkspace', empty, async () => {
    const result = await dialog.showSaveDialog(window, {
      defaultPath: 'shell-workbench-backup.json', filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (result.canceled || !result.filePath) return false
    await writeAtomic(result.filePath, { format: 'shell-workbench', version: 1, ...store.workspace })
    return true
  })
  handle('openVendor', empty, () => shell.openExternal('https://www.hostbuf.com/t/1081.html'))

  handle('createSession', z.tuple([request]), params => connections.create(params))
  handle('closeSession', id, value => connections.close(value))
  listen('data', z.tuple([uuid, z.string().max(1024 * 1024)]), (value, data) => connections.write(value, data))
  listen('resize', z.tuple([uuid, cols, rows]), (value, width, height) => connections.resize(value, width, height))
  handle('directory', z.tuple([uuid, z.union([remotePath, z.literal('')])]), (...args) => connections.directory(...args))
  handle('readFile', at, (...args) => connections.readFile(...args))
  handle('writeFile', z.tuple([uuid, fileEdit]), (...args) => connections.writeFile(...args))
  handle('mkdir', z.tuple([uuid, remotePath, basename]), (...args) => connections.mkdir(...args))
  handle('rename', z.tuple([uuid, remotePath, basename, basename]), (...args) => connections.rename(...args))
  handle('removeFile', z.tuple([uuid, remotePath, z.boolean()]), (...args) => connections.removeFile(...args))
  handle('upload', at, async (value, parent) => {
    const result = await dialog.showOpenDialog(window, { title: '上传文件', properties: ['openFile'] })
    if (result.canceled) return false
    const local = result.filePaths[0]
    const name = basename.parse(path.basename(local))
    const directory = await connections.directory(value, parent)
    if (directory.entries.some(entry => entry.name === name)) {
      const confirm = await dialog.showMessageBox(window, {
        type: 'warning', message: `覆盖远程文件 ${name}？`, buttons: ['取消', '覆盖'],
        defaultId: 0, cancelId: 0, noLink: true,
      })
      if (confirm.response !== 1) return false
    }
    await connections.transfer(value, local, path.posix.join(directory.path, name), true)
    return true
  })
  handle('download', at, async (value, remote) => {
    const name = path.posix.basename(remote).replace(/[<>:"/\\|?*]/g, '_')
    const result = await dialog.showSaveDialog(window, { title: '下载文件', defaultPath: path.join(app.getPath('downloads'), name) })
    if (result.canceled || !result.filePath) return false
    await connections.transfer(value, result.filePath, remote, false)
    return true
  })
  handle('stats', id, value => connections.stats(value))
  handle('forwards', id, value => connections.forwards(value))
  handle('addForward', z.tuple([uuid, localPort, sshHost, remotePort]), (...args) => connections.addForward(...args))
  handle('removeForward', z.tuple([uuid, uuid]), (...args) => connections.removeForward(...args))

  await window.loadFile(rendererPath)
}
