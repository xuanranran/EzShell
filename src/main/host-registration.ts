import { lookup } from 'node:dns/promises'
import { BlockList, isIP, SocketAddress } from 'node:net'
import { z } from 'zod'
import type { HostRegistration } from '../shared/api'

const specialNetworks = [
  ['10.0.0.0/8', '本地局域网', '私有地址（RFC 1918）'],
  ['172.16.0.0/12', '本地局域网', '私有地址（RFC 1918）'],
  ['192.168.0.0/16', '本地局域网', '私有地址（RFC 1918）'],
  ['127.0.0.0/8', '本机', '回环地址'],
  ['169.254.0.0/16', '本地链路', '链路本地地址'],
  ['100.64.0.0/10', '运营商内部网络', '共享地址空间（RFC 6598）'],
  ['0.0.0.0/8', '本地网络', '特殊用途地址'],
  ['192.0.2.0/24', '示例网络', '文档保留地址'],
  ['198.51.100.0/24', '示例网络', '文档保留地址'],
  ['203.0.113.0/24', '示例网络', '文档保留地址'],
  ['198.18.0.0/15', '测试网络', '基准测试地址'],
  ['224.0.0.0/4', '组播', '组播地址'],
  ['240.0.0.0/4', '保留地址', '保留地址空间'],
  ['fc00::/7', '本地局域网', '唯一本地地址（RFC 4193）'],
  ['fe80::/10', '本地链路', '链路本地地址'],
  ['::1/128', '本机', '回环地址'],
  ['::/128', '本机', '未指定地址'],
  ['2001:db8::/32', '示例网络', '文档保留地址'],
  ['3fff::/20', '示例网络', '文档保留地址'],
  ['ff00::/8', '组播', '组播地址'],
] as const

function network(prefix: string) {
  const [start, bits] = prefix.split('/')
  const version = isIP(start)
  const length = Number(bits)
  if (!version || !Number.isInteger(length) || length < 0 || length > (version === 4 ? 32 : 128)) return undefined
  const block = new BlockList()
  block.addSubnet(start, length, version === 4 ? 'ipv4' : 'ipv6')
  return { block, length, version, start }
}

const special = specialNetworks.map(([prefix, location, purpose]) => ({ ...network(prefix)!, prefix, location, purpose }))
const bootstrap = z.object({ services: z.array(z.tuple([z.array(z.string()), z.array(z.string())])) })
const events = z.array(z.object({ eventAction: z.string(), eventDate: z.string() })).optional()
const links = z.array(z.object({ rel: z.string().optional(), href: z.string().optional() })).optional()
const cardProperty = z.tuple([z.string(), z.unknown(), z.string(), z.unknown()])
const entityFields = z.object({ handle: z.string().optional(), roles: z.array(z.string()).optional(), events, links,
  vcardArray: z.tuple([z.literal('vcard'), z.array(cardProperty)]).optional() })
type RegistryEntity = z.infer<typeof entityFields> & { entities?: RegistryEntity[] }
const entity: z.ZodType<RegistryEntity> = entityFields.extend({ entities: z.lazy(() => z.array(entity)).optional() })
const registration = z.object({
  startAddress: z.string(), endAddress: z.string(), name: z.string().optional(), handle: z.string().optional(),
  parentHandle: z.string().optional(), type: z.string().optional(), country: z.string().optional(),
  cidr0_cidrs: z.array(z.object({ v4prefix: z.string().optional(), v6prefix: z.string().optional(), length: z.number() })).optional(),
  entities: z.array(entity).optional(), events, links,
  arin_originas0_originautnums: z.unknown().optional(),
  remarks: z.array(z.object({ description: z.array(z.string()).optional() })).optional(),
})

type Registry = { base: URL; blocks: NonNullable<ReturnType<typeof network>>[] }
const registries = new Map<number, Promise<Registry[]>>()

function registryList(version: number) {
  const cached = registries.get(version)
  if (cached) return cached
  const request = (async () => {
    const response = await fetch(`https://data.iana.org/rdap/ipv${version}.json`, { redirect: 'error', signal: AbortSignal.timeout(6500) })
    if (!response.ok) throw new Error('无法读取 IANA 登记服务索引。')
    return bootstrap.parse(await response.json()).services.flatMap(([prefixes, urls]) => {
      const base = urls.map(value => URL.parse(value)).find(url => url?.protocol === 'https:' && !url.username && !url.password)
      return base ? [{ base, blocks: prefixes.map(network).filter(block => block !== undefined) }] : []
    })
  })().catch(error => {
    registries.delete(version)
    throw error
  })
  registries.set(version, request)
  return request
}

