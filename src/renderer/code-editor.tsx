import { t as uiText,useLocale as useUiLanguage,useAppearance } from './ui-preferences';
import { useEffect, useRef, useState } from 'react'
import { basicSetup } from 'codemirror'
import { Compartment, EditorState, Prec } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { getSearchQuery, search, searchPanelOpen } from '@codemirror/search'
import { redo, redoDepth, undo, undoDepth } from '@codemirror/commands'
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
import { FileText, Redo2, Replace, Search, Undo2 } from 'lucide-react'
import type { EditorDocument } from '../shared/api'
import { textEncodings, textEncodingLabels, textHighlightLimit, type TextEncoding } from '../shared/text-editing'
import { cleanError } from './error-message'
import { createEditorSearch, focusSearch } from './editor-search'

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

const documentSyntax = (path: string, length: number) => length > textHighlightLimit ? [] : syntax(path)

const editorTheme = (light:boolean) => EditorView.theme({
  '&': { height: '100%', color: 'var(--text)', backgroundColor: 'var(--sidebar)' },
  '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--mono)', lineHeight: '1.55' },
  '.cm-content': { caretColor: 'var(--accent)' },
  '.cm-gutters': { color: 'var(--muted)', backgroundColor: 'var(--chrome)', borderRight: '1px solid var(--line)' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb,var(--text) 5%,transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--surface)' },
  '.cm-selectionBackground': { backgroundColor: 'color-mix(in srgb,var(--accent) 20%,transparent)' },
  '&.cm-focused .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb,var(--accent) 32%,transparent)' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)' },
}, { dark: !light })

const editorPhrases = EditorState.phrases.of({
  'current match': '当前匹配', 'on line': '所在行',
  'replaced match on line $': '已替换第 $ 行的匹配项', 'replaced $ matches': '已替换 $ 处',
})

const highlighting = (light:boolean) => syntaxHighlighting(HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: light?'#8d3898':'#e4a2eb' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: light?'#3d6c35':'#b7d695' },
  { tag: [tags.number, tags.bool, tags.null, tags.color], color: light?'#95531b':'#f1bc88' },
  { tag: [tags.typeName, tags.className, tags.tagName, tags.propertyName], color: light?'#216b92':'#92cded' },
  { tag: [tags.definition(tags.variableName), tags.function(tags.variableName)], color: light?'#3558ad':'#a4b9fc' },
  { tag: tags.comment, color: light?'#68746b':'#8d998d', fontStyle: 'italic' },
  { tag: [tags.heading, tags.strong], color: light?'#9a542e':'#ffd8bf', fontWeight: 'bold' },
  { tag: tags.link, color: light?'#3558ad':'#a4b9fc', textDecoration: 'underline' },
  { tag: tags.invalid, color: light?'#b62f3c':'#ff939b' },
]))

