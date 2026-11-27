import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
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
import { downloadName, localDirectory } from './desktop-files'
import { traceRoute } from './diagnostics'
import { resumeTermius, termiusResumeSchema } from './termius-api'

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
const request = z.object({ id: uuid, hostId: uuid.optional(), termiusHostId: z.string().min(1).max(80).optional(), secret: secretSchema.optional(),
  rememberSecret: z.boolean().optional(), localShell: localShellSchema.optional(), cols, rows })
  .refine(value => !(value.hostId && value.termiusHostId))
const fileEdit = z.object({ path: remotePath, text: z.string().max(1048576), version: z.string().regex(/^[a-f0-9]{64}$/) })
const groupName = hostSchema.shape.group
const folderName = hostSchema.shape.name.refine(value => !value.includes('/') && !value.includes('\\') && !/^[.]{1,2}$/.test(value))
const libraryItem = z.discriminatedUnion('kind', [z.object({ kind: z.literal('host'), id: uuid }), z.object({ kind: z.literal('folder'), group: groupName })])
const libraryChange = z.discriminatedUnion('action', [
  z.object({ action: z.literal('folder'), parent: groupName, name: folderName }),
  z.object({ action: z.literal('rename'), item: libraryItem, name: hostSchema.shape.name }).refine(value =>
    value.item.kind !== 'folder' || folderName.safeParse(value.name).success, '文件夹名称无效。'),
  z.object({ action: z.literal('paste'), item: libraryItem, parent: groupName, move: z.boolean() }),
  z.object({ action: z.literal('delete'), item: libraryItem }),
  z.object({ action: z.literal('restore'), id: uuid }),
])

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
  const windowAbort = new AbortController()
  const defaultDownloads = path.join(app.getPath('desktop'), 'Workbench 下载')
  const downloadFolder = () => store.downloadFolder ?? defaultDownloads
  window.removeMenu()
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  window.once('ready-to-show', () => window.show())
  window.once('closed', () => {
    windowAbort.abort()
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
  const termiusSessionFile = path.join(app.getPath('userData'), 'termius-session.json')
  void termius.restore(async () => {
    const file = await readFile(termiusSessionFile, 'utf8').catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return undefined
    })
    if (!file) return undefined
    const ciphertext = z.string().max(65536).parse(JSON.parse(file))
    const decrypted = await safeStorage.decryptStringAsync(Buffer.from(ciphertext, 'base64'))
    return resumeTermius(termiusResumeSchema.parse(JSON.parse(decrypted.result)))
  }, () => rm(termiusSessionFile, { force: true })).catch(() => {})
  window.once('closed', () => termius.dispose())
  const localSecret = async (id: string) => {
    const encoded = store.secret(id)
    if (!encoded) return {}
    const decrypted = await safeStorage.decryptStringAsync(Buffer.from(encoded, 'base64'))
    return secretSchema.parse(JSON.parse(decrypted.result))
  }
  const trustRequests = new Map<string, (trust: boolean) => void>()
  const connections = new Sessions(
    store,
    localSecret,
    ({ host, fingerprint, previous, algorithm, signal }) => new Promise<boolean>(resolve => {
      if (signal.aborted || window.isDestroyed()) { resolve(false); return }
      const id = randomUUID()
      const abort = () => finish(false)
      const finish = (trusted: boolean) => {
        signal.removeEventListener('abort', abort)
        trustRequests.delete(id)
        send('hostTrustClosed', id)
        resolve(trusted)
      }
      trustRequests.set(id, finish)
      signal.addEventListener('abort', abort, { once: true })
      send('hostTrust', { id, address: displayEndpoint([host.host, host.port]), fingerprint, previous, algorithm })
    }),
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
  handle('answerHostTrust', z.tuple([uuid, z.boolean()]), (id, trusted) => { trustRequests.get(id)?.(trusted) })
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
    try { return await termius.login(credentials, async resume => writeAtomic(termiusSessionFile, await protect(JSON.stringify(resume)))) }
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
  handle('hasHostSecret', id, value => !!store.secret(value))
  handle('library', empty, () => store.library)
  handle('changeLibrary', z.tuple([libraryChange]), input => store.changeLibrary(input))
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
    return { added: merged.added, skipped: merged.skipped + imported.invalid, name: path.basename(selected),
      needsCredential: isFinalShell ? store.missingFinalShellCredentials(imported.backup.hosts) : undefined }
  })
  handle('exportWorkspace', z.tuple([libraryItem.optional()]), async item => {
    const result = await dialog.showSaveDialog(window, {
      defaultPath: 'shell-workbench-backup.json', filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (result.canceled || !result.filePath) return false
    await writeAtomic(result.filePath, { format: 'shell-workbench', version: 1, ...store.exportConnections(item) })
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

  handle('createSession', z.tuple([request]), async params => {
    if (!params.termiusHostId) {
      const host = params.rememberSecret && params.hostId ? store.host(params.hostId) : undefined
      const previous = host && store.secret(host.id)
      const secret = host?.auth === 'password' && params.secret?.password ? { password: params.secret.password } :
        host?.auth === 'key' && params.secret?.passphrase ? { passphrase: params.secret.passphrase } : undefined
      await connections.create(params)
      if (host && secret) await store.rememberHostSecret(host, previous, await protect(JSON.stringify(secret)))
      return
    }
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
  const localPath = remotePath.refine(value => path.isAbsolute(value))
  handle('localPlaces', empty, () => {
    const places = [
      { label: '桌面', path: app.getPath('desktop') }, { label: '当前下载位置', path: downloadFolder() },
      { label: '下载', path: app.getPath('downloads') }, { label: '文档', path: app.getPath('documents') },
      { label: '用户目录', path: app.getPath('home') },
    ]
    const roots = [...new Set(places.map(place => path.parse(place.path).root))]
    return [...places, ...roots.map(root => ({ label: root, path: root }))]
  })
  handle('localDirectory', z.tuple([localPath]), target => {
    if (target === defaultDownloads && !store.downloadFolder) return mkdir(target, { recursive: true }).then(() => localDirectory(target))
    return localDirectory(target)
  })
  const fileIcons = new Map<string, Promise<string | undefined>>()
  let iconFolder: Promise<string> | undefined
  handle('fileTypeIcon', z.tuple([z.string().regex(/^(?:folder|generic|\.[a-z0-9_-]{1,12})$/)]), type => {
    if (process.platform !== 'win32') return undefined
    const cached = fileIcons.get(type)
    if (cached) return cached
    if (fileIcons.size >= 128) return undefined
    const query = (async () => {
      const directory = await (iconFolder ??= mkdtemp(path.join(app.getPath('temp'), 'workbench-icons-')))
      const object = type === 'folder' ? directory : path.join(directory, 'file' + (type === 'generic' ? '' : type))
      if (type !== 'folder') await writeFile(object, '', { flag: 'wx' })
      const icon = await app.getFileIcon(object, { size: 'small' })
      return icon.isEmpty() ? undefined : icon.toDataURL()
    })().catch(() => undefined)
    fileIcons.set(type, query)
    return query
  })
  window.once('closed', () => {
    const directory = iconFolder
    if (directory) void Promise.allSettled(fileIcons.values()).then(() => directory).then(folder =>
      rm(folder, { recursive: true, force: true })).catch(() => {})
  })
  handle('revealLocal', z.tuple([localPath]), async target => {
    if (target === downloadFolder()) await mkdir(target, { recursive: true })
    if ((await stat(target)).isDirectory()) {
      const error = await shell.openPath(target)
      if (error) throw new Error('无法在系统文件管理器中打开目录。')
    } else shell.showItemInFolder(target)
  })
  handle('downloadFolder', empty, downloadFolder)
  handle('setDownloadFolder', z.tuple([localPath.nullable()]), async target => {
    if (target && !(await stat(target)).isDirectory()) throw new Error('请选择有效的本机目录。')
    await store.setDownloadFolder(target ?? undefined)
    return downloadFolder()
  })
  handle('upload', z.tuple([uuid, remotePath, z.array(localPath).min(1).max(50).optional()]), async (value, parent, files) => {
    const sources = files ?? (await dialog.showOpenDialog(window, { title: '上传文件', properties: ['openFile'] })).filePaths
    if (!sources.length) return false
    const directory = await connections.directory(value, parent)
    const present = new Set(directory.entries.map(entry => entry.name))
    let uploaded = false
    for (const local of sources) {
      if (!(await stat(local)).isFile()) throw new Error('请选择普通文件上传。')
      const name = basename.parse(path.basename(local))
      if (present.has(name)) {
        const confirm = await dialog.showMessageBox(window, {
          type: 'warning', message: `覆盖远程文件 ${name}？`, buttons: ['跳过', '覆盖'],
          defaultId: 0, cancelId: 0, noLink: true,
        })
        if (confirm.response !== 1) continue
      }
      await connections.transfer(value, local, path.posix.join(directory.path, name), true)
      present.add(name)
      uploaded = true
    }
    return uploaded
  })
  handle('download', at, async (value, remote) => {
    const target = downloadFolder()
    await mkdir(target, { recursive: true })
    await connections.transfer(value, path.join(target, downloadName(remote)), remote, false)
    return true
  })
  handle('archive', at, async (value, remote) => {
    const target = downloadFolder()
    await mkdir(target, { recursive: true })
    await connections.archive(value, remote, path.join(target, downloadName(remote) + '.tar.gz'))
    return true
  })
  handle('traceHost', z.tuple([sshHost]), host => traceRoute(host, windowAbort.signal))
  handle('measureDownload', id, value => connections.measureDownload(value))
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
