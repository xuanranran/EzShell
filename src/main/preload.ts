import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { DesktopApi, SessionEvent, TermiusView, Transfer } from '../shared/api'

const invoke = (method: string, ...args: unknown[]) => ipcRenderer.invoke('workbench:' + method, ...args)
const api: DesktopApi = {
  uiPreferences: value => invoke('uiPreferences', value),
  githubSyncView: () => invoke('githubSyncView'),
  githubSyncConfigure: (...args) => invoke('githubSyncConfigure', ...args),
  githubSyncLogin: prepare => invoke('githubSyncLogin', prepare),
  githubSyncTokenLogin: (...args) => invoke('githubSyncTokenLogin', ...args),
  githubSyncPrepare: () => invoke('githubSyncPrepare'),
  githubSyncCancelLogin: () => invoke('githubSyncCancelLogin'),
  githubSyncUnlock: (...args) => invoke('githubSyncUnlock', ...args),
  githubSyncNow: resolution => invoke('githubSyncNow', resolution),
  githubSyncOverwrite: (...args) => invoke('githubSyncOverwrite', ...args),
  githubSyncAutomatic: enabled => invoke('githubSyncAutomatic', enabled),
  githubSyncLock: () => invoke('githubSyncLock'),
  githubSyncDisconnect: () => invoke('githubSyncDisconnect'),
  githubSyncOpen: target => invoke('githubSyncOpen', target),
  githubSyncPreferences: value => invoke('githubSyncPreferences', value),
  onGitHubSync: listener => {
    const callback = (_: unknown, view: Parameters<typeof listener>[0]) => listener(view)
    ipcRenderer.on('workbench:githubSync', callback)
    return () => { ipcRenderer.removeListener('workbench:githubSync', callback) }
  },
  onGitHubSyncApplied: listener => {
    const callback = (_: unknown, preferences: Parameters<typeof listener>[0]) => listener(preferences)
    ipcRenderer.on('workbench:githubSyncApplied', callback)
    return () => { ipcRenderer.removeListener('workbench:githubSyncApplied', callback) }
  },
  platform: process.platform,
  appUpdateVersion: () => invoke('appUpdateVersion'),
  checkAppUpdate: () => invoke('checkAppUpdate'),
  appUpdateNotes: () => invoke('appUpdateNotes'),
  openAppUpdates: () => invoke('openAppUpdates'),
  installAppUpdate: () => invoke('installAppUpdate'),
  onAppUpdateProgress: listener => {
    const callback = (_: unknown, percent: number) => listener(percent)
    ipcRenderer.on('workbench:appUpdateProgress', callback)
    return () => { ipcRenderer.removeListener('workbench:appUpdateProgress', callback) }
  },
  workspace: () => invoke('workspace'),
  saveHost: (...args) => invoke('saveHost', ...args),
  removeHost: id => invoke('removeHost', id),
  hasHostSecret: id => invoke('hasHostSecret', id),
  onHostTrust: listener => {
    const callback = (_: unknown, request: Parameters<typeof listener>[0]) => listener(request)
    ipcRenderer.on('workbench:hostTrust', callback)
    return () => { ipcRenderer.removeListener('workbench:hostTrust', callback) }
  },
  onHostTrustClosed: listener => {
    const callback = (_: unknown, id: string) => listener(id)
    ipcRenderer.on('workbench:hostTrustClosed', callback)
    return () => { ipcRenderer.removeListener('workbench:hostTrustClosed', callback) }
  },
  answerHostTrust: (...args) => invoke('answerHostTrust', ...args),
  library: () => invoke('library'),
  changeLibrary: input => invoke('changeLibrary', input),
  keyFile: () => invoke('keyFile'),
  resources: () => invoke('resources'),
  localShells: () => invoke('localShells'),
  finalShellThemes: () => invoke('finalShellThemes'),
  addKey: (...args) => invoke('addKey', ...args),
  removeKey: id => invoke('removeKey', id),
  copyPublicKey: id => invoke('copyPublicKey', id),
  saveProxy: (...args) => invoke('saveProxy', ...args),
  removeProxy: id => invoke('removeProxy', id),
  saveCommand: command => invoke('saveCommand', command),
  removeCommand: id => invoke('removeCommand', id),
  recordCommand: command => invoke('recordCommand', command),
  findFinalShell: () => invoke('findFinalShell'),
  importWorkspace: (...args) => invoke('importWorkspace', ...args),
  importConnectionText: (...args) => invoke('importConnectionText', ...args),
  exportWorkspace: item => invoke('exportWorkspace', item),
  openVendor: () => invoke('openVendor'),
  finalShellPull: credentials => invoke('finalShellPull', credentials),
  finalShellView: () => invoke('finalShellView'),
  finalShellRefresh: () => invoke('finalShellRefresh'),
  finalShellLogout: () => invoke('finalShellLogout'),
  onFinalShell: listener => {
    const callback = (_: unknown, view: Parameters<typeof listener>[0]) => listener(view)
    ipcRenderer.on('workbench:finalShell', callback)
    return () => { ipcRenderer.removeListener('workbench:finalShell', callback) }
  },
  termiusView: () => invoke('termiusView'),
  termiusLogin: credentials => invoke('termiusLogin', credentials),
  termiusLogout: () => invoke('termiusLogout'),
  termiusRefresh: () => invoke('termiusRefresh'),
  termiusSave: input => invoke('termiusSave', input),
  termiusEdit: (...args) => invoke('termiusEdit', ...args),
  termiusUpdate: input => invoke('termiusUpdate', input),
  termiusRemove: (...args) => invoke('termiusRemove', ...args),
  termiusCopyIn: (...args) => invoke('termiusCopyIn', ...args),
  termiusCopyOut: (...args) => invoke('termiusCopyOut', ...args),
  termiusLocalFingerprints: () => invoke('termiusLocalFingerprints'),
  onTermius: listener => {
    const callback = (_: unknown, view: TermiusView) => listener(view)
    ipcRenderer.on('workbench:termius', callback)
    return () => { ipcRenderer.removeListener('workbench:termius', callback) }
  },
  createSession: request => invoke('createSession', request),
  sessionData: (id, data) => ipcRenderer.send('workbench:data', id, data),
  resizeSession: (id, cols, rows) => ipcRenderer.send('workbench:resize', id, cols, rows),
  closeSession: id => invoke('closeSession', id),
  readTerminalClipboard: () => invoke('readTerminalClipboard'),
  writeTerminalClipboard: value => invoke('writeTerminalClipboard', value),
  tabMenu: (...args) => invoke('tabMenu', ...args),
  networkMenu: (...args) => invoke('networkMenu', ...args),
  terminalMenu: (...args) => invoke('terminalMenu', ...args),
  toggleFullScreen: () => invoke('toggleFullScreen'),
  onSession: listener => {
    const callback = (_: unknown, event: SessionEvent) => listener(event)
    ipcRenderer.on('workbench:session', callback)
    return () => { ipcRenderer.removeListener('workbench:session', callback) }
  },
  transferMenu: id => invoke('transferMenu', id),
  retryTransfer: id => invoke('retryTransfer', id),
  openTransfer: (...args) => invoke('openTransfer', ...args),
  onTransfer: listener => {
    const callback = (_: unknown, transfer: Transfer) => listener(transfer)
    ipcRenderer.on('workbench:transfer', callback)
    return () => { ipcRenderer.removeListener('workbench:transfer', callback) }
  },
  directory: (...args) => invoke('directory', ...args),
  remoteKind: (...args) => invoke('remoteKind', ...args),
  completePath: (...args) => invoke('completePath', ...args),
  openEditor: (...args) => invoke('openEditor', ...args),
  mkdir: (...args) => invoke('mkdir', ...args),
  rename: (...args) => invoke('rename', ...args),
  removeFile: (...args) => invoke('removeFile', ...args),
  removeTree: (...args) => invoke('removeTree', ...args),
  createFile: (...args) => invoke('createFile', ...args),
  chmod: (...args) => invoke('chmod', ...args),
  fileMenu: (...args) => invoke('fileMenu', ...args),
  copyRemotePath: path => invoke('copyRemotePath', path),
  processMenu: (...args) => invoke('processMenu', ...args),
  copyProcessText: value => invoke('copyProcessText', value),
  archive: (...args) => invoke('archive', ...args),
  chooseEditor: () => invoke('chooseEditor'),
  openRemote: (...args) => invoke('openRemote', ...args),
  finishExternal: (...args) => invoke('finishExternal', ...args),
  upload: (...args) => invoke('upload', ...args),
  replaceDroppedFile: (...args) => invoke('replaceDroppedFile', ...args),
  droppedFilePath: file => webUtils.getPathForFile(file),
  moveRemoteFiles: (...args) => invoke('moveRemoteFiles', ...args),
  dragRemoteFiles: (...args) => invoke('dragRemoteFiles', ...args),
  download: (...args) => invoke('download', ...args),
  localPlaces: () => invoke('localPlaces'),
  localDirectory: target => invoke('localDirectory', target),
  fileTypeLabels: types => invoke('fileTypeLabels', types),
  fileTypeIcon: type => invoke('fileTypeIcon', type),
  revealLocal: target => invoke('revealLocal', target),
  downloadFolder: () => invoke('downloadFolder'),
  setDownloadFolder: target => invoke('setDownloadFolder', target),
  traceHost: host => invoke('traceHost', host),
  hostRegistration: host => invoke('hostRegistration', host),
  measureDownload: id => invoke('measureDownload', id),
  stats: id => invoke('stats', id),
  sessionConnection: id => invoke('sessionConnection', id),
  processes: id => invoke('processes', id),
  processDetails: (...args) => invoke('processDetails', ...args),
  copySshAddress: id => invoke('copySshAddress', id),
  diagnostic: (...args) => invoke('diagnostic', ...args),
  forwards: id => invoke('forwards', id),
  addForward: (...args) => invoke('addForward', ...args),
  removeForward: (...args) => invoke('removeForward', ...args),
}
contextBridge.exposeInMainWorld('workbench', api)
