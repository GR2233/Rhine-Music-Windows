import path from 'node:path'
import { constants, promises as fs } from 'node:fs'
import { createRequire } from 'node:module'
import { parseStream } from 'music-metadata'
import { cleanLyricMetadata, rankLyricCandidates, queryLyricProvider, LYRIC_PROVIDERS } from './music-lyrics-providers.mjs'
import { parseTTML } from './music-lyrics-ttml.mjs'

// Provider attribution, protocol references and content rights: docs/LYRICS.md.
const { version } = createRequire(import.meta.url)('../package.json')
// QQ smartbox / 网易云搜索只对浏览器 UA 返回歌曲列表，自定义 UA 会得到空结果。
const CLIENT_ID = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
export const LYRIC_TEXT_LIMIT = 256 * 1024
const RESPONSE_LIMIT = 2 * 1024 * 1024
const TAG_READ_LIMIT = 4 * 1024 * 1024
const MAX_LINES = 2000
const cleanMetadata = cleanLyricMetadata
const missing = (message = '没有找到可用的本地歌词。') => ({ status: 'not-found', lines: [], message })
const unknownArtist = (value) => !value || /^(?:unknown(?: artist)?|未知艺术家|未知藝術家|various artists)$/i.test(value)

class LyricsError extends Error {}
const abort = (signal) => { if (signal?.aborted) throw new LyricsError('歌词请求已取消。') }

function textPayload(value) {
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > LYRIC_TEXT_LIMIT) throw new LyricsError('歌词文本过大或格式无效。')
  return value.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
}

// Karaoke sources append per-word timings as "(start,duration)" — sometimes at
// the end of a line, sometimes on their own line. Left in place they both show
// up as coordinates and defeat the duplicate merge below, because every copy of
// the same lyric then carries a different number pair.
const WORD_TIMING = /[（(]\s*\d{1,6}\s*[,，]\s*\d{1,6}\s*[）)]/g


/**
 * Karaoke files for Japanese songs often carry a second line with the lyrics
 * written in Latin letters, syllable by syllable ("sa re do   u tsu ku shi").
 * When the same lyrics also contain kana, those ASCII-only syllable lines are
 * transliterations and are dropped; genuine English lines keep their longer
 * words and single spaces and survive.
 */
function dropRomaji(lines) {
  if (!lines.some((line) => /[\u3040-\u30ff]/.test(line.text))) return lines
  return lines.filter((line) => {
    const value = line.text.trim()
    if (!value || !/^[A-Za-z'’".,!?()\-\s]+$/.test(value)) return true
    const tokens = value.split(/\s+/).filter(Boolean)
    if (!tokens.length) return true
    const short = tokens.filter((token) => token.length <= 3).length
    return !(value.includes("  ") || (tokens.length >= 4 && short / tokens.length >= 0.6))
  })
}

const LYRIC_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
function decodeLyricEntities(value) {
  if (typeof value !== 'string' || value.indexOf('&') < 0) return value
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, code) => {
    if (code[0] === '#') {
      const number = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return Number.isFinite(number) && number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : all
    }
    return LYRIC_ENTITIES[code.toLowerCase()] ?? all
  })
}

