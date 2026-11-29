export type FileSelection = { selected: string[]; anchor?: string; focused?: string }

export function selectFile(names: string[], state: FileSelection, name: string, toggle = false, extend = false): FileSelection {
  const end = names.indexOf(name)
  if (end < 0) return state
  const start = names.indexOf(state.anchor ?? state.focused ?? '')
  if (extend && start >= 0) {
    const range = names.slice(Math.min(start, end), Math.max(start, end) + 1)
    return { selected: toggle ? [...new Set([...state.selected, ...range])] : range,
      anchor: names[start], focused: name }
  }
  return { selected: toggle ? state.selected.includes(name) ? state.selected.filter(item => item !== name) : [...state.selected, name] : [name],
    anchor: name, focused: name }
}

export function nextFileMatch(names: string[], focused: string | undefined, prefix: string) {
  const start = names.indexOf(focused ?? '') + 1
  return [...names.slice(start), ...names.slice(0, start)].find(name => name.toLocaleLowerCase().startsWith(prefix.toLocaleLowerCase()))
}
