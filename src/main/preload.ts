import { contextBridge, ipcRenderer } from 'electron'
import type { DesktopApi, SessionEvent, Transfer } from '../shared/api'

const invoke = (method: string, ...args: unknown[]) => ipcRenderer.invoke('workbench:' + method, ...args)
const api: DesktopApi = {
  workspace: () => invoke('workspace'),
  saveHost: (...args) => invoke('saveHost', ...args),
  removeHost: id => invoke('removeHost', id),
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
  exportWorkspace: () => invoke('exportWorkspace'),
  openVendor: () => invoke('openVendor'),
  finalShellPull: credentials => invoke('finalShellPull', credentials),
  createSession: request => invoke('createSession', request),
  sessionData: (id, data) => ipcRenderer.send('workbench:data', id, data),
  resizeSession: (id, cols, rows) => ipcRenderer.send('workbench:resize', id, cols, rows),
  closeSession: id => invoke('closeSession', id),
  onSession: listener => {
    const callback = (_: unknown, event: SessionEvent) => listener(event)
    ipcRenderer.on('workbench:session', callback)
    return () => { ipcRenderer.removeListener('workbench:session', callback) }
  },
  onTransfer: listener => {
    const callback = (_: unknown, transfer: Transfer) => listener(transfer)
    ipcRenderer.on('workbench:transfer', callback)
    return () => { ipcRenderer.removeListener('workbench:transfer', callback) }
  },
  directory: (...args) => invoke('directory', ...args),
  readFile: (...args) => invoke('readFile', ...args),
  writeFile: (...args) => invoke('writeFile', ...args),
  mkdir: (...args) => invoke('mkdir', ...args),
  rename: (...args) => invoke('rename', ...args),
  removeFile: (...args) => invoke('removeFile', ...args),
  upload: (...args) => invoke('upload', ...args),
  download: (...args) => invoke('download', ...args),
  stats: id => invoke('stats', id),
  diagnostic: (...args) => invoke('diagnostic', ...args),
  forwards: id => invoke('forwards', id),
  addForward: (...args) => invoke('addForward', ...args),
  removeForward: (...args) => invoke('removeForward', ...args),
}
contextBridge.exposeInMainWorld('workbench', api)
