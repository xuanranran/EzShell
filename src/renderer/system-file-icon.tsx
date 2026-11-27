import { useEffect, useState } from 'react'
import { Cable, File, Folder, FolderOpen } from 'lucide-react'
import type { FileEntry } from '../shared/api'

const requests = new Map<string, Promise<string | undefined>>()

export function SystemFileIcon({ name, kind, opened }: { name: string; kind: FileEntry['kind']; opened?: boolean }) {
  const extension = /\.[a-z0-9_-]{1,12}$/i.exec(name)?.[0].toLowerCase()
  const type = kind === 'directory' ? 'folder' : extension || 'generic'
  const [image, setImage] = useState<{ type: string; url?: string }>()
  useEffect(() => {
    let active = true
    let request = requests.get(type)
    if (!request && requests.size < 128) {
      request = window.workbench.fileTypeIcon(type).catch(() => undefined)
      requests.set(type, request)
    }
    void request?.then(url => { if (active) setImage({ type, url }) })
    return () => { active = false }
  }, [type])
  const url = image?.type === type ? image.url : undefined
  if (url) return <img className="system-file-icon" src={url} alt="" draggable={false} />
  if (kind === 'directory') return opened ? <FolderOpen size={15} /> : <Folder size={15} />
  return kind === 'link' ? <Cable size={15} /> : <File size={15} />
}
