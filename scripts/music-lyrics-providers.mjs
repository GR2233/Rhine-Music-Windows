import { fetchDirect } from './online-network.mjs'
import OpenCC from 'opencc-js'

// Independent HTTP adapters; remote service licenses do not relicense lyric text.
// Protocols and credits: docs/LYRICS.md and NOTICE.md. No Folia/AMLL player code is bundled.
const simplify = OpenCC.Converter({ from: 'hk', to: 'cn' })
export const cleanLyricMetadata = (value) => typeof value === 'string' ? value.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 240) : ''
const identity = (value) => simplify(cleanLyricMetadata(value)).toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '')
const edition = /\b(?:explicit|clean|deluxe|bonus|expanded|anniversary|special|edition|mono|stereo|digital|remaster|remastered|hi-res|hires|24bit|16bit|live|remix|acoustic|instrumental|karaoke|cover|sped|slowed|unplugged|mix|edit|demo|version|ver|arrange|piano|radio|tv|rerecorded|re-recorded)\b|现场|現場|伴奏|翻唱|混音|不插电|不插電|加速|减速|減速|粤语|粵語|国语|國語|英文版|日文版|钢琴|鋼琴|试听|試聽|重录|重錄/iu

function repeated(value) {
  const parts = cleanLyricMetadata(value).split(/\s+\/\s+/).filter(Boolean)
  return parts.length > 1 && parts.every((part) => identity(part) === identity(parts[0])) ? parts[0] : cleanLyricMetadata(value)
}

export function lyricSearchTitle(value) {
  return repeated(value)
    .replace(/^\s*(?:\d{1,2}[-.]\s+|\d{1,2}\s+[-–—]\s+)/u, '')
    .replace(/\s*[([{（【](?:feat\.?|ft\.?|featuring)\s+[^)\]}）】]+[)\]}）】]/giu, '')
    .replace(/\s+\b(?:feat\.?|ft\.?|featuring)\s+.+$/iu, '')
    .replace(/[([{（【]([^\])}）】]*)[\])}）】]/gu, (all, content) => edition.test(content) ? all : '')
    .replace(/\s*[-–—]\s*(?:\d{4}\s*)?remaster(?:ed)?(?:\s+\d{4})?\s*$/iu, '').trim()
}

function artists(value) {
  return [...new Set(cleanLyricMetadata(value).split(/\s*(?:[,，;；/&、]|\bfeat\.?\s|\bft\.?\s|\bfeaturing\s)\s*/iu).map(identity).filter(Boolean))]
}

/** Title and artist establish identity; album is a ranking hint, not a mandatory release match. */
export function rankLyricCandidates(metadata, candidates, { durationKind = 'last-line' } = {}) {
  if (!Array.isArray(candidates)) throw new Error('在线歌词响应格式已变化。')
  const targetTitle = identity(lyricSearchTitle(metadata.title))
  const targetArtists = artists(metadata.artist)
  const unique = new Set()
  return candidates.slice(0, 100).flatMap((song) => {
    if (!Number.isSafeInteger(song?.id) || song.id < 0 || unique.has(song.id)) return []
    unique.add(song.id)
    if (!targetTitle || identity(lyricSearchTitle(song.trackName ?? song.name)) !== targetTitle) return []
    const sourceArtists = artists(song.artistName)
    const wholeArtistMatches = identity(metadata.artist) === identity(song.artistName)
    if (!wholeArtistMatches && (!targetArtists.length || !sourceArtists.length || !sourceArtists.includes(targetArtists[0]) || !targetArtists.includes(sourceArtists[0]) || !targetArtists.every((artist) => sourceArtists.includes(artist)))) return []
    let score = 85
    if (metadata.album && identity(song.albumName) === identity(metadata.album)) score += 5
    if (metadata.duration > 0 && Number.isFinite(song.duration) && song.duration > 0) {
      if (durationKind === 'last-line') {
        if (song.duration > metadata.duration + 3) return []
      } else {
        const difference = Math.abs(song.duration - metadata.duration)
        if (difference > Math.max(8, Math.min(12, metadata.duration * 0.03))) return []
        score += Math.max(0, 15 - difference * 2)
      }
    }
    return [{ song, score }]
  }).sort((a, b) => b.score - a.score || Number(Boolean(b.song.syncedLyrics)) - Number(Boolean(a.song.syncedLyrics)) || a.song.id - b.song.id)
}

