import { EditorView, runScopeHandlers, type Panel } from '@codemirror/view'
import { closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel, replaceAll, replaceNext,
  SearchQuery, searchPanelOpen, selectMatches, setSearchQuery } from '@codemirror/search'

export function focusSearch(view: EditorView, field: 'search' | 'replace' = 'search') {
  if (!searchPanelOpen(view.state)) openSearchPanel(view)
  const palette = view.dom.querySelector<HTMLElement>('.editor-find-window')
  const input = palette?.querySelector<HTMLInputElement>(`input[name=${field}]`)
  input?.focus()
  input?.select()
  return true
}

export function createEditorSearch(view: EditorView): Panel {
  const dom = document.createElement('div')
  dom.className = 'editor-find-anchor'
  const palette = document.createElement('section')
  palette.className = 'editor-find-window'
  palette.setAttribute('role', 'dialog')
  palette.setAttribute('aria-label', '查找／替换')
  dom.append(palette)
  const header = document.createElement('header')
  const title = document.createElement('strong')
  title.textContent = '查找／替换'
  const controls = document.createElement('div')
  const body = document.createElement('div')
  body.className = 'editor-find-body'
  header.append(title, controls)
  palette.append(header, body)

  function keepInEditor() {
    const area = dom.getBoundingClientRect()
    if (!area.width || !area.height) return
    const bounds = palette.getBoundingClientRect()
    if (bounds.right > area.right - 4) palette.style.left = `${Math.max(4, area.width - bounds.width - 4)}px`
    if (bounds.bottom > area.bottom - 4) palette.style.top = `${Math.max(4, area.height - bounds.height - 4)}px`
  }

  function button(label: string, action: () => unknown, into: HTMLElement, title = label) {
    const control = document.createElement('button')
    control.type = 'button'
    control.textContent = label
    control.title = title
    control.setAttribute('aria-label', title)
    control.onclick = () => { action() }
    into.append(control)
    return control
  }

  button('×', () => closeSearchPanel(view), controls, '关闭查找窗')

  function row(name: string, label: string) {
    const element = document.createElement('div')
    element.className = 'editor-find-row'
    const field = document.createElement('input')
    field.name = name
    field.type = 'text'
    field.spellcheck = false
    field.placeholder = label
    field.setAttribute('aria-label', label)
    field.addEventListener('input', commit)
    element.append(field)
    body.append(element)
    return { field, element }
  }
  const findRow = row('search', '查找内容')
  const searchField = findRow.field
  searchField.setAttribute('main-field', 'true')
  const previous = button('上一个', () => findPrevious(view), findRow.element)
  const next = button('下一个', () => findNext(view), findRow.element)
  const replaceRow = row('replace', '替换为')
  const replace = button('替换', () => replaceNext(view), replaceRow.element)
  const all = button('全部替换', () => replaceAll(view), replaceRow.element)
  const options = document.createElement('div')
  options.className = 'editor-find-options'
  body.append(options)
  function checkbox(label: string, action: () => void) {
    const item = document.createElement('label')
    const field = document.createElement('input')
    field.type = 'checkbox'
    field.addEventListener('change', action)
    item.append(field, label)
    options.append(item)
    return field
  }
  const caseField = checkbox('区分大小写', commit)
  const regexp = checkbox('正则', commit)
  const word = checkbox('全词', commit)
  const mark = checkbox('全部标记', () => view.dom.classList.toggle('editor-current-match-only', !mark.checked))
  mark.checked = true
  const pickAll = button('选中全部', () => selectMatches(view), options)

  let query = getSearchQuery(view.state)
  function commit() {
    const next = new SearchQuery({ search: searchField.value, replace: replaceRow.field.value,
      caseSensitive: caseField.checked, regexp: regexp.checked, wholeWord: word.checked })
    if (!next.eq(query)) view.dispatch({ effects: setSearchQuery.of(next) })
  }
  function syncControls() {
    searchField.setAttribute('aria-invalid', String(query.regexp && !!query.search && !query.valid))
    previous.disabled = next.disabled = pickAll.disabled = !query.valid
    replace.disabled = all.disabled = view.state.readOnly || !query.valid
  }
  function syncQuery() {
    const current = getSearchQuery(view.state)
    if (!current.eq(query) || !searchField.value) {
      searchField.value = current.search
      replaceRow.field.value = current.replace
      caseField.checked = current.caseSensitive
      regexp.checked = current.regexp
      word.checked = current.wholeWord
    }
    query = current
    syncControls()
  }
  dom.onkeydown = event => {
    if (event.isComposing) return
    if (runScopeHandlers(view, event, 'search-panel')) { event.preventDefault(); return }
    if (event.key !== 'Enter') return
    if (event.target === searchField) (event.shiftKey ? findPrevious : findNext)(view)
    else if (event.target === replaceRow.field) replaceNext(view)
    else return
    event.preventDefault()
  }
  let grip: { pointer: number; x: number; y: number } | undefined
  header.onpointerdown = event => {
    if (event.button !== 0 || (event.target instanceof Element && event.target.closest('button'))) return
    const bounds = palette.getBoundingClientRect()
    grip = { pointer: event.pointerId, x: event.clientX - bounds.left, y: event.clientY - bounds.top }
    header.setPointerCapture(event.pointerId)
    event.preventDefault()
  }
  header.onpointermove = event => {
    if (!grip || grip.pointer !== event.pointerId) return
    const area = dom.getBoundingClientRect()
    palette.style.left = `${Math.max(4, Math.min(area.width - palette.offsetWidth - 4, event.clientX - area.left - grip.x))}px`
    palette.style.top = `${Math.max(4, Math.min(area.height - palette.offsetHeight - 4, event.clientY - area.top - grip.y))}px`
  }
  header.onlostpointercapture = () => { grip = undefined }
  const resize = new ResizeObserver(keepInEditor)
  return { dom, top: true, mount: () => { syncQuery(); resize.observe(dom); searchField.focus(); searchField.select() },
    update: syncQuery, destroy: () => { resize.disconnect(); view.dom.classList.remove('editor-current-match-only') } }
}
