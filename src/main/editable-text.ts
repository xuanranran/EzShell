import iconv from 'iconv-lite'
import { analyse } from 'chardet'
import { editableTextLimit, editableTextSizeMessage, textEncodings, type TextEncoding, type TextFormat } from '../shared/text-editing'

const binaryMessage = '该文件不是可编辑的纯文本，请下载后使用对应程序打开。'
const encodingMessage = '无法无损识别文本编码，请下载后检查文件编码或内容。'
const unicodeBoms: [TextEncoding, Buffer][] = [
  ['utf32le', Buffer.from([0xff, 0xfe, 0, 0])], ['utf32be', Buffer.from([0, 0, 0xfe, 0xff])],
  ['utf8', Buffer.from([0xef, 0xbb, 0xbf])],
  ['utf16le', Buffer.from([0xff, 0xfe])], ['utf16be', Buffer.from([0xfe, 0xff])],
]

function validateText(text: string) {
  if (/[\u0000-\u0008\u000e-\u001a\u001c-\u001f\u007f-\u009f]/.test(text) || text.startsWith('%PDF-') ||
      /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text)) {
    throw new Error(binaryMessage)
  }
}

function normalizeEncoding(name: string): TextEncoding | undefined {
  const normalized = name.toLowerCase().replace(/[-_ ]/g, '')
  if (normalized === 'ascii') return 'utf8'
  if (normalized === 'euckr') return 'cp949'
  return textEncodings.find(encoding => encoding === normalized)
}

function decodeExact(content: Buffer, encoding: TextEncoding): string | undefined {
  const text = iconv.decode(content, encoding, { stripBOM: false })
  // Replacement decoding must never silently turn invalid bytes into editable text.
  if (!iconv.encode(text, encoding, { addBOM: false }).equals(content)) return undefined
  return text
}

export function readEditableText(content: Uint8Array, remote: string, requested?: TextEncoding): TextFormat & { text: string } {
  if (content.byteLength > editableTextLimit(remote)) throw new Error(editableTextSizeMessage(remote))
  const bytes = Buffer.from(content)
  // Reject common binary formats before trying permissive legacy character sets.
  if (/^(?:%PDF-|PK\x03\x04|PK\x05\x06|PK\x07\x08|\x7fELF|\x89PNG|GIF8[79]a|\xff\xd8\xff|\x1f\x8b|BZh|7z\xbc\xaf\x27\x1c|Rar!|SQLite format 3)/.test(bytes.subarray(0, 32).toString('latin1'))) {
    throw new Error(binaryMessage)
  }
  const bom = unicodeBoms.find(([, prefix]) => bytes.subarray(0, prefix.length).equals(prefix))
  if (bom && requested && requested !== bom[0]) throw new Error('所选编码与文件 BOM 不一致，请使用文件原编码。')
  const payload = bom ? bytes.subarray(bom[1].length) : bytes
  const decode = (encoding: TextEncoding) => {
    const text = decodeExact(payload, encoding)
    if (text === undefined) return undefined
    validateText(text)
    return { text, encoding, bom: !!bom }
  }
  if (bom || requested) {
    const result = decode(requested ?? bom![0])
    if (!result) throw new Error(encodingMessage)
    return result
  }
  // UTF-16/32 without a BOM commonly contains NUL bytes in the raw data. Only
  // consider it with strong byte-position evidence, never as a binary fallback.
  if (bytes.includes(0)) {
    const sample = bytes.subarray(0, 65536)
    const ratios = (width: number) => Array.from({ length: width }, (_, index) => {
      let zeros = 0, count = 0
      for (let i = index; i < sample.length; i += width) { count++; if (sample[i] === 0) zeros++ }
      return zeros / Math.max(1, count)
    })
    const two = ratios(2), four = ratios(4)
    const candidates: TextEncoding[] = []
    if (bytes.length % 4 === 0 && four[2] > 0.9 && four[3] > 0.9) candidates.push('utf32le')
    if (bytes.length % 4 === 0 && four[0] > 0.9 && four[1] > 0.9) candidates.push('utf32be')
    if (bytes.length % 2 === 0 && two[1] > 0.2 && two[0] < 0.05) candidates.push('utf16le')
    if (bytes.length % 2 === 0 && two[0] > 0.2 && two[1] < 0.05) candidates.push('utf16be')
    for (const encoding of candidates) {
      try { const result = decode(encoding); if (result) return result } catch { /* Try the next plausible Unicode format. */ }
    }
    throw new Error(binaryMessage)
  }
  const utf8 = decodeExact(bytes, 'utf8')
  if (utf8 !== undefined) { validateText(utf8); return { text: utf8, encoding: 'utf8', bom: false } }
  // Raw C0 controls remain binary in all supported non-Unicode legacy formats.
  if (/[\u0000-\u0008\u000e-\u001a\u001c-\u001f\u007f]/.test(bytes.toString('latin1'))) throw new Error(binaryMessage)
  for (const candidate of analyse(bytes.subarray(0, 65536))) {
    const encoding = normalizeEncoding(candidate.name)
    if (!encoding || encoding.startsWith('utf') || candidate.confidence < 10) continue
    try { const result = decode(encoding); if (result) return result } catch { /* Reject controls or lossy candidates. */ }
  }
  throw new Error(encodingMessage)
}

export function decodeEditableText(content: Uint8Array, remote: string): string {
  return readEditableText(content, remote).text
}

export function encodeEditableText(text: string, remote: string, format: TextFormat = { encoding: 'utf8', bom: false }): Buffer {
  if (text.length > editableTextLimit(remote)) throw new Error(editableTextSizeMessage(remote))
  validateText(text)
  const payload = iconv.encode(text, format.encoding, { addBOM: false })
  if (iconv.decode(payload, format.encoding, { stripBOM: false }) !== text) {
    throw new Error('新增字符无法用文件原编码保存。请移除不兼容字符，或下载后转换为 UTF-8；远程文件未修改。')
  }
  const prefix = format.bom ? unicodeBoms.find(([encoding]) => encoding === format.encoding)?.[1] : undefined
  const content = prefix ? Buffer.concat([prefix, payload]) : payload
  if (content.length > editableTextLimit(remote)) throw new Error(editableTextSizeMessage(remote))
  return content
}
