import { contextBridge, ipcRenderer } from 'electron'
import type { EditorApi } from '../shared/api'

const api: EditorApi = {
  platform: process.platform,
  document: () => ipcRenderer.invoke('editor:document'),
  save: text => ipcRenderer.invoke('editor:save', text),
  setDirty: dirty => ipcRenderer.send('editor:dirty', dirty),
  close: () => ipcRenderer.send('editor:close'),
}
contextBridge.exposeInMainWorld('workbenchEditor', api)
