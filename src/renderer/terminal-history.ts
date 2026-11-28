import type { Terminal } from '@xterm/xterm'
import { commandStart, readTerminalPrompt, terminalLine } from './terminal-prompt'

export function trackTerminalHistory(terminal: Terminal, record: (command: string) => void) {
  let integrated = false
  let promptEnd: { row: number; column: number } | undefined
  let submitted: { row: number; prefix?: string; column?: number; at: number; endRow?: number } | undefined

  const finish = (row: number) => {
    const entry = submitted
    submitted = undefined
    const buffer = terminal.buffer.active
    if (!entry || buffer.type !== 'normal' || row < entry.row || performance.now() - entry.at > 5000) return
    const start = commandStart(buffer, row)
    if (entry.column === undefined ? start !== entry.row : start > entry.row) return
    const line = entry.column === undefined ? terminalLine(buffer, entry.row, row) :
      (buffer.getLine(entry.row)?.translateToString(true, entry.column) ?? '') + terminalLine(buffer, entry.row + 1, row)
    if (entry.prefix && !line.startsWith(entry.prefix)) return
    const command = line.slice(entry.prefix?.length ?? 0).trim()
    if (command && command.length <= 8192) record(command)
  }

  const onMarker = (value: string) => {
    const buffer = terminal.buffer.active
    if (buffer.type !== 'normal') return false
    const row = buffer.baseY + buffer.cursorY
    const marker = value.split(';', 1)[0]
    if (marker === 'B') {
      integrated = true
      promptEnd = { row, column: buffer.cursorX }
    } else if (marker === 'C') {
      if (submitted) finish(submitted.endRow ?? row)
      promptEnd = undefined
    } else if (marker === 'A' || marker === 'D') {
      promptEnd = undefined
      submitted = undefined
    }
    return false
  }

  const subscriptions = [
    terminal.onData(data => {
      if (data === '\x03') submitted = undefined
      if (data !== '\r' && data !== '\n') return
      submitted = undefined
      const buffer = terminal.buffer.active
      if (buffer.type !== 'normal') return
      const row = commandStart(buffer, buffer.baseY + buffer.cursorY)
      if (promptEnd && promptEnd.row >= row && promptEnd.row <= buffer.baseY + buffer.cursorY) {
        submitted = { ...promptEnd, at: performance.now() }
      } else if (!integrated) {
        const prompt = readTerminalPrompt(buffer)
        if (prompt) submitted = { row, prefix: prompt.prefix, at: performance.now() }
      }
    }),
    terminal.onLineFeed(() => {
      if (!submitted) return
      const buffer = terminal.buffer.active
      const row = buffer.baseY + buffer.cursorY - 1
      if (submitted.column === undefined) finish(row)
      else submitted.endRow ??= row
    }),
    terminal.buffer.onBufferChange(() => { submitted = undefined; promptEnd = undefined }),
    terminal.parser.registerOscHandler(133, onMarker),
    terminal.parser.registerOscHandler(633, onMarker),
  ]
  return { dispose: () => subscriptions.forEach(subscription => subscription.dispose()) }
}
