export const maxEditableTextBytes = 16 * 1024 * 1024
export const textHighlightLimit = 1024 * 1024
export const untypedTextLimit = 1024 * 1024

const textExtensions = new Set([
  'txt', 'text', 'log', 'conf', 'config', 'cfg', 'cnf', 'ini', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'xml', 'properties', 'env',
  'md', 'markdown', 'rst', 'csv', 'tsv', 'sql', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd', 'py', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx',
  'html', 'htm', 'css', 'scss', 'sass', 'less', 'svg', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'cs', 'go', 'rs', 'java', 'kt', 'kts',
  'lua', 'rb', 'php', 'pl', 'pm', 'r', 'swift', 'vue', 'svelte', 'gradle', 'mk', 'tex', 'bib', 'service', 'socket', 'timer', 'target',
])

export function editableTextLimit(remote: string): number {
  const parts = (remote.split(/[\\/]/).at(-1) ?? '').toLowerCase().split('.')
  while (parts.length > 1 && /^(?:old|bak|backup|orig|save|\d+)$/.test(parts.at(-1)!)) parts.pop()
  return parts.length > 1 && textExtensions.has(parts.at(-1)!) ? maxEditableTextBytes : untypedTextLimit
}

export function editableTextSizeMessage(remote: string): string {
  return editableTextLimit(remote) === maxEditableTextBytes ? '文本编辑器仅支持 16 MB 以内的纯文本文件。'
    : '无扩展名或未知格式的文件仅支持 1 MB 以内；已识别的纯文本格式最多支持 16 MB。'
}
