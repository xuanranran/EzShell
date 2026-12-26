import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, safeStorage, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { connectionIdentity, diagnosticSchema, fileKindSchema, fileOpenPreferencesSchema, permissionScopeSchema, finalShellCredentials, hostSchema, localShellSchema, proxySchema, quickSchema, secretSchema, termiusCredentials, termiusHostInput, termiusHostUpdate, type Secret, type Transfer } from '../shared/api'
import { fileMenu, networkMenu, processMenu, RemoteFileTools, tabMenu, terminalMenu, transferMenu } from './remote-file-tools'
import { FinalShellAccount } from './finalshell-account'
import { findFinalShellThemes } from './finalshell-themes'
import { generatePrivateKey, publicIdentity, readPrivateKey } from './keys'
import { availableShells } from './local-shells'
import { Sessions } from './sessions'
import { detectFinalShell, parseConnectionText, readBackup, readFinalShell, Store, writeAtomic } from './store'
import { TermiusVault, type CloudKey } from './termius-vault'
import { rendererSource } from './renderer-source'
import { downloadName, localDirectory, safeFileName, windowsFileTypeLabels } from './desktop-files'
import { traceRoute } from './diagnostics'
import { lookupHostRegistration } from './host-registration'
import { EditorWindows } from './editor-windows'
import { resumeTermius, termiusResumeSchema } from './termius-api'
import { appUpdateTarget, checkAppUpdate, createAppUpdateNotesReader, releasesPage } from './app-updates'
import { prepareNativeFileDrag, startNativeFileDrag } from './native-file-drag'
import { cleanWindowsUpdateCaches, clearWindowsUpdate, downloadWindowsUpdate, launchWindowsUpdate } from './windows-updates'
import { GitHubSync, githubAppSlug, githubClientId } from './github-sync'
import { githubPersonalToken } from './github-sync-api'
import { syncPreferencesSchema } from './sync-snapshot'
import { canonical } from './sync-vault'
import { normalizeLanguage, setLanguage } from '../shared/i18n'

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

const appData = app.getPath('appData')
const portableDirectory = app.isPackaged && process.platform === 'win32' && process.env.PORTABLE_EXECUTABLE_DIR
const currentProfile = app.getPath('userData')
if (currentProfile === path.join(appData, app.getName())) {
  // Keep the default profile stable across changes to the app's display name.
  const profile = portableDirectory ? path.join(portableDirectory, 'EzShell Data') : path.join(appData, 'EzShell')
  if (profile !== currentProfile) {
    mkdirSync(profile, { recursive: true })
    app.setPath('userData', profile)
  }
}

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
    if (mainWindow && !mainWindow.isVisible()) mainWindow.show()
    mainWindow?.focus()
  })
  app.whenReady().then(start).catch(error => {
    dialog.showErrorBox('EzShell', error instanceof Error ? error.message : String(error))
    app.exit(1)
  })
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', () => sessions?.closeAll())
}