export const LYRIC_PROVIDERS = Object.freeze(['amll-ttml', 'netease', 'qqmusic', 'lrclib', 'amll'])

const AMLL_TTML_BASE = 'https://api.amll.dev/v1/lyrics/'

function validResult(song, metadata, parse) {
  let result
  try {
    result = parse(song.syncedLyrics || '')
    if (result.status === 'not-found' && song.plainLyrics) result = parse(song.plainLyrics)
  } catch { return null }
  if (result.status === 'not-found' && song.instrumental === true) return { status: 'instrumental', lines: [] }
  if (metadata.duration > 0 && result.lines.some((line) => line.text && line.time !== null && line.time > metadata.duration + 3)) return null
  // Some providers append an empty closing cue beyond the actual audio duration.
  if (metadata.duration > 0) result.lines = result.lines.filter((line) => line.text || line.time === null || line.time <= metadata.duration + 3)
  return result.status === 'not-found' ? null : result
}

async function searchLibrary(provider, metadata, request, parse) {
  const amll = provider === 'amll'
  const base = amll ? 'https://api.amll.dev/v1/lrclib/' : 'https://lrclib.net/api/'
  const title = lyricSearchTitle(metadata.title)
  const primaryArtist = metadata.artist.split(/\s*(?:[,，;；/&、]|\bfeat\.?\s|\bft\.?\s|\bfeaturing\s)\s*/iu)[0]
  const searches = [{ track_name: metadata.title, artist_name: metadata.artist }]
  if (title !== metadata.title) searches.push({ track_name: title, artist_name: metadata.artist })
  if (primaryArtist !== metadata.artist) searches.push({ track_name: title, artist_name: primaryArtist })
  searches.push({ q: `${title} ${primaryArtist}` })
  let fallback
  const seen = new Set()
  for (const query of searches) {
    const url = new URL('search', base)
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
    if (amll) url.searchParams.set('pageSize', '20')
    const data = await request(provider, url)
    if (data === null) continue
    for (const { song } of rankLyricCandidates(metadata, data, { durationKind: amll ? 'last-line' : 'recording' }).slice(0, 5)) {
      if (seen.has(song.id)) continue
      seen.add(song.id)
      const result = validResult(song, metadata, parse)
      if (!result) continue
      const withSource = { ...result, source: { kind: 'online', name: amll ? 'AMLL TTML DataBase' : 'LRCLIB', url: `${base}get/${song.id}` } }
      if (result.status === 'synced') return withSource
      fallback ??= withSource
    }
  }
  return fallback ?? null
}