async function publicRegistration(address: string, version: number, signal: AbortSignal) {
  const services = await registryList(version)
  let base: URL | undefined
  let longest = -1
  for (const service of services) for (const { block, length } of service.blocks) {
    if (length <= longest || !block.check(address, version === 4 ? 'ipv4' : 'ipv6')) continue
    base = service.base
    longest = length
  }
  if (!base) return undefined
  const allowed = new Set(services.map(service => service.base.origin))
  let url = new URL('ip/' + address, base)
  for (let attempt = 0; attempt < 4; attempt++) {
    const response = await fetch(url, { signal, redirect: 'manual', headers: { Accept: 'application/rdap+json, application/json' } })
    if (response.ok) return registration.parse(await response.json())
    const location = response.headers.get('location')
    await response.body?.cancel()
    if (response.status === 404) return undefined
    const next = location && URL.parse(location, url)
    if (!next || response.status < 300 || response.status >= 400 || !allowed.has(next.origin) || next.username || next.password) break
    url = next
  }
  throw new Error('登记服务查询失败。')
}

function ipv4Range(start: string, length: number) {
  const first = start.split('.').reduce((total, part) => total * 256 + Number(part), 0)
  const last = first + 2 ** (32 - length) - 1
  return start + ' – ' + [24, 16, 8, 0].map(shift => (last >>> shift) & 255).join('.')
}

export function normalizeIpAddress(value: string) {
  const address = value.split('%')[0]
  const normalized = isIP(address) === 6 ? new SocketAddress({ address, family: 'ipv6' }).address : address
  return normalized.replace(/^::ffff:(?=\d+\.)/, '')
}

function specialNetwork(address: string) {
  const version = isIP(address)
  return special.find(({ block, version: family }) => family === version && block.check(address, version === 4 ? 'ipv4' : 'ipv6'))
}

export function knownHostLocation(address: string) {
  return specialNetwork(normalizeIpAddress(address))?.location
}

function vcardText(value: unknown) {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) return value.flat(1).filter((part): part is string => typeof part === 'string' && !!part.trim()).map(part => part.trim()).join(', ')
}

const countryNames = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' })
const countryCodes = new Map<string, string>()
for (const first of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') for (const second of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
  const code = first + second
  const name = countryNames.of(code)
  if (name) countryCodes.set(name.toLowerCase(), code)
}

function countryCode(value?: string) {
  if (!value) return undefined
  if (/^[a-z]{2}$/i.test(value)) {
    const code = value.toUpperCase()
    if (countryNames.of(code)) return code
  }
  return countryCodes.get(value.toLowerCase())
}

function cardValues(entity: RegistryEntity | undefined, field: string) {
  return entity?.vcardArray?.[1].flatMap(([name, , , value]) => {
    const text = name === field && vcardText(value)
    return text ? [text] : []
  }) ?? []
}

function registrantAddress(registrant?: RegistryEntity) {
  const property = registrant?.vcardArray?.[1].find(([name]) => name === 'adr')
  const params = z.object({ label: z.string().optional(), cc: z.string().optional() }).safeParse(property?.[1]).data
  const value = property?.[3]
  const [box, suite, street, locality, province, postalCode, countryName] = Array.isArray(value) ? value.map(vcardText) : []
  const label = params?.label?.trim() || (typeof value === 'string' ? value.trim() : '')
  const lines = label.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const labelCountry = countryCode(lines.at(-1))
  const trailingAddress = labelCountry && lines.length >= 5 && /\d/.test(lines.at(-2) ?? '')
  return {
    street: [box, suite, street].filter(Boolean).join(', ') || (trailingAddress ? lines.slice(0, -4).join('\n') : label),
    city: locality || (trailingAddress ? lines.at(-4) : undefined),
    region: province || (trailingAddress ? lines.at(-3) : undefined),
    postal: postalCode || (trailingAddress ? lines.at(-2) : undefined),
    country: countryCode(params?.cc) || countryCode(countryName) || labelCountry,
    countryName,
  }
}

