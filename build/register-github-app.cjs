// One-time maintainer registration. The desktop client uses device flow and
// needs only the public client_id and app slug; application secrets are discarded.
const { createServer } = require('node:http')
const { randomBytes, timingSafeEqual } = require('node:crypto')
const { readFile, writeFile, rename } = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')
const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]))
const matches = (a, b) => typeof a === 'string' && /^[a-f\d]{64}$/.test(a) && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
async function register() {
  const template = JSON.parse(await readFile(path.join(__dirname, 'github-app-manifest.json'), 'utf8'))
  const state = randomBytes(32).toString('hex'), nonce = randomBytes(32).toString('hex')
  let consumed = false, base
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Content-Security-Policy', "default-src 'none'; form-action https://github.com; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
    if (request.method !== 'GET' || request.headers.host !== new URL(base).host) { response.writeHead(404).end(); return }
    const url = new URL(request.url, base)
    if (url.pathname === '/' + nonce) {
      const manifest = { ...template, redirect_url: base + '/callback/' + nonce }
      response.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>注册 EzShell GitHub 应用</title><style>body{font:16px system-ui;max-width:760px;margin:60px auto;padding:20px;line-height:1.7}button{padding:12px 20px}</style><h1>注册 EzShell 专用 GitHub 应用</h1><p>在你的 GitHub 账号中创建应用。仓库管理权限用于创建私有同步仓库；安装时只选择 ezshell-private-sync 仓库。</p><p>注册工具只保存公开 Client ID 和应用标识，不保存应用私钥、Client Secret 或 Webhook Secret。</p><form method="post" action="https://github.com/settings/apps/new?state=${state}"><input type="hidden" name="manifest" value="${escapeHtml(JSON.stringify(manifest))}"><button>前往 GitHub 创建应用</button></form></html>`)
      return
    }
    if (url.pathname !== '/callback/' + nonce || !matches(url.searchParams.get('state'), state) || consumed || !/^[a-z\d]{20,100}$/i.test(url.searchParams.get('code') || '')) {
      response.writeHead(400).end('授权回调无效或已使用。'); return
    }
    consumed = true
    try {
      const reply = await fetch('https://api.github.com/app-manifests/' + url.searchParams.get('code') + '/conversions', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000), headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'EzShell-Registration' },
      })
      if (!reply.ok) throw new Error('GitHub 应用注册未完成（HTTP ' + reply.status + '）。')
      // Do not log, write or interpolate the response: it includes app secrets.
      const data = await reply.json()
      const clientId = data.client_id, slug = data.slug
      if (!/^Iv[\w.]{8,100}$/.test(clientId || '') || !/^[a-z\d][a-z\d-]{1,99}$/.test(slug || '')) throw new Error('GitHub 未返回有效的公开应用标识。')
      delete data.pem; delete data.client_secret; delete data.webhook_secret
      const file = path.resolve(__dirname, '../src/shared/github-app.ts')
      const temporary = file + '.registering'
      await writeFile(temporary, '// Public identifiers only; no application secrets.\nexport const githubSyncApp = ' + JSON.stringify({ clientId, slug }) + '\n', { flag: 'wx' })
      await rename(temporary, file)
      const settings = 'https://github.com/settings/apps/' + slug
      response.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>EzShell 应用已注册</title><h1>应用已注册</h1><p>公开标识已写入项目，无需复制任何密码或私钥。</p><ol><li>在应用设置中启用 Device Flow。</li><li>无自建授权服务器时，可取消 Expire user authorization tokens，避免每 8 小时重新授权；保持启用时，过期后客户端会要求重新登录。</li><li>安装应用时只授权专用私有仓库。</li><li>重新编译 EzShell 后即可使用 GitHub 登录。</li></ol><p><a href="${escapeHtml(settings)}">打开应用设置</a></p></html>`)
      console.log('已保存公开应用标识：' + file)
      console.log('启用 Device Flow：' + settings)
      setTimeout(() => { clearTimeout(timeout); server.close(); server.closeAllConnections() }, 1000)
    } catch (error) {
      response.writeHead(500).end('注册未完成，请检查终端提示。')
      console.error(error instanceof Error ? error.message : '注册未完成。')
      server.close(); clearTimeout(timeout)
    }
  })
  server.on('error', () => { console.error('无法启动本机应用注册页面。'); process.exitCode = 1 })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  base = 'http://127.0.0.1:' + server.address().port
  const url = base + '/' + nonce
  const timeout = setTimeout(() => { console.error('应用注册已超时。'); server.close(); server.closeAllConnections() }, 15 * 60 * 1000)
  console.log('打开此本机页面注册应用：' + url)
  if (!process.argv.includes('--no-open')) {
    const command = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
    const browser = spawn(command, [url], { windowsHide: true, detached: true, stdio: 'ignore' })
    browser.on('error', () => {}); browser.unref()
  }
}
if (require.main === module) register().catch(error => { console.error(error.message); process.exitCode = 1 })
module.exports = { register }