async function searchNetEase(metadata, request, parse) {
  const title = lyricSearchTitle(metadata.title)
  const primaryArtist = metadata.artist.split(/\s*(?:[,，;；/&、]|\bfeat\.?\s|\bft\.?\s|\bfeaturing\s)\s*/iu)[0]
  const bare = cleanLyricMetadata(title).replace(/\s*[([{（【][^)\]}）】]*[)\]}）】]/gu, '').trim()
  const keywords = [...new Set([`${metadata.title} ${metadata.artist}`, `${title} ${primaryArtist}`, title, bare && `${bare} ${primaryArtist}`, bare])].filter(Boolean)
  let fallback
  const seen = new Set()
  for (const keyword of keywords) {
    const searchUrl = new URL('https://music.163.com/api/search/get/web')
    searchUrl.search = new URLSearchParams({ s: keyword, type: '1', limit: '50', offset: '0' }).toString()
    let search
    try { search = await request('netease', searchUrl) } catch { continue }
    if (search === null) continue
    if (search.code !== 200) throw new Error('网易云歌词服务暂时不可用。')
    if (search.result?.songs !== undefined && !Array.isArray(search.result.songs)) throw new Error('在线歌词响应格式已变化。')
    const songs = (search.result?.songs || []).slice(0, 100).filter((song) => song && typeof song === 'object').map((song) => ({
      id: song.id, trackName: song.name, artistName: (Array.isArray(song.artists || song.ar) ? (song.artists || song.ar) : []).map((artist) => artist?.name || '').join(' / '),
      albumName: song.album?.name || song.al?.name || '', duration: (song.duration || song.dt || 0) / 1000,
    }))
    for (const { song } of rankLyricCandidates(metadata, songs, { durationKind: 'recording' }).slice(0, 3)) {
      if (seen.has(song.id)) continue
      seen.add(song.id)
      const lyricUrl = new URL('https://music.163.com/api/song/lyric')
      lyricUrl.search = new URLSearchParams({ id: String(song.id), lv: '-1', kv: '-1', tv: '-1' }).toString()
      let data
      try { data = await request('netease', lyricUrl) } catch { continue }
      if (data === null) continue
      if (data.code !== 200) continue
      const result = validResult({ ...song, syncedLyrics: data.lrc?.lyric, instrumental: data.nolyric === true }, metadata, parse)
      if (!result) continue
      // 中文翻译按时间就近合并到行上
      if (data.tlyric?.lyric) {
        const translated = parse(data.tlyric.lyric).lines.filter((line) => line.text && line.time !== null)
        for (const line of result.lines) {
          if (line.time === null) continue
          const near = translated.find((item) => Math.abs(item.time - line.time) < 0.4)
          if (near) line.translation = near.text
        }
      }
      const withSource = { ...result, source: { kind: 'online', name: '网易云音乐', url: `https://music.163.com/song?id=${song.id}` } }
      if (result.status === 'synced') return withSource
      fallback ??= withSource
    }
  }
  return fallback ?? null
}

/**
 * AMLL TTML 词库：Apple Music 风格的逐词歌词，带翻译与罗马音。
 * 先按曲名+歌手搜，再取 TTML 原文解析。
 */
function qqMusicId(mid) {
  // rankLyricCandidates 需要正整数 id；用 mid 的稳定哈希代替
  let hash = 0
  for (const char of String(mid)) hash = (hash * 31 + char.charCodeAt(0)) % 2147483647
  return hash || 1
}

/** QQ 的翻译在新接口里：base64 LRC，用精简版匿名身份才能读到。 */
async function qqTranslationLrc(songmid) {
  if (!songmid) return ''
  try {
    const response = await fetchDirect('https://u.y.qq.com/cgi-bin/musicu.fcg', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: 'tmeLoginType=-1',
        'User-Agent': 'okhttp/3.14.9',
      },
      body: JSON.stringify({
        comm: {
          ct: 11, cv: '1003006', v: '1003006',
          tmeAppID: 'qqmusiclight', nettype: 'NETWORK_WIFI', udid: '0', uid: '0',
        },
        req: {
          module: 'music.musichallSong.PlayLyricInfo',
          method: 'GetPlayLyricInfo',
          param: {
            songMID: songmid, songName: '', singerName: '', albumName: '', interval: 0,
            crypt: 0, ct: 19, cv: 2111, lrc_t: 0, qrc: 0, qrc_t: 0, roma: 0, roma_t: 0,
            trans: 1, trans_t: 0, type: 0,
          },
        },
      }),
      signal: AbortSignal.timeout(3500),
    })
    const data = await response.json()
    const trans = data?.req?.data?.trans
    if (typeof trans !== 'string' || !trans) return ''
    const decoded = Buffer.from(trans, 'base64').toString('utf8')
    return /\[\d{1,3}:\d{2}/.test(decoded) ? decoded : ''
  } catch {
    return ''
  }
}

