// Only loopback connections and temporary synthetic account data.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { createMusicServer } from './music-server.mjs'
import { stopQQSidecar } from './online-qq.mjs'

const dataDir = await mkdtemp(path.join(tmpdir(), 'rhine-online-'))
const originalFetch = globalThis.fetch
const entry = path.join(dataDir, 'mock.mjs')
process.env.QQ_API_ENTRY = entry
await writeFile(entry, `
  import http from 'node:http'
  import fs from 'node:fs'
  if (process.env.NO_PROXY !== '*' || process.env.HTTP_PROXY || process.env.HTTPS_PROXY ||
      process.env.ALL_PROXY || process.env.NODE_USE_ENV_PROXY) process.exit(2)
  const file = new URL('./restart', import.meta.url)
  http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const signed = url.searchParams.has('cookie')
    if (signed && fs.existsSync(file)) {
      fs.unlinkSync(file)
      process.exit(0)
    }
    if (url.pathname === '/login/qr/check') return res.end(JSON.stringify({ code: 803, cookie: 'synthetic-qr' }))
    const data = url.pathname === '/login/qr/key' ? { unikey: 'test' }
      : url.pathname === '/login/qr/create' ? { qrimg: 'synthetic' }
      : signed ? { profile: { uin: '1' } } : {}
    res.end(JSON.stringify({ code: 200, data }))
  }).listen(Number(process.env.PORT), '127.0.0.1')
`)
for (const mode of ['qq', 'netease']) {
  await writeFile(path.join(dataDir, 'online-' + mode + '-accounts.json'), JSON.stringify({
    active: '1', accounts: ['1', '2'].map(id => ({ id, cookie: 'synthetic-' + id })),
  }))
}

