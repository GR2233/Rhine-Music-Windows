import { fetchDirect, fetchMetadata } from './online-network.mjs'
import { createReplayGain } from './replaygain.mjs'
import { streamAudio, warmStream } from './online-stream.mjs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promises as fs, createReadStream } from 'node:fs'
import { MusicLibraryStore, safeRootList, writeJsonAtomic } from './music-library.mjs'
import { AudioDecoder, NativeAudioOutput } from './music-audio.mjs'
import { INTRODUCTION_EXCHANGE_LIMIT } from './album-introduction-exchange.mjs'
import { MusicLyricsService, parseLyricText } from './music-lyrics.mjs'
import { PlaylistStore } from './playlists.mjs'
import { startQQSidecar, stopQQSidecar } from './online-qq.mjs'
import { createNeteaseProxy } from './online-netease.mjs'

const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' }
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
// The result retains its own 4 MiB validation limit; leave bounded room for
// the API's { result, allowReplace } envelope and ordinary JSON whitespace.
const INTRODUCTION_REQUEST_LIMIT = INTRODUCTION_EXCHANGE_LIMIT + 1024

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(data))
}

async function bodyJson(request, limit = 128 * 1024) {
  if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) throw Object.assign(new Error('请使用 application/json 请求体'), { status: 415 })
  let size = 0
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) throw Object.assign(new Error('请求体过大'), { status: 413 })
    chunks.push(chunk)
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('JSON 请求体必须是对象')
  return value
}

/** Returns null for no Range; false for invalid or unsatisfiable single ranges. */
export function parseRange(header, size) {
  if (header === undefined) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || (!match[1] && !match[2]) || size === 0) return false
  let start
  let end
  if (!match[1]) {
    const suffix = Number(match[2])
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return false
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] ? Number(match[2]) : size - 1
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return false
    end = Math.min(end, size - 1)
  }
  return { start, end }
}

async function serveFile(request, response, descriptor, { cache = 'no-cache' } = {}) {
  const [actualPath, actualRoot] = await Promise.all([fs.realpath(descriptor.path), fs.realpath(descriptor.allowedRoot)])
  const relative = path.relative(actualRoot, actualPath)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw Object.assign(new Error('文件已移出配置的音乐目录'), { status: 403 })
  const stat = await fs.stat(actualPath)
  if (!stat.isFile()) throw Object.assign(new Error('文件不存在'), { status: 404 })
  const range = parseRange(request.headers.range, stat.size)
  const headers = {
    'Content-Type': descriptor.mime ?? MIME[path.extname(actualPath).toLowerCase()] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes', 'Cache-Control': cache,
    'Last-Modified': stat.mtime.toUTCString(), 'X-Content-Type-Options': 'nosniff',
  }
  if (range === false) {
    response.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}`, 'Content-Length': 0 })
    response.end()
    return
  }
  if (range) {
    headers['Content-Range'] = `bytes ${range.start}-${range.end}/${stat.size}`
    headers['Content-Length'] = range.end - range.start + 1
  } else headers['Content-Length'] = stat.size
  response.writeHead(range ? 206 : 200, headers)
  if (request.method === 'HEAD' || stat.size === 0) return response.end()
  const stream = createReadStream(actualPath, range ?? {})
  stream.on('error', () => response.destroy())
  response.on('close', () => stream.destroy())
  stream.pipe(response)
}

/** 用网易云的 tlyric 给 QQ 歌词补翻译。 */
async function neteaseTranslation(title, artist) {
  if (!title) return ''
  const query = encodeURIComponent(`${title} ${artist || ''}`.trim())
  const headers = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://music.163.com/' }
  try {
    const search = await fetchDirect(`https://music.163.com/api/search/get?s=${query}&type=1&limit=5`, { headers, signal: AbortSignal.timeout(6000) })
    const found = await search.json()
    for (const song of (found?.result?.songs ?? []).slice(0, 3)) {
      const lyric = await fetchDirect(`https://music.163.com/api/song/lyric?id=${song.id}&lv=-1&tv=-1`, { headers, signal: AbortSignal.timeout(6000) })
      const data = await lyric.json()
      const text = data?.tlyric?.lyric ?? ''
      if (text.trim()) return text
    }
  } catch { /* 没有翻译就算了 */ }
  return ''
}

