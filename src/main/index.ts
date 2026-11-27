import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { diagnosticSchema, fileKindSchema, finalShellCredentials, hostSchema, localShellSchema, proxySchema, quickSchema, secretSchema, termiusCredentials, termiusHostInput, type Secret } from '../shared/api'
import { fileMenu, processMenu, RemoteFileTools, terminalMenu } from './remote-file-tools'
import { pullFinalShell } from './finalshell-cloud'
import { findFinalShellThemes } from './finalshell-themes'
import { generatePrivateKey, publicIdentity, readPrivateKey } from './keys'
import { availableShells } from './local-shells'
import { Sessions } from './sessions'
import { detectFinalShell, readBackup, readFinalShell, Store, writeAtomic } from './store'
import { TermiusVault, type CloudKey } from './termius-vault'
import { rendererSource } from './renderer-source'

const rendererPath = path.join(__dirname, '../renderer/index.html')
const isRendererUrl = rendererSource(rendererPath)
const uuid = z.string().uuid()
const localPort = z.number().int().min(0).max(65535)
const remotePort = localPort.min(1)
const cols = z.number().int().min(2).max(1000)
const rows = z.number().int().min(1).max(600)
const sshHost = hostSchema.shape.host
const remotePath = z.string().min(1).max(4096).refine(value => !value.includes('\0'))
const basename = z.string().min(1).max(255).refine(value => !/[\/\\\0]/.test(value) && !['.', '..'].includes(value))
const request = z.object({ id: uuid, hostId: uuid.optional(), termiusHostId: z.string().min(1).max(80).optional(), secret: secretSchema.optional(), localShell: localShellSchema.optional(), cols, rows })
  .refine(value => !(value.hostId && value.termiusHostId))
const fileEdit = z.object({ path: remotePath, text: z.string().max(1048576), version: z.string().regex(/^[a-f0-9]{64}$/) })

let mainWindow: BrowserWindow | undefined
let sessions: Sessions | undefined

