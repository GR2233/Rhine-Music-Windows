import { fetchDirect } from './online-network.mjs'
import { streamAudio, warmStream } from './online-stream.mjs'
/**
 * 网易云音乐在线音源。
 *
 * 这里直接对接网易云网页端的公开接口：扫码登录只用来拿 MUSIC_U，
 * 歌单、歌曲地址、封面和歌词都在本机代理，浏览器不会直接访问网易云。
 * 没有登录时仍可读公开内容，登录后才能读「我的歌单」和高音质地址。
 */
import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import qrcode from './qrcode-generator.mjs'

const API = 'https://music.163.com'
const EAPI = 'https://interfacepc.music.163.com'
const EAPI_KEY = Buffer.from('e82ckenh8dichen8')
const PC_OSVER = 'Microsoft-Windows-10-Professional-build-19045-64bit'
const PC_APPVER = '3.1.17.204416'
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const LEVELS = ['lossless', 'exhigh', 'higher', 'standard']

/** 网易云 eapi 的 AES-128-ECB 参数加密；扫码登录必须走 PC 客户端协议。 */
function eapiEncrypt(url, object) {
  const text = JSON.stringify(object)
  const digest = crypto.createHash('md5').update(`nobody${url}use${text}md5forencrypt`).digest('hex')
  const data = `${url}-36cd479b6b5-${text}-36cd479b6b5-${digest}`
  const cipher = crypto.createCipheriv('aes-128-ecb', EAPI_KEY, null)
  return Buffer.concat([cipher.update(data, 'utf8'), cipher.final()]).toString('hex').toUpperCase()
}

