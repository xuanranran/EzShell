import { editableTextLimit, editableTextSizeMessage } from '../shared/text-editing'

export function decodeEditableText(content: Uint8Array, remote: string): string {
  if (content.byteLength > editableTextLimit(remote)) throw new Error(editableTextSizeMessage(remote))
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(content) }
  catch { throw new Error('文件不是有效的 UTF-8 文本，请下载后使用对应程序打开。') }
  if (/[\u0000-\u0008\u000e-\u001a\u001c-\u001f]/.test(text) || text.startsWith('%PDF-')) {
    throw new Error('该文件不是可编辑的纯文本，请下载后使用对应程序打开。')
  }
  return text
}

export function encodeEditableText(text: string, remote: string): Buffer {
  if (text.length > editableTextLimit(remote)) throw new Error(editableTextSizeMessage(remote))
  const content = Buffer.from(text, 'utf8')
  decodeEditableText(content, remote)
  return content
}
