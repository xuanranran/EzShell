import { useEffect, useRef, useState } from 'react'
import { basicSetup } from 'codemirror'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { python } from '@codemirror/lang-python'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { yaml } from '@codemirror/lang-yaml'
import { markdown } from '@codemirror/lang-markdown'
import { sql } from '@codemirror/lang-sql'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { FileText } from 'lucide-react'
import { Modal } from './app'
import type { FileOpen } from './inspector'
import { cleanError } from './terminal'

function syntax(path: string) {
  const name = path.toLowerCase().split('/').at(-1) ?? ''
  const extension = name.split('.').at(-1)
  if (extension === 'ts' || extension === 'tsx') return javascript({ typescript: true, jsx: extension === 'tsx' })
  if (extension === 'js' || extension === 'mjs' || extension === 'cjs' || extension === 'jsx') return javascript({ jsx: extension === 'jsx' })
  if (extension === 'json') return json()
  if (extension === 'py') return python()
  if (extension === 'html' || extension === 'htm') return html()
  if (extension === 'css') return css()
  if (extension === 'yaml' || extension === 'yml') return yaml()
  if (extension === 'md' || extension === 'markdown') return markdown()
  if (extension === 'sql') return sql()
  if (['sh', 'bash', 'zsh', 'bashrc', 'zshrc', 'bash_profile', 'profile'].includes(extension ?? '')) return StreamLanguage.define(shell)
  return []
}

const editorTheme = EditorView.theme({
  '&': { height: '100%', color: '#ddd', backgroundColor: '#101010' },
  '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--mono)', lineHeight: '1.55' },
  '.cm-content': { caretColor: '#f5a980' },
  '.cm-gutters': { color: '#929292', backgroundColor: '#191919', borderRight: '1px solid #303030' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: '#222222' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: '#544035' },
  '.cm-cursor': { borderLeftColor: '#f5a980' },
}, { dark: true })

const highlighting = syntaxHighlighting(HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: '#e4a2eb' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: '#b7d695' },
  { tag: [tags.number, tags.bool, tags.null, tags.color], color: '#f1bc88' },
  { tag: [tags.typeName, tags.className, tags.tagName, tags.propertyName], color: '#92cded' },
  { tag: [tags.definition(tags.variableName), tags.function(tags.variableName)], color: '#a4b9fc' },
  { tag: tags.comment, color: '#8d998d', fontStyle: 'italic' },
  { tag: [tags.heading, tags.strong], color: '#ffd8bf', fontWeight: 'bold' },
  { tag: tags.link, color: '#a4b9fc', textDecoration: 'underline' },
  { tag: tags.invalid, color: '#ff939b' },
]))

export default function TextEditor({ file, onClose }: { file: FileOpen; onClose(): void }) {
  const mount = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView>(null)
  const editable = useRef(new Compartment())
  const inFlight = useRef(false)
  const [changed, setChanged] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function save() {
    const view = editor.current
    if (!view || inFlight.current) return
    const text = view.state.sliceDoc()
    if (text === file.text) return
    inFlight.current = true
    setSaving(true)
    setError('')
    view.dispatch({ effects: editable.current.reconfigure([EditorView.editable.of(false), EditorState.readOnly.of(true)]) })
    try {
      await window.workbench.writeFile(file.id, { path: file.path, version: file.version, text })
      onClose()
    } catch (error) {
      if (view === editor.current) view.dispatch({ effects: editable.current.reconfigure([]) })
      setError(cleanError(error))
    } finally { inFlight.current = false; setSaving(false) }
  }

  useEffect(() => {
    if (!mount.current) return
    let original: EditorState['doc']
    const state = EditorState.create({ doc: file.text, extensions: [
      file.text.includes('\r\n') ? EditorState.lineSeparator.of('\r\n') : [],
      basicSetup, editorTheme, syntax(file.path), highlighting, editable.current.of([]),
      EditorView.contentAttributes.of({ 'aria-label': '文件内容', spellcheck: 'false' }),
      keymap.of([{ key: 'Mod-s', run: () => { void save(); return true } }]),
      EditorView.updateListener.of(update => {
        if (update.docChanged) setChanged(!update.state.doc.eq(original))
      }),
    ] })
    original = state.doc
    const view = new EditorView({ parent: mount.current, state })
    editor.current = view
    view.focus()
    return () => { editor.current = null; view.destroy() }
  }, [file])

  const close = () => { if (!inFlight.current) onClose() }
  return <Modal wide title="远程文本编辑器" onClose={close}>
    <p className="mono muted editor-path"><FileText size={15} /> {file.path}</p>
    <div className="code-editor" ref={mount} />
    {error && <p className="field-error" role="alert">{error}</p>}
    <div className="dialog-actions">
      <button onClick={close} disabled={saving} className="muted-button">关闭</button>
      <button className="accent-button" disabled={!changed || saving} onClick={() => void save()}>{saving ? '正在保存…' : '保存到远端'}</button>
    </div>
  </Modal>
}