/** LRC multi-timestamps, millisecond offset, enhanced-LRC word tags, or plain text. */
export function parseLyricText(value) {
  const raw = textPayload(value)
  const offsetMatch = raw.match(/^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$/im)
  const offset = offsetMatch ? Math.max(-3600000, Math.min(3600000, Number(offsetMatch[1]))) / 1000 : 0
  const timed = []
  const plain = []
  let instrumental = false
  for (const row of raw.split('\n')) {
    if (/^\s*\[instrumental:\s*true\s*\]\s*$/i.test(row)) { instrumental = true; continue }
    if (/^\s*\[[a-z][a-z0-9_-]*:[^\]]*\]\s*$/i.test(row)) continue
    const stamps = [...row.matchAll(/\[(\d{1,4}):([0-5]\d)(?:[.:](\d{1,3}))?\]/g)]
    const text = decodeLyricEntities(row.replace(/\[\d{1,4}:[0-5]\d(?:[.:]\d{1,3})?\]/g, '').replace(/<\d{1,4}:[0-5]\d(?:[.:]\d{1,3})?>/g, '').replace(WORD_TIMING, '').trim())
    if (text.length > 2048) throw new LyricsError('歌词单行过长。')
    if (stamps.length) {
      for (const stamp of stamps) {
        const seconds = Number(stamp[1]) * 60 + Number(stamp[2]) + Number(`0.${stamp[3] || '0'}`)
        if (seconds > 86400) throw new LyricsError('歌词时间戳超出支持范围。')
        timed.push({ time: Math.max(0, Math.round((seconds - offset) * 1000) / 1000), text })
      }
    } else if (text) plain.push({ time: null, text })
    if (timed.length + plain.length > MAX_LINES) throw new LyricsError('歌词行数超出支持范围。')
  }
  if (timed.some((line) => line.text)) {
    const seen = new Set()
    const sorted = timed.sort((a, b) => a.time - b.time).filter((line) => {
      const key = JSON.stringify([line.time, line.text])
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    // Word-timed lyrics repeat the whole line once per syllable timestamp.
    // Neighbouring rows with the same text are one displayed line, so keep the
    // earliest time: the line then stays highlighted until the next verse.
    // Word-timed sources repeat one line at every syllable stamp, and often
    // interleave the original with a transliteration, so identical text is not
    // adjacent. Collapse any repeat that comes back within this window; a real
    // refrain returns seconds later and survives.
    const REPEAT_WINDOW = 12.0
    const lastKept = new Map()
    const lines = []
    for (const line of sorted) {
      if (!line.text) continue
      const previous = lastKept.get(line.text)
      if (previous !== undefined && line.time - previous <= REPEAT_WINDOW) continue
      lastKept.set(line.text, line.time)
      lines.push(line)
    }
    return { status: 'synced', lines: dropRomaji(lines) }
  }
  if (plain.length) return { status: 'plain', lines: dropRomaji(plain) }
  return instrumental ? { status: 'instrumental', lines: [] } : missing()
}

function decodeSidecar(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le', { fatal: true }).decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be', { fatal: true }).decode(bytes)
  if (bytes.includes(0)) throw new LyricsError('歌词文件不是可识别的文本。')
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { return new TextDecoder('gb18030', { fatal: true }).decode(bytes) }
}

function isInside(root, file) {
  const relative = path.relative(root, file)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

async function safeAudio(descriptor) {
  if (!descriptor?.path || !descriptor?.allowedRoot) throw new LyricsError('歌曲不在已配置的音乐目录中。')
  const [file, root] = await Promise.all([fs.realpath(descriptor.path), fs.realpath(descriptor.allowedRoot)])
  if (!isInside(root, file)) throw new LyricsError('歌曲已移出配置的音乐目录。')
  const stat = await fs.stat(file)
  if (!stat.isFile()) throw new LyricsError('歌曲文件当前不可用。')
  return { file, root, stat }
}

async function readSidecar(file, root) {
  let realFile
  try { realFile = await fs.realpath(file) }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
  if (!isInside(root, realFile)) throw new LyricsError('歌词文件已移出配置的音乐目录。')
  const handle = await fs.open(realFile, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > LYRIC_TEXT_LIMIT) throw new LyricsError('歌词文件过大或不是普通文本文件。')
    // One extra byte detects a file growing during the read without unbounded allocation.
    const buffer = Buffer.alloc(stat.size + 1)
    let size = 0
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null)
      if (!bytesRead) break
      size += bytesRead
    }
    if (size > stat.size) throw new LyricsError('歌词文件正在变化，请稍后重试。')
    return decodeSidecar(buffer.subarray(0, size))
  } finally { await handle.close() }
}

