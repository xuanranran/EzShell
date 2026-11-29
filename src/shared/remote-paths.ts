export type RemotePathChange = { from: string; to: string }

export function topLevelRemotePaths(paths: string[]) {
  const unique = [...new Set(paths)]
  return unique.filter(value => !unique.some(other => other !== value && value.startsWith(other === '/' ? '/' : other + '/')))
}

/** Rebase only the named path and its descendants, never similarly prefixed siblings. */
export function relocateRemotePath(value: string, { from, to }: RemotePathChange) {
  return value === from ? to : value.startsWith(from + '/') ? to + value.slice(from.length) : value
}