async function start() {
  const finalShellRoots = [app.getPath('home'), app.getPath('appData'), process.env.LOCALAPPDATA, process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'], process.env.ProgramData, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'),
    'C:\\App', 'D:\\App']
    .flatMap(root => root ? [path.join(root, 'FinalShell'), path.join(root, '.finalshell')] : [])
  let detectedPaths = new Set<string>()
  const store = new Store(path.join(app.getPath('userData'), 'workspace.json'))
  await store.load()
  const uiPreferencesFile=path.join(app.getPath('userData'),'ui-preferences.json')
  const uiPreferencesSchema=z.object({appearance:z.enum(['auto','light','dark']),language:z.enum(['zh-CN','zh-TW','zh-HK','zh-Hant','yue-Hant-HK','en','ja','ko','fr','de','es','ru']).transform(value=>normalizeLanguage(value)!)}).strict()
  let uiPreferences:z.infer<typeof uiPreferencesSchema>={appearance:'auto',language:'zh-CN'}
  try {if((await stat(uiPreferencesFile)).size<=2048)uiPreferences=uiPreferencesSchema.parse(JSON.parse(await readFile(uiPreferencesFile,'utf8')))}catch{ /* New or invalid settings use automatic appearance and Chinese. */ }
  nativeTheme.themeSource=uiPreferences.appearance==='auto'?'system':uiPreferences.appearance
  setLanguage(uiPreferences.language)
  mainWindow = new BrowserWindow({
    width: 1390, height: 860, minWidth: 970, minHeight: 610, backgroundColor: nativeTheme.shouldUseDarkColors?'#000000':'#f2f2f2',
    title: 'EzShell',
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 12, y: 16 } } :
      { titleBarOverlay: { color: nativeTheme.shouldUseDarkColors?'#161616':'#f2f2f2', symbolColor: nativeTheme.shouldUseDarkColors?'#d8d8d8':'#30343a', height: 46 } }),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), sandbox: true, nodeIntegration: false, contextIsolation: true,
    },
  })
  const window = mainWindow
  const refreshNativeAppearance=()=>{if(window.isDestroyed())return;const dark=nativeTheme.shouldUseDarkColors;window.setBackgroundColor(dark?'#000000':'#f2f2f2');if(process.platform!=='darwin')window.setTitleBarOverlay({color:dark?'#161616':'#f2f2f2',symbolColor:dark?'#d8d8d8':'#30343a',height:46})}
  nativeTheme.on('updated',refreshNativeAppearance)
  window.once('closed',()=>nativeTheme.off('updated',refreshNativeAppearance))
  const windowAbort = new AbortController()
  prepareNativeFileDrag(window, windowAbort.signal)
  const defaultDownloads = path.join(app.getPath('desktop'), 'Zsdownload')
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
  let githubSync: GitHubSync | undefined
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
  }, async () => { await store.accountUpdate(() => rm(termiusSessionFile, { force: true })); githubSync?.changed() }).catch(() => {})
  window.once('closed', () => termius.dispose())
  const finalShell = new FinalShellAccount(app.getPath('userData'), store, protect,
    async value => (await safeStorage.decryptStringAsync(Buffer.from(value, 'base64'))).result,
    view => send('finalShell', view), () => githubSync?.changed())
  const localSecret = async (id: string) => {
    const encoded = store.secret(id)
    if (!encoded) return {}
    const decrypted = await safeStorage.decryptStringAsync(Buffer.from(encoded, 'base64'))
    return secretSchema.parse(JSON.parse(decrypted.result))
  }
  const transferRecords = new Map<string, Transfer>()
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
    event => {
      if (!transferRecords.has(event.id) && transferRecords.size >= 100) {
        const oldest = transferRecords.keys().next().value
        if (oldest) transferRecords.delete(oldest)
      }
      transferRecords.set(event.id, event)
      send('transfer', event)
    },
    async id => {
      const encrypted = store.proxySecret(id)
      return encrypted ? (await safeStorage.decryptStringAsync(Buffer.from(encrypted, 'base64'))).result : undefined
    },
  )
  sessions = connections
  let hiddenForEditors = false
  const editors = new EditorWindows(connections, () => {
    if (hiddenForEditors && !window.isDestroyed()) window.close()
  })
  window.on('show', () => { hiddenForEditors = false })
  window.on('close', event => {
    if (!editors.hasOpenWindows()) return
    event.preventDefault()
    hiddenForEditors = true
    window.hide()
  })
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
  handle('uiPreferences',z.tuple([uiPreferencesSchema.optional()]),async value=>{
    if(value){const changed=JSON.stringify(uiPreferences)!==JSON.stringify(value);uiPreferences=value;nativeTheme.themeSource=value.appearance==='auto'?'system':value.appearance;setLanguage(value.language);refreshNativeAppearance();if(changed)await writeAtomic(uiPreferencesFile,JSON.stringify(value))}
    return uiPreferences
  })
  const github = githubSync = new GitHubSync({ directory: app.getPath('userData'), store, protect,
    unprotect: async value => (await safeStorage.decryptStringAsync(Buffer.from(value, 'base64'))).result,
    open: url => shell.openExternal(url), copyDeviceCode: code => clipboard.writeText(code), signal: windowAbort.signal,
    changed: view => send('githubSync', view),
    applied: (preferences, resume, changed, finalShellSession, finalShellChanged) => {
      send('githubSyncApplied', preferences)
      if (changed) void termius.adoptSession(resume, async () => {
        const current = await readFile(termiusSessionFile, 'utf8').catch(error => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
          throw error
        })
        if (!current || !resume) return !current && !resume
        const stored = (await safeStorage.decryptStringAsync(Buffer.from(z.string().parse(JSON.parse(current)), 'base64'))).result
        return canonical(termiusResumeSchema.parse(JSON.parse(stored))) === canonical(resume)
      }).catch(() => {})
      if (finalShellChanged) finalShell.adoptSession(finalShellSession)
    },
  })
  handle('githubSyncView', empty, () => github.view())
  handle('githubSyncConfigure', z.tuple([githubClientId, githubAppSlug]), (...args) => github.configure(...args))
  mainWindow.on('focus', () => github.resumeSetup())
  handle('githubSyncLogin', z.tuple([z.boolean().optional()]), prepare => github.login(prepare))
  handle('githubSyncTokenLogin', z.tuple([githubPersonalToken, z.boolean().optional()]), (...args) => github.tokenLogin(...args))
  handle('githubSyncPrepare', empty, () => github.prepare())
  handle('githubSyncCancelLogin', empty, () => github.cancelLogin())
  handle('githubSyncUnlock', z.tuple([z.string().min(12).max(1024), z.boolean()]), (...args) => github.unlock(...args))
  handle('githubSyncNow', z.tuple([z.enum(['local', 'remote']).optional()]), resolution => github.sync(resolution))
  handle('githubSyncOverwrite', z.tuple([z.enum(['upload', 'download']), z.boolean()]), (direction, confirmed) => github.overwrite(direction, confirmed))
  handle('githubSyncAutomatic', z.tuple([z.boolean()]), enabled => github.automatic(enabled))
  handle('githubSyncLock', empty, () => github.lock())
  handle('githubSyncDisconnect', empty, () => github.disconnect())
  handle('githubSyncOpen', z.tuple([z.enum(['repository', 'install', 'create', 'device', 'register', 'backups', 'tokens', 'tokenSettings'])]), async target => {
    if (target !== 'backups') return github.open(target)
    await mkdir(store.syncBackupDirectory, { recursive: true, mode: 0o700 })
    if (await shell.openPath(store.syncBackupDirectory)) throw new Error('无法打开本机备份目录。')
  })
  handle('githubSyncPreferences', z.tuple([syncPreferencesSchema]), value => github.preferences(value))
  const id = z.tuple([uuid])
  const at = z.tuple([uuid, remotePath])
  const updateTarget = appUpdateTarget(app.isPackaged, process.platform, process.arch, !!portableDirectory)
  const updateVersion = updateTarget ? app.getVersion() : null
  let pendingUpdate: ReturnType<typeof checkAppUpdate> | undefined
  let availableUpdate: Awaited<ReturnType<typeof checkAppUpdate>> = null
  let installingUpdate: Promise<void> | undefined
  const readUpdateNotes = createAppUpdateNotesReader()
  const windowsUpdateProfile = updateTarget && process.platform === 'win32' ? app.getPath('userData') : undefined
  // Finish startup cleanup before a new download can reuse the same filename.
  const clearUpdate = windowsUpdateProfile ? cleanWindowsUpdateCaches(windowsUpdateProfile, process.env.LOCALAPPDATA) : Promise.resolve()
  handle('appUpdateVersion', empty, () => updateVersion)
  handle('checkAppUpdate', empty, () => {
    if (!updateTarget || !updateVersion) return null
    return pendingUpdate ??= checkAppUpdate(updateVersion, updateTarget, windowAbort.signal)
      .then(update => { availableUpdate = update; return update })
      .finally(() => { pendingUpdate = undefined })
  })
  handle('appUpdateNotes', empty, () => availableUpdate
    ? readUpdateNotes(availableUpdate.version, windowAbort.signal) : [])
  handle('openAppUpdates', empty, () => shell.openExternal(availableUpdate ? releasesPage + '/tag/v' + availableUpdate.version : releasesPage))
  handle('installAppUpdate', empty, () => {
    if (!updateTarget || !availableUpdate) throw new Error('当前没有可安装的更新。')
    if (installingUpdate) return installingUpdate
    const checkReady = () => {
      windowAbort.signal.throwIfAborted()
      if (editors.hasOpenWindows()) throw new Error('请保存并关闭远程文本编辑器，再安装更新。')
    }
    checkReady()
    const update = availableUpdate
    const progress = (percent: number) => send('appUpdateProgress', percent)
    installingUpdate = clearUpdate.then(async () => {
      if (!windowsUpdateProfile) {
        const sparkle = require(path.join(process.resourcesPath, 'ezshell-sparkle.node')) as {
          install(version: string, report: (percent: number | null, error?: string) => void): void
        }
        return new Promise<void>((resolve, reject) => sparkle.install(update.version, (percent, error) => {
          if (error) reject(new Error(error))
          else if (percent === null) resolve()
          else progress(percent)
        }))
      }
      const installer = await downloadWindowsUpdate(update, windowsUpdateProfile, windowAbort.signal, progress)
      progress(100)
      await launchWindowsUpdate(installer, checkReady)
      setImmediate(() => app.quit())
    }).catch(async error => {
      if (windowsUpdateProfile) await clearWindowsUpdate(windowsUpdateProfile)
      installingUpdate = undefined
      throw error
    })
    return installingUpdate
  })
  handle('workspace', empty, () => store.workspace)
  handle('answerHostTrust', z.tuple([uuid, z.boolean()]), (id, trusted) => { trustRequests.get(id)?.(trusted) })
  const cloudId = z.string().min(1).max(80)
  const cloudKind = z.enum(['host', 'key', 'fingerprint'])
  const termiusEmail = termiusCredentials.shape.email.optional()
  const checkTermiusAccount = (expectedEmail?: string) => {
    const account = termius.accountId
    if (!account) throw new Error('请先登录 Termius。')
    if (expectedEmail && termius.accountEmail?.toLowerCase() !== expectedEmail.toLowerCase()) {
      throw new Error('Termius 登录账号已变化，请确认后重试。')
    }
    return account
  }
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
    try { return await termius.login(credentials, async resume => {
      const protectedSession = await protect(JSON.stringify(resume))
      await store.accountUpdate(() => writeAtomic(termiusSessionFile, protectedSession)); github.changed()
    }) }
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
  handle('termiusEdit', z.tuple([cloudId, termiusCredentials.shape.email]), (id, email) => termius.editHost(id, email))
  handle('termiusUpdate', z.tuple([termiusHostUpdate]), input => termius.updateHost(input))
  handle('termiusRemove', z.tuple([cloudKind, cloudId, z.string().length(64).optional()]), (kind, id, revision) => termius.remove(kind, id, revision))
  handle('termiusLocalFingerprints', empty, () => store.hostKeyEndpoints().flatMap(id => {
    try { return [{ id, label: displayEndpoint(endpointSchema.parse(JSON.parse(id))) }] }
    catch { return [] }
  }))
  handle('termiusCopyIn', z.tuple([cloudKind, z.string().min(1).max(512), z.string().max(4096).optional(), termiusEmail]), async (kind, id, passphrase, expectedEmail) => {
    const account = checkTermiusAccount(expectedEmail)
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
    return termius.saveHost({ ...host, password: secret.password }, key, account, !!expectedEmail)
  })
  handle('termiusCopyOut', z.tuple([cloudKind, cloudId, groupName.optional(), termiusEmail]), async (kind, id, destination, expectedEmail) => {
    checkTermiusAccount(expectedEmail)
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
    if (destination !== undefined && !store.hasLibraryGroup(destination)) throw new Error('目标文件夹已不存在。')
    if (!host.username.trim()) throw new Error('请先在 Termius 中为该连接填写 SSH 用户名。')
    const input = hostSchema.parse({ ...host, id: undefined, group: destination ?? host.group,
      auth: host.key ? 'key' : host.password ? 'password' : 'agent' })
    if (destination !== undefined && store.workspace.hosts.some(existing => connectionIdentity(existing) === connectionIdentity(input))) return
    const secret = host.password || host.key?.passphrase ? await protect(JSON.stringify({ password: host.password, passphrase: host.key?.passphrase })) : undefined
    const keyId = host.key ? await copyKeyToLocal(host.key) : undefined
    await store.saveHost({ ...input, keyId }, secret, destination !== undefined)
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
  handle('importWorkspace', z.tuple([z.enum(['folder', 'backup']), z.string().max(4096).optional(), groupName.optional()]), async (kind, detectedPath, destination) => {
    const isFinalShell = kind === 'folder'
    if (detectedPath && (!isFinalShell || !detectedPaths.has(detectedPath))) throw new Error('请重新检测导入来源。')
    const selected = detectedPath ?? (await dialog.showOpenDialog(window, isFinalShell
      ? { title: '选择 FinalShell 或 conn 目录', properties: ['openDirectory'] }
      : { title: '打开 Workbench 备份', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] })).filePaths[0]
    if (!selected) return null
    const imported = isFinalShell ? await readFinalShell(selected) : { backup: await readBackup(selected), invalid: 0 }
    if (isFinalShell && !imported.backup.hosts.length) throw new Error('此目录没有可导入的 FinalShell SSH 连接。')
    const merged = await store.merge(imported.backup, isFinalShell, destination)
    return { added: merged.added, skipped: merged.skipped + imported.invalid, name: path.basename(selected),
      needsCredential: isFinalShell ? store.missingFinalShellCredentials(imported.backup.hosts) : undefined }
  })
  handle('importConnectionText', z.tuple([z.string().trim().min(1).max(200000), groupName.optional()]), async (text, destination) => {
    const { backup, invalid } = parseConnectionText(text)
    if (!backup.hosts.length) throw new Error('没有检测到可导入的 SSH 地址。')
    const result = await store.merge(backup, true, destination)
    return { added: result.added, skipped: result.skipped + invalid, name: '文本',
      needsCredential: store.missingFinalShellCredentials(backup.hosts) }
  })
  handle('exportWorkspace', z.tuple([libraryItem.optional()]), async item => {
    const snapshot = store.exportConnections(item)
    const label = item?.kind === 'host' ? snapshot.hosts[0].name : item?.group.split(' / ').at(-1)
    const defaultPath = label ? safeFileName(label.replace(/\.json$/i, ''), 'connection') + '.json' : 'ezshell-backup.json'
    const result = await dialog.showSaveDialog(window, {
      title: item ? '导出所选项目' : '导出连接备份', defaultPath, filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (result.canceled || !result.filePath) return false
    await writeAtomic(result.filePath, { format: 'shell-workbench', version: 1, ...snapshot })
    return true
  })
  handle('openVendor', empty, () => shell.openExternal('https://www.hostbuf.com/t/1081.html'))
  handle('finalShellPull', z.tuple([finalShellCredentials]), credentials => finalShell.login(credentials))
  handle('finalShellView', empty, () => finalShell.view())
  handle('finalShellRefresh', empty, () => finalShell.refresh())
  handle('finalShellLogout', empty, () => finalShell.logout())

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
  handle('networkMenu', z.tuple([z.boolean(), z.boolean()]), (...args) => networkMenu(window, ...args))
  handle('tabMenu', z.tuple([z.boolean(), z.boolean(), z.boolean(), z.boolean(), z.boolean()]), (...args) => tabMenu(window, ...args))
  handle('terminalMenu', z.tuple([z.boolean(), z.boolean()]), (...args) => terminalMenu(window, ...args))
  handle('toggleFullScreen', empty, () => {
    const next = !window.isFullScreen()
    window.setFullScreen(next)
    return next
  })
  listen('data', z.tuple([uuid, z.string().max(1024 * 1024)]), (value, data) => connections.write(value, data))
  listen('resize', z.tuple([uuid, cols, rows]), (value, width, height) => connections.resize(value, width, height))
  handle('directory', z.tuple([uuid, z.union([remotePath, z.literal('')])]), (...args) => connections.directory(...args))
  handle('remoteKind', at, (...args) => connections.remoteKind(...args))
  const completionPath = z.string().max(4096).refine(value => !value.includes('\0'))
  handle('completePath', z.tuple([uuid, completionPath, completionPath, remotePath.optional(), z.boolean().optional(), z.boolean().optional()]), (...args) => connections.completePath(...args))
  handle('openEditor', at, (session, remote) => editors.open(session, remote, windowAbort.signal))
  handle('mkdir', z.tuple([uuid, remotePath, basename]), (...args) => connections.mkdir(...args))
  handle('rename', z.tuple([uuid, remotePath, basename, basename]), (...args) => connections.rename(...args))
  handle('removeFile', z.tuple([uuid, remotePath, z.boolean()]), (...args) => connections.removeFile(...args))
  handle('removeTree', z.tuple([uuid, z.union([remotePath, z.array(remotePath).min(1)])]), (...args) => connections.removeTree(...args))
  handle('createFile', z.tuple([uuid, remotePath, basename]), (...args) => connections.createFile(...args))
  const permissionMode = z.number().int().min(0).max(0o7777)
  handle('chmod', z.tuple([uuid, remotePath, permissionMode, permissionScopeSchema.optional(), permissionMode.optional()]),
    (...args) => connections.chmod(...args))
  const fileMenuSelection = z.object({ count: z.number().int().min(0).max(10000), exportable: z.boolean(), paste: z.boolean(), permissions: z.boolean().optional() })
  handle('fileMenu', z.tuple([fileKindSchema.optional(), z.boolean().optional(), fileOpenPreferencesSchema.optional(), fileMenuSelection.optional()]), (...args) => fileMenu(window, ...args))
  const remotePaths = z.array(remotePath).min(1).max(50)
  handle('moveRemoteFiles', z.tuple([uuid, z.array(remotePath).min(1).max(500), remotePath]), (...args) => connections.moveFiles(...args))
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
  const typeLabels = new Map<string, string>()
  const iconObjects = new Map<string, Promise<string>>()
  let iconFolder: Promise<string> | undefined
  const extension = z.string().regex(/^\.[a-z0-9_-]{1,12}$/)
  function typeObject(type: string) {
    const cached = iconObjects.get(type)
    if (cached) return cached
    const object = (async () => {
      const folder = await (iconFolder ??= mkdtemp(path.join(app.getPath('temp'), 'workbench-icons-')))
      const file = path.join(folder, 'file' + type)
      await writeFile(file, '', { flag: 'wx' })
      return file
    })()
    iconObjects.set(type, object)
    return object
  }
  let typeLookup = Promise.resolve()
  handle('fileTypeLabels', z.tuple([z.array(extension).max(40)]), async types => {
    if (process.platform !== 'win32') return {}
    const lookup = typeLookup.then(async () => {
      const missing = [...new Set(types)].filter(type => !typeLabels.has(type)).slice(0, Math.max(0, 128 - typeLabels.size))
      const files = await Promise.all(missing.map(typeObject))
      try {
        const result = await windowsFileTypeLabels(files)
        for (const type of missing) typeLabels.set(type, result[type] ?? '')
      } catch { /* Keep deterministic extension names available when Shell metadata is unavailable. */ }
    })
    typeLookup = lookup.catch(() => {})
    await lookup
    return Object.fromEntries(types.flatMap(type => typeLabels.get(type) ? [[type, typeLabels.get(type)!]] : []))
  })
  handle('fileTypeIcon', z.tuple([extension]), type => {
    if (process.platform !== 'win32') return undefined
    const cached = fileIcons.get(type)
    if (cached) return cached
    if (fileIcons.size >= 128) return undefined
    const query = (async () => {
      const icon = await app.getFileIcon(await typeObject(type), { size: 'small' })
      return icon.isEmpty() ? undefined : icon.toDataURL()
    })().catch(() => undefined)
    fileIcons.set(type, query)
    return query
  })
  window.once('closed', () => {
    const directory = iconFolder
    if (directory) void Promise.allSettled([...fileIcons.values(), typeLookup]).then(() => directory).then(folder =>
      rm(folder, { recursive: true, force: true })).catch(() => {})
  })
  handle('revealLocal', z.tuple([localPath]), async target => {
    if (target === downloadFolder()) await mkdir(target, { recursive: true })
    if ((await stat(target)).isDirectory()) {
      const error = await shell.openPath(target)
      if (error) throw new Error('无法在系统文件管理器中打开目录。')
    } else shell.showItemInFolder(target)
  })
  handle('transferMenu', z.tuple([uuid.optional()]), async value => {
    const transfer = value ? transferRecords.get(value) : undefined
    const action = await transferMenu(window, { retry: !!transfer && connections.canRetryTransfer(transfer.id),
      downloaded: !!transfer?.destination && transfer.status === 'done', removable: !!transfer && transfer.status !== 'running',
      canClear: [...transferRecords.values()].some(item => item.status !== 'running') })
    if (action === 'remove' || action === 'clear') for (const [id, item] of transferRecords) {
      if (item.status === 'running' || (action === 'remove' && id !== value)) continue
      transferRecords.delete(id)
      connections.forgetTransfer(id)
    }
    return action
  })
  handle('retryTransfer', id, async value => {
    const retried = await connections.retryTransfer(value, confirmOverwrite)
    if (retried) transferRecords.delete(value)
    return retried
  })
  handle('openTransfer', z.tuple([uuid, z.boolean()]), async (value, reveal) => {
    const transfer = transferRecords.get(value)
    if (transfer?.status !== 'done' || !transfer.destination || !(await stat(transfer.destination)).isFile()) {
      throw new Error('下载文件已不可用。')
    }
    if (reveal) shell.showItemInFolder(transfer.destination)
    else {
      const error = await shell.openPath(transfer.destination)
      if (error) throw new Error('无法打开已下载的文件。')
    }
  })
  handle('downloadFolder', empty, downloadFolder)
  handle('setDownloadFolder', z.tuple([localPath.nullable()]), async target => {
    if (target && !(await stat(target)).isDirectory()) throw new Error('请选择有效的本机目录。')
    await store.setDownloadFolder(target ?? undefined)
    return downloadFolder()
  })
  async function confirmOverwrite(name: string) {
    const confirm = await dialog.showMessageBox(window, {
      type: 'warning', message: '覆盖远程文件 ' + name + '？', buttons: ['跳过', '覆盖'],
      defaultId: 0, cancelId: 0, noLink: true,
    })
    return confirm.response === 1
  }
  async function uploadFiles(value: string, parent: string, files?: string[]) {
    const sources = files ?? (await dialog.showOpenDialog(window, { title: '上传文件', properties: ['openFile'] })).filePaths
    if (!sources.length) return false
    const directory = await connections.directory(value, parent)
    const present = new Set(directory.entries.map(entry => entry.name))
    let uploaded = false
    for (const local of sources) {
      if (!(await stat(local)).isFile()) throw new Error('请选择普通文件上传。')
      const name = basename.parse(path.basename(local))
      const overwrite = present.has(name)
      if (overwrite && !(await confirmOverwrite(name))) continue
      await connections.transfer(value, local, path.posix.join(directory.path, name), true, overwrite)
      present.add(name)
      uploaded = true
    }
    return uploaded
  }
  handle('upload', z.tuple([uuid, remotePath, z.array(localPath).min(1).max(50).optional(), z.literal('drop').optional()]),
    (value, parent, files) => uploadFiles(value, parent, files))
  handle('replaceDroppedFile', z.tuple([uuid, remotePath, localPath]), async (value, remote, local) => {
    return uploadFiles(value, path.posix.dirname(remote), [local])
  })
  handle('dragRemoteFiles', z.tuple([uuid, remotePaths]), (value, paths) =>
    startNativeFileDrag(window, connections, value, paths, windowAbort.signal))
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
  handle('hostRegistration', z.tuple([sshHost]), host => lookupHostRegistration(host, windowAbort.signal))
  handle('measureDownload', id, value => connections.measureDownload(value))
  handle('stats', id, value => connections.stats(value))
  handle('sessionConnection', id, value => connections.sessionConnection(value))
  handle('processes', id, value => connections.processes(value))
  handle('processDetails', z.tuple([uuid, z.number().int().min(1).max(2147483647), z.string().regex(/^\d{1,20}$/).optional()]),
    (...args) => connections.processDetails(...args))
  handle('copySshAddress', id, value => clipboard.writeText(connections.sshAddress(value)))
  handle('diagnostic', z.tuple([uuid, diagnosticSchema]), (value, kind) => connections.diagnostic(value, kind))
  handle('forwards', id, value => connections.forwards(value))
  handle('addForward', z.tuple([uuid, localPort, sshHost, remotePort]), (...args) => connections.addForward(...args))
  handle('removeForward', z.tuple([uuid, uuid]), (...args) => connections.removeForward(...args))

  await finalShell.initialize()
  await github.initialize()
  await window.loadFile(rendererPath)
}