export function readEmbeddedLyrics(metadata) {
  const tags = metadata?.common?.lyrics
  if (!Array.isArray(tags)) return missing()
  let fallback
  for (const tag of tags.slice(0, 16)) {
    if (typeof tag === 'string' || typeof tag?.text === 'string') {
      const result = parseLyricText(typeof tag === 'string' ? tag : tag.text)
      if (result.status === 'synced') return result
      if (result.status !== 'not-found') fallback ??= result
    }
    // ID3 TimestampFormat 2 is milliseconds; MPEG-frame timestamps (1) are not seconds.
    if (tag?.timeStampFormat === 2 && Array.isArray(tag.syncText) && tag.syncText.length <= MAX_LINES) {
      const lines = tag.syncText.filter((line) => Number.isFinite(line.timestamp) && line.timestamp >= 0 && line.timestamp <= 86_400_000 && typeof line.text === 'string')
        .map((line) => ({ time: line.timestamp / 1000, text: textPayload(line.text).trim() })).sort((a, b) => a.time - b.time)
      if (lines.some((line) => line.text)) {
        if (Buffer.byteLength(JSON.stringify(lines)) > LYRIC_TEXT_LIMIT) throw new LyricsError('内嵌歌词过大。')
        return { status: 'synced', lines }
      }
    }
  }
  return fallback ?? missing()
}

/** Compatibility helper; AMLL's duration is the last timestamp, not recording length. */
export function chooseLyricCandidate(metadata, candidates, options) {
  const best = rankLyricCandidates(metadata, candidates, options)[0]
  return best ? { song: best.song } : { message: '在线词库没有找到与歌曲及歌手匹配的歌词。' }
}

async function boundedJson(response, signal) {
  if (Number(response.headers.get('content-length')) > RESPONSE_LIMIT) { await response.body?.cancel(); throw new LyricsError('在线歌词响应过大。') }
  if (!response.body) throw new LyricsError('在线歌词响应为空。')
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  const stop = () => { void reader.cancel().catch(() => {}) }
  signal?.addEventListener('abort', stop, { once: true })
  try {
    while (true) {
      abort(signal)
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > RESPONSE_LIMIT) throw new LyricsError('在线歌词响应过大。')
      chunks.push(value)
    }
    abort(signal)
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } finally { signal?.removeEventListener('abort', stop); await reader.cancel().catch(() => {}); reader.releaseLock() }
}

/** Read-only local lyrics, then on-demand online lookup; never scans or uploads a library. */
function lyricCoverage(result, metadata) {
  const timed = (result?.lines ?? []).filter((line) => line.text && line.time !== null)
  if (!timed.length) return { start: Infinity, end: -Infinity, count: 0 }
  let start = Infinity
  let end = -Infinity
  for (const line of timed) {
    if (line.time < start) start = line.time
    if (line.time > end) end = line.time
  }
  return { start, end, count: timed.length }
}

function coverageComplete(result, metadata) {
  const duration = Number(metadata?.duration)
  if (!(duration > 0)) return true
  const cover = lyricCoverage(result, metadata)
  if (!Number.isFinite(cover.start)) return false
  return cover.start <= 20 && cover.end >= duration - 25
}

function mergeExtraTranslations(best, candidates) {
  for (const line of best.lines ?? []) {
    if (line.translation || line.time === null) continue
    for (const other of candidates) {
      if (other === best) continue
      let nearest = null
      let nearestGap = 0.5
      for (const alt of other.lines ?? []) {
        if (!alt.translation || alt.time === null) continue
        const gap = Math.abs(alt.time - line.time)
        if (gap < nearestGap) { nearestGap = gap; nearest = alt }
      }
      if (nearest) { line.translation = nearest.translation; break }
    }
  }
}

