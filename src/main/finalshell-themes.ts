import { stat } from 'node:fs/promises'
import path from 'node:path'
import { openPromise } from 'yauzl'
import { z } from 'zod'
import type { ImportedTheme } from '../shared/api'

const hex = z.string().regex(/^#[\da-f]{6}(?:[\da-f]{2})?$/i)
const palette = z.object({ ansi_color: z.array(hex).length(16), background_color: hex,
  foreground_color: hex, cursor_color: hex, selected_color: hex })

export async function findFinalShellThemes(roots: string[]): Promise<ImportedTheme[]> {
  for (const root of roots) {
    const file = path.join(root, 'finalshell.jar')
    try {
      const info = await stat(file)
      if (!info.isFile() || info.size > 128 * 1024 * 1024) continue
      const zip = await openPromise(file, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true })
      const themes: ImportedTheme[] = []
      try {
        for await (const entry of zip.eachEntry()) {
          const name = /^resources\/theme\/([^/\\\x00-\x1F]{1,100})\.json$/.exec(entry.fileName)?.[1]
          if (!name || entry.uncompressedSize > 4096) continue
          try {
            const stream = await zip.openReadStreamPromise(entry)
            const chunks: Buffer[] = []
            for await (const chunk of stream as AsyncIterable<Buffer>) chunks.push(chunk)
            const result = palette.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
            if (result.success) {
              const data = result.data
              themes.push({ name, background: data.background_color, foreground: data.foreground_color,
                cursor: data.cursor_color, selection: data.selected_color, ansi: data.ansi_color })
            }
          } catch { /* Skip individual invalid palettes. */ }
          if (themes.length >= 256) break
        }
      } finally { zip.close() }
      if (themes.length) return themes.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
    } catch { /* Continue searching standard locations. */ }
  }
  return []
}
