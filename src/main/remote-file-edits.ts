import { randomUUID } from 'node:crypto'
import type { FileEdit } from '../shared/api'
import { relocateRemotePath, type RemotePathChange } from '../shared/remote-paths'

/** One ordering for editor reads/saves and path changes within each SSH session. */
export class RemoteFileEdits {
  private readonly queues = new Map<string, Promise<unknown>>()
  private readonly documents = new Map<string, Map<string, FileEdit>>()

  run<T>(session: string, action: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(session) ?? Promise.resolve()).catch(() => {}).then(action)
    this.queues.set(session, result)
    void result.finally(() => { if (this.queues.get(session) === result) this.queues.delete(session) }).catch(() => {})
    return result
  }

  track(session: string, file: FileEdit) {
    const documents = this.documents.get(session) ?? new Map<string, FileEdit>()
    this.documents.set(session, documents)
    const document = { ...file, editId: randomUUID() }
    documents.set(document.editId, document)
    return document
  }

  resolve(session: string, file: FileEdit) {
    if (!file.editId) return file
    const current = this.documents.get(session)?.get(file.editId)
    if (!current) throw new Error('编辑会话已结束，请重新打开文件。')
    return { ...file, path: current.path, target: current.target, format: current.format }
  }

  saved(session: string, file: FileEdit) {
    const current = file.editId && this.documents.get(session)?.get(file.editId)
    if (!current) return file
    Object.assign(current, file)
    return current
  }

  relocate(session: string, change: RemotePathChange) {
    for (const file of this.documents.get(session)?.values() ?? []) {
      const nextPath = relocateRemotePath(file.path, change)
      const nextTarget = file.target && relocateRemotePath(file.target, change)
      // An editor opened through a link follows the actual edited file if that file moves.
      file.path = nextPath === file.path && nextTarget !== file.target ? nextTarget! : nextPath
      file.target = nextTarget === file.path ? undefined : nextTarget
    }
  }

  release(session: string, file: FileEdit) {
    if (file.editId) this.documents.get(session)?.delete(file.editId)
    if (!this.documents.get(session)?.size) this.documents.delete(session)
  }

  clear(session: string) { this.documents.delete(session) }
}
