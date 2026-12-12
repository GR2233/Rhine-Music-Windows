// WAV 的 LIST/INFO 标签没有统一的编码声明。music-metadata 在缺少 CSET
// 时按 latin1 解码，中文 GBK 标签会被拆成 `ÖÐÎÄ...` 这样的字符。
// 这里把 latin1 字符串还原成原始字节，再按 GB18030 解码；只有结果确实
// 含中文、且原串不是正常中文时才改写，避免碰坏正常的西文标签。
const CJK = /[\u2e80-\u9fff\uf900-\ufaff]/
const TEXT_KEYS = [
  'title', 'artist', 'album', 'albumartist', 'composer', 'lyricist', 'writer',
  'conductor', 'remixer', 'engineer', 'producer', 'label', 'copyright',
  'encodedby', 'encodersettings', 'grouping', 'description', 'comment', 'genre',
  'mood', 'subtitle', 'originaltitle', 'originalartist', 'website', 'media',
  'releasecountry', 'catalognumber', 'barcode', 'isrc', 'asin',
]
const CJK_DECODER = new TextDecoder('gb18030', { fatal: true })

/**
 * 只修复“latin1 解码后的 GBK/GB18030 字节串”。
 * 纯 ASCII、已经是中文、以及无法按 GB18030 还原的字符串都原样返回。
 */
export function repairWavText(value) {
  if (typeof value !== 'string' || value.length < 2) return value
  if (!/[^\x00-\x7f]/.test(value) || CJK.test(value)) return value
  if (/[©®™]/.test(value)) return value
  let high = 0
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) > 0xff) return value
    if (value.charCodeAt(index) > 0x7f) high += 1
  }
  // 单个重音字母（Motörhead / Björk）不是中文乱码；GBK 中文至少会
  // 留下两个高位字节字符。
  if (high < 2) return value
  let decoded
  try {
    decoded = CJK_DECODER.decode(Buffer.from(value, 'latin1'))
  } catch {
    return value
  }
  if (!CJK.test(decoded) || decoded === value) return value
  return decoded
}

function repairValue(value) {
  if (typeof value === 'string') return repairWavText(value)
  if (Array.isArray(value)) return value.map(repairValue)
  if (value && typeof value === 'object') {
    // music-metadata 的 comment 既可能是字符串，也可能是 { text, descriptor }。
    if (typeof value.text === 'string') return { ...value, text: repairWavText(value.text) }
  }
  return value
}

/** 原地修复 common 字段，返回是否有改动。 */
export function repairWavCommon(common) {
  if (!common || typeof common !== 'object') return false
  let changed = false
  for (const key of TEXT_KEYS) {
    if (!(key in common)) continue
    const before = common[key]
    const after = repairValue(before)
    if (after !== before) {
      common[key] = after
      changed = true
    }
  }
  return changed
}

export function repairWavMetadata(metadata) {
  return repairWavCommon(metadata?.common)
}

function isWavTrack(track) {
  if (!track) return false
  if (/\.wav$/i.test(String(track._path ?? track.relativePath ?? ''))) return true
  return String(track.format ?? '').toLowerCase() === 'wav'
}

/** 修复索引里已经缓存的 WAV 曲目/专辑字段（不重新读音频文件）。 */
export function repairWavTrack(track) {
  if (!isWavTrack(track)) return false
  let changed = false
  for (const key of ['title', 'artist']) {
    if (typeof track[key] !== 'string') continue
    const next = repairWavText(track[key])
    if (next !== track[key]) { track[key] = next; changed = true }
  }
  if (repairWavCommon(track._common)) changed = true
  return changed
}

export function repairWavAlbum(album) {
  if (!album || !Array.isArray(album.tracks)) return false
  if (!album.tracks.some(isWavTrack)) return false
  let changed = false
  for (const key of ['title', 'artist', 'localNote']) {
    if (typeof album[key] !== 'string') continue
    const next = repairWavText(album[key])
    if (next !== album[key]) { album[key] = next; changed = true }
  }
  for (const key of ['rawGenres', '_localGenres']) {
    if (!Array.isArray(album[key])) continue
    const next = album[key].map(repairWavText)
    if (next.some((value, index) => value !== album[key][index])) { album[key] = next; changed = true }
  }
  for (const track of album.tracks) {
    if (repairWavTrack(track)) changed = true
  }
  return changed
}

export function repairWavAlbums(albums) {
  let changed = false
  for (const album of albums ?? []) if (repairWavAlbum(album)) changed = true
  return changed
}