export class MusicLyricsService {
  constructor({ fetcher = globalThis.fetch, metadataParser = parseStream, timeoutMs = 24000, requestTimeoutMs = 9000, providerTimeoutMs = 14000, now = Date.now, cacheEntries = 64, providers = LYRIC_PROVIDERS } = {}) {
    this.fetcher = fetcher
    this.metadataParser = metadataParser
    this.timeoutMs = timeoutMs
    this.requestTimeoutMs = requestTimeoutMs
    this.providerTimeoutMs = providerTimeoutMs
    this.now = now
    this.cacheEntries = Math.max(1, Math.min(128, cacheEntries))
    this.providers = providers.filter((provider) => LYRIC_PROVIDERS.includes(provider))
    this.localCache = new Map()
    this.onlineCache = new Map()
    this.inflight = new Map()
    this.providerCooldown = new Map()
    this.activeRequests = 0
    this.requestQueue = []
  }

  async acquire(signal) {
    abort(signal)
    if (this.activeRequests < 4) { this.activeRequests++; return }
    await new Promise((resolve, reject) => {
      const pending = { resolve: () => { signal?.removeEventListener('abort', cancel); resolve() } }
      const cancel = () => {
        this.requestQueue = this.requestQueue.filter((entry) => entry !== pending)
        reject(new LyricsError('歌词请求已取消。'))
      }
      signal?.addEventListener('abort', cancel, { once: true })
      this.requestQueue.push(pending)
    })
  }

  release() {
    const next = this.requestQueue.shift()
    if (next) next.resolve()
    else this.activeRequests--
  }

  remember(cache, key, result, ttl) {
    cache.delete(key)
    cache.set(key, { result, expires: this.now() + ttl })
    while (cache.size > this.cacheEntries) cache.delete(cache.keys().next().value)
  }

  cached(cache, key) {
    const entry = cache.get(key)
    if (!entry || entry.expires <= this.now()) { cache.delete(key); return null }
    return entry.result
  }

  async local(descriptor, signal) {
    const { file, root, stat } = await safeAudio(descriptor)
    abort(signal)
    const stem = path.join(path.dirname(file), path.parse(file).name)
    let fallback
    for (const extension of ['.lrc', '.LRC', '.txt', '.TXT']) {
      const text = await readSidecar(`${stem}${extension}`, root)
      if (text === null) continue
      const result = parseLyricText(text)
      if (result.status !== 'not-found') {
        const sourced = { ...result, source: { kind: 'sidecar', name: `本地 ${extension.toUpperCase().slice(1)}` } }
        if (result.status !== 'plain') return sourced
        fallback ??= sourced
      }
    }
    const key = JSON.stringify([file, stat.size, stat.mtimeMs, stat.ctimeMs])
    const cached = this.cached(this.localCache, key)
    if (cached) return cached.status === 'synced' || cached.status === 'instrumental' ? cached : fallback ?? cached
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
    let stream
    let result
    try {
      stream = handle.createReadStream({ autoClose: false, start: 0, end: Math.max(0, Math.min(stat.size, TAG_READ_LIMIT) - 1) })
      const metadata = await this.metadataParser(stream, { mimeType: descriptor.mime, size: stat.size }, { duration: false, skipCovers: true, skipPostHeaders: true })
      result = readEmbeddedLyrics(metadata)
    } catch (error) {
      if (error instanceof LyricsError) throw error
      result = missing('没有找到可读取的本地歌词。')
    } finally { stream?.destroy(); await handle.close() }
    abort(signal)
    if (result.status !== 'not-found') result.source = { kind: 'embedded', name: '音频内嵌歌词' }
    this.remember(this.localCache, key, result, 60 * 60_000)
    return result.status === 'synced' || result.status === 'instrumental' ? result : fallback ?? result
  }

