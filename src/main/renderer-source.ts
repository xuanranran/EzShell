import { realpathSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

export function rendererSource(file: string) {
  const expectedUrl = pathToFileURL(file).href
  return (sourceUrl: string) => {
    if (sourceUrl === expectedUrl) return true
    try {
      const source = new URL(sourceUrl)
      if (source.protocol !== 'file:' || source.host || source.search || source.hash) return false
      // Windows can expose the application directory through its 8.3 name or its full name.
      return realpathSync(fileURLToPath(source)) === realpathSync(file)
    } catch {
      return false
    }
  }
}
