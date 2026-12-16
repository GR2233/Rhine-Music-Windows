// Simulate an upstream service and a failing system proxy on loopback only.
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { fetchDirect, fetchMetadata, directEnvironment } from './online-network.mjs'

const parent = {
  PATH: 'preserved', http_proxy: 'test', HTTPS_PROXY: 'test', All_Proxy: 'test',
  no_proxy: 'test', NODE_USE_ENV_PROXY: '1', npm_config_proxy: 'test',
}
assert.deepEqual(directEnvironment(parent), { PATH: 'preserved', NO_PROXY: '*' })
assert.equal(parent.HTTPS_PROXY, 'test')

const original = globalThis.fetch
try {
  globalThis.fetch = async (_url, options) => !!options?.dispatcher
  for (const host of ['u.y.qq.com', 'c.y.qq.com', 'music.163.com', 'interfacepc.music.163.com']) {
    assert.equal(await fetchMetadata('https://' + host), true)
  }
  for (const host of ['www.wikidata.org', 'musicbrainz.org', 'notmusic.163.com', 'u.y.qq.com.invalid']) {
    assert.equal(await fetchMetadata('https://' + host), false)
  }
} finally {
  globalThis.fetch = original
}

let hits = 0
const proxy = http.createServer((_req, res) => { hits++; res.writeHead(502).end() })
proxy.on('connect', (_req, socket) => { hits++; socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n') })
const origin = http.createServer((req, res) => {
  if (req.url === '/fail') return res.destroy()
  if (req.url === '/redirect') return res.writeHead(302, { Location: '/track' }).end()
  if (req.headers.range === 'bytes=1-2') return res.writeHead(206, { 'Content-Range': 'bytes 1-2/3' }).end('bc')
  res.end('abc')
})

async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + server.address().port
}

const proxyUrl = await listen(proxy)
const base = await listen(origin)
const env = { HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, NO_PROXY: 'unused.invalid' }
let restore
try {
  if (http.setGlobalProxyFromEnv) {
    restore = http.setGlobalProxyFromEnv(env)
  } else {
    const { EnvHttpProxyAgent, setGlobalDispatcher, getGlobalDispatcher } = await import('undici')
    const previous = getGlobalDispatcher()
    const proxyAgent = new EnvHttpProxyAgent({ httpProxy: proxyUrl, httpsProxy: proxyUrl, noProxy: env.NO_PROXY })
    setGlobalDispatcher(proxyAgent)
    restore = () => { setGlobalDispatcher(previous); return proxyAgent.close() }
  }
  const options = { signal: AbortSignal.timeout(6000) }
  await fetchMetadata(base + '/control', options).then(r => r.body?.cancel(), () => {})
  assert.ok(hits > 0, 'control request must reach the proxy')
  const before = hits
  for (const Referer of ['https://y.qq.com/', 'https://music.163.com/']) {
    const result = await fetchDirect(base + '/redirect', { ...options, headers: { Referer, Range: 'bytes=1-2' } })
    assert.equal(result.status, 206)
    assert.equal(await result.text(), 'bc')
    await assert.rejects(fetchDirect(base + '/fail', { ...options, headers: { Referer } }))
  }
  assert.equal(hits, before, 'music must never try the proxy, even on failure')
  await fetchMetadata(base + '/control', options).then(r => r.body?.cancel(), () => {})
  assert.ok(hits > before, 'other traffic still uses the configured proxy')
  console.log('Direct network passed: QQ and NetEase, redirects, Range, no proxy fallback, isolated QQ environment, proxy controls')
} finally {
  for (const server of [origin, proxy]) {
    server.close()
    server.closeAllConnections()
  }
  await restore?.()
}
