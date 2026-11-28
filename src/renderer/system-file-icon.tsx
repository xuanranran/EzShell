import { useEffect, useState } from 'react'
import { Cable, File } from 'lucide-react'
import type { FileEntry } from '../shared/api'

export function fileExtension(name: string) {
  return /\.[a-z0-9_-]{1,12}$/i.exec(name)?.[0].toLowerCase()
}

const fallbackLabels: Record<string, string> = {
  '.txt': '文本文档', '.json': 'JSON 文件', '.sh': 'Shell 脚本', '.zsh': 'Zsh 脚本',
  '.yaml': 'YAML 文件', '.yml': 'YAML 文件', '.toml': 'TOML 文件', '.md': 'Markdown 文档',
  '.png': 'PNG 图像', '.jpg': 'JPEG 图像', '.jpeg': 'JPEG 图像', '.svg': 'SVG 图像',
  '.gz': 'Gzip 压缩文件', '.zip': 'ZIP 压缩文件', '.tar': 'TAR 归档',
}

export function fileTypeName(entry: FileEntry, labels: Record<string, string>) {
  if (entry.kind === 'directory') return '文件夹'
  if (entry.kind === 'link') return '符号链接'
  const extension = fileExtension(entry.name)
  if (!extension) return '文件'
  return labels[extension] || fallbackLabels[extension] || extension.slice(1).toUpperCase() + ' 文件'
}

export function useFileTypeLabels(entries?: FileEntry[]) {
  const [labels, setLabels] = useState<Record<string, string>>({})
  const types = [...new Set(entries?.flatMap(file => file.kind === 'file' ? fileExtension(file.name) ?? [] : []) ?? [])]
    .sort().slice(0, 128).join(',')
  useEffect(() => {
    if (!types || !navigator.platform.startsWith('Win')) return
    let active = true
    const extensions = types.split(',')
    async function load() {
      for (let offset = 0; active && offset < extensions.length; offset += 40) {
        const result = await window.workbench.fileTypeLabels(extensions.slice(offset, offset + 40)).catch(() => ({}))
        if (active && Object.keys(result).length) setLabels(current => ({ ...current, ...result }))
      }
    }
    void load()
    return () => { active = false }
  }, [types])
  return labels
}

const requests = new Map<string, Promise<string | undefined>>()

export function SystemFileIcon({ name, kind, opened }: { name: string; kind: FileEntry['kind']; opened?: boolean }) {
  const type = kind === 'file' ? fileExtension(name) : undefined
  const [image, setImage] = useState<{ type: string; url?: string }>()
  useEffect(() => {
    if (!type) return
    let active = true
    let request = requests.get(type)
    if (!request && requests.size < 128) {
      request = window.workbench.fileTypeIcon(type).catch(() => undefined)
      requests.set(type, request)
    }
    void request?.then(url => { if (active) setImage({ type, url }) })
    return () => { active = false }
  }, [type])
  const url = image && image.type === type ? image.url : undefined
  if (url) return <img className="system-file-icon" src={url} alt="" draggable={false} />
  if (kind === 'directory') return <i className={opened ? 'file-folder-icon is-open' : 'file-folder-icon'} aria-hidden="true" />
  return kind === 'link' ? <Cable size={15} /> : <File className="file-generic-icon" size={16} aria-hidden="true" />
}