type RegistryRecord = Pick<RegistryEntity, 'events' | 'links'>
type ContactField = [string, string | undefined]

function recordFields(prefix: '网络' | '组织', record?: RegistryRecord): ContactField[] {
  const date = (name: string) => record?.events?.find(event => event.eventAction === name)?.eventDate.match(/^\d{4}-\d{2}-\d{2}/)?.[0]
  return [[prefix + '登记时间', date('registration')], [prefix + '更新时间', date('last changed')],
    [prefix + '登记链接', record?.links?.find(link => link.rel === 'self')?.href]]
}

const contactRoles = [['abuse', '滥用举报'], ['technical', '技术'], ['dns', 'DNS'],
  ['administrative', '管理'], ['noc', '网络运维'], ['routing', '路由']] as const

function contactFields(entities: RegistryEntity[] = [], scope: '组织' | '网络' = '网络'): ContactField[] {
  return entities.flatMap(contact => {
    if (contact.roles?.includes('registrant')) return contactFields(contact.entities, '组织')
    const role = contactRoles.find(([name]) => contact.roles?.includes(name))?.[1] ?? ''
    const prefix = scope + role
    const fields: ContactField[] = [[prefix + '联系人编号', contact.handle],
      [prefix + '联系人名称', cardValues(contact, 'fn')[0] || cardValues(contact, 'org')[0]]]
    for (const [field, suffix] of [['tel', '联系电话'], ['email', '联系邮箱']]) {
      const values = new Set(cardValues(contact, field).map(value => value.replace(/^(tel:|mailto:)/i, '')))
      for (const value of values) fields.push([prefix + suffix, value])
    }
    fields.push([prefix + '联系人链接', contact.links?.find(link => link.rel === 'self')?.href])
    return fields.concat(contactFields(contact.entities, scope))
  })
}

export async function lookupHostRegistration(host: string, parentSignal: AbortSignal): Promise<HostRegistration> {
  const bare = host.split('%')[0]
  const address = normalizeIpAddress(isIP(bare) ? bare : (await lookup(host)).address)
  const version = isIP(address)
  const use = specialNetwork(address)
  if (use) {
    const fields: HostRegistration['fields'] = [['位置', use.location], ['地址类型', use.purpose], ['CIDR 网段', use.prefix]]
    if (version === 4) fields.push(['地址范围', ipv4Range(use.start, use.length)])
    fields.push(['登记机构', 'Internet Assigned Numbers Authority (IANA)'])
    return { address, fields }
  }
  try {
    const result = await publicRegistration(address, version, AbortSignal.any([parentSignal, AbortSignal.timeout(9000)]))
    if (!result) return { address, fields: [], notice: '未找到该地址的公开登记记录。' }
    const registrant = result.entities?.find(entity => entity.roles?.includes('registrant'))
    const organization = cardValues(registrant, 'fn')[0] || cardValues(registrant, 'org')[0]
    const contact = registrantAddress(registrant)
    const origin = result.arin_originas0_originautnums
    const originAs = Array.isArray(origin) ? origin.filter(value => /^\d+$/.test(String(value))).map(value => `AS${value}`).join(', ') : undefined
    const entries: ContactField[] = [
      ['地址范围', result.startAddress + ' – ' + result.endAddress],
      ['CIDR 网段', result.cidr0_cidrs?.map(block => `${block.v4prefix ?? block.v6prefix}/${block.length}`).join(', ')],
      ['网络名称', result.name], ['网络编号', result.handle], ['上级网络', result.parentHandle],
      ['地址类型', result.type], ['源自治系统', originAs], ['登记组织', organization], ...recordFields('网络', result),
      ['组织名称', cardValues(registrant, 'org')[0] || organization], ['组织编号', registrant?.handle], ['登记地址', contact.street],
      ['城市', contact.city], ['州或省', contact.region], ['邮政编码', contact.postal],
      ['登记国家或地区', contact.country || contact.countryName || result.country], ...recordFields('组织', registrant),
      ['备注', result.remarks?.flatMap(remark => remark.description ?? []).join('\n')], ...contactFields(result.entities),
    ]
    return { address, fields: entries.filter((entry): entry is [string, string] => !!entry[1]) }
  } catch {
    return { address, fields: [], notice: '暂时无法获取公开登记资料。' }
  }
}
