import { readFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import path from 'node:path'
import type { Searcher } from 'ip2region.js' with { 'resolution-mode': 'import' }
import { knownHostLocation, normalizeIpAddress } from './host-registration'

type Family = 4 | 6

const databases = new Map<Family, Promise<Searcher>>()
const regionNames = new Intl.DisplayNames('zh-CN', { type: 'region', fallback: 'none' })

function database(family: Family) {
  const cached = databases.get(family)
  if (cached) return cached
  const name = `ip2region_v${family}.xdb`
  const source = path.join(__dirname, '..', '..', 'resources', 'ip2region', name)
  const request = (async () => {
    const { Header, HeaderInfoLength, newWithBuffer, versionFromHeader } = await import('ip2region.js')
    const packaged = process.resourcesPath && path.join(process.resourcesPath, 'ip2region', name)
    const content = await (packaged ? readFile(packaged).catch(() => readFile(source)) : readFile(source))
    const version = versionFromHeader(new Header(content.subarray(0, HeaderInfoLength)))
    if (version?.id !== family) throw new Error(`Unexpected IP database format for IPv${family}`)
    return newWithBuffer(version, content)
  })().catch(error => {
    databases.delete(family)
    throw error
  })
  databases.set(family, request)
  return request
}

export async function lookupIpLocation(value: string): Promise<string | undefined> {
  const address = normalizeIpAddress(value)
  const known = knownHostLocation(address)
  if (known) return known
  const family = isIP(address)
  if (family !== 4 && family !== 6) return undefined
  try {
    const searcher = await database(family)
    const record = await searcher.search(address)
    const [country, province, city, carrier, code] = record.split('|').map(part => part.trim())
    const region = /^[A-Z]{2}$/.test(code) ? regionNames.of(code) ?? country : country
    const parts = [region, province, city, carrier].filter(part => part && !/^(?:0|\*|-)$/.test(part))
    return [...new Set(parts)].join(' · ') || undefined
  } catch {
    return undefined
  }
}