let fault = false
let expired = false
let streamSignal
let writes = 0
let warmRequests = 0, signedUrls = 0
globalThis.fetch = async (url, options) => {
  assert.equal(typeof options?.dispatcher?.dispatch, 'function', 'music and QQ loopback calls require the direct dispatcher')
  const target = new URL(url)
  if (target.hostname === '127.0.0.1') {
    if (target.pathname === '/getMusicPlay/demo') {
      const data = target.searchParams.get('quality') === '128'
        ? { url: 'https://test.invalid/signed/' + ++signedUrls } : {}
      return Response.json({ code: 200, data })
    }
    if (target.pathname === '/search') {
      assert.equal(target.searchParams.get('keyword'), '风 & 雨')
      assert.equal(target.searchParams.get('limit'), '20')
      return Response.json({ code: 200, items: [{ id: 7, mid: 'abc', name: '风' }] })
    }
    if (target.pathname === '/user/playlist') return Response.json({ playlist: [{ tid: 5, uin: 1, dirId: 3 }] })
    if (target.pathname === '/user/playlist/tracks') {
      assert.equal(options.method, 'POST')
      assert.deepEqual(JSON.parse(options.body), { tid: '5', op: 'add', songs: [{ id: 7, type: 0 }] })
      writes++
      return Response.json({ code: 200, changed: true })
    }
    if (fault && target.searchParams.has('cookie')) return Response.json({ code: 503 }, { status: 503 })
    if (expired && target.searchParams.has('cookie')) return Response.json({ code: 200, data: {} })
    return originalFetch(url, options)
  }
  if (target.pathname === '/api/cloudsearch/pc') {
    assert.equal(target.searchParams.get('s'), '风 & 雨')
    return Response.json({ code: 200, result: { songs: [{ id: 7, name: '风' }] } })
  }
  if (target.pathname === '/api/user/playlist') return Response.json({ playlist: [{ id: 5, userId: 1 }] })
  if (target.pathname === '/eapi/playlist/manipulate/tracks') {
    assert.equal(options.method, 'POST')
    assert.ok(options.body.has('params'))
    writes++
    return Response.json({ code: 200 })
  }
  if (target.pathname === '/api/nuser/account/get') {
    if (fault) throw new Error('test offline')
    return Response.json(expired ? { code: 301 } : { code: 200, profile: { userId: 1 } })
  }
  if (target.pathname.endsWith('/client/login')) return Response.json({ code: 803, cookie: 'MUSIC_U=synthetic' })
  if (target.pathname.endsWith('/unikey')) return Response.json({ unikey: 'test' })
  if (target.pathname.includes('/player/url')) return Response.json({ data: [{ url: 'https://test.invalid/track' }] })
  if (target.pathname === '/signed/1') return new Response(null, { status: 403 })
  if (target.pathname === '/signed/2') return new Response('new audio')
  if (target.pathname === '/track') {
    streamSignal = options.signal
    if (options.headers.Range === 'bytes=0-') {
      warmRequests++
      return new Response('0123456789', {status:206,headers:{'content-range':'bytes 0-9/10','content-length':'10'}})
    }
    assert.equal(options.headers.Range, 'bytes=0-2')
    const body = process.argv.includes('--slow') ? new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from('a'))
        const timer = setTimeout(() => {
          controller.enqueue(Buffer.from('bc'))
          controller.close()
        }, 31000)
        options.signal.addEventListener('abort', () => {
          clearTimeout(timer)
          controller.error(new Error('stream aborted'))
        }, { once: true })
      },
    }) : 'abc'
    return new Response(body, { status: 206, headers: { 'content-range': 'bytes 0-2/10' } })
  }
  throw new Error('unexpected outgoing request')
}
const { server } = await createMusicServer({ dataDir, autoScan: false })
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const get = (route, body) => originalFetch('http://127.0.0.1:' + server.address().port + '/api/online/' + route,
    body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { headers: { Range: 'bytes=0-2' } })
  for (const mode of ['qq', 'netease']) {
    const session = async () => (await get(mode + '/session')).json()
    const batch = await Promise.all(Array.from({ length: 5 }, session))
    assert.ok(batch.every(s => s.loggedIn && s.activeId === '1'))
    fault = true
    assert.equal((await get(mode + '/session')).status, 502)
    assert.equal((await get(mode + '/account/switch', { id: '2' })).status, 502)
    fault = false
    assert.equal((await session()).activeId, '1')
    expired = true
    assert.equal((await session()).loggedIn, false)
    expired = false
    if (mode === 'qq') {
      await writeFile(path.join(dataDir, 'restart'), '')
      const recovered = await Promise.all(Array.from({ length: 5 }, session))
      assert.ok(recovered.every(s => s.loggedIn))
    }
    const qr = await (await get(mode + '/session/qr', {})).json()
    assert.ok(qr.image && qr.key)
    const result = await (await get(mode + '/session/qr?key=' + qr.key)).json()
    assert.equal(result.code, 200)
    assert.equal(JSON.stringify(result).includes('synthetic'), false)
    assert.equal((await session()).loggedIn, true)
    assert.equal(JSON.parse(await readFile(path.join(dataDir, 'online-' + mode + '-accounts.json'))).active, '1')
    const hits = await (await get(mode + '/search?q=' + encodeURIComponent('风 & 雨'))).json()
    assert.equal(hits[0].id, 7)
    const add = { owner: '1', playlistId: '5', songId: '7', mid: 'abc' }
    const before = writes
    assert.equal((await get(mode + '/playlist/add', { ...add, owner: '2' })).status, 409)
    assert.equal((await get(mode + '/playlist/add', { ...add, playlistId: '8' })).status, 409)
    assert.equal(writes, before)
    assert.equal((await get(mode + '/playlist/add', add)).status, 200)
    assert.equal(writes, before + 1)
    console.log(mode, 'catalog search, account checks and playlist add passed')
    console.log(mode, 'concurrent startup, failure, account rollback, expiry, recovery and QR passed')
  }
  const audio = 'http://127.0.0.1:' + server.address().port + '/api/online/qq/stream?mid=demo&quality=best'
  await Promise.all([get('qq/url?mid=demo'), get('qq/url?mid=demo')])
  assert.equal(signedUrls, 1)
  assert.equal(await (await originalFetch(audio)).text(), 'new audio')
  assert.equal(await (await originalFetch(audio)).text(), 'new audio')
  assert.equal(signedUrls, 2)
  console.log('QQ fallback, expired URL refresh and reuse passed')
  const response = await get('netease/stream?id=1')
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('content-range'), 'bytes 0-2/10')
  assert.equal(await response.text(), 'abc')
  assert.equal(streamSignal.aborted, false)
  console.log('Range stream passed')
  await get('netease/url?id=1&warm=1')
  const stream = 'http://127.0.0.1:' + server.address().port + '/api/online/netease/stream?id=1'
  const played = await originalFetch(stream,{headers:{Range:'bytes=0-'}})
  assert.equal(played.status,206)
  assert.equal(await played.text(),'0123456789')
  assert.equal(warmRequests,1)
  await get('netease/url?id=1&warm=1')
  const complete = await originalFetch(stream)
  assert.equal(complete.status,200)
  assert.equal(complete.headers.get('content-range'),null)
  assert.equal(await complete.text(),'0123456789')
  assert.equal(warmRequests,2)
  console.log('preloaded Range and full-body handoff passed')
} finally {
  globalThis.fetch = originalFetch
  stopQQSidecar()
  server.close()
  server.closeAllConnections()
  await rm(dataDir, { recursive: true, force: true, maxRetries: 4 })
}