/** 网易云的翻译轨（纯文本 LRC），给 QQ 歌词兜底。 */
async function neteaseTranslationFor(metadata) {
  const headers = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://music.163.com/' }
  const query = encodeURIComponent(`${metadata.title || ''} ${metadata.artist || ''}`.trim())
  if (!query) return ''
  try {
    const search = await fetchDirect(`https://music.163.com/api/search/get?s=${query}&type=1&limit=5`, { headers, signal: AbortSignal.timeout(3000) })
    const found = await search.json()
    for (const song of (found?.result?.songs ?? []).slice(0, 3)) {
      const lyric = await fetchDirect(`https://music.163.com/api/song/lyric?id=${song.id}&lv=-1&tv=-1`, { headers, signal: AbortSignal.timeout(3000) })
      const data = await lyric.json()
      const text = data?.tlyric?.lyric ?? ''
      if (text.trim()) return text
    }
  } catch { /* 没有就算了 */ }
  return ''
}

/** QQ 的搜索/歌词接口对请求头敏感，这里用和探测脚本一致的浏览器身份单独请求。 */
async function qqJson(url) {
  const headers = {
    Accept: 'application/json, text/plain, */*',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    Referer: 'https://y.qq.com/',
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetchDirect(url, { headers, signal: AbortSignal.timeout(8000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.json()
    } catch (error) {
      if (attempt === 1) return null
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }
  return null
}

async function searchQQMusic(metadata, request, parse) {
  const title = lyricSearchTitle(metadata.title)
  const primaryArtist = metadata.artist.split(/\s*(?:[,，;；/&、]|\bfeat\.?\s|\bft\.?\s|\bfeaturing\s)\s*/iu)[0]
  const bare = cleanLyricMetadata(title).replace(/\s*[([{（【][^)\]}）】]*[)\]}）】]/gu, '').trim()
  const keywords = [...new Set([
    bare && `${bare} ${primaryArtist}`,
    bare,
    `${title} ${primaryArtist}`,
    title,
    `${metadata.title} ${metadata.artist}`,
  ])].filter(Boolean)

  const toCandidates = (list) => list.filter((item) => item && item.mid).map((item) => ({
    id: qqMusicId(item.mid),
    mid: String(item.mid),
    trackName: item.name,
    artistName: String(item.singer ?? ''),
    albumName: '',
    duration: 0,
  }))

  const tryCandidate = async (song) => {
    const lyricUrl = new URL('https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg')
    lyricUrl.search = new URLSearchParams({ songmid: song.mid, format: 'json', nobase64: '1', g_tk: '5381' }).toString()
    let data
    data = await qqJson(lyricUrl)
    if (data === null || data.code !== 0) return null
    const result = validResult({ ...song, syncedLyrics: data.lyric }, metadata, parse)
    if (!result) return null
    const translationText = data.trans || await qqTranslationLrc(song.mid) || await neteaseTranslationFor(metadata)
    if (translationText) {
      const translated = parse(translationText).lines.filter((line) => line.text && line.time !== null && line.text.trim() !== '//')
      for (const line of result.lines) {
        if (line.time === null) continue
        let best = null
        let bestGap = 0.45
        for (const item of translated) {
          const gap = Math.abs(item.time - line.time)
          if (gap < bestGap) { bestGap = gap; best = item }
        }
        if (best) line.translation = best.text
      }
    }
    return {
      ...result,
      source: { kind: 'online', name: 'QQ音乐', url: `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(song.mid)}` },
    }
  }

  const seen = new Set()
  const tryRanked = async (ranked) => {
    for (const { song } of ranked.slice(0, 4)) {
      if (seen.has(song.mid)) continue
      seen.add(song.mid)
      const result = await tryCandidate(song)
      if (result) return result
    }
    return null
  }

  // 第一轮：smartbox 快搜（干净标题优先）
  let ranked = []
  for (const keyword of keywords) {
    const smartUrl = new URL('https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg')
    smartUrl.search = new URLSearchParams({ key: keyword, format: 'json' }).toString()
    let smart
    smart = await qqJson(smartUrl)
    const items = smart?.data?.song?.itemlist
    if (!Array.isArray(items) || !items.length) continue
    ranked = rankLyricCandidates(metadata, toCandidates(items), { durationKind: 'recording' })
    if (ranked.length) break
  }
  const fast = await tryRanked(ranked)
  if (fast) return fast

  // 第二轮：旧的搜索接口（慢，但候选更全；smartbox 某些 mid 取不到歌词时靠它兜底）
  const searchUrl = new URL('https://c.y.qq.com/soso/fcgi-bin/client_search_cp')
  searchUrl.search = new URLSearchParams({ format: 'json', p: '1', n: '20', w: keywords[0] ?? metadata.title }).toString()
  let search
  search = await qqJson(searchUrl)
  const list = search?.data?.song?.list
  if (!Array.isArray(list)) return null
  const slow = rankLyricCandidates(metadata, list.filter((song) => song && typeof song === 'object' && song.songmid).map((song) => ({
    id: qqMusicId(song.songmid),
    mid: String(song.songmid),
    trackName: song.songname,
    artistName: (Array.isArray(song.singer) ? song.singer : []).map((artist) => artist?.name || '').join(' / '),
    albumName: song.albumname || '',
    duration: Number(song.interval) || 0,
  })), { durationKind: 'recording' })
  return tryRanked(slow)
}