export default function TextEditor({ file: initialFile }: { file: EditorDocument }) {
  const [file, setFile] = useState(initialFile)
  useUiLanguage();
  const {resolved}=useAppearance();
  const look=useRef(new Compartment());
  const mount = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView>(null)
  const editable = useRef(new Compartment())
  const language = useRef(new Compartment())
  const inFlight = useRef(false)
  const [changed, setChanged] = useState(false)
  const [saving, setSaving] = useState(false)
  const [reopening, setReopening] = useState(false)
  const [error, setError] = useState('')
  const [findOpen, setFindOpen] = useState(false)
  const [invalidQuery, setInvalidQuery] = useState(false)
  const [history, setHistory] = useState({ undo: false, redo: false })
  const [position, setPosition] = useState({ line: 1, column: 1 })
  const [remotePath, setRemotePath] = useState(file.path)

  useEffect(() => {
    let received = false
    let active = true
    const update = (next: string) => {
      setRemotePath(next)
      editor.current?.dispatch({ effects: language.current.reconfigure(documentSyntax(next, editor.current.state.doc.length)) })
    }
    const unsubscribe = window.workbenchEditor.onPathChanged(next => { received = true; update(next) })
    // Cover a move between the initial document response and this subscription.
    void window.workbenchEditor.document().then(latest => { if (active && !received) update(latest.path) }).catch(() => {})
    return () => { active = false; unsubscribe() }
  }, [])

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
      await window.workbenchEditor.save(text)
      window.workbenchEditor.close()
    } catch (error) {
      if (view === editor.current) view.dispatch({ effects: editable.current.reconfigure([]) })
      setError(cleanError(error))
    } finally { inFlight.current = false; setSaving(false) }
  }

  async function reopen(encoding: TextEncoding | 'auto') {
    const view = editor.current
    if (!view || inFlight.current) return
    inFlight.current = true
    setSaving(true)
    setReopening(true)
    setError('')
    view.dispatch({ effects: editable.current.reconfigure([EditorView.editable.of(false), EditorState.readOnly.of(true)]) })
    try {
      const next = await window.workbenchEditor.reopen(encoding)
      if (next) { setFile(next); setRemotePath(next.path) }
    } catch (error) { setError(cleanError(error)) }
    finally {
      if (view === editor.current) view.dispatch({ effects: editable.current.reconfigure([]) })
      inFlight.current = false
      setSaving(false)
      setReopening(false)
    }
  }

  useEffect(() => {
    if (!mount.current) return
    setChanged(false)
    setHistory({ undo: false, redo: false })
    setPosition({ line: 1, column: 1 })
    setFindOpen(false)
    setInvalidQuery(false)
    window.workbenchEditor.setDirty(false)
    let original: EditorState['doc']
    const state = EditorState.create({ doc: file.text, extensions: [
      file.text.includes('\r\n') ? EditorState.lineSeparator.of('\r\n') :
        file.text.includes('\r') && !file.text.includes('\n') ? EditorState.lineSeparator.of('\r') : [],
      basicSetup, look.current.of([editorTheme(resolved==='light'),highlighting(resolved==='light')]), language.current.of(documentSyntax(file.path, file.text.length)), editable.current.of([]), editorPhrases, search({ createPanel: createEditorSearch }),
      EditorView.contentAttributes.of({ 'aria-label': '文件内容', spellcheck: 'false' }),
      Prec.highest(keymap.of([
        { key: 'Mod-f', scope: 'editor search-panel', run: view => focusSearch(view) },
        { key: 'Mod-h', scope: 'editor search-panel', run: view => focusSearch(view, 'replace') },
        { key: 'Mod-s', scope: 'editor search-panel', run: () => { void save(); return true } },
      ])),
      EditorView.updateListener.of(update => {
        if (update.docChanged) {
          const dirty = !update.state.doc.eq(original)
          setChanged(dirty)
          window.workbenchEditor.setDirty(dirty)
        }
        if (update.transactions.length) {
          const undoable = undoDepth(update.state) > 0
          const redoable = redoDepth(update.state) > 0
          setHistory(before => before.undo === undoable && before.redo === redoable ? before : { undo: undoable, redo: redoable })
        }
        if (update.selectionSet || update.docChanged) {
          const caret = update.state.selection.main.head
          const line = update.state.doc.lineAt(caret)
          setPosition({ line: line.number, column: caret - line.from + 1 })
        }
        const open = searchPanelOpen(update.state)
        if (open !== searchPanelOpen(update.startState)) setFindOpen(open)
        const query = getSearchQuery(update.state)
        if (query !== getSearchQuery(update.startState)) setInvalidQuery(query.regexp && !!query.search && !query.valid)
      }),
    ] })
    original = state.doc
    const view = new EditorView({ parent: mount.current, state })
    editor.current = view
    view.focus()
    return () => { editor.current = null; view.destroy() }
  }, [file])

  useEffect(()=>{editor.current?.dispatch({effects:look.current.reconfigure([editorTheme(resolved==='light'),highlighting(resolved==='light')])});},[resolved]);

  function editHistory(action: typeof undo) {
    const view = editor.current
    if (!view || inFlight.current) return
    if (action(view)) view.focus()
  }

  return <main className="remote-editor-window" aria-label={uiText("远程文本编辑器")}>
    <header className="editor-titlebar"><h1>{uiText("远程文本编辑器")}</h1></header>
    <div className="editor-toolbar">
      <p className="mono muted editor-path" title={remotePath}><FileText size={15} /><span>{remotePath}</span></p>
      <div className="editor-actions" role="group" aria-label={uiText("文本编辑工具")}>
        <button type="button" className="muted-button" title={uiText("撤销（Ctrl+Z）")} disabled={!history.undo || saving}
          onClick={() => editHistory(undo)}><Undo2 size={14} />{uiText("撤销")}</button>
        <button type="button" className="muted-button" title={uiText("重做（Ctrl+Y）")} disabled={!history.redo || saving}
          onClick={() => editHistory(redo)}><Redo2 size={14} />{uiText("重做")}</button>
        <button type="button" className="muted-button" title={uiText("查找（Ctrl+F）")} aria-expanded={findOpen}
          onClick={() => editor.current && focusSearch(editor.current)}><Search size={14} />{uiText("查找")}</button>
        <button type="button" className="muted-button" title={uiText("替换（Ctrl+H）")} disabled={saving}
          onClick={() => editor.current && focusSearch(editor.current, 'replace')}><Replace size={14} />{uiText("替换")}</button>
      </div>
    </div>
    <div className={['code-editor', invalidQuery && 'invalid-search', saving && 'saving'].filter(Boolean).join(' ')} ref={mount} />
    {error && <p className="field-error" role="alert">{uiText(error)}</p>}
    <div className="editor-footer">
      <div className="editor-meta">
        <label className="editor-encoding" title={uiText('按编码重新打开，不转换文件；保存时保留原编码。')}>
          <span>{uiText('编码')}</span>
          <select aria-label={uiText('读取编码')} value={file.format?.encoding ?? 'utf8'} disabled={saving}
            onChange={event => void reopen(event.target.value as TextEncoding | 'auto')}>
            <option value="auto">{uiText('自动识别')}</option>
            {textEncodings.map(encoding => <option key={encoding} value={encoding}>{textEncodingLabels[encoding]}</option>)}
          </select>
          {file.format?.bom && <span>BOM</span>}
        </label>
        <span>{uiText("第")}{position.line}{uiText("行，第")}{position.column}{uiText("列")}</span>
        {changed && <span className="editor-dirty" role="status">{uiText("未保存")}</span>}
        {findOpen && invalidQuery && <span className="editor-search-error" role="status">{uiText("正则表达式无效")}</span>}
      </div>
      <div className="dialog-actions">
        <button onClick={() => window.workbenchEditor.close()} disabled={saving} className="muted-button">{uiText("关闭")}</button>
        <button className="accent-button" disabled={!changed || saving} onClick={() => void save()}>{reopening ? uiText('正在读取…') : saving ? uiText("正在保存…") : uiText("保存到远端")}</button>
      </div>
    </div>
  </main>
}
