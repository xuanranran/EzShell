export function cleanError(error: unknown) {
  const value = error instanceof Error ? error.message : String(error)
  return value.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}
