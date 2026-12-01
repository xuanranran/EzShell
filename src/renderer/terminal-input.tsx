import { t as uiText,useLocale as useUiLanguage } from './ui-preferences';
import { useState } from 'react'
import { Modal } from './app'

export const mouseActions = { copy: '复制', paste: '粘贴', pasteSelection: '粘贴选中文本', menu: '弹出菜单' }
export type MouseAction = keyof typeof mouseActions
export const readMouseAction = (key: string, fallback: MouseAction) => {
  const value = localStorage.getItem(key) ?? ''
  return Object.hasOwn(mouseActions, value) ? value as MouseAction : fallback
}

type Binding = { code: string; ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean }
export const shortcuts = {
  copy: ['终端复制', { code: 'KeyC', ctrl: true, shift: true }], paste: ['终端粘贴', { code: 'KeyV', ctrl: true, shift: true }],
  find: ['终端查找', { code: 'KeyF', ctrl: true, shift: true }], fullscreen: ['终端全屏', { code: 'Enter', alt: true }],
  reconnect: ['终端重连', { code: 'Enter' }], previous: ['上一标签', { code: 'Digit0', alt: true }],
  next: ['下一标签', { code: 'BracketRight', alt: true }], close: ['关闭标签', { code: 'KeyQ', alt: true }],
  connections: ['连接管理', { code: 'KeyA', alt: true }],
} satisfies Record<string, [string, Binding]>
export type Shortcut = keyof typeof shortcuts
export type Bindings = Record<Shortcut, Binding>
const defaults = Object.fromEntries(Object.entries(shortcuts).map(([key, [, binding]]) => [key, binding])) as Bindings
const keys = Object.keys(shortcuts) as Shortcut[]

export function loadBindings(): Bindings {
  try {
    const saved = JSON.parse(localStorage.getItem('terminal-shortcuts') ?? '{}') as Partial<Bindings>
    return Object.fromEntries(keys.map(key => [key, typeof saved[key]?.code === 'string' ? saved[key] : defaults[key]])) as Bindings
  } catch { return defaults }
}

export const matchesBinding = (event: KeyboardEvent, binding: Binding) => event.code === binding.code &&
  event.ctrlKey === !!binding.ctrl && event.shiftKey === !!binding.shift && event.altKey === !!binding.alt && event.metaKey === !!binding.meta

export function tabShortcutNumber(event: KeyboardEvent) {
  if (event.altKey === event.metaKey || event.ctrlKey || event.shiftKey) return undefined
  return /^(?:Digit|Numpad)([1-9])$/.exec(event.code)?.[1]
}

export function readShortcut(event: KeyboardEvent, bindings: Bindings) {
  return keys.find(key => matchesBinding(event, bindings[key]))
}

const printBinding = (binding: Binding) => [binding.ctrl && 'Ctrl', binding.alt && 'Alt', binding.shift && 'Shift', binding.meta && 'Command',
  ({ BracketRight: ']', BracketLeft: '[', NumpadEnter: '小键盘 Enter' } as Record<string, string>)[binding.code] ?? binding.code.replace(/^(Key|Digit)/, '')].filter(Boolean).join(' + ')

export function ShortcutDialog({ bindings, onChange, onClose }: { bindings: Bindings; onChange(bindings: Bindings): void; onClose(): void }) {
  useUiLanguage();
  const [recording, setRecording] = useState<Shortcut>()
  const [error, setError] = useState('')
  return <Modal title={uiText("终端快捷键")} onClose={onClose}>
    <p className="muted">{uiText("按 Alt 或 Command 加数字 1–9，切换到对应会话。")}</p>
    <p className="muted">{uiText("双击 Ctrl 切换终端和命令输入框，单按 Alt 打开历史。在命令输入框内按 Tab 补全。")}</p>
    <div className="shortcut-settings">{keys.map(key => <div key={key}>
      <span>{shortcuts[key][0]}</span><kbd>{printBinding(bindings[key])}</kbd>
      {recording === key ? <button autoFocus className="muted-button" onKeyDown={event => {
        if (/^(Control|Alt|Shift|Meta)(Left|Right)$/.test(event.code) || event.repeat) return
        event.preventDefault()
        if (event.code === 'Escape') { setRecording(undefined); setError(''); return }
        if ((!event.ctrlKey && !event.altKey && !event.metaKey) && !(key === 'reconnect' && event.code === 'Enter' && !event.shiftKey)) {
          setError('请同时按 Ctrl、Alt 或 Command，避免占用终端输入。'); return
        }
        if (tabShortcutNumber(event.nativeEvent)) {
          setError('该组合键用于按数字切换会话。'); return
        }
        if (keys.some(other => other !== key && matchesBinding(event.nativeEvent, bindings[other]))) {
          setError('该快捷键已分配。'); return
        }
        if (event.ctrlKey && event.code === 'KeyC' && !event.shiftKey && !event.altKey && !event.metaKey) {
          setError('Ctrl+C 保留给终端中断。'); return
        }
        onChange({ ...bindings, [key]: { code: event.code, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey } })
        setRecording(undefined); setError('')
      }}>{uiText("按下组合键")}</button> : <button className="muted-button" onClick={() => { setRecording(key); setError('') }}>{uiText("修改")}</button>}
    </div>)}</div>
    {error && <p className="field-error" role="alert">{uiText(error)}</p>}
    <div className="dialog-actions"><button className="muted-button" onClick={() => { setRecording(undefined); setError(''); onChange(defaults) }}>{uiText("恢复默认")}</button>
      <button className="accent-button" onClick={onClose}>{uiText("完成")}</button></div>
  </Modal>
}
