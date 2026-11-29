import { randomUUID } from 'node:crypto'
import { readFile, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { finalShellCredentials, type FinalShellCredentials, type FinalShellResult, type FinalShellView } from '../shared/api'
import { pullFinalShell } from './finalshell-cloud'
import { Store, writeAtomic } from './store'

export const finalShellSessionSchema = z.object({ version: z.literal(1), credentials: finalShellCredentials,
  refreshed: z.number().int().nonnegative().optional() }).strict()
export type FinalShellSession = z.infer<typeof finalShellSessionSchema>

export class FinalShellAccount {
  private session?: FinalShellSession
  private busy = false
  private error?: string
  private generation = 0
  constructor(private readonly directory: string, private readonly store: Store,
    private readonly protect: (value: string) => Promise<string>, private readonly unprotect: (value: string) => Promise<string>,
    private readonly notify: (view: FinalShellView) => void, private readonly changed: () => void,
    private readonly pull = pullFinalShell) {}
  private file() { return path.join(this.directory, 'finalshell-session.json') }
  view(): FinalShellView { return { username: this.session?.credentials.username, refreshed: this.session?.refreshed, syncing: this.busy, error: this.error } }
  async initialize() {
    try {
      if ((await stat(this.file())).size > 128 * 1024) throw new Error('FinalShell 登录文件过大。')
      const encoded = z.string().parse(JSON.parse(await readFile(this.file(), 'utf8')))
      this.session = finalShellSessionSchema.parse(JSON.parse(await this.unprotect(encoded)))
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.error = '无法读取 FinalShell 登录，请重新登入。' }
    this.notify(this.view())
  }
  adoptSession(session?: FinalShellSession) {
    this.generation++; this.session = session && finalShellSessionSchema.parse(session); this.error = undefined; this.notify(this.view())
  }
  async logout() {
    if (this.busy) throw new Error('请等待 FinalShell 同步完成后退出。')
    await this.store.accountUpdate(() => rm(this.file(), { force: true })); this.adoptSession(); this.changed(); return this.view()
  }
  refresh() {
    if (!this.session) throw new Error('请先登入 FinalShell。')
    return this.login(this.session.credentials)
  }
  async login(input: FinalShellCredentials): Promise<FinalShellResult> {
    if (this.busy) throw new Error('FinalShell 正在同步，请稍后重试。')
    const credentials = finalShellCredentials.parse(input)
    credentials.username = credentials.username.trim().toLowerCase()
    if (this.session && this.session.credentials.username.toLowerCase() !== credentials.username) throw new Error('请先退出当前 FinalShell 账号。')
    const generation = this.generation
    this.busy = true; this.error = undefined; this.notify(this.view())
    try {
      const identity = path.join(this.directory, 'finalshell-device.json')
      let device = z.uuid().safeParse(await readFile(identity, 'utf8').then(text => JSON.parse(text), () => undefined)).data
      if (!device) { device = randomUUID(); await writeAtomic(identity, device) }
      const { backup, skipped, snapshots } = await this.pull(credentials, device.replaceAll('-', ''))
      if (generation !== this.generation) throw new Error('FinalShell 登录已改变，请重试。')
      const group = (value: string) => !value || value === 'FinalShell' ? 'FinalShell' : 'FinalShell / ' + value
      const result = await this.store.merge({ ...backup, hosts: backup.hosts.map(host => ({ ...host, group: group(host.group) })),
        groups: [...new Set(['FinalShell', ...(backup.groups ?? []).map(group)])] })
      if (generation !== this.generation) throw new Error('FinalShell 登录已改变，请重试。')
      const session: FinalShellSession = { version: 1, credentials, refreshed: Date.now() }
      const protectedSession = await this.protect(JSON.stringify(session))
      await this.store.accountUpdate(async () => {
        if (generation !== this.generation) throw new Error('FinalShell 登录已改变，请重试。')
        await writeAtomic(this.file(), protectedSession)
      })
      this.session = session; this.changed()
      return { ...result, skipped: result.skipped + skipped, snapshots }
    } catch (error) { this.error = error instanceof Error ? error.message : 'FinalShell 同步失败。'; throw error }
    finally { this.busy = false; this.notify(this.view()) }
  }
}