function qrIdentity() {
  const deviceId = crypto.randomBytes(16).toString('hex').toUpperCase()
  const requestId = `${Date.now()}_${String(Math.floor(Math.random() * 1000)).padStart(4, '0')}`
  return {
    deviceId,
    requestId,
    header: {
      osver: PC_OSVER,
      deviceId,
      os: 'pc',
      appver: PC_APPVER,
      versioncode: '140',
      mobilename: '',
      buildver: String(Date.now()).slice(0, 10),
      resolution: '1920x1080',
      __csrf: '',
      channel: 'netease',
      requestId,
    },
    cookie: {
      os: 'pc',
      appver: PC_APPVER,
      osver: PC_OSVER,
      deviceId,
      channel: 'netease',
      requestId,
      __remember_me: 'true',
      ntes_kaola_ad: '1',
    },
  }
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function qualityOfPlayUrl(entry) {
  const url = String(entry?.url ?? '')
  const br = Number(entry?.br ?? 0)
  const file = url.split('?')[0].split('/').pop() ?? ''
  if (entry?.freeTrialInfo) return '试听'
  if (/\.flac$/i.test(file) || br >= 900000) return 'SQ'
  if (br >= 300000 || /320/.test(file)) return 'HQ'
  if (br >= 160000) return '较高'
  if (br > 0) return '标准'
  return '在线'
}

function parseCookieHeader(response) {
  const cookies = []
  if (typeof response?.headers?.getSetCookie === 'function') {
    for (const raw of response.headers.getSetCookie()) {
      const first = raw.split(';')[0]?.trim()
      if (first) cookies.push(first)
    }
  }
  return cookies.join('; ')
}

/** 只保留我们需要的 cookie，避免把网易云的统计 cookie 一起写盘。 */
function usefulCookies(cookie) {
  return String(cookie ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => /^(MUSIC_U|__csrf|MUSIC_A|NMTID)=/.test(part))
    .join('; ')
}

async function readJsonBody(request) {
  let raw = ''
  for await (const chunk of request) {
    raw += chunk
    if (raw.length > 64 * 1024) throw new Error('请求内容过大')
  }
  try { return JSON.parse(raw || '{}') } catch { return {} }
}

export function createNeteaseProxy({ dataDir }) {
  const state = {
    cookie: '',
    loading: null,
    accounts: [],
    activeId: '',
  }
  const accountsFile = path.join(dataDir, 'online-netease-accounts.json')
  const legacyFile = path.join(dataDir, 'online-netease-session.json')
  const urlCache = new Map()
  const qrTickets = new Map()

  function publicAccounts() {
    return state.accounts.map(({ id, nickname, avatar, vip }) => ({ id, nickname, avatar, vip }))
  }

  function activeAccount() {
    return state.accounts.find((account) => account.id === state.activeId) ?? null
  }

  async function persistAccounts() {
    try {
      await fs.mkdir(path.dirname(accountsFile), { recursive: true })
      if (!state.accounts.length) {
        await fs.rm(accountsFile, { force: true })
      } else {
        await fs.writeFile(accountsFile, JSON.stringify({
          active: state.activeId,
          accounts: state.accounts,
        }, null, 2), { mode: 0o600 })
      }
      // 旧的单账号文件包含同一份登录凭据，迁移后不再保留。
      await fs.rm(legacyFile, { force: true })
    } catch { /* 存不下来也不影响本次会话 */ }
  }

  function loadCookie() {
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
        state.cookie = typeof legacy.cookie === 'string' ? usefulCookies(legacy.cookie) : ''
      } catch { /* 还没登录过 */ }
    }
    const account = activeAccount()
    if (account) state.cookie = account.cookie
  }

  async function useAccount(id) {
    const account = state.accounts.find((item) => item.id === id)
    if (!account) throw new Error('找不到这个网易云账号')
    state.activeId = account.id
    state.cookie = account.cookie
    urlCache.clear()
    await persistAccounts()
  }

  async function rememberAccount(profile) {
    if (!profile?.uid) return
    const existing = state.accounts.find((account) => account.id === profile.uid)
    const next = {
      id: profile.uid,
      nickname: profile.nickname || existing?.nickname || '',
      avatar: profile.avatar || existing?.avatar || '',
      vip: Boolean(profile.vip ?? existing?.vip),
      cookie: state.cookie,
      savedAt: new Date().toISOString(),
    }
    state.accounts = [next, ...state.accounts.filter((account) => account.id !== profile.uid)]
    state.activeId = next.id
    await persistAccounts()
  }

  async function clearAccounts() {
    state.cookie = ''
    state.accounts = []
    state.activeId = ''
    urlCache.clear()
    qrTickets.clear()
    await fs.rm(accountsFile, { force: true })
    await fs.rm(legacyFile, { force: true })
  }

  async function api(pathname, { cookie, method = 'GET', body, anonymous = false } = {}) {
    await loadCookie()
    const headers = {
      'User-Agent': USER_AGENT,
      Referer: 'https://music.163.com/',
      Origin: 'https://music.163.com',
      Accept: 'application/json, text/plain, */*',
    }
    if (!anonymous && (cookie ?? state.cookie)) headers.Cookie = cookie ?? state.cookie
    if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded'
    const response = await fetchDirect(`${API}${pathname}`, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(15000),
      redirect: 'follow',
    })
    const text = await response.text()
    let json
    try { json = JSON.parse(text) } catch { json = { code: response.status, message: text.slice(0, 200) } }
    return { status: response.status, json, headers: response.headers }
  }

  async function eapi(pathname, data, identity) {
    const url = `/api/${pathname}`
    const payload = { ...data, header: identity.header, e_r: false }
    const body = new URLSearchParams({ params: eapiEncrypt(url, payload) })
    const cookie = Object.entries(identity.cookie)
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
      .join('; ')
    const response = await fetchDirect(`${EAPI}/eapi/${pathname}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'NeteaseMusicDesktop',
        Referer: 'https://music.163.com/',
        Origin: 'https://music.163.com',
        Accept: 'application/json, text/plain, */*',
        Cookie: cookie,
      },
      body,
      signal: AbortSignal.timeout(15000),
    })
    const json = await response.json().catch(() => { throw new Error('网易云音乐返回异常') })
    return { status: response.status, json, headers: response.headers }
  }

  async function account(cookie) {
    await loadCookie()
    const current = cookie ?? state.cookie
    if (!current) return null
    const { status, json } = await api('/api/nuser/account/get', { cookie: current })
    if (cookie === undefined && current !== state.cookie) throw new Error('已切换账号')
    if (json?.code === 301 || status === 401) return null
    if (status !== 200 || json?.code !== 200 || !('profile' in json || 'account' in json))
      throw new Error('网易云音乐暂时无法验证登录状态，请稍后重试')
    const profile = json.profile
    const uid = String(profile?.userId ?? json.account?.id ?? '')
    if (!uid) return null
    return {
      uid, nickname: String(profile?.nickname ?? ''),
      avatar: String(profile?.avatarUrl ?? ''),
      vip: Number(profile?.vipType ?? 0) > 0,
    }
  }

  async function session(profile = undefined) {
    profile ??= await account()
    if (profile?.uid) {
      // 兼容旧版单账号会话：读到账号信息后迁移到账号列表。
      if (!state.accounts.length) await rememberAccount(profile)
      else if (state.accounts.find((account) => account.id === profile.uid)?.cookie !== state.cookie) {
        await rememberAccount(profile)
      }
    }
    return {
      loggedIn: Boolean(profile?.uid),
      profile,
      accounts: publicAccounts(),
      activeId: state.activeId,
    }
  }

  async function createQr() {
    // 扫码登录必须使用 PC 客户端的 eapi 协议和带 chainId 的二维码。
    // 裸 weapi 虽然也能拿到 801，但手机确认后会被风控拒绝为 8821。
    const identity = qrIdentity()
    const { json } = await eapi('login/qrcode/unikey', { type: 3 }, identity)
    const key = String(json?.unikey ?? json?.data?.unikey ?? '')
    if (!key) throw new Error('无法创建网易云登录二维码')
    const chainId = `v1_${identity.deviceId}_pc_login_${Date.now()}`
    qrTickets.clear()
    qrTickets.set(key, { ...identity, chainId })
    const qr = qrcode(0, 'M')
    qr.addData(`https://music.163.com/login?codekey=${key}&chainId=${chainId}`)
    qr.make()
    return { key, image: qr.createDataURL(5, 2) }
  }

  async function checkQr(key, response) {
    if (!key) throw new Error('缺少二维码 key')
    const ticket = qrTickets.get(key)
    if (!ticket) throw new Error('登录二维码已失效，请重新生成')
    const { json, headers } = await eapi('login/qrcode/client/login', { key, type: 3 }, ticket)
    const code = Number(json?.code ?? 0)
    if (code === 803) {
      const bodyCookie = Array.isArray(json?.cookie)
        ? json.cookie.join('; ')
        : typeof json?.cookie === 'string'
        ? json.cookie
        : ''
      const cookie = usefulCookies(bodyCookie || parseCookieHeader({ headers }))
      if (!cookie) throw new Error('登录成功但没有拿到网易云会话，请重新生成二维码')
      const profile = await account(cookie)
      if (!profile?.uid) throw new Error('网易云登录成功，但账号状态校验失败，请重新扫码')
      if (response.destroyed || qrTickets.get(key) !== ticket) throw new Error('扫码已取消')
      qrTickets.delete(key)
      state.cookie = cookie
      urlCache.clear()
      await rememberAccount(profile)
      return { code: 200, profile, accounts: publicAccounts(), activeId: state.activeId }
    }
    if (code === 200) throw new Error('扫码状态暂时不可用')
    if (code === 800) qrTickets.delete(key)
    // 对齐 QQ 的返回：800 过期、801 等待扫码、802 已扫码待确认。
    return { code, message: String(json?.message ?? '') }
  }

  async function ownPlaylist() {
    const profile = await account()
    if (!profile?.uid) throw new Error('请先在设置 → 在线账号里登录网易云音乐')
    const uid = String(profile.uid)
    const { json } = await api(`/api/user/playlist?uid=${encodeURIComponent(uid)}&limit=1000&offset=0`)
    // user/playlist 同时返回「我创建的」和「我收藏的」；只保留创建者是自己且非收藏的歌单。
    if (!Array.isArray(json?.playlist)) throw new Error('网易云歌单读取失败，请稍后再试')
    const playlist = json.playlist.filter((item) => {
      if (item?.subscribed === true) return false
      return String(item?.creator?.userId ?? item?.userId ?? '') === uid
    })
    return { ...json, playlist }
  }

  async function playlistSongs(id) {
    const { json } = await api(`/api/v6/playlist/detail?id=${encodeURIComponent(id)}&n=1000`)
    const playlist = json?.playlist
    if (!playlist) throw new Error('歌单不存在或不可见')
    let tracks = Array.isArray(playlist.tracks) ? playlist.tracks : []
    const total = Number(playlist.trackCount ?? tracks.length)
    // v6 详情通常只给前 1000 首；更大的歌单再补前后分页。
    if (total > tracks.length) {
      const all = []
      for (let offset = 0; offset < total && offset < 5000; offset += 1000) {
        try {
          const page = await api(`/api/playlist/track/all?id=${encodeURIComponent(id)}&limit=1000&offset=${offset}`)
          const songs = Array.isArray(page.json?.songs) ? page.json.songs : []
          if (!songs.length) break
          all.push(...songs)
          if (songs.length < 1000) break
        } catch { break }
      }
      if (all.length > tracks.length) tracks = all
    }
    return {
      playlist: {
        id: String(playlist.id ?? id),
        name: String(playlist.name ?? '歌单'),
        coverImgUrl: String(playlist.coverImgUrl ?? ''),
        description: String(playlist.description ?? ''),
        trackCount: tracks.length,
        tracks,
      },
    }
  }

  async function resolvePlayUrl(id, requested = 'best') {
    if (!id) throw new Error('缺少歌曲 ID')
    const wanted = ['best', 'lossless', 'exhigh', 'higher', 'standard'].includes(requested) ? requested : 'best'
    const cacheKey = `${id}:${wanted}`
    const cached = urlCache.get(cacheKey)
    if (cached?.promise) return cached.promise
    if (cached?.url && cached.expires > Date.now()) return { url: cached.url, quality: cached.quality, volume: cached.volume }
    const promise = (async () => {
      const levels = wanted === 'best' ? LEVELS : LEVELS.slice(LEVELS.indexOf(wanted))
      let lastError = ''
      for (const level of levels) {
        try {
          const ids = encodeURIComponent(JSON.stringify([String(id)]))
          const { json } = await api(`/api/song/enhance/player/url/v1?ids=${ids}&level=${level}&encodeType=flac`)
          const entry = Array.isArray(json?.data) ? json.data[0] : null
          if (!entry?.url) { lastError = '当前账号拿不到这首歌的播放地址'; continue }
          const quality = qualityOfPlayUrl(entry)
          const volume = { gain: entry.gain, peak: entry.peak }
          urlCache.set(cacheKey, { url: entry.url, quality, volume, expires: Date.now() + 5 * 60_000 })
          return { url: entry.url, quality, volume }
        } catch (error) {
          lastError = error.message
        }
      }
      throw new Error(lastError || '当前账号拿不到这首歌的播放地址')
    })()
    urlCache.set(cacheKey, { promise, expires: 0 })
    try { return await promise } catch (error) { urlCache.delete(cacheKey); throw error }
  }

  async function searchSongs(keyword, limit = 5) {
    if (!keyword) return []
    const { json } = await api(`/api/cloudsearch/pc?s=${encodeURIComponent(keyword)}&type=1&limit=${clamp(Number(limit) || 5, 1, 30)}&offset=0`)
    if (json?.code !== 200 || !json.result) throw new Error('网易云音乐搜索暂不可用')
    return Array.isArray(json.result.songs) ? json.result.songs : []
  }

  async function lyric(id) {
    if (!id) return null
    const { json } = await api(`/api/song/lyric?id=${encodeURIComponent(id)}&lv=-1&tv=-1`)
    const text = json?.lrc?.lyric ?? ''
    if (!text) return null
    return {
      text,
      translation: json?.tlyric?.lyric ?? '',
      source: { name: '网易云音乐', kind: 'online' },
    }
  }

  async function lyricByMeta(title, artist) {
    if (!title) return null
    const items = await searchSongs(`${title} ${artist ?? ''}`.trim(), 5).catch(() => [])
    if (!items.length) return null
    const normalize = (value) => String(value ?? '').normalize('NFKC').toLowerCase()
      .replace(/[（(\[].*?[)）\]]/g, '').replace(/[\s\p{P}\p{S}]/gu, '')
    const wanted = normalize(title)
    const pool = items.filter((item) => normalize(item.name) === wanted)
    for (const item of (pool.length ? pool : items).slice(0, 3)) {
      const result = await lyric(item.id).catch(() => null)
      if (result) return result
    }
    return null
  }

  async function cover(src) {
    if (!/^https?:\/\/[^/]*\.(music\.126\.net|126\.net)\//i.test(src)) throw new Error('封面来源不合法')
    const response = await fetchDirect(src.replace(/^http:/, 'https:'), {
      headers: { 'User-Agent': USER_AGENT, Referer: 'https://music.163.com/' },
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) throw new Error(`封面返回 ${response.status}`)
    return { contentType: response.headers.get('content-type') ?? 'image/jpeg', body: Buffer.from(await response.arrayBuffer()) }
  }

  async function stream(request, response, id, quality) {
    const resolved = await resolvePlayUrl(id, quality)
    return streamAudio(request, response, resolved.url, {
      'User-Agent': USER_AGENT, Referer: 'https://music.163.com/',
    })
  }

  async function handle(request, response, route, send) {
    await loadCookie()
    const url = new URL(request.url, 'http://127.0.0.1')
    if (route === '/api/online/netease/session' && request.method === 'GET') {
      return send(200, await session())
    }
    if (route === '/api/online/netease/session/qr' && request.method === 'POST') {
      return send(200, await createQr())
    }
    if (route === '/api/online/netease/session/qr' && request.method === 'GET') {
      return send(200, await checkQr(url.searchParams.get('key') ?? '', response))
    }
    if (route === '/api/online/netease/account/switch' && request.method === 'POST') {
      const body = await readJsonBody(request)
      const candidate = state.accounts.find(item => item.id === String(body.id ?? ''))
      if (!candidate) throw new Error('找不到这个网易云账号')
      const profile = await account(candidate.cookie)
      if (profile?.uid !== candidate.id) throw new Error('这个网易云账号的登录状态已失效，请重新扫码')
      await useAccount(candidate.id)
      return send(200, await session(profile))
    }
    if (route === '/api/online/netease/logout' && request.method === 'POST') {
      await clearAccounts()
      return send(200, { loggedIn: false, accounts: [], activeId: '' })
    }
    if (route === '/api/online/netease/search' && request.method === 'GET') {
      const keyword = url.searchParams.get('q') ?? ''
      const limit = clamp(Number(url.searchParams.get('limit') ?? 30) || 30, 1, 100)
      return send(200, await searchSongs(keyword, limit))
    }
    if (route === '/api/online/netease/playlist/add' && request.method === 'POST') {
      if (!request.headers['content-type']?.startsWith('application/json')) return send(415, { error: '请使用 JSON' })
      const { owner, playlistId, songId } = await readJsonBody(request)
      const cookie = state.cookie
      if (!cookie || !owner || owner !== state.activeId) return send(409, { error: '账号已变更，请重新加载音源' })
      if (![playlistId, songId].every(id => typeof id === 'string' && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id))))
        return send(400, { error: '歌曲或歌单编号无效' })
      const { playlist } = await ownPlaylist()
      if (state.cookie !== cookie || !playlist.some(list => String(list.id) === playlistId))
        return send(409, { error: '当前账号无法修改此歌单' })
      const identity = qrIdentity()
      for (const pair of cookie.split(/;\s*/)) {
        const i = pair.indexOf('=')
        const key = pair.slice(0, i)
        if (['MUSIC_U', 'MUSIC_A', '__csrf'].includes(key)) {
          identity.cookie[key] = identity.header[key] = decodeURIComponent(pair.slice(i + 1))
        }
      }
      const { json, status } = await eapi('playlist/manipulate/tracks', {
        op: 'add', pid: playlistId, trackIds: JSON.stringify([Number(songId)]),
      }, identity)
      if (status !== 200 || json?.code !== 200 || (json.body && json.body.code !== 200))
        return send(502, { error: '暂未确认添加成功，请检查网易云歌单' })
      return send(200, { saved: true })
    }
    if (route === '/api/online/netease/playlists' && request.method === 'GET') {
      return send(200, await ownPlaylist())
    }
    const playlistMatch = /^\/api\/online\/netease\/playlist\/([0-9]+)$/.exec(route)
    if (playlistMatch && request.method === 'GET') {
      return send(200, await playlistSongs(playlistMatch[1]))
    }
    if (route === '/api/online/netease/url' && request.method === 'GET') {
      const id = url.searchParams.get('id') ?? ''
      const resolved = await resolvePlayUrl(id, url.searchParams.get('quality') ?? 'best')
      if (!response.destroyed && url.searchParams.get('warm') === '1') warmStream(resolved.url, { 'User-Agent':USER_AGENT, Referer:'https://music.163.com/' })
      return send(200, { id, playUrl: resolved.url, quality: resolved.quality })
    }
    if (route === '/api/online/netease/cover' && request.method === 'GET') {
      const image = await cover(url.searchParams.get('src') ?? '')
      response.writeHead(200, { 'Content-Type': image.contentType, 'Cache-Control': 'public, max-age=86400' })
      return response.end(image.body)
    }
    if (route === '/api/online/netease/stream' && request.method === 'GET') {
      return stream(request, response, url.searchParams.get('id') ?? '', url.searchParams.get('quality') ?? 'best')
    }
    return send(404, { error: '未知的网易云接口' })
  }

  return { handle, lyric, lyricByMeta, searchSongs, resolvePlayUrl }
}
