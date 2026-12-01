import { t as uiText,useLocale as useUiLanguage } from './ui-preferences';
import { createRoot } from 'react-dom/client'
import type { EditorApi } from '../shared/api'
import TextEditor from './code-editor'
import { cleanError } from './error-message'
import './style.css'

declare global { interface Window { workbenchEditor: EditorApi } }

document.documentElement.dataset.platform = window.workbenchEditor.platform
const root = createRoot(document.getElementById('root')!)
void window.workbenchEditor.document().then(
  file => root.render(<TextEditor file={file} />),
  error => root.render(<main className="remote-editor-window">
    <header className="editor-titlebar"><h1>{uiText("远程文本编辑器")}</h1></header>
    <p className="field-error" role="alert">{cleanError(error)}</p>
  </main>),
)
