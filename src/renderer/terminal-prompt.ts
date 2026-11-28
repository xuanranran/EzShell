import type { IBuffer } from '@xterm/xterm'

const userHost = /^(?<user>[^\s@]+)@[^\s:]+:(?<path>[^\r\n]*?)[#$%] /u
const bracketed = /^\[(?<user>[^\s@]+)@[^\]\s]+ (?<path>[^\]]+)\][#$%] /u
const pathOnly = /^(?<path>~(?:\/[^\r\n]*?)?|\/[^\r\n]*?) [#$%❯] /u
const hostAndPath = /^[\w.-]+:(?<path>[~/][^\r\n]*?)[#$%] /u
const twoLineZsh = /^#\s+(?<user>\S+)\s+@\s+\S+\s+in\s+(?<path>.+?)(?:\s+\[\d{2}:\d{2}:\d{2}\])?$/u
const otherPrompt = /^(?:PS (?:[A-Za-z]:\\|\\\\)[^>]*> |[A-Za-z]:\\[^>]*>|(?:-?bash-\d+(?:\.\d+)*[#$]|[\w.-]+%) )/u

export function commandStart(buffer: IBuffer, row: number) {
  while (row > 0 && buffer.getLine(row)?.isWrapped) row--
  return row
}

export function terminalLine(buffer: IBuffer, first: number, last: number, endColumn?: number) {
  let text = ''
  for (let row = first; row <= last && text.length <= 12288; row++) {
    text += buffer.getLine(row)?.translateToString(true, 0, row === last ? endColumn : undefined) ?? ''
  }
  return text
}

function shellPrompt(line: string, previous: string) {
  const match = userHost.exec(line) ?? bracketed.exec(line) ?? pathOnly.exec(line) ?? hostAndPath.exec(line)
  if (match) return { prefix: match[0], path: match.groups?.path, user: match.groups?.user }
  const zsh = line.startsWith('$ ') ? twoLineZsh.exec(previous) : null
  if (zsh) return { prefix: '$ ', path: zsh.groups?.path, user: zsh.groups?.user }
  const other = otherPrompt.exec(line)
  if (other) return { prefix: other[0] }
}

export function readTerminalPrompt(buffer: IBuffer, endColumn?: number) {
  if (buffer.type !== 'normal') return
  const end = buffer.baseY + buffer.cursorY
  const row = commandStart(buffer, end)
  const line = terminalLine(buffer, row, end, endColumn)
  const previousEnd = row - 1
  const previous = line.startsWith('$ ') ? terminalLine(buffer, commandStart(buffer, previousEnd), previousEnd).trimEnd() : ''
  const prompt = shellPrompt(line, previous)
  if (prompt) return { ...prompt, row, line }
}
