import { contextBridge, ipcRenderer } from 'electron'
import type { EditorApi } from '../shared/api'

const api: EditorApi = {
  platform: process.platform,
  document: () => ipcRenderer.invoke('editor:document'),
  reopen: encoding => ipcRenderer.invoke('editor:reopen', encoding),
  onPathChanged: listener => {
    const receive = (_event: Electron.IpcRendererEvent, path: string) => listener(path)
    ipcRenderer.on('editor:path', receive)
    return () => { ipcRenderer.removeListener('editor:path', receive) }
  },
  save: text => ipcRenderer.invoke('editor:save', text),
  setDirty: dirty => ipcRenderer.send('editor:dirty', dirty),
  close: () => ipcRenderer.send('editor:close'),
}
contextBridge.exposeInMainWorld('workbenchEditor', api)