  async request(provider, url, signal) {
    // 上游偶发 5xx / 慢响应：同一来源再试一次再判定失败，避免直接落到备选源。
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.requestOnce(provider, url, signal)
      } catch (error) {
        const retryable = error?.retryable === true
        if (!retryable || attempt >= 1 || signal?.aborted) throw error
        await new Promise((resolve) => setTimeout(resolve, 260))
      }
    }
  }

  async requestOnce(provider, url, signal) {
    abort(signal)
    if ((this.providerCooldown.get(provider) || 0) > this.now()) throw new LyricsError('在线歌词服务暂时限流，请稍后重试。')
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.requestTimeoutMs)
    const combined = AbortSignal.any([signal, controller.signal])
    let acquired = false
    try {
      await this.acquire(combined)
      acquired = true
      abort(combined)
      const response = await this.fetcher(url, { signal: combined, redirect: 'follow', credentials: 'omit', headers: {
        Accept: 'application/json', 'User-Agent': CLIENT_ID,
        ...(provider === 'netease' ? { Referer: 'https://music.163.com/' } : {}),
        ...(provider === 'qqmusic' ? { Referer: 'https://y.qq.com/' } : {}),
      } })
      if (response.status === 404) { await response.body?.cancel(); return null }
      if (response.status === 429) {
        await response.body?.cancel()
        this.providerCooldown.set(provider, this.now() + 60_000)
        throw new LyricsError('在线歌词服务暂时限流，请一分钟后重试。')
      }
      if (!response.ok) {
        await response.body?.cancel()
        const error = new LyricsError('在线歌词服务暂时不可用，请稍后重试。')
        error.retryable = response.status >= 500
        throw error
      }
      return await boundedJson(response, combined)
    } catch (error) {
      if (controller.signal.aborted && !signal.aborted) {
        const timeoutError = new LyricsError('在线歌词请求超时，请稍后重试。')
        timeoutError.retryable = true
        throw timeoutError
      }
      if (error instanceof TypeError || error?.name === 'TypeError') error.retryable = true
      throw error
    } finally { clearTimeout(timeout); if (acquired) this.release() }
  }

  async online(metadata, signal, providers) {
    const requested = Array.isArray(providers) && providers.length ? providers.filter((name) => LYRIC_PROVIDERS.includes(name)) : this.providers
    // 先按用户选的来源查；如果拿到的版本缺开头/结尾，再补查其余来源。
    const useProviders = [...requested, ...LYRIC_PROVIDERS.filter((name) => !requested.includes(name))]
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs)
    const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    let fallback
    let failure
    try {
      const candidates = []
      for (const provider of useProviders) {
        abort(requestSignal)
        const providerController = new AbortController()
        const providerTimeout = setTimeout(() => providerController.abort(), this.providerTimeoutMs)
        const providerSignal = AbortSignal.any([requestSignal, providerController.signal])
        try {
          const result = await queryLyricProvider(provider, metadata, (_provider, url) => this.request(provider, url, providerSignal), parseLyricText, parseTTML)
          if (result?.status === 'synced') {
            candidates.push(result)
            // 起始太晚或结束太早的版本先留着，继续找覆盖整首的来源。
            if (coverageComplete(result, metadata)) break
            continue
          }
          fallback ??= result
        } catch (error) {
          if (requestSignal.aborted) throw error
          failure = providerController.signal.aborted ? '在线歌词请求超时，请稍后重试。' : error instanceof LyricsError ? error.message : '部分在线歌词来源暂时不可用，请稍后重试。'
        } finally { clearTimeout(providerTimeout) }
      }
      if (candidates.length) {
        let best = candidates[0]
        let bestCover = lyricCoverage(best, metadata)
        for (const candidate of candidates.slice(1)) {
          const cover = lyricCoverage(candidate, metadata)
          if (cover.count > bestCover.count || (cover.count === bestCover.count && cover.start < bestCover.start)) {
            best = candidate
            bestCover = cover
          }
        }
        mergeExtraTranslations(best, candidates)
        return best
      }
      return fallback ?? (failure ? { status: 'error', lines: [], message: failure } : missing('已自动查询在线词库，暂未找到匹配的歌词。'))
    } catch {
      return { status: 'error', lines: [], message: signal?.aborted ? '歌词请求已取消。' : controller.signal.aborted ? '在线歌词请求超时，请稍后重试。' : '在线歌词请求失败，请检查网络后重试。' }
    } finally { clearTimeout(timeout) }
  }

  async sharedOnline(key, metadata, signal, providers) {
    abort(signal)
    let task = this.inflight.get(key)
    if (!task) {
      const controller = new AbortController()
      task = { controller, consumers: 0, promise: null }
      const current = task
      task.promise = this.online(metadata, controller.signal, providers).then((result) => {
        if (!controller.signal.aborted) this.remember(this.onlineCache, key, result, result.status === 'error' ? 10_000 : result.status === 'not-found' ? 60_000 : 12 * 60 * 60_000)
        return result
      }).finally(() => { if (this.inflight.get(key) === current) this.inflight.delete(key) })
      this.inflight.set(key, task)
    }
    task.consumers++
    return new Promise((resolve, reject) => {
      let finished = false
      const finish = (callback, value) => {
        if (finished) return
        finished = true
        signal?.removeEventListener('abort', cancel)
        task.consumers--
        callback(value)
      }
      const cancel = () => {
        finish(reject, new LyricsError('歌词请求已取消。'))
        if (!task.consumers) {
          task.controller.abort()
          if (this.inflight.get(key) === task) this.inflight.delete(key)
        }
      }
      signal?.addEventListener('abort', cancel, { once: true })
      task.promise.then((result) => finish(resolve, result), (error) => finish(reject, error))
      if (signal?.aborted) cancel()
    })
  }

  async lookup({ track, album, descriptor }, { online = true, refresh = false, signal, sourceMode = 'auto', providers = null } = {}) {
    const trackId = String(track?.id ?? '')
    try {
      abort(signal)
      const artist = cleanMetadata(track?.artist)
      const metadata = { title: cleanMetadata(track?.title), artist: unknownArtist(artist) ? cleanMetadata(album?.artist) : artist, album: cleanMetadata(album?.title), duration: Number.isFinite(track?.duration) && track.duration > 0 ? track.duration : 0 }
      // 缓存必须区分来源：否则选了网易云也会命中之前 QQ 缓存的结果
      const providerKey = Array.isArray(providers) && providers.length ? providers.join(',') : 'default'
      const key = JSON.stringify([metadata, sourceMode === 'online' ? 'online' : 'auto', providerKey])
      const local = await this.local(descriptor, signal)
      const preferOnline = sourceMode === 'online'
      const cachedOnline = refresh ? null : this.cached(this.onlineCache, key)
      // 只有「在线优先」才用缓存的在线结果；本地优先进这里不算数，
      // 否则明明设了本地优先，却被之前缓存下来的在线版本顶掉。
      const localUsable = local.status === 'synced' || local.status === 'instrumental'
      if (cachedOnline && cachedOnline.status === 'synced' && (preferOnline || !localUsable)) return { ...cachedOnline, trackId }
      // 手动「重新查找」= 明确要在线版本，跳过本地
      if (!refresh && !preferOnline && (local.status === 'synced' || local.status === 'instrumental')) {
        // 后台顺手升级一次在线歌词（可能带逐字时间轴），下次请求就能用上；
        // 先返回本地，界面不为此等待。
        if (online && !cachedOnline && metadata.title && !unknownArtist(metadata.artist)) {
          const loose = new AbortController()
          void this.sharedOnline(key, metadata, loose.signal, providers).catch(() => {})
        }
        return { ...local, trackId }
      }
      const cached = cachedOnline
      // 在线没找到（或出错）时回到本地：本地有可用歌词就用本地，而不是给一个空结果
      const select = (result) => {
        if (result && result.status === 'synced') return { ...result, trackId }
        if (local.status === 'synced' || local.status === 'instrumental' || local.status === 'plain') return { ...local, trackId }
        return { ...result, trackId }
      }
      if (cached) return select(cached)
      if (!online) return { ...local, trackId }
      if (!metadata.title || unknownArtist(metadata.artist)) return select(missing('歌曲名称或歌手标签不完整，未发起在线查询。'))
      return select(await this.sharedOnline(key, metadata, signal, providers))
    } catch (error) {
      return { status: 'error', lines: [], trackId, message: error instanceof LyricsError ? error.message : '本地歌词暂时无法读取，请确认音乐目录可用。' }
    }
  }
}