async function protect(value: string) {
  if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
    throw new Error('系统密钥库不可用，无法保存凭据。')
  }
  return (await safeStorage.encryptStringAsync(value)).toString('base64')
}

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
  const finalShellRoots = [app.getPath('home'), app.getPath('appData'), process.env.LOCALAPPDATA, process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'], process.env.ProgramData, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'),
    'C:\\App', 'D:\\App']
    .flatMap(root => root ? [path.join(root, 'FinalShell'), path.join(root, '.finalshell')] : [])
  let detectedPaths = new Set<string>()
  let syncing = false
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
  window.removeMenu()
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
  const deviceFile = path.join(app.getPath('userData'), 'termius-device.json')
  const termius = new TermiusVault(async () => {
    try { return uuid.parse(JSON.parse(await readFile(deviceFile, 'utf8')).id) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const id = randomUUID()
      await writeAtomic(deviceFile, { id })
      return id
    }
  }, view => send('termius', view))
  window.once('closed', () => termius.dispose())
  const localSecret = async (id: string) => {
    const encoded = store.secret(id)
    if (!encoded) return {}
    const decrypted = await safeStorage.decryptStringAsync(Buffer.from(encoded, 'base64'))
    return secretSchema.parse(JSON.parse(decrypted.result))
  }
  const connections = new Sessions(
    store,
    localSecret,
    async ({ host, fingerprint, previous, algorithm, cloud, signal }) => {
      const changed = previous.length > 0
      const target = displayEndpoint([host.host, host.port])
      const current = `${fingerprint}${algorithm ? ` (${algorithm})` : ''}`
      const confirm = await dialog.showMessageBox(window, {
        type: 'warning', title: 'SSH 主机指纹', message: changed ? `${target} 的主机指纹已变化` : `首次连接 ${target}`,
        detail: `请通过可信途径核对服务器指纹。\n\n${changed ? `此前信任的指纹\n${previous.join('\n')}\n\n` : ''}服务器当前提供的指纹\n${current}${cloud ? '\n\n确认后，信任记录保存在本机。' : ''}`,
        buttons: ['取消', changed ? '更新本机信任并连接' : '信任并连接'], defaultId: 0, cancelId: 0, noLink: true, signal,
      })
      return confirm.response === 1
    },
    event => send('session', event),
    event => send('transfer', event),
    async id => {
      const encrypted = store.proxySecret(id)
      return encrypted ? (await safeStorage.decryptStringAsync(Buffer.from(encrypted, 'base64'))).result : undefined
    },
  )
  sessions = connections
  const remoteFiles = new RemoteFileTools(window, connections, path.join(app.getPath('userData'), 'external-editor.json'), app.getPath('temp'))
  window.once('closed', () => { void remoteFiles.dispose() })
  const isRenderer = (event: IpcMainInvokeEvent | IpcMainEvent) =>
    event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame && isRendererUrl(event.senderFrame.url)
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
  const cloudId = z.string().min(1).max(80)
  const cloudKind = z.enum(['host', 'key', 'fingerprint'])
  const endpointSchema = z.tuple([sshHost, remotePort])
  const displayEndpoint = ([host, port]: z.infer<typeof endpointSchema>) => port === 22 ? host : `[${host}]:${port}`
  const localKeyForCloud = async (keyPath: string, name: string, passphrase?: string): Promise<CloudKey> => {
    const privateKey = await readPrivateKey(keyPath)
    const identity = publicIdentity(privateKey, passphrase || '')
    return { name, privateKey: privateKey.toString('utf8'), publicKey: identity.publicKey, passphrase }
  }
  const copyKeyToLocal = async (key: CloudKey) => {
    const identity = publicIdentity(key.privateKey, key.passphrase || '')
    const current = store.resources.keys.find(item => item.fingerprint === identity.fingerprint)
    if (current) return current.id
    const id = randomUUID()
    const directory = path.join(app.getPath('userData'), 'keys')
    const privatePath = path.join(directory, id)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(privatePath, key.privateKey, { mode: 0o600, flag: 'wx' })
    try { await store.saveKey({ id, name: key.name.slice(0, 160), path: privatePath, ...identity }) }
    catch (error) { await rm(privatePath, { force: true }); throw error }
    return id
  }
  handle('termiusView', empty, () => termius.view())
  handle('termiusLogin', z.tuple([termiusCredentials]), async credentials => {
    try { return await termius.login(credentials) }
    catch (error) {
      if (error instanceof z.ZodError) {
        throw new Error('Termius 返回了当前版本无法识别的字段（' + error.issues.map(issue => issue.path.join('.')).slice(0, 4).join('、') + '）。')
      }
      throw error
    }
  })
  handle('termiusLogout', empty, () => termius.logout())
  handle('termiusRefresh', empty, () => termius.refresh())
  handle('termiusSave', z.tuple([termiusHostInput]), input => termius.saveHost(input))
  handle('termiusRemove', z.tuple([cloudKind, cloudId, z.string().length(64).optional()]), (kind, id, revision) => termius.remove(kind, id, revision))
  handle('termiusLocalFingerprints', empty, () => store.hostKeyEndpoints().flatMap(id => {
    try { return [{ id, label: displayEndpoint(endpointSchema.parse(JSON.parse(id))) }] }
    catch { return [] }
  }))
  handle('termiusCopyIn', z.tuple([cloudKind, z.string().min(1).max(512), z.string().max(4096).optional()]), async (kind, id, passphrase) => {
    const account = termius.accountId
    if (!account) throw new Error('请先登录 Termius。')
    if (kind === 'fingerprint') {
      const endpoint = endpointSchema.parse(JSON.parse(id))
      const key = store.hostPublicKey(id)
      if (!key) throw new Error('本地记录尚未保存公钥，请先重新连接该主机。')
      return termius.saveFingerprint(displayEndpoint(endpoint), key, account)
    }
    if (kind === 'key') {
      const key = store.key(uuid.parse(id))
      return termius.saveKey(await localKeyForCloud(key.path, key.name, passphrase), account)
    }
    const host = store.host(uuid.parse(id))
    if (host.proxyId || host.jumpId) throw new Error('含代理或跳板的连接需先在 Termius 中单独配置。')
    const secret = await localSecret(id)
    const keyPath = host.auth === 'key' ? host.keyId ? store.key(host.keyId).path : host.keyPath : undefined
    if (host.auth === 'key' && !keyPath) throw new Error('此连接还没有可复制的本地私钥。')
    const key = keyPath ? await localKeyForCloud(keyPath, host.name, secret.passphrase) : undefined
    return termius.saveHost({ ...host, password: secret.password }, key, account)
  })
  handle('termiusCopyOut', z.tuple([cloudKind, cloudId]), async (kind, id) => {
    if (kind === 'fingerprint') {
      const { hosts, key, fingerprint } = termius.localFingerprint(id)
      if (!fingerprint) throw new Error('此 Termius 主机指纹缺少可验证的公钥。')
      const endpoints = hosts.split(',').map(value => {
        const bracket = /^\[([^\]]+)\]:(\d+)$/.exec(value.trim())
        return endpointSchema.parse(bracket ? [bracket[1].toLowerCase(), Number(bracket[2])] : [value.trim().toLowerCase(), 22])
      })
      await store.saveFingerprints(endpoints.map(endpoint => ({ endpoint: JSON.stringify(endpoint), fingerprint, publicKey: key })))
      return
    }
    if (kind === 'key') { await copyKeyToLocal(termius.localKey(id)); return }
    const host = termius.localHost(id)
    const input = hostSchema.parse({ ...host, id: undefined, auth: host.key ? 'key' : host.password ? 'password' : 'agent' })
    const secret = host.password || host.key?.passphrase ? await protect(JSON.stringify({ password: host.password, passphrase: host.key?.passphrase })) : undefined
    const keyId = host.key ? await copyKeyToLocal(host.key) : undefined
    await store.saveHost({ ...input, keyId }, secret)
  })
  handle('resources', empty, () => store.resources)
  handle('localShells', empty, availableShells)
  handle('finalShellThemes', empty, () => findFinalShellThemes(finalShellRoots))
  handle('saveHost', z.tuple([hostSchema, secretSchema.optional()]), async (host, secret?: Secret) => {
    if (secret && (secret.password || secret.passphrase)) {
      return store.saveHost(host, await protect(JSON.stringify(secret)))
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
  handle('addKey', z.tuple([z.enum(['import', 'generate']), hostSchema.shape.name, z.string().max(4096)]), async (mode, name, passphrase) => {
    const id = randomUUID()
    if (mode === 'import') {
      const result = await dialog.showOpenDialog(window, { title: '导入 SSH 私钥', properties: ['openFile', 'showHiddenFiles'] })
      const selected = result.filePaths[0]
      if (!selected) return false
      const identity = publicIdentity(await readPrivateKey(selected), passphrase)
      await store.saveKey({ id, name, path: selected, ...identity })
    } else {
      const directory = path.join(app.getPath('userData'), 'keys')
      const generated = await generatePrivateKey(passphrase)
      const identity = publicIdentity(generated.private, passphrase)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const privatePath = path.join(directory, id)
      await writeFile(privatePath, generated.private, { mode: 0o600, flag: 'wx' })
      try { await store.saveKey({ id, name, path: privatePath, ...identity }) }
      catch (error) { await rm(privatePath, { force: true }); throw error }
    }
    return true
  })
  handle('removeKey', id, value => store.removeKey(value))
  handle('copyPublicKey', id, value => clipboard.writeText(store.key(value).publicKey))
  handle('saveProxy', z.tuple([proxySchema, z.string().max(4096).optional()]), async (input, password) => {
    if (password && !input.username) throw new Error('代理需要填写认证用户名。')
    if (input.kind === 'socks5' && [input.username, password].some(value => value && Buffer.byteLength(value) > 255)) {
      throw new Error('SOCKS5 认证用户名或密码过长。')
    }
    await store.saveProxy(input, password ? await protect(password) : undefined)
  })
  handle('removeProxy', id, value => store.removeProxy(value))
  handle('findFinalShell', empty, async () => {
    const sources = await detectFinalShell(finalShellRoots)
    detectedPaths = new Set(sources.map(source => source.path))
    return sources
  })
  handle('importWorkspace', z.tuple([z.enum(['folder', 'backup']), z.string().max(4096).optional()]), async (kind, detectedPath) => {
    const isFinalShell = kind === 'folder'
    if (detectedPath && (!isFinalShell || !detectedPaths.has(detectedPath))) throw new Error('请重新检测导入来源。')
    const selected = detectedPath ?? (await dialog.showOpenDialog(window, isFinalShell
      ? { title: '选择 FinalShell 或 conn 目录', properties: ['openDirectory'] }
      : { title: '打开 Workbench 备份', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] })).filePaths[0]
    if (!selected) return null
    const imported = isFinalShell ? await readFinalShell(selected) : { backup: await readBackup(selected), invalid: 0 }
    if (isFinalShell && !imported.backup.hosts.length) throw new Error('此目录没有可导入的 FinalShell SSH 连接。')
    const merged = await store.merge(imported.backup, isFinalShell)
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
  handle('finalShellPull', z.tuple([finalShellCredentials]), async credentials => {
    if (syncing) throw new Error('已有云同步正在进行。')
    syncing = true
    try {
      const identity = path.join(app.getPath('userData'), 'finalshell-device.json')
      let device = uuid.safeParse(await readFile(identity, 'utf8').then(text => JSON.parse(text), () => undefined)).data
      if (!device) {
        device = randomUUID()
        await writeAtomic(identity, device)
      }
      const { backup, skipped, snapshots } = await pullFinalShell(credentials, device.replaceAll('-', ''))
      const result = snapshots ? await store.merge(backup) : { added: 0, skipped: 0, commandsAdded: 0 }
      return { ...result, skipped: result.skipped + skipped, snapshots }
    } finally { syncing = false }
  })

  handle('createSession', z.tuple([request]), params => {
    if (!params.termiusHostId) return connections.create(params)
    try {
      const source = termius.localHost(params.termiusHostId)
      const host = hostSchema.parse({ ...source, id: undefined, auth: source.key ? 'key' : source.password ? 'password' : 'agent' })
      return connections.create(params, { host: { ...host, id: params.id }, privateKey: source.key?.privateKey,
        secret: { password: source.password, passphrase: source.key?.passphrase }, fingerprints: termius.fingerprintsFor(host.host, host.port), accountId: termius.accountId })
    } catch {
      send('session', { id: params.id, kind: 'status', status: 'error', message: 'Termius 连接不可用。请检查 Vault 登录状态和连接资料。' })
    }
  })
  handle('closeSession', id, value => connections.close(value))
  handle('readTerminalClipboard', empty, async () => (await clipboard.readText()).slice(0, 1024 * 1024))
  handle('writeTerminalClipboard', z.tuple([z.string().max(1024 * 1024)]), text => clipboard.writeText(text))
  handle('terminalMenu', z.tuple([z.boolean(), z.boolean()]), (...args) => terminalMenu(window, ...args))
  handle('toggleFullScreen', empty, () => {
    const next = !window.isFullScreen()
    window.setFullScreen(next)
    return next
  })
  listen('data', z.tuple([uuid, z.string().max(1024 * 1024)]), (value, data) => connections.write(value, data))
  listen('resize', z.tuple([uuid, cols, rows]), (value, width, height) => connections.resize(value, width, height))
  handle('directory', z.tuple([uuid, z.union([remotePath, z.literal('')])]), (...args) => connections.directory(...args))
  const completionPath = z.string().max(4096).refine(value => !value.includes('\0'))
  handle('completePath', z.tuple([uuid, completionPath, completionPath, remotePath.optional()]), (...args) => connections.completePath(...args))
  handle('readFile', at, (...args) => connections.readFile(...args))
  handle('writeFile', z.tuple([uuid, fileEdit]), (...args) => connections.writeFile(...args))
  handle('mkdir', z.tuple([uuid, remotePath, basename]), (...args) => connections.mkdir(...args))
  handle('rename', z.tuple([uuid, remotePath, basename, basename]), (...args) => connections.rename(...args))
  handle('removeFile', z.tuple([uuid, remotePath, z.boolean()]), (...args) => connections.removeFile(...args))
  handle('removeTree', at, (...args) => connections.removeTree(...args))
  handle('createFile', z.tuple([uuid, remotePath, basename]), (...args) => connections.createFile(...args))
  handle('chmod', z.tuple([uuid, remotePath, z.number().int().min(0).max(0o7777)]), (...args) => connections.chmod(...args))
  handle('fileMenu', z.tuple([fileKindSchema.optional()]), value => fileMenu(window, value))
  handle('copyRemotePath', z.tuple([remotePath]), value => clipboard.writeText(value))
  handle('processMenu', z.tuple([z.boolean(), z.boolean()]), (...args) => processMenu(window, ...args))
  handle('copyProcessText', z.tuple([z.string().max(8192)]), value => clipboard.writeText(value))
  handle('chooseEditor', empty, () => remoteFiles.chooseEditor())
  handle('openRemote', z.tuple([uuid, remotePath, z.enum(['external', 'system'])]), (...args) => remoteFiles.open(...args))
  handle('finishExternal', z.tuple([uuid, z.boolean()]), (...args) => remoteFiles.finish(...args))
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
  handle('archive', at, async (value, remote) => {
    const name = path.posix.basename(remote).replace(/[<>:"/\\|?*]/g, '_') || 'remote-files'
    const result = await dialog.showSaveDialog(window, { title: '打包下载', defaultPath: path.join(app.getPath('downloads'), name + '.tar.gz') })
    if (!result.filePath || result.canceled) return false
    await connections.archive(value, remote, result.filePath)
    return true
  })
  handle('stats', id, value => connections.stats(value))
  handle('processes', id, value => connections.processes(value))
  handle('processDetails', z.tuple([uuid, z.number().int().min(1).max(2147483647), z.string().regex(/^\d{1,20}$/).optional()]),
    (...args) => connections.processDetails(...args))
  handle('copySshAddress', id, value => clipboard.writeText(connections.sshAddress(value)))
  handle('diagnostic', z.tuple([uuid, diagnosticSchema]), (value, kind) => connections.diagnostic(value, kind))
  handle('forwards', id, value => connections.forwards(value))
  handle('addForward', z.tuple([uuid, localPort, sshHost, remotePort]), (...args) => connections.addForward(...args))
  handle('removeForward', z.tuple([uuid, uuid]), (...args) => connections.removeForward(...args))

  await window.loadFile(rendererPath)
}
