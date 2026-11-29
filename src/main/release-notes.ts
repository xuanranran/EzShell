export const releasesPage = 'https://github.com/xuanranran/EzShell/releases'
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
const responseLimit = 1024 * 1024

function decodeEntities(value: string) {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (source, entity: string) => {
    if (!entity.startsWith('#')) return named[entity.toLowerCase()] ?? source
    const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1))
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : ''
  })
}

function cleanNotes(lines: string[]) {
  return lines.map(line => line.replace(/\s+/g, ' ').trim().slice(0, 1000))
    .filter(line => line && !/^(?:完整更新记录|完整更新日志|full changelog|commits)$/i.test(line)).slice(0, 50)
}

export function markdownReleaseNotes(body: string) {
  let fenced = false
  const notes: string[] = []
  let paragraph = ''
  const flush = () => { if (paragraph) notes.push(paragraph); paragraph = '' }
  for (const line of body.slice(0, 64 * 1024).replace(/\r/g, '').split('\n')) {
    const text = line.trim()
    if (/^```|^~~~/.test(text)) { flush(); fenced = !fenced; continue }
    if (fenced) continue
    if (!text || /^#{1,6}\s|^[-*_]{3,}$/.test(text)) { flush(); continue }
    const bullet = /^(?:[-*+]\s+|\d+[.)]\s+)(.*)$/.exec(text)
    if (bullet) { flush(); paragraph = bullet[1] }
    else paragraph += (paragraph ? ' ' : '') + text
  }
  flush()
  return cleanNotes(notes.map(note => note
    .replace(/^\[[a-f\d]{7,40}\]\(https:\/\/github\.com\/[^ )]+\)\s*/i, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')))
}

export function atomReleaseNotes(feed: string, version: string): string[] | undefined {
  const url = releasesPage + '/tag/v' + version
  for (const [, entry] of feed.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry\s*>/g)) {
    const links = [...entry.matchAll(/<link\b[^>]*\bhref\s*=\s*(["'])(.*?)\1[^>]*\/?\s*>/g)]
    if (!links.some(link => decodeEntities(link[2]) === url)) continue
    const content = /<content\b[^>]*>([\s\S]*?)<\/content\s*>/.exec(entry)?.[1]?.trim() ?? ''
    const html = (content.startsWith('<![CDATA[') && content.endsWith(']]>') ? content.slice(9, -3) : decodeEntities(content))
      .slice(0, 64 * 1024).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<\/(?:p|li|h[1-6]|div|tr)\s*>|<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')
    return cleanNotes(decodeEntities(html).split('\n'))
  }
}

async function readText(response: Response) {
  if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error('更新日志来源暂不可用。') }
  if (Number(response.headers.get('content-length')) > responseLimit) {
    await response.body.cancel(); throw new Error('更新日志响应过大。')
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.length
      if (size > responseLimit) throw new Error('更新日志响应过大。')
      chunks.push(value)
    }
    return Buffer.concat(chunks).toString('utf8')
  } catch (error) { await reader.cancel().catch(() => {}); throw error }
}

/** Public release feeds avoid the anonymous REST API rate limit; credentials are never needed. */
export function createReleaseNotesReader(fetcher: typeof fetch) {
  const cache = new Map<string, string[]>()
  const pending = new Map<string, Promise<string[]>>()
  async function load(version: string, signal: AbortSignal) {
    let emptyRelease = false
    const sources = [releasesPage + '.atom', 'https://api.github.com/repos/xuanranran/EzShell/releases/tags/v' + version]
    for (const [index, url] of sources.entries()) {
      signal.throwIfAborted()
      try {
        const text = await readText(await fetcher(url, { credentials: 'omit', redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
          headers: { Accept: index === 0 ? 'application/atom+xml' : 'application/vnd.github+json', 'User-Agent': 'EzShell' } }))
        const release = index === 1 ? JSON.parse(text) as { tag_name?: unknown; body?: unknown; draft?: unknown; prerelease?: unknown } : undefined
        const notes = index === 0 ? atomReleaseNotes(text, version) : release?.tag_name === 'v' + version && !release.draft && !release.prerelease && typeof release.body === 'string'
          ? markdownReleaseNotes(release.body) : undefined
        if (notes?.length) return notes
        if (notes) emptyRelease = true
      } catch { signal.throwIfAborted() }
    }
    if (emptyRelease) return []
    throw new Error('暂时无法加载更新日志，请重试或打开完整更新日志。')
  }
  return async (version: string, signal: AbortSignal): Promise<string[]> => {
    signal.throwIfAborted()
    if (!versionPattern.test(version)) throw new Error('更新版本号无效。')
    const stored = cache.get(version)
    if (stored) return [...stored]
    let request = pending.get(version)
    if (!request) {
      request = load(version, signal).then(notes => {
        if (notes.length) {
          if (cache.size >= 8) cache.delete(cache.keys().next().value!)
          cache.set(version, notes)
        }
        return notes
      }).finally(() => { pending.delete(version) })
      pending.set(version, request)
    }
    return [...await request]
  }
}
