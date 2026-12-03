export const maxEditableTextBytes = 16 * 1024 * 1024
export const textHighlightLimit = 1024 * 1024
export const untypedTextLimit = 1024 * 1024

export const textEncodings = [
  'utf8', 'utf16le', 'utf16be', 'utf32le', 'utf32be',
  'gb18030', 'gbk', 'big5', 'shiftjis', 'eucjp', 'cp949',
  'windows1250', 'windows1251', 'windows1252', 'windows1253', 'windows1254',
  'windows1255', 'windows1256', 'windows1257', 'windows1258', 'windows874',
  'iso88591', 'iso88592', 'iso88595', 'iso88596', 'iso88597', 'iso88598', 'iso88599', 'koi8r',
] as const
export type TextEncoding = typeof textEncodings[number]
export type TextFormat = { encoding: TextEncoding; bom: boolean }
export const textEncodingLabels: Record<TextEncoding, string> = {
  utf8: 'UTF-8', utf16le: 'UTF-16 LE', utf16be: 'UTF-16 BE', utf32le: 'UTF-32 LE', utf32be: 'UTF-32 BE',
  gb18030: 'GB18030', gbk: 'GBK / GB2312', big5: 'Big5', shiftjis: 'Shift_JIS', eucjp: 'EUC-JP', cp949: 'EUC-KR / CP949',
  windows1250: 'Windows-1250', windows1251: 'Windows-1251', windows1252: 'Windows-1252', windows1253: 'Windows-1253',
  windows1254: 'Windows-1254', windows1255: 'Windows-1255', windows1256: 'Windows-1256', windows1257: 'Windows-1257',
  windows1258: 'Windows-1258', windows874: 'Windows-874', iso88591: 'ISO-8859-1', iso88592: 'ISO-8859-2',
  iso88595: 'ISO-8859-5', iso88596: 'ISO-8859-6', iso88597: 'ISO-8859-7', iso88598: 'ISO-8859-8',
  iso88599: 'ISO-8859-9', koi8r: 'KOI8-R',
}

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