/** QQ 音源代理：第一次用到时才拉起 sidecar，之后复用。 */
function createQQProxy({ dataDir }) {
  const state = { starting: null, port: 0, token: null, loading: null, accounts: [], activeId: '', generation: 0, restarting: null }
  const accountsFile = path.join(dataDir, 'online-qq-accounts.json')
  const legacyFile = path.join(dataDir, 'online-qq-session.json')
  const base = () => `http://127.0.0.1:${state.port}`

  function publicAccounts() {
    return state.accounts.map(({ id, nickname, avatar, vip }) => ({ id, nickname, avatar, vip }))
  }

  function activeAccount() {
    return state.accounts.find((account) => account.id === state.activeId) ?? null
  }

  async function persistAccounts() {
    try {
      await fs.mkdir(path.dirname(accountsFile), { recursive: true })
      if (!state.accounts.length) await fs.rm(accountsFile, { force: true })
      else await fs.writeFile(accountsFile, JSON.stringify({
        active: state.activeId,
        accounts: state.accounts,
      }, null, 2), { mode: 0o600 })
      await fs.rm(legacyFile, { force: true })
    } catch { /* 存不下来也不影响本次会话 */ }
  }

  function loadToken() {
    return state.loading ??= readAccounts()
  }

  async function readAccounts() {
    try {
      const saved = JSON.parse(await fs.readFile(accountsFile, 'utf8'))
      state.accounts = Array.isArray(saved.accounts)
        ? saved.accounts.filter((account) => account && typeof account.id === 'string' && typeof account.cookie === 'string')
        : []
      state.activeId = typeof saved.active === 'string' ? saved.active : ''
    } catch {
      try {
        const legacy = JSON.parse(await fs.readFile(legacyFile, 'utf8'))
        state.token = typeof legacy.cookie === 'string' ? legacy.cookie : null
      } catch { /* 还没登录过 */ }
    }
    const account = activeAccount()
    state.token = account?.cookie ?? state.token
  }

  async function useAccount(id) {
    const account = state.accounts.find((item) => item.id === id)
    if (!account) throw new Error('找不到这个 QQ 音乐账号')
    state.activeId = account.id
    state.token = account.cookie
    await persistAccounts()
    playUrlCache.clear()
  }

  async function rememberAccount(cookie, response) {
    const { json: data } = await call('/login/status', { token: cookie })
    if (response.destroyed) throw new Error('扫码已取消')
    const info = data?.data ?? {}
    const profile = info.profile ?? info
    const detail = profile?.info ?? {}
    const uin = String(profile?.musicid ?? profile?.uin ?? info.uin ?? '')
    if (data?.code !== 200 || !uin) throw new Error('QQ 音乐登录成功，但账号状态校验失败，请重新扫码')
    const next = {
      id: uin,
      nickname: String(detail.nick ?? profile?.nick ?? ''),
      avatar: String(detail.logo ?? ''),
      vip: Number(profile?.identify ?? 0) > 0,
      cookie,
      savedAt: new Date().toISOString(),
    }
    state.token = cookie
    state.accounts = [next, ...state.accounts.filter((account) => account.id !== uin)]
    state.activeId = uin
    await persistAccounts()
    playUrlCache.clear()
  }

  async function clearAccounts() {
    try { await call('/logout', { retry: false }) } catch { /* 后端可能已经不认了 */ }
    state.generation += 1
    state.restarting = null
    stopQQSidecar()
    state.port = 0
    state.starting = null
    state.token = null
    state.accounts = []
    state.activeId = ''
    playUrlCache.clear()
    await fs.rm(accountsFile, { force: true })
    await fs.rm(legacyFile, { force: true })
    // sidecar 的加密会话和设备标识也一并清掉，避免退出后还留在本机。
    await new Promise((resolve) => setTimeout(resolve, 150))
    await fs.rm(path.join(dataDir, 'qq-auth'), { recursive: true, force: true })
    await fs.rm(path.join(dataDir, 'qq-session-key'), { force: true })
  }

  function withToken(pathname, token) {
    if (!token) return pathname
    return pathname + (pathname.includes('?') ? '&' : '?') + 'cookie=' + encodeURIComponent(token)
  }

  async function ensure() {
    if (state.port) return
    if (!state.starting) {
      const generation = ++state.generation
      const starting = startQQSidecar({
        dataDir,
        onExit: () => {
          if (state.generation !== generation) return
          state.port = 0
        },
      }).then((port) => {
        if (state.generation === generation) state.port = port
        return port
      }).finally(() => {
        if (state.generation === generation) state.starting = null
      })
      state.starting = starting
    }
    await state.starting
  }

  async function restartSidecar() {
    if (state.restarting) return state.restarting
    state.restarting = (async () => {
      state.generation += 1
      state.port = 0
      state.starting = null
      stopQQSidecar()
      await ensure()
    })().finally(() => { state.restarting = null })
    return state.restarting
  }

  async function call(pathname, { method = 'GET', body, anonymous = false, retry = true, token } = {}) {
    await loadToken()
    await ensure()
    const generation = state.generation
    if (!state.port) throw new Error('QQ 音乐服务正在恢复，请稍后重试')
    const target = anonymous ? pathname : withToken(pathname, token ?? state.token)
    const requestOptions = {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    }
    let response
    let text
    try {
      response = await fetchDirect(base() + target, requestOptions)
      text = await response.text()
    } catch (error) {
      if (!retry) throw error
      // A late failure from the previous child must never kill its replacement.
      if (generation === state.generation && state.port) {
        let alive = false
        try {
          const probe = await fetchDirect(base() + '/login/status', { signal: AbortSignal.timeout(2000) })
          await probe.body?.cancel()
          alive = true
        } catch { /* local component stopped responding */ }
        if (!alive && generation === state.generation && state.port) await restartSidecar()
        if (alive && error.name === 'TimeoutError') throw error
      }
      return call(pathname, { method, body, anonymous, token, retry: false })
    }
    if (pathname === '/login/status') {
      const data = JSON.parse(text)
      if (!response.ok || data?.code !== 200 || !data.data || typeof data.data !== 'object')
        throw new Error('QQ 音乐暂时无法验证登录状态，请稍后重试')
      return { status: response.status, json: data }
    }
    try { return { status: response.status, json: JSON.parse(text) } }
    catch { return { status: response.status, json: { code: response.status, message: text.slice(0, 200) } } }
  }

  const playUrlCache = new Map()

  function qualityOfPlayUrl(value) {
    const file = String(value).split('?')[0].split('/').pop() ?? ''
    if (/^F0/i.test(file) || /\.flac$/i.test(file)) return 'SQ'
    if (/^M800/i.test(file) || /320/.test(file)) return 'HQ'
    if (/^M500/i.test(file) || /128/.test(file)) return '标准'
    if (/^C400/i.test(file) || /\.m4a/i.test(file)) return '标准'
    if (/^RS02/i.test(file) || /preview/i.test(file)) return '试听'
    return '在线'
  }

  async function resolvePlayUrl(mid, requestedQuality = 'best') {
    if (!mid) throw new Error('缺少歌曲 MID')
    const quality = ['best', 'flac', '320', '128', 'm4a'].includes(requestedQuality)
      ? requestedQuality : 'best'
    const cacheKey = `${mid}:${quality}`
    const cached = playUrlCache.get(cacheKey)
    if (cached?.promise) return cached.promise
    if (cached?.url && cached.expires > Date.now()) return { url: cached.url, quality: cached.quality }
    const promise = (async () => {
      const { json: data } = await call(`/getMusicPlay/${encodeURIComponent(mid)}?quality=${encodeURIComponent(quality)}`)
      const payload = data?.data ?? {}
      const entry = payload?.playUrl?.[mid] ?? payload?.[mid] ?? (Array.isArray(payload) ? payload[0] : null)
      const playUrl = entry?.url ?? payload?.url ?? payload?.playUrl?.url
      if (!playUrl || typeof playUrl !== 'string') {
        if (quality !== '128') return resolvePlayUrl(mid, '128')
        throw new Error('当前账号拿不到这首歌的播放地址')
      }
      return { url: playUrl, quality: qualityOfPlayUrl(playUrl) }
    })()
    playUrlCache.set(cacheKey, { promise, expires: 0 })
    try {
      const result = await promise
      // A fallback must expire too. A retired account's in-flight request
      // must not repopulate a cleared cache.
      if (playUrlCache.get(cacheKey)?.promise === promise) {
        playUrlCache.set(cacheKey, { ...result, expires: Date.now() + 5 * 60_000 })
      }
      return result
    } catch (error) {
      if (playUrlCache.get(cacheKey)?.promise === promise) playUrlCache.delete(cacheKey)
      throw error
    }
  }

  return {
    async searchSongs(keyword, limit = 5) {
      const { json: data } = await call(`/search?keyword=${encodeURIComponent(keyword)}&limit=${limit}`)
      return data?.items ?? []
    },
    async lyricByMeta(title, artist) {
      if (!title) return null
      const items = await this.searchSongs(`${title} ${artist ?? ''}`.trim(), 5).catch(() => [])
      if (!items.length) return null
      const normalize = (value) => String(value ?? '').normalize('NFKC').toLowerCase()
        .replace(/[（(\[].*?[)）\]]/g, '').replace(/[\s\p{P}\p{S}]/gu, '')
      const wanted = normalize(title)
      const pool = items.filter((item) => normalize(item.name) === wanted)
      const candidates = pool.length ? pool : items
      for (const item of candidates.slice(0, 3)) {
        const mid = item.mid
        if (!mid) continue
        const lyric = await this.lyric(mid).catch(() => null)
        if (lyric) return lyric
      }
      return null
    },
    async lyric(mid) {
      const { json: data } = await call(`/getLyric?songmid=${encodeURIComponent(mid)}&trans=1`)
      const response = data?.response ?? data?.data ?? {}
      const text = response.lyric ?? response.lrc ?? ''
      if (!text) return null
      let translation = response.trans ?? response.tlyric ?? ''
      // QQ 的翻译是 base64 的 LRC，先解码再用。
      if (translation && !translation.includes('[00:')) {
        try {
          const decoded = Buffer.from(translation, 'base64').toString('utf8')
          if (decoded.includes('[00:')) translation = decoded
        } catch { /* 不是 base64 就原样用 */ }
      }
      return {
        text,
        translation,
        source: { name: 'QQ音乐', kind: 'online' },
      }
    },
    async handle(request, response, route) {
      const url = new URL(request.url, 'http://127.0.0.1')
      const send = (status, data) => {
        if (response.destroyed || response.writableEnded) return
        if (response.headersSent) { response.destroy(); return }
        json(response, status, data)
      }
      try {
        if (route === '/api/online/qq/session' && request.method === 'GET') {
          const { json: data } = await call('/login/status')
          const info = data?.data ?? {}
          const profile = info.profile ?? info
          const detail = profile?.info ?? {}
          const uin = String(profile?.musicid ?? profile?.uin ?? info.uin ?? "")
          const loggedIn = data?.code === 200 && !!uin
          if (loggedIn && !state.accounts.length) {
            // 兼容旧版单账号会话：读到账号后迁移到账号列表。
            try { await rememberAccount(state.token, response) } catch { /* 迁移失败不挡住当前登录 */ }
          }
          return send(200, {
            loggedIn,
            profile: loggedIn ? {
              uin,
              nickname: String(detail.nick ?? profile?.nick ?? ""),
              avatar: String(detail.logo ?? ""),
              vip: Number(profile?.identify ?? 0) > 0,
            } : null,
            accounts: publicAccounts(),
            activeId: state.activeId,
          })
        }
        if (route === '/api/online/qq/session/qr' && request.method === 'POST') {
          const { json: key } = await call('/login/qr/key', { anonymous: true })
          const unikey = key?.data?.unikey
          if (!unikey) return send(502, { error: '无法创建二维码会话' })
          const { json: created } = await call(`/login/qr/create?key=${encodeURIComponent(unikey)}`, { anonymous: true })
          if (!created?.data?.qrimg) return send(502, { error: '无法获取二维码，请重新扫码' })
          return send(200, { key: unikey, image: created.data.qrimg })
        }
        if (route === '/api/online/qq/session/qr' && request.method === 'GET') {
          const key = url.searchParams.get('key') ?? ''
          const { json: data } = await call(`/login/qr/check?key=${encodeURIComponent(key)}`, { anonymous: true })
          if (data?.code === 803) {
            // 803 是「授权登录成功」，返回的 cookie 里带着 qqmusic_session。
            const cookie = typeof data.cookie === 'string' ? data.cookie : ''
            if (!cookie) return send(200, { code: 500, message: '登录成功但没有拿到 QQ 音乐会话' })
            await rememberAccount(cookie, response)
            return send(200, { code: 200, accounts: publicAccounts(), activeId: state.activeId })
          }
          if (![800, 801, 802].includes(data?.code)) return send(502, { error: '扫码状态暂时不可用' })
          return send(200, { code: data.code })
        }
        if (route === '/api/online/qq/account/switch' && request.method === 'POST') {
          const body = await bodyJson(request)
          await loadToken()
          const account = state.accounts.find(item => item.id === String(body.id ?? ''))
          if (!account) throw new Error('找不到这个 QQ 音乐账号')
          const { json: data } = await call('/login/status', { token: account.cookie })
          const info = data?.data ?? {}
          const profile = info.profile ?? info
          const detail = profile?.info ?? {}
          const uin = String(profile?.musicid ?? profile?.uin ?? info.uin ?? '')
          if (uin !== account.id) {
            return send(200, {
              loggedIn: false,
              message: '这个 QQ 音乐账号的登录状态已失效，请重新扫码',
              accounts: publicAccounts(),
              activeId: state.activeId,
            })
          }
          await useAccount(account.id)
          return send(200, {
            loggedIn: true,
            profile: data?.code === 200 && uin ? {
              uin,
              nickname: String(detail.nick ?? profile?.nick ?? ''),
              avatar: String(detail.logo ?? ''),
              vip: Number(profile?.identify ?? 0) > 0,
            } : null,
            accounts: publicAccounts(),
            activeId: state.activeId,
          })
        }
        if (route === '/api/online/qq/logout' && request.method === 'POST') {
          await clearAccounts()
          return send(200, { loggedIn: false, accounts: [], activeId: '' })
        }
        if (route === '/api/online/qq/search' && request.method === 'GET') {
          const keyword = (url.searchParams.get('q') ?? '').trim()
          if (!keyword) return send(200, [])
          const limit = Math.min(20, Math.max(1, Number.parseInt(url.searchParams.get('limit'), 10) || 20))
          const { json: data } = await call(`/search?keyword=${encodeURIComponent(keyword)}&limit=${limit}`)
          if (data?.code !== 200 || !Array.isArray(data.items)) throw new Error('QQ 音乐搜索暂不可用')
          return send(200, data.items)
        }
        if (route === '/api/online/qq/playlist/add' && request.method === 'POST') {
          const { owner, playlistId, songId, mid } = await bodyJson(request)
          await loadToken()
          const token = state.token
          if (!token || !owner || owner !== state.activeId) return send(409, { error: '账号已变更，请重新加载音源' })
          const id = Number(songId)
          if (!Number.isSafeInteger(id) || id <= 0 || typeof mid !== 'string' || !/^[a-zA-Z0-9]{1,64}$/.test(mid) || !/^[1-9]\d*$/.test(playlistId))
            return send(400, { error: '歌曲或歌单编号无效' })
          const { json: lists } = await call('/user/playlist', { token })
          const list = (lists?.data?.playlist ?? lists?.playlist ?? []).find(item =>
            String(item.uin) === owner && String(item.tid) === playlistId)
          if (!list || state.token !== token) return send(409, { error: '当前账号无法修改此歌单' })
          const favorite = Number(list.dirId) === 201
          const body = favorite ? { liked: true, song: { id, mid, type: 0 } }
            : { tid: playlistId, op: 'add', songs: [{ id, type: 0 }] }
          const { json: result } = await call(favorite ? '/user/song/like' : '/user/playlist/tracks',
            { method: 'POST', body, token, retry: false })
          if (result?.code !== 200 || !(favorite ? result.liked === true : result.changed === true || result.verification?.status === 'present'))
            return send(502, { error: '暂未确认添加成功，请检查 QQ 音乐歌单' })
          return send(200, { saved: true })
        }
        if (route === '/api/online/qq/playlists' && request.method === 'GET') {
          const { json: data } = await call('/user/playlist')
          return send(200, data)
        }
        const playlistMatch = /^\/api\/online\/qq\/playlist\/([0-9]+)$/.exec(route)
        if (playlistMatch && request.method === 'GET') {
          const { json: data } = await call(`/getSongListDetail?disstid=${playlistMatch[1]}`)
          return send(200, data)
        }
        if (route === '/api/online/qq/url' && request.method === 'GET') {
          const mid = url.searchParams.get('mid') ?? ''
          const resolved = await resolvePlayUrl(mid, url.searchParams.get('quality') ?? 'best')
          if (!response.destroyed && url.searchParams.get('warm') === '1') warmStream(resolved.url, { 'User-Agent':'Mozilla/5.0', Referer:'https://y.qq.com/' })
          return send(200, { mid, playUrl: resolved.url, quality: resolved.quality })
        }
        if (route === '/api/online/qq/cover' && request.method === 'GET') {
        const url = new URL(request.url, 'http://127.0.0.1')
        const src = url.searchParams.get('src') ?? ''
        const albumMid = url.searchParams.get('albumMid') ?? ''
        let target = ''
        if (albumMid && /^[0-9A-Za-z]+$/.test(albumMid)) target = `https://y.gtimg.cn/music/photo_new/T002R500x500M000${albumMid}.jpg`
        else if (/^https?:\/\/[^/]*\.(qq\.com|gtimg\.cn)\//.test(src)) target = src.replace(/^http:/, 'https:')
        if (!target) return send(400, { error: '封面参数不合法' })
        const image = await fetchDirect(target, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://y.qq.com/' } })
        if (!image.ok) return send(404, { error: '没有封面' })
        response.writeHead(200, { 'Content-Type': image.headers.get('content-type') ?? 'image/jpeg', 'Cache-Control': 'public, max-age=86400' })
        return response.end(Buffer.from(await image.arrayBuffer()))
      }
      if (route === '/api/online/qq/stream' && request.method === 'GET') {
          const mid = url.searchParams.get('mid') ?? ''
          const quality = url.searchParams.get('quality') ?? 'best'
          const resolved = await resolvePlayUrl(mid, quality)
          const serve = source => streamAudio(request, response, source.url, {
            'User-Agent': 'Mozilla/5.0', Referer: 'https://y.qq.com/',
          })
          try { return await serve(resolved) }
          catch (error) {
            // Signed URLs can expire earlier than the cache. Refresh once at
            // the beginning only, never splice a different encode into a seek.
            if (![401, 403, 404, 410].includes(error.upstreamStatus) || response.headersSent ||
                response.destroyed || (request.headers.range && request.headers.range !== 'bytes=0-')) throw error
            for (const [key, entry] of playUrlCache) {
              if (key.startsWith(mid + ':') && entry.url === resolved.url) playUrlCache.delete(key)
            }
            return await serve(await resolvePlayUrl(mid, quality))
          }
        }
        return send(404, { error: '未知的在线接口' })
      } catch (error) {
        if (!response.headersSent) return send(502, { error: error.message })
        response.destroy()
      }
    },
  }
}

export async function createMusicServer({
  dataDir = process.env.MUSIC_DATA_DIR ?? path.join(PROJECT_DIR, '..', 'music-data-v3'),
  distDir = path.join(PROJECT_DIR, 'dist'),
  defaultRoots = process.env.MUSIC_ROOTS ? process.env.MUSIC_ROOTS.split(path.delimiter).filter(Boolean) : [],
  store: providedStore,
  autoScan = true,
} = {}) {
  const store = providedStore ?? await new MusicLibraryStore({ dataDir, defaultRoots, sqlite: true, fetcher: fetchMetadata }).init()
  const qq = createQQProxy({ dataDir })
  const netease = createNeteaseProxy({ dataDir })
  const playlists = await new PlaylistStore(store.dataDir).init()
  const decoder = new AudioDecoder({ dataDir: store.dataDir ?? dataDir })
  const windowsBinary = process.platform === 'win32' ? path.join(PROJECT_DIR, 'native/windows/bin/RhineWasapi.exe') : undefined
  // Accept indexed IDs only. Never forward a client-provided path or URL to Media Foundation.
  function onlineSource(id, quality) {
    const route = id.startsWith('qq-') ? 'qq/stream?mid=' : 'netease/stream?id='
    const level = typeof quality === 'string' && /^[a-zA-Z0-9_-]{1,32}$/.test(quality) ? quality : 'best'
    return 'http://127.0.0.1:' + server.address().port + '/api/online/' + route + id.slice(3) + '&quality=' + level
  }
  const replayGain = createReplayGain({
    store, dataDir: store.dataDir ?? dataDir, windowsBinary, onlineSource: (id, quality) => onlineSource(id, quality) + '&analysis=1', decoder,
    neteaseVolume: async (id, quality) => (await netease.resolvePlayUrl(id, quality)).volume,
  })
  const output = new NativeAudioOutput({ windowsBinary, onlineSource, dataDir: store.dataDir ?? dataDir, decoder, trackFile: (id) => store.trackFile(id) })
  // Tray / mini player bridge: the page is the only owner of playback, so it
  // publishes its state here and picks commands up from a Server-Sent Events
  // stream. Everything stays on loopback.
  const desktopBridge = {
    state: null,
    clients: new Set(),
    push(command) {
      const payload = `data: ${JSON.stringify({ command, at: Date.now() })}\n\n`
      for (const client of this.clients) {
        try { client.write(payload) } catch { this.clients.delete(client) }
      }
    },
    attach(response) {
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      })
      response.write(': connected\n\n')
      const client = { write: (chunk) => response.write(chunk) }
      this.clients.add(client)
      const timer = setInterval(() => {
        try { response.write(': ping\n\n') } catch { /* closed */ }
      }, 15000)
      response.on('close', () => {
        clearInterval(timer)
        this.clients.delete(client)
      })
    },
  }
  const lyrics = new MusicLyricsService({ fetcher: fetchMetadata })
  const server = http.createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'same-origin')
    try {
      const host = new URL(`http://${request.headers.host ?? ''}`)
      if (!LOOPBACK.has(host.hostname)) return json(response, 403, { error: '本服务仅接受 localhost 请求' })
      const url = new URL(request.url, host)
      if (request.headers.origin && request.headers.origin !== host.origin) return json(response, 403, { error: '不接受跨站点访问本地曲库' })
      const route = decodeURIComponent(url.pathname)
      if (route.includes('\0') || route.includes('\\')) return json(response, 400, { error: '无效路径' })
      const get = request.method === 'GET' || request.method === 'HEAD'
      if (route === '/api/health' && get) return json(response, 200, { service: 'rhine-local-music', projectDir: PROJECT_DIR, pid: process.pid })
      if (route === '/api/audio/replaygain' && request.method === 'POST') {
        const control = new AbortController()
        response.once('close', () => { if (!response.writableFinished) control.abort() })
        const { trackId, quality, mode, volume, preview } = await bodyJson(request)
        const result = typeof trackId === 'string' && (quality == null || typeof quality === 'string' && /^[a-z0-9_-]{1,32}$/i.test(quality))
          ? await replayGain(trackId, quality ?? 'best', mode, () => response.destroyed, volume, preview === true, control.signal).catch(() => null) : null
        return json(response, 200, result ?? {})
      }
      if (route === '/api/audio/capabilities' && get) {
        await decoder.init()
        let devices = [], nativeError = null
        const supported = !!windowsBinary || (!!decoder.ffmpeg && process.platform === 'darwin')
        if (supported) {
          try { devices = await output.devices(); if (windowsBinary && !devices.length) nativeError = "未找到可用的音频输出设备" } catch (error) { nativeError = error.message }
        }
        return json(response, 200, { decoderAvailable: !!decoder.ffmpeg, decoder: decoder.version ?? null, decoderError: decoder.error ?? null, nativeDriver: windowsBinary ? 'wasapi' : 'coreaudio', nativeAvailable: supported && !nativeError, nativeError, devices: [{ id: 'default', name: '系统默认输出' }, ...devices], mode: 'shared', formats: ['APE', 'WAV', 'FLAC', 'ALAC', 'AIFF', 'MP3', 'AAC', 'OGG', 'OPUS', 'WV', 'DSF', 'DFF'], dsdPlayback: 'pcm' })
      }
      const prepare = /^\/api\/audio\/prepare\/([a-zA-Z0-9-]+)$/.exec(route)
      const decodedAudio = /^\/api\/decoded-audio\/([a-zA-Z0-9-]+)$/.exec(route)
      if ((prepare && request.method === 'POST') || (decodedAudio && get)) {
        if (prepare) await bodyJson(request)
        const id = (prepare ?? decodedAudio)[1]
        const controller = new AbortController()
        const cancel = () => { if (!response.writableEnded) controller.abort() }
        response.once('close', cancel)
        try {
          const decoded = await decoder.prepare(store.trackFile(id), { signal: controller.signal })
          if (prepare) {
            const { path: _path, allowedRoot: _root, ...metadata } = decoded
            return json(response, 200, { ...metadata, audioUrl: `/api/decoded-audio/${id}` })
          }
          return await serveFile(request, response, decoded, { cache: 'private, no-cache' })
        } finally { response.removeListener('close', cancel) }
      }
      if (route === '/api/desktop/state' && request.method === 'POST') {
        desktopBridge.state = await bodyJson(request)
        return json(response, 200, { ok: true })
      }
      if (route === '/api/desktop/state' && get) return json(response, 200, desktopBridge.state ?? { playing: false })
      // 新的播放器实例启动时清掉上一次会话遗留的状态：
      // 否则托盘 / 迷你播放器会在页面加载完成前先显示"上次那首歌还在播"。
      if (route === '/api/desktop/reset' && request.method === 'POST') {
        desktopBridge.state = null
        return json(response, 200, { ok: true })
      }
      if (route === '/api/desktop/command' && request.method === 'POST') {
        desktopBridge.push(await bodyJson(request))
        return json(response, 200, { ok: true, listeners: desktopBridge.clients.size })
      }
      if (route === '/api/desktop/events' && get) return desktopBridge.attach(response)
      if (route === '/api/output/state' && get) return json(response, 200, await output.command({ action: 'state' }))
      if (route === '/api/output/command' && request.method === 'POST') return json(response, 200, await output.command(await bodyJson(request)))
      if (route === '/api/playlists' && get) return json(response, 200, { playlists: playlists.list() })
      if (route === '/api/playlists' && request.method === 'POST') {
        const value = await bodyJson(request)
        try { return json(response, 200, { playlist: await playlists.create(value.name) }) }
        catch (error) { return json(response, 400, { error: error.message }) }
      }
      const playlistRoute = /^\/api\/playlists\/(pl-[a-z0-9]{1,16})$/.exec(route)
      if (playlistRoute && request.method === 'PATCH') {
        const value = await bodyJson(request)
        try { return json(response, 200, { playlist: await playlists.rename(playlistRoute[1], value.name) }) }
        catch (error) { return json(response, 400, { error: error.message }) }
      }
      if (playlistRoute && request.method === 'DELETE') {
        try { return json(response, 200, await playlists.remove(playlistRoute[1])) }
        catch (error) { return json(response, 400, { error: error.message }) }
      }
      const playlistTracks = /^\/api\/playlists\/(pl-[a-z0-9]{1,16})\/tracks(?:\/([a-zA-Z0-9-]+))?$/.exec(route)
      if (playlistTracks && request.method === 'POST' && !playlistTracks[2]) {
        const value = await bodyJson(request)
        try {
          // 支持单曲 { trackId } 与批量 { trackIds: [] } 两种写法
          const ids = Array.isArray(value.trackIds) ? value.trackIds : [value.trackId]
          let playlist = null
          for (const id of ids.slice(0, 500)) playlist = await playlists.addTrack(playlistTracks[1], id)
          return json(response, 200, { playlist })
        } catch (error) { return json(response, 400, { error: error.message }) }
      }
      if (playlistTracks && request.method === 'DELETE' && playlistTracks[2]) {
        try { return json(response, 200, { playlist: await playlists.removeTrack(playlistTracks[1], playlistTracks[2]) }) }
        catch (error) { return json(response, 400, { error: error.message }) }
      }
      if (route === '/api/online/qq/stream' || route === '/api/online/netease/stream') {
        output.watchOpening(url, response)
        if (response.writableEnded) return
      }
      // —— 在线音源：QQ 音乐（转发给本地 sidecar） ——
      if (route.startsWith('/api/online/qq/')) {
        return await qq.handle(request, response, route)
      }
      if (route.startsWith('/api/online/netease/')) {
        try {
          return await netease.handle(request, response, route, (status, data) => json(response, status, data))
        } catch (error) {
          if (response.destroyed || response.writableEnded) return
          if (response.headersSent) return response.destroy()
          return json(response, 502, { error: error.message })
        }
      }
      if (route === '/api/library/scan/stop' && request.method === 'POST') {
        return json(response, 200, await store.stopScan())
      }
      if (route === '/api/library/state' && get) {
        // 轻量状态：扫描进度、任务状态、计数；不含任何专辑数据。
        return json(response, 200, store.state())
      }
      if (route === '/api/library' && get) {
        // A user or Codex can edit genre-rules.json while the player is running.
        await store.reloadRules()
        return json(response, 200, store.snapshot(false, url.searchParams.get('since')))
      }
      const lyricRoute = /^\/api\/lyrics\/([a-zA-Z0-9-]+)$/.exec(route)
      if (lyricRoute && (request.method === 'GET' || request.method === 'POST')) {
        const refresh = request.method === 'POST'
        if (refresh) {
          const value = await bodyJson(request)
          if (value.online !== true || Object.keys(value).some(key => key !== 'online')) return json(response, 400, { error: '重新查找仅接受 { online: true } 请求' })
        }
        const trackId = lyricRoute[1]
        const { album, track, descriptor } = store.lyricContext(trackId)
        const lyricMode = new URL(request.url, 'http://127.0.0.1').searchParams.get('mode')
        const preferQQ = lyricMode === 'qq'
        const preferNetease = lyricMode === 'netease'
        if (preferNetease && track && !/^ne-/.test(trackId)) {
          try {
            const online = await netease.lyricByMeta(track.title || '', track.artist || '')
            if (online) {
              const parsed = parseLyricText(online.text)
              const lines = parsed.lines
              if (online.translation) {
                try {
                  const translated = parseLyricText(online.translation).lines
                    .filter((line) => line.time !== null && line.text && line.text.trim() !== '//')
                  const isCredit = /^(作词|作曲|编曲|曲：|词：|演唱|制作|混音|录音|Lyricist|Composer|Arranger|Produced)/i
                  for (const line of lines) {
                    if (line.time === null || !translated.length) continue
                    if (isCredit.test(line.text.trim())) continue
                    let best = null
                    let bestGap = 0.45
                    for (const candidate of translated) {
                      const gap = Math.abs(candidate.time - line.time)
                      if (gap < bestGap) { bestGap = gap; best = candidate }
                    }
                    if (best) line.translation = best.text
                  }
                } catch { /* 翻译格式问题就跳过 */ }
              }
              return json(response, 200, {
                trackId,
                status: parsed.status === 'missing' ? 'not-found' : parsed.status,
                lines,
                source: online.source,
                message: parsed.message,
              })
            }
          } catch { /* 网易云找不到就用原链路 */ }
        }
        if (preferQQ && track && !/^qq-/.test(trackId)) {
          try {
            const online = await qq.lyricByMeta(track.title || '', track.artist || '')
            if (online) {
              const parsed = parseLyricText(online.text)
              const lines = parsed.lines
              if (online.translation) {
                try {
                  const translated = parseLyricText(online.translation).lines
                    .filter((line) => line.time !== null && line.text && line.text.trim() !== '//')
                  const isCredit = /^(作词|作曲|编曲|曲：|词：|演唱|制作|混音|录音|Lyricist|Composer|Arranger|Produced)/i
                  for (const line of lines) {
                    if (line.time === null || !translated.length) continue
                    if (isCredit.test(line.text.trim())) continue
                    let best = null
                    let bestGap = 0.45
                    for (const candidate of translated) {
                      const gap = Math.abs(candidate.time - line.time)
                      if (gap < bestGap) { bestGap = gap; best = candidate }
                    }
                    if (best) line.translation = best.text
                  }
                } catch { /* 翻译格式问题就跳过 */ }
              }
              return json(response, 200, {
                trackId,
                status: parsed.status === 'missing' ? 'not-found' : parsed.status,
                lines,
                source: online.source,
                message: parsed.message,
              })
            }
          } catch { /* QQ 找不到就用原链路 */ }
        }
        if (!track && !descriptor && /^qq-[0-9A-Za-z]+$/.test(trackId)) {
          try {
            const online = await qq.lyric(trackId.slice(3))
            if (online) {
              const parsed = parseLyricText(online.text)
              const lines = parsed.lines
              let translation = online.translation
              if (!translation) {
                const header = Object.fromEntries([...online.text.matchAll(/^\[(ti|ar):([^\]]*)\]/gim)].map((m) => [m[1].toLowerCase(), m[2]]))
                translation = await neteaseTranslation(header.ti, header.ar)
              }
              if (translation) {
                try {
                  const translated = parseLyricText(translation).lines.filter((line) => line.time !== null && line.text && line.text.trim() !== '//')
                  let matched = 0
                  // 两边时间戳通常差几十毫秒，用最近邻匹配而不是精确相等。
                  const isCredit = /^(作词|作曲|编曲|曲：|词：|演唱|制作|混音|录音|Lyricist|Composer|Arranger|Produced)/i
                  for (const line of lines) {
                    if (line.time === null || !translated.length) continue
                    if (isCredit.test(line.text.trim())) continue
                    let best = null
                    let bestGap = 0.45
                    for (const candidate of translated) {
                      const gap = Math.abs(candidate.time - line.time)
                      if (gap < bestGap) { bestGap = gap; best = candidate }
                    }
                    if (best) { line.translation = best.text; matched += 1 }
                  }
                  if (!matched && translated.length === lines.length) {
                    translated.forEach((line, index) => { if (lines[index]) lines[index].translation = line.text })
                  }
                } catch { /* 翻译格式有问题就不带翻译 */ }
              }
              return json(response, 200, {
                trackId,
                status: parsed.status === 'missing' ? 'not-found' : parsed.status,
                lines,
                source: online.source,
                message: parsed.message,
              })
            }
            return json(response, 200, { trackId, status: 'not-found', lines: [], message: 'QQ 音乐没有提供歌词' })
          } catch (error) {
            return json(response, 200, { trackId, status: 'error', lines: [], message: error.message })
          }
        }
        if (!track && !descriptor && /^ne-[0-9]+$/.test(trackId)) {
          try {
            const online = await netease.lyric(trackId.slice(3))
            if (!online) return json(response, 200, { trackId, status: 'not-found', lines: [], message: '网易云没有提供歌词' })
            const parsed = parseLyricText(online.text)
            const lines = parsed.lines
            if (online.translation) {
              try {
                const translated = parseLyricText(online.translation).lines.filter((line) => line.time !== null && line.text && line.text.trim() !== '//')
                let matched = 0
                const isCredit = /^(作词|作曲|编曲|曲：|词：|演唱|制作|混音|录音|Lyricist|Composer|Arranger|Produced)/i
                for (const line of lines) {
                  if (line.time === null || !translated.length) continue
                  if (isCredit.test(line.text.trim())) continue
                  let best = null
                  let bestGap = 0.45
                  for (const candidate of translated) {
                    const gap = Math.abs(candidate.time - line.time)
                    if (gap < bestGap) { bestGap = gap; best = candidate }
                  }
                  if (best) { line.translation = best.text; matched += 1 }
                }
                if (!matched && translated.length === lines.length) {
                  translated.forEach((line, index) => { if (lines[index]) lines[index].translation = line.text })
                }
              } catch { /* 翻译格式有问题就不带翻译 */ }
            }
            return json(response, 200, {
              trackId,
              status: parsed.status === 'missing' ? 'not-found' : parsed.status,
              lines,
              source: online.source,
              message: parsed.message,
            })
          } catch (error) {
            return json(response, 200, { trackId, status: 'error', lines: [], message: error.message })
          }
        }
        if (!track || !descriptor) return json(response, 404, { error: '曲目不在当前音乐库中' })
        const controller = new AbortController()
        const cancel = () => { if (!response.writableEnded) controller.abort() }
        response.once('close', cancel)
        try {
          // The current song falls back online automatically when local timed lyrics are absent.
          // POST is an explicit retry and bypasses an earlier missing/error result.
          const query = new URL(request.url, 'http://127.0.0.1').searchParams
          const sourceMode = ['local', 'online'].includes(query.get('source')) ? query.get('source') : 'auto'
          const providers = (query.get('providers') || '').split(',').map((name) => name.trim()).filter(Boolean)
          const result = await lyrics.lookup({ track, album, descriptor }, { online: true, refresh, signal: controller.signal, sourceMode, providers })
          if (!response.destroyed) return json(response, 200, result)
        } finally { response.removeListener('close', cancel) }
        return
      }
      if (route === '/api/library/polish/stop' && request.method === 'POST') {
        return json(response, 200, store.stopPolish())
      }
      if (route === '/api/library/polish' && request.method === 'POST') {
        const value = await bodyJson(request)
        if (value.recheckComplete !== undefined && typeof value.recheckComplete !== 'boolean') return json(response, 400, { error: 'recheckComplete 必须为布尔值' })
        if (value.includeIntroduction !== undefined && typeof value.includeIntroduction !== 'boolean') return json(response, 400, { error: 'includeIntroduction 必须为布尔值' })
        if (store.polishPromise) return json(response, 202, store.snapshot())
        void store.polish({ albumIds: value.albumIds, limit: value.limit, recheckComplete: value.recheckComplete === true, includeIntroduction: value.includeIntroduction === true }).catch(() => {})
        return json(response, 202, store.snapshot())
      }
      if (route === '/api/library/scan' && request.method === 'POST') {
        const value = await bodyJson(request)
        store.assertNoIntroductionImport()
        const roots = value.roots === undefined ? undefined : safeRootList(value.roots)
        const stateOnly = url.searchParams.get('view') === 'state'
        void store.scan({ roots, stateOnly: true, mode: ['rebuild','check'].includes(value.mode) ? value.mode : 'quick' }).catch(() => {})
        return json(response, 202, stateOnly ? store.state() : store.snapshot())
      }
      if (route === '/api/genre-rules' && get) {
        await store.reloadRules()
        return json(response, 200, store.rules)
      }
      if (route === '/api/genre-rules' && request.method === 'POST') return json(response, 200, await store.updateRules(await bodyJson(request)))
      if (route === '/api/folders' && get) {
        const query = new URL(request.url, 'http://127.0.0.1').searchParams
        const root = query.get('root') ?? ''
        const relative = query.get('path') ?? ''
        try {
          return json(response, 200, await store.folderListing(root, relative))
        } catch (error) {
          return json(response, error.status ?? 400, { error: error.message })
        }
      }
      if (['/api/config', '/api/library/config'].includes(route)) {
        if (get) return json(response, 200, { ...store.config, musicBrainzConfigured: !!store.musicBrainzContact })
        if (request.method === 'POST') {
          const value = await bodyJson(request)
          if (value.roots !== undefined && store.scanPromise) return json(response, 409, { error: '正在扫描，请完成后再更改根目录' })
          return json(response, 200, { ...await store.updateConfig(value), musicBrainzConfigured: !!store.musicBrainzContact })
        }
      }
      if (route === '/api/library/enrich' && request.method === 'POST') {
        const value = await bodyJson(request)
        store.assertNoIntroductionImport()
        if (!store.musicBrainzContact) return json(response, 400, { error: '在线资料库尚未配置：请在资料库设置填写自己的联系邮箱或项目网址。音乐仍可本地播放。' })
        if (value.albumIds !== undefined && (!Array.isArray(value.albumIds) || value.albumIds.some((id) => typeof id !== 'string'))) return json(response, 400, { error: 'albumIds 必须是专辑 ID 数组' })
        if (value.recheckComplete !== undefined && typeof value.recheckComplete !== 'boolean') return json(response, 400, { error: 'recheckComplete 必须为布尔值' })
        if (value.includeIntroduction !== undefined && typeof value.includeIntroduction !== 'boolean') return json(response, 400, { error: 'includeIntroduction 必须为布尔值' })
        void store.enrich({ albumIds: value.albumIds, recheckComplete: value.recheckComplete === true, includeIntroduction: value.includeIntroduction === true }).catch(() => {})
        return json(response, 202, store.snapshot())
      }
      if (route === '/api/library/introductions/task' && get) {
        return json(response, 200, store.introductionTask({ scope: url.searchParams.get('scope') ?? 'missing', albumId: url.searchParams.get('albumId') ?? undefined }))
      }
      if (route === '/api/library/introductions/reconcile' && request.method === 'POST') {
        const value = await bodyJson(request, INTRODUCTION_REQUEST_LIMIT)
        if (Object.keys(value).some((key) => key !== 'result')) return json(response, 400, { error: '重新核对请求仅接受 result' })
        return json(response, 200, await store.reconcileIntroductions(value.result))
      }
      if (['/api/library/introductions/import-preview', '/api/library/introductions/import'].includes(route) && request.method === 'POST') {
        const value = await bodyJson(request, INTRODUCTION_REQUEST_LIMIT)
        if (Object.keys(value).some((key) => !['result', 'allowReplace'].includes(key))) return json(response, 400, { error: '导入请求仅接受 result 和 allowReplace' })
        const options = { allowReplace: value.allowReplace ?? false }
        if (value.allowReplace !== undefined && typeof value.allowReplace !== 'boolean') return json(response, 400, { error: 'allowReplace 必须为布尔值' })
        const result = route.endsWith('/import-preview') ? store.previewIntroductions(value.result, options) : await store.importIntroductions(value.result, options)
        return json(response, 200, result)
      }
      if (route === '/api/library/introductions' && request.method === 'POST') {
        const value = await bodyJson(request)
        store.assertNoIntroductionImport()
        if (value.albumIds !== undefined && (!Array.isArray(value.albumIds) || value.albumIds.length > 10000 || value.albumIds.some((id) => typeof id !== 'string'))) return json(response, 400, { error: 'albumIds 必须是专辑 ID 数组' })
        if (value.force !== undefined && typeof value.force !== 'boolean') return json(response, 400, { error: 'force 必须为布尔值' })
        void store.updateIntroductions({ albumIds: value.albumIds, force: value.force ?? false }).catch(() => {})
        return json(response, 202, store.snapshot())
      }
      if (route === '/api/library/album-meta' && request.method === 'POST') {
        const value = await bodyJson(request)
        const albumId = typeof value.albumId === 'string' ? value.albumId : ''
        if (!/^album-[\w-]{1,64}$/.test(albumId)) return json(response, 400, { error: '专辑 ID 不合法' })
        const meta = { ...(store.albumMeta ?? {}) }
        const entry = { ...(meta[albumId] ?? {}) }
        if (value.title !== undefined) entry.title = typeof value.title === 'string' ? value.title.slice(0, 120) : ''
        if (value.artist !== undefined) entry.artist = typeof value.artist === 'string' ? value.artist.slice(0, 120) : ''
        if (value.year !== undefined) {
          const year = Number(value.year)
          if (Number.isFinite(year) && year >= 1900 && year <= 2100) entry.year = Math.round(year)
          else delete entry.year
        }
        if (Object.keys(entry).length) meta[albumId] = entry
        else delete meta[albumId]
        await writeJsonAtomic(path.join(store.dataDir, 'album-meta.json'), meta)
        store.albumMeta = meta
        store.onChange()
        return json(response, 200, { ok: true, album: store.albumDetail(albumId) })
      }
      if (route === '/api/library/credits' && request.method === 'POST') {
        const value = await bodyJson(request)
        store.assertNoIntroductionImport()
        if (value.albumIds !== undefined && (!Array.isArray(value.albumIds) || value.albumIds.length > 10000 || value.albumIds.some((id) => typeof id !== 'string'))) return json(response, 400, { error: 'albumIds 必须是专辑 ID 数组' })
        if (value.force !== undefined && typeof value.force !== 'boolean') return json(response, 400, { error: 'force 必须为布尔值' })
        void store.updateCredits({ albumIds: value.albumIds, force: value.force ?? false }).catch(() => {})
        return json(response, 202, store.snapshot())
      }
      // ---- 按列懒加载：摘要 / 单专辑 / 搜索 / 分列曲目 ----
      if (route === '/api/library/summary' && get) {
        await store.reloadRules()
        return json(response, 200, store.snapshot(true, url.searchParams.get('since')))
      }
      if (route === '/api/library/track-index' && get) {
        const offset = Number(url.searchParams.get('offset') ?? 0)
        const limit = Number(url.searchParams.get('limit') ?? 20000)
        return json(response, 200, { ...store.trackIndexPage(offset, limit), revision: store.revision, sessionId: store.sessionId })
      }
      if (route === '/api/library/search' && get) {
        const query = url.searchParams.get('q') ?? ''
        const limit = Number(url.searchParams.get('limit') ?? 300)
        return json(response, 200, { tracks: store.searchTracks(query, limit) })
      }
      if (route === '/api/library/column' && get) {
        const genre = url.searchParams.get('genre') ?? ''
        const offset = Number(url.searchParams.get('offset') ?? 0)
        const limit = Number(url.searchParams.get('limit') ?? 500)
        return json(response, 200, store.columnTracks(genre, offset, limit))
      }
      const albumRoute = /^\/api\/album\/([a-zA-Z0-9-]+)$/.exec(route)
      if (albumRoute && get) {
        const album = store.albumDetail(albumRoute[1])
        return album ? json(response, 200, album) : json(response, 404, { error: '专辑不存在' })
      }

      const audio = /^\/api\/audio\/([a-zA-Z0-9-]+)$/.exec(route)
      const artwork = /^\/api\/artwork\/([a-zA-Z0-9-]+)$/.exec(route)
      if ((audio || artwork) && get) {
        const file = audio ? store.trackFile(audio[1]) : store.artworkFile(artwork[1])
        if (!file) return json(response, 404, { error: '索引中没有此文件' })
        return await serveFile(request, response, file, { cache: artwork ? 'private, max-age=3600' : 'private, no-cache' })
      }
      if (route === '/api/foobar/status' && get) return json(response, 200, { configured: !!store.config.foobarBaseUrl, baseUrl: store.config.foobarBaseUrl, connected: false, note: 'configured 仅代表已保存地址；连接状态需读取 /api/foobar/player 实际响应。' })
      if (route.startsWith('/api/foobar/')) {
        if (!store.config.foobarBaseUrl) return json(response, 503, { error: 'foobar2000 / Beefweb 尚未配置连接' })
        const suffix = route.slice('/api/foobar/'.length)
        if (!/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(suffix) || !['GET', 'POST'].includes(request.method)) return json(response, 400, { error: '不支持的 Beefweb 请求' })
        const target = new URL(`/api/${suffix}`, store.config.foobarBaseUrl)
        target.search = url.search
        const payload = request.method === 'POST' ? JSON.stringify(await bodyJson(request)) : undefined
        const upstream = await fetch(target, { method: request.method, body: payload, headers: payload ? { 'Content-Type': 'application/json' } : {}, signal: AbortSignal.timeout(5000), redirect: 'error' })
        response.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') ?? 'application/json', 'Cache-Control': 'no-store' })
        response.end(Buffer.from(await upstream.arrayBuffer()))
        return
      }
      if (route.startsWith('/api/')) return json(response, 404, { error: 'API 不存在或请求方法不支持' })
      if (!get) return json(response, 405, { error: '只接受 GET/HEAD' })
      const asset = path.resolve(distDir, `.${route === '/' ? '/index.html' : route}`)
      return await serveFile(request, response, { path: asset, allowedRoot: distDir }, { cache: route.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' })
    } catch (error) {
      if (!response.headersSent) json(response, error.status ?? (['ENOENT', 'ENOTDIR'].includes(error.code) ? 404 : 400), { error: error.message, ...(error.preview ?? {}) })
      else response.destroy()
    }
  })
  if (!providedStore) store.startWatching()
  server.once('close', () => { store.watcher?.close(); if (!providedStore) void store.closeParsers(); replayGain.dispose(); decoder.dispose(); output.dispose() })
  server.requestTimeout = 30_000
  if (autoScan) server.once('listening', () => {
    if (!store.shouldAutoScan()) { console.log('曲库索引仍然新鲜，跳过启动扫描'); return }
    void store.scan({ stateOnly: true, mode: 'quick' }).catch(() => {})
  })
  return { server, store, decoder, output }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const portFlag = process.argv.indexOf('--port')
  const port = Number(portFlag >= 0 ? process.argv[portFlag + 1] : process.env.PORT ?? 5173)
  const { server, store } = await createMusicServer()
  server.on('error', (error) => { console.error(error.message); process.exitCode = 1 })
  server.listen(port, '127.0.0.1', () => {
    console.log(`Rhine Local Music  http://127.0.0.1:${port}/`)
    console.log(`音乐索引：${store.dataDir}`)
    console.log(`音乐目录：${store.config.roots.join('、') || '尚未配置，在界面添加目录'}`)
  })
  const close = () => { server.close(() => process.exit()); server.closeAllConnections() }
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
}
