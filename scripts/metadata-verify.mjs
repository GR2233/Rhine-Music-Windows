import { fetchDirect } from './online-network.mjs'
/**
 * 新歌元数据核对：按「歌名 + 歌手」在 QQ 音乐查专辑与发行年份。
 * 只返回高置信度结果（歌名完全一致且歌手对得上），查不到就返回 null。
 */

const UA = {
  'User-Agent': 'Mozilla/5.0',
  Referer: 'https://y.qq.com/',
}

const ALIAS = new Map([
  ['jay chou', '周杰伦'],
  ['angela zhang', '张韶涵'],
  ['lara veronin', '梁心颐'],
  ['g.e.m.', 'G.E.M.邓紫棋'],
  ['gem', 'G.E.M.邓紫棋'],
  ['jj lin', '林俊杰'],
  ['stefanie sun', '孙燕姿'],
  ['eason chan', '陈奕迅'],
  ['a-mei', '张惠妹'],
  ['jolin tsai', '蔡依林'],
])

const normalize = (value) =>
  String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s·・、,，&/（）()\[\]【】\-—_'"’]/g, '')

const isLatinOnly = (value) => /^[\x20-\x7e]+$/.test(String(value ?? '').trim())

function splitArtists(value) {
  return String(value ?? '')
    .split(/[###、,/&]+/)
    .map((part) => part.trim())
    .filter(Boolean)
}

function primaryArtist(value) {
  const first = splitArtists(value)[0] ?? ''
  return ALIAS.get(first.toLowerCase()) ?? first
}

async function json(url, options = {}, timeout = 15000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const response = await fetchDirect(url, { ...options, headers: { ...UA, ...(options.headers ?? {}) }, signal: controller.signal })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}

async function search(query, limit = 10) {
  const params = new URLSearchParams({ w: query, format: 'json', n: String(limit), p: '1' })
  const data = await json(`https://c.y.qq.com/soso/fcgi-bin/client_search_cp?${params}`)
  return data?.data?.song?.list ?? []
}

async function albumYear(mid) {
  if (!mid) return undefined
  const body = JSON.stringify({
    comm: { ct: 24, cv: 0 },
    req_1: { module: 'music.musichallAlbum.AlbumInfoServer', method: 'GetAlbumDetail', param: { albumMid: mid } },
  })
  const data = await json('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  })
  const publish = String(data?.req_1?.data?.basicInfo?.publishDate ?? '')
  const match = publish.match(/(19|20)\d{2}/)
  return match ? Number(match[0]) : undefined
}

/** 返回 { artist, album, year, confidence } 或 null。 */
export async function lookupTrack({ title, artist, album } = {}) {
  const wantTitle = normalize(title)
  if (!wantTitle) return null
  const primary = primaryArtist(artist)
  const queries = [`${title} ${primary}`, `${title} ${title}`]
  for (const query of queries) {
    let songs = []
    try {
      songs = await search(query)
    } catch {
      continue
    }
    for (const song of songs) {
      if (normalize(song.songname) !== wantTitle) continue
      const singers = (song.singer ?? []).map((item) => item.name ?? '')
      const singerText = singers.join('、')
      const artistHit = primary && (normalize(singerText).includes(normalize(primary)) || normalize(primary).includes(normalize(singerText)))
      if (!artistHit) continue
      const year = await albumYear(song.albummid).catch(() => undefined)
      return {
        artist: singerText || primary,
        album: song.albumname || undefined,
        year,
        confidence: 'high',
      }
    }
  }
  return null
}

const hasCjk = (value) => /[\u3400-\u9fff]/.test(String(value ?? ''))

/** QQ 会给出 "Ailee (에일리)" 这种带外文括注的名字，这里只留主名。 */
const cleanArtist = (value) =>
  String(value ?? '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .trim()

/** 只补空缺：缺年份、缺专辑；歌手仅在「英文 → 中文」时替换。 */
export function buildPatch(track, suggestion) {
  const patch = {}
  if (!track.year && suggestion.year) patch.year = suggestion.year
  if (!track.album && suggestion.album) patch.album = suggestion.album
  const nextArtist = cleanArtist(suggestion.artist)
  if (isLatinOnly(track.artist) && hasCjk(nextArtist) && !hasCjk(track.artist)) patch.artist = nextArtist
  return patch
}