async function searchAMLLTtml(metadata, request, parseTtml) {
  const title = lyricSearchTitle(metadata.title)
  const primaryArtist = metadata.artist.split(/\s*(?:[,，;；/&、]|\bfeat\.?\s|\bft\.?\s|\bfeaturing\s)\s*/iu)[0]
  // 只按「曲名 + 歌手」组合搜；不要只有曲名的兜底，否则很容易匹配到同名不同曲
  const attempts = [
    { musicName: metadata.title, artistName: metadata.artist },
    { musicName: title, artistName: primaryArtist },
  ]
  const tried = new Set()
  for (const query of attempts) {
    const url = new URL('search', AMLL_TTML_BASE)
    for (const [key, value] of Object.entries(query)) {
      if (value) url.searchParams.set(key, value)
    }
    url.searchParams.set('pageSize', '10')
    const data = await request('amll-ttml', url)
    const items = data?.data?.items
    if (!Array.isArray(items)) continue
    for (const item of items.slice(0, 4)) {
      if (!item?.filename || tried.has(item.filename)) continue
      tried.add(item.filename)
      const names = (item.musicNames || []).map((name) => String(name).toLowerCase())
      const wanted = metadata.title.toLowerCase()
      const titleMatch = names.some((name) => name.includes(wanted) || wanted.includes(name))
      if (!titleMatch) continue
      // 歌手也要对得上，否则同名不同曲会拿错歌词
      const artists = (item.artistNames || []).map((name) => String(name).toLowerCase().replace(/\s+/g, ''))
      const ours = [metadata.artist, primaryArtist].map((name) => String(name || '').toLowerCase().replace(/\s+/g, '')).filter(Boolean)
      const artistMatch = !artists.length || ours.some((mine) => artists.some((name) => name.includes(mine) || mine.includes(name)))
      if (!artistMatch) continue
      const getUrl = new URL('get', AMLL_TTML_BASE)
      getUrl.searchParams.set('filename', item.filename)
      const got = await request('amll-ttml', getUrl)
      const ttml = got?.data?.lyrics
      if (!ttml) continue
      const result = parseTtml(ttml)
      if (result.status !== 'synced') continue
      return {
        ...result,
        source: { kind: 'online', name: 'AMLL TTML 词库', url: `https://api.amll.dev/v1/lyrics/get?filename=${encodeURIComponent(item.filename)}` },
      }
    }
  }
  return null
}

export async function queryLyricProvider(provider, metadata, request, parse, parseTtml) {
  if (provider === 'amll-ttml') return parseTtml ? searchAMLLTtml(metadata, request, parseTtml) : null
  if (provider === 'netease') return searchNetEase(metadata, request, parse)
  if (provider === 'qqmusic') return searchQQMusic(metadata, request, parse)
  if (provider === 'lrclib' || provider === 'amll') return searchLibrary(provider, metadata, request, parse)
  throw new Error('未知歌词来源。')
}
