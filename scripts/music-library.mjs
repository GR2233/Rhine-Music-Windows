import { LibraryWatch, changedScope } from './library-watch.mjs'
import { LibraryDatabase, legacyIndex } from './library-database.mjs'
import { LibraryIndex } from './library-index.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs, createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import path from 'node:path'
import { parseFile } from 'music-metadata'
import { needsDffRepair, readMetadata } from './metadata-parser.mjs'
import { Worker } from 'node:worker_threads'
import { AlbumIntroductionProvider } from './album-introductions.mjs'
import { QQCreditsProvider } from './qq-credits.mjs'
import { readLocalCredits } from './local-music-credits.mjs'
import { createIntroductionTask, previewIntroductionImport, hasExternalIntroduction, introductionEditionRevision, validateReconciliationResult, reconcileIntroductionResult, readIntroductionRevisionProofs, INTRODUCTION_HISTORY_LIMITS } from './album-introduction-exchange.mjs'
import { repairWavAlbum, repairWavAlbums, repairWavMetadata, repairWavTrack } from './wav-tags.mjs'

const AUDIO_EXTENSIONS = new Set(['.ape', '.wv', '.wma', '.flac', '.wav', '.m4a', '.mp4', '.alac', '.dsf', '.dff', '.mp3', '.aac', '.aiff', '.aif', '.ogg', '.opus'])
const BROWSER_EXTENSIONS = new Set(['.flac', '.wav', '.m4a', '.mp4', '.mp3', '.aac', '.ogg', '.opus'])
const MBID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const unique = (items) => [...new Set(items.filter(Boolean))]
const hash = (value) => createHash('sha256').update(value).digest('hex').slice(0, 24)
const text = (value) => typeof value === 'string' ? value.trim() : ''
const titleCollator = new Intl.Collator('zh-CN', { numeric: true })
const normalized = (value) => text(value).normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]/gu, '')
const exists = async (file) => { try { await fs.access(file); return true } catch { return false } }
const timestamp = () => new Date().toISOString()
const SCAN_ABORTED = Object.assign(new Error('扫描已终止'), { name: 'AbortError' })
const abortIfNeeded = (signal) => { if (signal?.aborted) throw SCAN_ABORTED }
import { buildPatch, lookupTrack } from './metadata-verify.mjs'

const METADATA_VERSION = 5
// v4 adds indexable extensions and derives PCM routes in snapshot(); tag extraction
// is unchanged from v3. Reuse those parsed fields without rereading every source.
// Older schemas still need the metadata/credits migration introduced in v3.
const COMPATIBLE_METADATA_VERSIONS = new Set([3, 4, METADATA_VERSION])
const creditsIdentity = (album) => hash(JSON.stringify(album.tracks.map((track) => [track.id, track.title, track.artist, track.duration, track._common?.album, track._fingerprint])))

export const DEFAULT_RULES = {
  version: 1,
  genres: [
    { id: 'mandopop', name: '华语流行', aliases: ['Mandopop', '国语流行音乐', '华语流行音乐', '华语流行', '国语流行', 'Chinese Pop'] },
    { id: 'pop', name: '流行', aliases: ['Pop', '流行音乐'] },
    { id: 'rock', name: '摇滚', aliases: ['Rock', '摇滚音乐'] },
    { id: 'jazz', name: '爵士', aliases: ['Jazz', '爵士乐'] },
    { id: 'classical', name: '古典', aliases: ['Classical', '古典音乐'] },
    { id: 'electronic', name: '电子', aliases: ['Electronic', 'Electronica', '电子音乐'] },
    { id: 'ambient', name: '氛围', aliases: ['Ambient', '氛围音乐'] },
    { id: 'soundtrack', name: '原声', aliases: ['Soundtrack', 'OST', '原声音乐', '电影原声'] },
    { id: 'unclassified', name: '未分类', aliases: [] },
  ],
  albumOverrides: {},
}

export async function writeJsonAtomic(file, value, { compact = false } = {}) {
  const text = compact ? JSON.stringify(value) : `${JSON.stringify(value, null, 2)}\n`
  await writeTextAtomic(file, text)
}

export async function writeTextAtomic(file, text) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary, text, { mode: 0o600 })
    await fs.rename(temporary, file)
  } finally {
    await fs.rm(temporary, { force: true })
  }
}

const JOURNAL_NAME = 'library-index.journal.ndjson'
const SCAN_REPORT_NAME = 'scan-report.json'

/** 逐行追加，行格式 { album }。坏行在恢复时跳过。 */
async function appendJournalLines(file, lines) {
  if (!lines.length) return
  await fs.appendFile(file, lines.join(''), { mode: 0o600 })
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return structuredClone(fallback); throw new Error(`无法读取 ${file}: ${error.message}`) }
}

export function validateRules(value) {
  if (!value || value.version !== 1 || !Array.isArray(value.genres) || value.genres.length > 1000 || !value.albumOverrides || typeof value.albumOverrides !== 'object' || Array.isArray(value.albumOverrides)) throw new Error('流派规则需要 version:1、genres 数组和 albumOverrides 对象')
  const ids = new Set()
  const genres = value.genres.map((genre) => {
    if (!genre || typeof genre.id !== 'string' || !/^[\w-]{1,100}$/.test(genre.id) || ids.has(genre.id) || !text(genre.name) || (genre.aliases !== undefined && (!Array.isArray(genre.aliases) || genre.aliases.some((alias) => typeof alias !== 'string')))) throw new Error('流派 ID 必须唯一，名称和别名必须为文本')
    ids.add(genre.id)
    return { id: genre.id, name: text(genre.name), aliases: unique((genre.aliases ?? []).map(text)) }
  })
  if (!ids.has('unclassified')) genres.push({ id: 'unclassified', name: '未分类', aliases: [] })
  ids.add('unclassified')
  const albumOverrides = {}
  for (const [id, genreId] of Object.entries(value.albumOverrides)) {
    if (!ids.has(genreId)) throw new Error(`专辑 ${id} 的人工流派 ${genreId} 不存在`)
    Object.defineProperty(albumOverrides, id, { value: genreId, enumerable: true, writable: true, configurable: true })
  }
  return { version: 1, genres, albumOverrides }
}

// Rules are replaced as a unit. Preserve the first matching alias when
// multiple labels have the same normalized spelling.
const genreLookups = new WeakMap()

export function resolveGenre(album, rules) {
  let lookup = genreLookups.get(rules)
  if (!lookup) {
    const aliases = new Map()
    const names = new Map()
    const ids = new Set()
    for (const genre of rules.genres) {
      ids.add(genre.id)
      if (!names.has(genre.name)) names.set(genre.name, genre.id)
      for (const label of [genre.name, genre.id, ...(genre.aliases ?? [])]) {
        const key = normalized(label)
        if (!aliases.has(key)) aliases.set(key, genre.id)
      }
    }
    lookup = { aliases, ids, names }
    genreLookups.set(rules, lookup)
  }
  const override = Object.hasOwn(rules.albumOverrides, album.id) ? rules.albumOverrides[album.id] : undefined
  if (override && lookup.ids.has(override)) return override
  const previous = album._previousAlbumId && rules.albumOverrides[album._previousAlbumId]
  if (previous && lookup.ids.has(previous)) return previous
  // 目录名是用户定义的列名。即使与内置别名相同，也不按标签或在线结果归并。
  if (album._folderCategory && album.folder === album._root) return 'source-root-' + hash(album._root)
  if (album._folderCategory) return lookup.names.get(album._folderCategory) ?? 'source-' + hash(album._folderCategory)
  let first
  for (const labels of [album._onlineGenres, album._localGenres ?? album.rawGenres]) {
    for (const label of labels ?? []) {
      if (!label) continue
      const key = normalized(label)
      first ??= key
      const id = lookup.aliases.get(key)
      if (id) return id
    }
  }
  return first === undefined ? 'unclassified' : 'source-' + hash(first)
}

export function safeRootList(roots) {
  if (!Array.isArray(roots) || roots.length > 64 || roots.some((root) => typeof root !== 'string' || !path.isAbsolute(root) || root.includes('\0'))) throw new Error('音乐目录必须是绝对路径数组（最多 64 个）')
  // Handle drive roots, trailing separators and case aliases without rewriting IDs.
  const resolved = unique(roots.map(root => path.resolve(root)))
  return resolved.filter((root,i)=>!resolved.some((parent,j)=>{
    if (i === j) return false
    const relative = path.relative(parent,root)
    if (!relative) return j < i
    return !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..'
  }))
}

function audioMime(file) {
  return ({ '.flac': 'audio/flac', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.mp4': 'audio/mp4', '.mp3': 'audio/mpeg', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.aiff': 'audio/aiff', '.aif': 'audio/aiff' })[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

export function imageMime(file) {
  return ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' })[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

const singleFolder = (root, folder) => folder === root || path.dirname(folder) === root
const imageStem = file => path.parse(file).name.normalize('NFC').toLowerCase()
const artworkDirs = ['cover', 'covers', 'artwork', 'artworks', 'scans', '封面']
const coverNames = ['cover', 'folder', 'front', '封面', '正面']
function coverRank(file) {
  const stem = imageStem(file)
  const exact = coverNames.indexOf(stem)
  if (exact >= 0) return exact
  if (/(?:^|[\s_.()[\]-])(?:back|rear|reverse|lyrics?|booklet|disc|disk|cd|label|tray|inlay|spine|inside|tracklist|backcover|coverback)\s*\d*(?:$|[\s_.()[\]-])|封底|背面|歌词|歌詞|碟面|盘面|盤面|曲目表|内页|內頁/i.test(stem)) return Infinity
  if (/(?:^|[\s_.()[\]-])(?:front|cover)(?:$|[\s_.()[\]-])|正面|封面/i.test(stem)) return coverNames.length
  return 99
}

// 每个目录只枚举一次。只向直接上级报告封面子目录里的明确封面。
export async function walkAlbums(root, excluded = new Set(), signal = undefined, onProgress = undefined, layout = 'deep', scope = null, onEntries = null) {
  const skipped = []
  const unreadable = []
  const unknownExtensions = new Map()
  const LIMIT = 200
  let visited = 0
  let skippedTotal = 0
  let unreadableTotal = 0
  abortIfNeeded(signal)

  const noteSkipped = (entry) => {
    skippedTotal += 1
    if (skipped.length < LIMIT) skipped.push(entry)
  }

  // 目录遍历并行化：机械盘上每个 readdir 都是几十毫秒，串行会把首扫拖长。
  // 用信号量限制并发，同时按「本目录 → 子目录」的顺序拼回结果，输出顺序不变。
  const walkConcurrency = Math.max(1, Math.min(32, Number(process.env.RHINE_WALK_CONCURRENCY || 8)))
  let walkActive = 0
  const walkWaiters = []
  let waiterIndex = 0
  const acquireWalk = () => new Promise((resolve) => {
    if (walkActive < walkConcurrency) { walkActive += 1; resolve() }
    else walkWaiters.push(resolve)
  })
  const releaseWalk = () => {
    walkActive -= 1
    if (waiterIndex < walkWaiters.length) {
      const next = walkWaiters[waiterIndex]
      walkWaiters[waiterIndex++] = undefined
      walkActive += 1
      next()
    }
  }

  const artwork = new Map()
  const visit = async (folder) => {
    abortIfNeeded(signal)
    await acquireWalk()
    let entries
    try {
      abortIfNeeded(signal)
      entries = await fs.readdir(folder, { withFileTypes: true })
    } catch (error) {
      if (signal?.aborted) throw SCAN_ABORTED
      // 读不了就记下来继续，不让一个目录拖垮整个根目录
      unreadableTotal += 1
      if (unreadable.length < LIMIT) {
        unreadable.push({ path: folder, code: error.code ?? "", message: String(error.message ?? error) })
      }
      return []
    } finally {
      releaseWalk()
    }
    abortIfNeeded(signal)
    visited += 1
    onProgress?.(visited)
    entries.sort((a, b) => titleCollator.compare(a.name, b.name))
    const files = entries.filter((entry) => entry.isFile())
    const tracks = files.filter((entry) => AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())).map((entry) => path.join(folder, entry.name))
    const singles = folder === root || (layout === 'deep' && singleFolder(root, folder))
    const artDir = artworkDirs.includes(path.basename(folder).normalize('NFC').toLowerCase())
    const images = tracks.length || artDir ? files.filter(entry => /\.(png|jpe?g|webp)$/i.test(entry.name)) : []
    let preferred, other
    if (!singles || artDir) {
      let best = 99
      for (const image of images) {
        const rank = coverRank(image.name)
        if (rank < best) {
          preferred = path.join(folder, image.name)
          best = rank
        } else if (rank === 99 && !other) other = path.join(folder, image.name)
      }
      if (artDir && !tracks.length && preferred) artwork.set(folder, preferred)
    }
    if (!tracks.length && files.length) {
      // 有文件但一首都没认出来：多半是扩展名不在白名单里
      let suspicious = 0
      for (const file of files) {
        abortIfNeeded(signal)
        const ext = path.extname(file.name).toLowerCase()
        if (!ext) continue
        if (/\.(png|jpe?g|webp|gif|bmp|txt|nfo|log|json|db|ini|cfg|xml|pdf|m3u|m3u8|cue|lrc|exe|dll|dat|tmp|bak|old|db-journal|db-wal|db-shm|hyb|pma|ldb|pb|baj|baf|pak|js|css|html|svg)$/.test(ext)) continue
        // 只有「看着像音频」（体积够大）的文件才算可疑，缓存碎文件不算
        let size = 0
        try { size = (await fs.stat(path.join(folder, file.name))).size } catch { size = 0 }
        if (size < 512 * 1024) continue
        unknownExtensions.set(ext, (unknownExtensions.get(ext) ?? 0) + 1)
        suspicious += 1
      }
      if (suspicious) noteSkipped({ path: folder, reason: 'no-audio', files: files.length })
    }
    const children = []
    for (const entry of entries) {
      abortIfNeeded(signal)
      const target = path.join(folder, entry.name)
      if (entry.isSymbolicLink()) { noteSkipped({ path: target, reason: 'symlink' }); continue }
      if (!entry.isDirectory()) continue
      if (entry.name.startsWith('.')) { noteSkipped({ path: target, reason: 'hidden' }); continue }
      if (excluded.has(entry.name)) { noteSkipped({ path: target, reason: 'excluded' }); continue }
      if (!scope || scope.descend(folder,target)) children.push(target)
    }
    abortIfNeeded(signal)
    const nested = []
    // Bound outstanding promises even in directories with 100,000 children.
    for (let offset = 0; offset < children.length; offset += walkConcurrency * 4) {
      const batch = children.slice(offset, offset + walkConcurrency * 4)
      const settled = await Promise.allSettled(batch.map(visit))
      for (const result of settled) {
        if (result.status === 'rejected') throw result.reason
        nested.push(result.value)
      }
    }
    abortIfNeeded(signal)
    const local = []
    if (tracks.length && (!scope || scope.includes(folder))) {
      if (singles) {
        // 仅匹配音频文件本名，不能让一张公共图片覆盖整列单曲。
        const byName = new Map()
        for (const image of images) {
          const stem = imageStem(image.name)
          if (!byName.has(stem)) byName.set(stem, path.join(folder, image.name))
        }
        for (const file of tracks) {
          local.push({ folder, tracks: [file], singleFile: file, fallbackCover: byName.get(imageStem(file)) })
        }
      } else {
        const artFolder = children.filter(child => artwork.has(child)).sort((a, b) =>
          artworkDirs.indexOf(path.basename(a).toLowerCase()) - artworkDirs.indexOf(path.basename(b).toLowerCase()))[0]
        local.push({ folder, tracks, cover: preferred, fallbackCover: artwork.get(artFolder) ?? other })
      }
    }
    if (local.length && onEntries) await onEntries(local)
    for (const branch of nested) {
      for (const entry of branch) local.push(entry)
    }
    return local
  }
  const folders = await visit(root)
  abortIfNeeded(signal)
  return {
    folders,
    visitedFolders: visited,
    skipped,
    skippedTotal,
    unreadable,
    unreadableTotal,
    unknownExtensions: [...unknownExtensions.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([ext, count]) => ({ ext, count })),
  }
}

// Both streams come from the same depth-first, numerically sorted directory walk.
function mergeFolderOrder(kept, changed) {
  const result = []
  let pos = 0
  function compare(a,b) {
    if (a.folder === b.folder) return 0
    const left = a.folder.split(path.sep), right = b.folder.split(path.sep)
    for (let i=0;i<Math.min(left.length,right.length);i++) {
      if (left[i] !== right[i]) return titleCollator.compare(left[i],right[i])
    }
    return left.length-right.length
  }
  for (const album of kept) {
    while (pos<changed.length && compare(changed[pos],album)<0) result.push(changed[pos++])
    result.push(album)
  }
  while (pos<changed.length) result.push(changed[pos++])
  return result
}

const albumEntryId = (entry) => `album-${hash(entry.singleFile ?? entry.folder)}`

/**
 * A download folder usually holds many different singles side by side. Keeping
 * it as one album would produce a card with a hundred unrelated tracks, so a
 * folder whose tracks mostly have distinct album tags is split per artist.
 */
function splitMixedAlbum(album) {
  const tracks = album.tracks ?? []
  if (tracks.length < 4) return [album]
  const albumKeys = new Set(tracks.map((track) => `${track._common?.album ?? ''}\u0000${track._common?.albumartist || track.artist || ''}`))
  if (albumKeys.size < tracks.length * 0.6) return [album]

  const groups = new Map()
  for (const track of tracks) {
    const artist = text(track.artist) || '未知歌手'
    if (!groups.has(artist)) groups.set(artist, [])
    groups.get(artist).push(track)
  }
  if (groups.size < 2) return [album]

  const collator = new Intl.Collator('zh-CN', { numeric: true })
  const albums = []
  for (const [artist, group] of groups) {
    const id = `album-${hash(`${album.folder}\u0000artist:${artist}`)}`
    group.sort((a, b) => collator.compare(a._common?.album ?? '', b._common?.album ?? '') || collator.compare(a.title, b.title))
    const localGenres = unique(group.flatMap((track) => track._common?.genres ?? []))
    albums.push({
      ...album,
      id,
      title: artist,
      artist,
      _cover: group.find((track) => track._embeddedCover)?._embeddedCover ?? album._cover,
      year: group[0]?._common?.year,
      discCount: 1,
      tracks: group.map((track) => ({ ...track, albumId: id })),
      rawGenres: localGenres,
      _localGenres: localGenres,
      localNote: unique(group.flatMap((track) => track._common?.comments ?? [])).join('\n') || undefined,
      description: undefined,
      descriptionSource: undefined,
      introduction: undefined,
      producers: [],
      creditsLookup: undefined,
      online: { status: 'unqueried' },
    })
  }
  return albums
}
const firstString = (value) => Array.isArray(value) ? text(value[0]) : text(value)
const numberOrUndefined = (value) => Number.isFinite(value) && value > 0 ? value : undefined

const folderName = folder => path.basename(folder) || path.parse(folder).root || '根目录'
const trackOrder = (a, b) => (a.discNumber ?? 1) - (b.discNumber ?? 1) ||
  (a.trackNumber ?? 9999) - (b.trackNumber ?? 9999) || titleCollator.compare(a.title, b.title)

/** First path segment under the music root, used as the shelf category. */
function categoryOf(root, folder) {
  const relative = path.relative(root, folder)
  if (!relative) return folderName(root)
  return relative.split(path.sep)[0] || folderName(root)
}

function singleTitle(track) {
  const album = track?._tagAlbum ?? track?._common?.album
  return text(album) || text(track?.title) || path.parse(track._path).name
}

function setFolderIdentity(album) {
  const category = categoryOf(album._root, album.folder)
  const single = singleFolder(album._root, album.folder)
  album.title = single ? singleTitle(album.tracks[0]) : folderName(album.folder)
  album._folderCategory = category
  album.rawGenres = album._localGenres = [category]
  if (single) album._single = true
}

// 在内存中拆分旧版的浅层整目录卡片。只复用曲目自己的图片，缺失的图片由下次扫描补齐。
function restoreFolderLayout(index, indexNeedsRecovery) {
  const albums = []
  const restored = new Map()
  let changed = false
  for (const album of index.albums) {
    const tracks = album.tracks
    if (!album._root || !album.folder || !tracks?.length) {
      albums.push(album)
      continue
    }
    if (album._single && !indexNeedsRecovery && tracks.length === 1) {
      album.title = singleTitle(tracks[0])
      albums.push(album)
      continue
    }
    if (!singleFolder(album._root, album.folder)) {
      setFolderIdentity(album)
      albums.push(album)
      continue
    }
    // 一次按曲目建立制作人员索引，避免大型合辑拆卡时反复扫描整份名单。
    const credits = tracks.length > 1 ? new Map() : undefined
    if (credits) {
      for (const person of album.producers ?? []) {
        if (!person.trackId) continue
        if (!credits.has(person.trackId)) credits.set(person.trackId, [])
        credits.get(person.trackId).push(person)
      }
    }
    for (const track of tracks) {
      const id = album._single && tracks.length === 1 ? album.id : albumEntryId({ singleFile: track._path })
      let card = album
      if (album.id !== id || tracks.length !== 1) {
        changed = true
        const one = tracks.length === 1
        card = {
          ...(one ? album : {}),
          id, folder: album.folder, _root: album._root, offline: album.offline,
          _previousAlbumId: one ? album.id : undefined,
          artist: track.artist, year: track._common?.year, discCount: 1,
          tracks: [{ ...track, albumId: id }],
          _folderMtime: undefined, _filesSignature: undefined,
          _cover: track._embeddedCover ?? undefined,
          localNote: track._common?.comments?.join('\n') || undefined,
          producers: one ? album.producers : credits.get(track.id) ?? [],
          online: one ? album.online : { status: 'unqueried' },
        }
      }
      setFolderIdentity(card)
      // 中断日志里的新单曲比主索引里的旧合集更新。两者同时存在时只保留单曲。
      const position = restored.get(id)
      if (position === undefined) {
        restored.set(id, albums.length)
        albums.push(card)
      } else if (card === album) albums[position] = card
    }
  }
  index.albums = albums
  return changed
}

/**
 * Legacy grouping only. Build the shelf cards for one folder.
 *  - "folder": the folder is the category; inside it every artist becomes a card.
 *  - "album":  albums with two or more tracks become cards, the rest of the
 *              folder is collected per artist as a "singles" card.
 */
function groupLegacyFolder(album, mode, category) {
  const tracks = album.tracks ?? []
  if (!tracks.length) return []
  // A whole legacy album already has artist, release IDs and credits. Only
  // reset inherited fields when actually splitting the folder across cards.
  if (mode === 'folder' && (tracks.length === 1 || tracks.every(track => track.artist === tracks[0].artist)))
    return [album]
  const base = { ...album, rawGenres: [category], _localGenres: [category] }
  // `album._cover` is the folder's first embedded artwork. When one folder turns
  // into several cards, lending it to every card is exactly how unrelated albums
  // end up with the same picture, so it is only used for a whole-folder album or
  // when it is a real image file dropped in the folder. Cards that own no
  // artwork get a generated cover instead of somebody else's photo.
  const folderImage = album._cover && album._cover.embedded === false ? album._cover : undefined

  const build = (card, cardCount) => {
    const group = card.tracks
    group.sort(trackOrder)
    const own = group.find((track) => track._embeddedCover)?._embeddedCover
    return {
      ...base,
      id: card.id,
      title: card.title,
      artist: card.artist,
      _cover: own ?? (cardCount === 1 ? album._cover : folderImage),
      year: group[0]?._common?.year,
      discCount: 1,
      tracks: group.map((track) => ({ ...track, albumId: card.id })),
      localNote: unique(group.flatMap((track) => track._common?.comments ?? [])).join('\n') || undefined,
      description: undefined,
      descriptionSource: undefined,
      introduction: undefined,
      producers: [],
      creditsLookup: undefined,
      online: { status: 'unqueried' },
    }
  }

  const cards = []

  if (mode === 'track') {
    for (const track of tracks) {
      cards.push({
        id: `album-${hash(`${album.folder}\u0000track:${track.id}`)}`,
        title: text(track.title) || text(track._common?.album) || '未命名曲目',
        artist: text(track.artist) || '未知歌手',
        tracks: [track],
      })
    }
  } else if (mode === 'album') {
    // Group by the album tag (唱片集): every track that names the same album
    // shares one card, and that tag becomes the card title. A track without a
    // tag keeps its own card, named after the song.
    const groups = new Map()
    for (const track of tracks) {
      const name = text(track._common?.album)
      const key = name ? `tag:${name}` : `track:${track.id}`
      if (!groups.has(key)) groups.set(key, { name, members: [] })
      groups.get(key).members.push(track)
    }
    for (const entry of groups.values()) {
      const artists = unique(entry.members.map((track) => text(track._common?.albumartist) || text(track.artist)).filter(Boolean))
      const artist = artists.length === 1 ? artists[0] : (text(entry.members[0]?._common?.albumartist) || (artists.length ? '群星' : '未知歌手'))
      const title = entry.name || text(entry.members[0]?.title) || '未命名专辑'
      cards.push({
        id: `album-${hash(`${album.folder}\u0000tag:${title}\u0000${artist}`)}`,
        title,
        artist,
        tracks: entry.members,
      })
    }
  } else if (tracks.length < 2) {
    const artist = text(tracks[0].artist) || '未知歌手'
    cards.push({ id: `album-${hash(album.folder)}`, title: artist, artist, tracks })
  } else {
    const byArtist = new Map()
    for (const track of tracks) {
      const artist = text(track.artist) || '未知歌手'
      if (!byArtist.has(artist)) byArtist.set(artist, [])
      byArtist.get(artist).push(track)
    }
    if (byArtist.size === 1) {
      const [artist, group] = [...byArtist.entries()][0]
      cards.push({ id: `album-${hash(album.folder)}`, title: artist, artist, tracks: group })
    } else {
      for (const [artist, group] of byArtist.entries()) {
        cards.push({ id: `album-${hash(`${album.folder}\u0000artist:${artist}`)}`, title: artist, artist, tracks: group })
      }
    }
  }

  return cards.map((card) => build(card, cards.length))
}

export /**
 * 标签解析池：music-metadata 是纯 JS，单线程只能吃一个核。
 * 用 worker 线程并行，数量由设置里的「扫描性能」决定。
 */
class MetadataPool {
  constructor(size, parser) {
    this.size = size
    this.parser = parser
    this.workers = []
    this.pending = new Map()
    this.nextId = 1
    this.failed = false
  }

  async ensure() {
    if (this.workers.length || this.failed) return
    try {
      for (let index = 0; index < this.size; index += 1) {
        const worker = new Worker(new URL('./metadata-worker.mjs', import.meta.url))
        worker.on('message', (message) => this.settle(message))
        worker.on('error', () => this.drop(worker))
        worker.on('exit', () => this.drop(worker))
        worker.unref()
        this.workers.push(worker)
      }
    } catch {
      this.failed = true
      this.workers = []
    }
  }

  settle(message) {
    const entry = this.pending.get(message.id)
    if (!entry) return
    this.pending.delete(message.id)
    if (!this.pending.size) for (const worker of this.workers) worker.unref()
    if (message.ok) entry.resolve(message.metadata)
    else entry.reject(new Error(message.error))
  }

  drop(worker) {
    const position = this.workers.indexOf(worker)
    if (position >= 0) this.workers.splice(position, 1)
    for (const [id, entry] of this.pending) {
      entry.reject(new Error('解析线程退出'))
      this.pending.delete(id)
    }
    for (const remaining of this.workers) remaining.unref()
    if (!this.workers.length) this.failed = true
  }

  parse(file, options) {
    if (this.failed || !this.workers.length) return this.parser(file, options)
    const worker = this.workers[this.nextId % this.workers.length]
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      try {
        worker.postMessage({ id, file, skipCovers: options?.skipCovers !== false })
        worker.ref()
      } catch (error) {
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  async close() {
    for (const worker of this.workers) await worker.terminate()
    this.workers = []
  }
}

export class MusicLibraryStore {
  constructor({ dataDir, sqlite = false, defaultRoots = [], metadataParser = parseFile, fetcher = globalThis.fetch, musicBrainzContact = process.env.MUSICBRAINZ_CONTACT, introductionProvider, creditsProvider, albumLayout = 'deep', onChange = () => {} }) {
    this.dataDir = path.resolve(dataDir)
    this.sqlite = sqlite
    this.albumLayout = albumLayout
    this.defaultRoots = defaultRoots
    this.parseFile = metadataParser
    this.fetcher = fetcher
    this.musicBrainzContact = musicBrainzContact
    this.environmentContact = musicBrainzContact
    // 修订号：任何一次曲库变更都 +1，页面据此判断要不要重新拉全量。
    this.sessionId = randomUUID()
    this.revision = 0
    this.snapshotCache = null
    this.onChangeSource = onChange
    this.onChange = () => {
      this.revision += 1
      this.scanDelta = null
      this.snapshotCache = null
      this.summaryCache = null
      try { this.onChangeSource() } catch { /* 外部回调不影响曲库 */ }
    }
    this.config = { version: 1, roots: [], shelves: [], onlineEnabled: false, foobarBaseUrl: null, grouping: 'folder', scanWorkers: 2, excludedDirs: [], autoScanOnStart: false }
    this.index = { version: 1, albums: [], roots: [], scannedAt: null }
    this.rules = structuredClone(DEFAULT_RULES)
    this.scanStatus = { running: false }
    this.enrichStatus = { running: false, completed: 0, total: 0 }
    this.introductionsStatus = { running: false, completed: 0, total: 0, updated: 0, notFound: 0, failed: 0 }
    this.introductionProvider = introductionProvider ?? new AlbumIntroductionProvider({ fetcher, contact: () => this.musicBrainzContact })
    this.creditsProvider = creditsProvider ?? new QQCreditsProvider({ dataDir: this.dataDir, fetcher })
    this.creditsStatus = { running: false, completed: 0, total: 0, updated: 0, notFound: 0, failed: 0 }
    this.lastMusicBrainzRequest = 0
    this.saveChain = Promise.resolve()
    this.scanAbort = null
    this.scanStopped = false
    // Only revision and edition hashes are remembered, never extra private data.
    this.introductionRevisionProofs = new Map()
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true })
    this.config = await readJson(path.join(this.dataDir, 'config.json'), { ...this.config, roots: safeRootList(this.defaultRoots) })
    // 早期版本默认排除 downloads；这个默认值已取消，老配置里残留的这条要清掉，
    // 否则用户升级后 downloads 里的歌还是扫不出来
    const legacyExcluded = Array.isArray(this.config.excludedDirs) ? this.config.excludedDirs : []
    if (legacyExcluded.length && legacyExcluded.every((name) => String(name).trim().toLowerCase() === 'downloads')) {
      this.config.excludedDirs = []
      try { await fs.writeFile(path.join(this.dataDir, 'config.json'), JSON.stringify(this.config, null, 2), { mode: 0o600 }) } catch { /* 写不进去也不影响本次运行 */ }
    }
    this.musicBrainzContact = this.config.musicBrainzContact || this.environmentContact
    this.config.roots = safeRootList(this.config.roots)
    const oldFile = path.join(this.dataDir, 'library-index.json')
    let stored
    if (this.sqlite) {
      let sqlite
      try { sqlite = await import('node:sqlite') }
      catch (error) {
        if (await exists(path.join(this.dataDir,'library.sqlite'))) throw error
      }
      if (sqlite) {
        this.database = new LibraryDatabase(this.dataDir, sqlite.DatabaseSync)
        stored = await this.database.load()
      }
    }
    this.index = stored ?? await legacyIndex(oldFile, this.index)
    if (this.index.version !== 1 || !Array.isArray(this.index.albums)) throw Error('旧索引格式错误，已保留原件')
    // 诊断报告单独存一份，不能只留在内存：重启或更新后设置页仍要能解释上次扫描。
    const savedScan = await readJson(path.join(this.dataDir, SCAN_REPORT_NAME), null)
    if (savedScan?.diagnostics) {
      this.scanStatus = {
        running: false,
        startedAt: savedScan.startedAt ?? null,
        finishedAt: savedScan.finishedAt ?? this.index.scannedAt ?? null,
        stopped: !!savedScan.stopped,
        error: savedScan.error ?? null,
        diagnostics: savedScan.diagnostics,
      }
    }
    // 上次扫描中途崩溃或被终止：主索引可能还是旧的，增量日志里已有部分新结果。
    // 只有日志比主索引新才合并，避免把以前残留的旧日志覆盖到已补全的索引上。
    let useJournal = true
    try {
      const [indexStat, journalStat] = await Promise.all([
        fs.stat(stored ? this.database.file : oldFile),
        fs.stat(path.join(this.dataDir, JOURNAL_NAME)),
      ])
      useJournal = journalStat.mtimeMs >= indexStat.mtimeMs
    } catch { /* 索引或日志不存在：有日志就尝试恢复 */ }
    if (stored?.interrupted) this.interruptedScan = stored.interrupted
    const recovered = useJournal ? await this.recoverFromJournal() : []
    if (recovered.length) {
      const byId = new Map((this.index.albums ?? []).map((album) => [album.id, album]))
      for (const album of recovered) byId.set(album.id, album)
      const albums = [...byId.values()]
      this.index = {
        version: 1,
        albums,
        roots: this.index.roots?.length ? this.index.roots : this.config.roots.map((root) => ({ path: root, status: 'online' })),
        scannedAt: this.index.scannedAt ?? null,
      }
      this.interruptedScan = {
        albums: albums.length,
        tracks: albums.reduce((total, album) => total + (album.tracks?.length ?? 0), 0),
        savedAt: null,
      }
    } else if (!stored && !this.index.albums?.length) {
      const checkpoint = await readJson(path.join(this.dataDir, 'library-index.partial.json'), null)
      if (checkpoint?.albums?.length) {
        this.index = checkpoint
        this.interruptedScan = {
          albums: checkpoint.albums.length,
          tracks: checkpoint.albums.reduce((total, album) => total + (album.tracks?.length ?? 0), 0),
          savedAt: checkpoint.savedAt ?? null,
        }
      }
    } else {
      // 索引已经完整、也没有中断日志：残留的空日志没有价值。
      try { await fs.rm(path.join(this.dataDir, JOURNAL_NAME), { force: true }) } catch { /* 忽略 */ }
    }
    if (this.index.version !== 1 || !Array.isArray(this.index.albums)) throw new Error('曲库索引版本或格式不受支持，已保留原文件')
    // 旧索引里的 WAV 标签可能是按 latin1 缓存的乱码；启动时在内存里修复，
    // 不重读 18 万个文件，下一次扫描落盘时自然写回正确文本。
    repairWavAlbums(this.index.albums)
    if (this.albumLayout === 'deep' && restoreFolderLayout(this.index, !!this.interruptedScan)) {
      // 只在旧目录卡片需要拆分时保留原始快照，首次启动无需访问音乐目录。
      const original = path.join(this.dataDir, 'library-index.json')
      const backup = path.join(this.dataDir, 'library-index.before-single-cards.json')
      try { await fs.copyFile(original, backup, fs.constants.COPYFILE_EXCL) }
      catch (error) { if (error.code !== 'EEXIST' && error.code !== 'ENOENT') throw error }
    }
    if (this.database && !stored) {
      try {
        if (this.interruptedScan) this.index.interrupted = this.interruptedScan
        await this.database.save(this.index, null, true)
        this.justMigrated = this.index.albums.length > 0
      } catch (error) {
        if (await exists(this.database.file)) throw error
        // Preserve the only good snapshot on migration failure.
        this.database = null
        this.migrationError = '曲库迁移失败，旧索引已保留。请检查可用空间和目录权限。'
        this.scanStatus.error = this.migrationError
      }
    }
    if (this.interruptedScan) this.scanStatus.stopped = true
    this.rules = validateRules(await readJson(path.join(this.dataDir, 'genre-rules.json'), DEFAULT_RULES))
    // 应用内编辑的专辑信息（只覆盖展示，不改音频文件）
    this.albumMeta = await readJson(path.join(this.dataDir, 'album-meta.json'), {})
    // 新歌自动核对的结果（只覆盖展示，不改音乐文件）
    this.trackMeta = await readJson(path.join(this.dataDir, 'track-meta.json'), {})
    this.metadataStatus = { running: false, checked: 0, updated: 0 }
    if (!(await exists(path.join(this.dataDir, 'genre-rules.json')))) await writeJsonAtomic(path.join(this.dataDir, 'genre-rules.json'), this.rules)
    await writeJsonAtomic(path.join(this.dataDir, 'config.json'), this.config)
    return this
  }

  /** 从增量日志恢复已扫描的专辑；坏行直接跳过，文件不存在返回空。 */
  async recoverFromJournal() {
    const file = path.join(this.dataDir, JOURNAL_NAME)
    try { await fs.access(file) } catch (error) { if (error.code === 'ENOENT') return []; throw error }
    const byId = new Map()
    const stream = createReadStream(file,{encoding:'utf8'})
    const lines = createInterface({ input:stream, crlfDelay:Infinity })
    for await (const line of lines) {
      if (!line.trim()) continue
      try {
        const entry = JSON.parse(line)
        const album = entry?.album
        if (album?.id && Array.isArray(album.tracks)) byId.set(album.id, album)
      } catch { /* 截断或损坏的行跳过 */ }
    }
    return [...byId.values()]
  }

  journalPath() {
    return path.join(this.dataDir, JOURNAL_NAME)
  }

  /** 缓冲若干专辑后一次性追加，避免每张专辑一个文件句柄。 */
  queueJournal(album) {
    if (!album) return this.journalChain ?? Promise.resolve()
    this.journalBuffer ??= []
    this.journalBuffer.push(`${JSON.stringify({ album })}\n`)
    if (this.journalBuffer.length < 32) return this.journalChain ?? Promise.resolve()
    return this.flushJournal()
  }

  flushJournal() {
    const lines = this.journalBuffer ?? []
    this.journalBuffer = []
    if (!lines.length) return this.journalChain ?? Promise.resolve()
    this.journalChain = (this.journalChain ?? Promise.resolve())
      .catch(() => {})
      .then(() => appendJournalLines(this.journalPath(), lines))
    return this.journalChain
  }

  saveIndex(dirty) {
    if (this.migrationError) return Promise.reject(Error(this.migrationError))
    if (this.database) {
      const index = this.index
      const byAlbum = dirty && this.catalogCache?.index === index ? this.catalogCache.byAlbum : null
      this.saveChain = this.saveChain.catch(() => {}).then(() => this.database.save(index, dirty, false, byAlbum))
      return this.saveChain
    }
    // 不再 structuredClone 整个索引（几十万首时会瞬时翻倍内存）。
    // 直接序列化成字符串再写盘：字符串是线性内存，且写入的是调用那一刻的内容。
    const text = JSON.stringify(this.index)
    this.saveChain = this.saveChain.catch(() => {}).then(() => writeTextAtomic(path.join(this.dataDir, 'library-index.json'), text))
    return this.saveChain
  }

  async saveScanReport() {
    const diagnostics = Array.isArray(this.scanStatus.diagnostics) ? this.scanStatus.diagnostics : []
    if (!diagnostics.length) return
    const report = {
      startedAt: this.scanStatus.startedAt ?? null,
      finishedAt: this.scanStatus.finishedAt ?? timestamp(),
      stopped: !!this.scanStatus.stopped,
      error: this.scanStatus.error ?? null,
      diagnostics,
    }
    await writeJsonAtomic(path.join(this.dataDir, SCAN_REPORT_NAME), report)
  }

  assertNoIntroductionImport() {
    if (this.migrationError) throw Object.assign(Error(this.migrationError), {status: 503})
    if (this.introductionImportRunning) throw Object.assign(new Error('正在写入 AI 整理的介绍，请完成后再操作'), { status: 409 })
    if (this.introductionReconcileRunning) throw Object.assign(new Error('正在重新核对旧介绍结果，请完成后再操作'), { status: 409 })
  }

  assertIntroductionExchangeIdle() {
    this.assertNoIntroductionImport()
    if (this.scanPromise || this.enrichPromise || this.introductionsPromise || this.creditsPromise || this.configUpdateCount) throw Object.assign(new Error('音乐库正在扫描或更新资料，请完成后再导入介绍'), { status: 409 })
  }

  introductionTask(options) {
    const task = createIntroductionTask(this.index.albums.filter((album) => this.config.roots.includes(album._root)), options)
    for (const album of task.albums) {
      this.introductionRevisionProofs.delete(album.expectedRevision)
      this.introductionRevisionProofs.set(album.expectedRevision, introductionEditionRevision(album))
    }
    while (this.introductionRevisionProofs.size > INTRODUCTION_HISTORY_LIMITS.revisions) this.introductionRevisionProofs.delete(this.introductionRevisionProofs.keys().next().value)
    return task
  }

  async reconcileIntroductions(result) {
    this.assertIntroductionExchangeIdle()
    this.introductionReconcileRunning = true
    try {
      const entries = validateReconciliationResult(result)
      await this.saveChain
      const albums = this.index.albums.filter((album) => this.config.roots.includes(album._root))
      const proofs = new Map(this.introductionRevisionProofs)
      const preliminary = reconcileIntroductionResult(albums, result, proofs)
      const unresolvedIds = new Set(preliminary.unresolved.map((entry) => entry.id))
      const wanted = new Set(entries.filter((entry) => entry.status === 'matched' && unresolvedIds.has(entry.id) && !proofs.has(entry.expectedRevision)).map((entry) => entry.expectedRevision))
      for (const [revision, edition] of await readIntroductionRevisionProofs(this.dataDir, wanted)) proofs.set(revision, edition)
      return reconcileIntroductionResult(albums, result, proofs)
    } finally { this.introductionReconcileRunning = false }
  }

  previewIntroductions(result, options) {
    this.assertIntroductionExchangeIdle()
    return previewIntroductionImport(this.index.albums.filter((album) => this.config.roots.includes(album._root)), result, options)
  }

  async importIntroductions(result, options) {
    this.assertIntroductionExchangeIdle()
    this.introductionImportRunning = true
    try {
      // Drain older writes, then validate the current records again. A preview
      // grants no write token: edits between preview and apply must conflict.
      await this.saveChain
      const preview = previewIntroductionImport(this.index.albums.filter((album) => this.config.roots.includes(album._root)), result, options)
      if (!preview.canApply) throw Object.assign(new Error(preview.counts.conflict ? '导入存在冲突，未写入任何条目' : '没有可写入的介绍'), { status: 409, preview })
      const next = structuredClone(this.index)
      const importedAt = timestamp()
      const batchId = randomUUID()
      const byId = new Map(next.albums.map((album) => [album.id, album]))
      for (const entry of preview.entries) {
        if (!['add', 'replace'].includes(entry.action)) continue
        const album = byId.get(entry.id)
        album.description = entry.description
        album.descriptionSource = { ...entry.sources[0], references: structuredClone(entry.sources), method: 'external-ai', importedAt, batchId }
        album.introduction = { status: 'matched', checkedAt: importedAt, method: 'external-ai' }
      }
      const backup = `library-index.before-introductions-${importedAt.replaceAll(':', '-')}-${batchId}.json`
      // Both files use private permissions and atomic rename. Never change the
      // in-memory library until a backup and the new index have been written successfully.
      if (this.database) await writeJsonAtomic(path.join(this.dataDir, backup), this.index, {compact:true})
      else await fs.copyFile(path.join(this.dataDir, 'library-index.json'),path.join(this.dataDir,backup),fs.constants.COPYFILE_EXCL)
      if (this.database) await this.database.save(next)
      else await writeJsonAtomic(path.join(this.dataDir, 'library-index.json'), next)
      this.index = next
      // A failed view notification cannot turn a committed import into a
      // reported failure and invite an unnecessary second write.
      try { this.onChange() } catch { /* The library API exposes the committed state. */ }
      return { ...preview, imported: preview.counts.add + preview.counts.replace, backup, library: this.snapshot() }
    } finally { this.introductionImportRunning = false }
  }

  async reloadRules() {
    const rules = validateRules(await readJson(path.join(this.dataDir, 'genre-rules.json'), DEFAULT_RULES))
    if (JSON.stringify(rules) !== JSON.stringify(this.rules)) {
      this.rules = rules
      this.onChange()
    }
  }

  /** Folder names become shelf categories; add any new one to the genre rules. */
  async ensureCategories(names) {
    const known = new Set(this.rules.genres.map(genre => genre.name))
    const missing = [...new Set(names)].filter(name => name && !known.has(name))
    if (!missing.length) return
    const next = { ...this.rules, genres: [...this.rules.genres] }
    // 超出规则文件容量时仍可按目录名生成临时列，避免写出下次启动无法读取的规则。
    const ids = new Set(this.rules.genres.map(genre => genre.id))
    for (const name of missing) {
      if (next.genres.length >= 1000) break
      const id = `cat-${hash(name).slice(0, 10)}`
      if (ids.has(id)) continue
      next.genres.push({ id, name, aliases: [] })
      ids.add(id)
    }
    if (next.genres.length === this.rules.genres.length) return
    await writeJsonAtomic(path.join(this.dataDir, 'genre-rules.json'), next)
    this.rules = next
  }

  async updateRules(value) {
    const rules = validateRules(value)
    const file = path.join(this.dataDir, 'genre-rules.json')
    if (await exists(file)) await fs.copyFile(file, `${file}.backup`)
    await writeJsonAtomic(file, rules)
    this.rules = rules
    this.onChange()
    return rules
  }

  async updateConfig(value) {
    this.assertNoIntroductionImport()
    this.configUpdateCount = (this.configUpdateCount ?? 0) + 1
    try {
      const next = { ...this.config }
      if (value.roots !== undefined) next.roots = safeRootList(value.roots)
      if (value.shelves !== undefined) {
        if (!Array.isArray(value.shelves) || value.shelves.length > 500) throw Object.assign(new Error('拆分规则格式不正确'), { status: 400 })
        const seen = new Set()
        const shelves = []
        for (const entry of value.shelves) {
          if (!entry || typeof entry !== 'object') throw Object.assign(new Error('拆分规则格式不正确'), { status: 400 })
          const root = typeof entry.root === 'string' ? entry.root.trim() : ''
          const raw = typeof entry.path === 'string' ? entry.path.trim() : ''
          if (!root || !next.roots.includes(root)) continue
          const normalized = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
          if (!normalized || normalized.split('/').includes('..') || path.isAbsolute(normalized)) continue
          const key = root + '\u0000' + normalized
          if (seen.has(key)) continue
          seen.add(key)
          shelves.push({ root, path: normalized })
        }
        next.shelves = shelves
      }
      if (value.roots !== undefined) {
        next.shelves = (next.shelves ?? []).filter((entry) => next.roots.includes(entry.root))
      }
      if (value.onlineEnabled !== undefined) {
        if (typeof value.onlineEnabled !== 'boolean') throw new Error('onlineEnabled 必须为布尔值')
        next.onlineEnabled = value.onlineEnabled
      }
      if (value.musicBrainzContact !== undefined) {
        if (typeof value.musicBrainzContact !== 'string' || value.musicBrainzContact.length > 500 || /[\r\n]/.test(value.musicBrainzContact)) throw new Error('MusicBrainz 联系方式必须是邮箱或项目网址')
        const contact = value.musicBrainzContact.trim()
        if (contact && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact) && !/^https?:\/\/\S+$/.test(contact)) throw new Error('请输入有效的联系邮箱或 http(s) 项目网址')
        next.musicBrainzContact = contact
      }
      if (value.watchLibrary !== undefined) {
        if (typeof value.watchLibrary !== 'boolean') throw Object.assign(Error('自动同步开关无效'),{status:400})
        next.watchLibrary = value.watchLibrary
      }
      if (value.autoScanOnStart !== undefined) {
        if (typeof value.autoScanOnStart !== 'boolean') throw Object.assign(new Error('启动自动扫描必须是布尔值'), { status: 400 })
        next.autoScanOnStart = value.autoScanOnStart
      }
      if (value.scanWorkers !== undefined) {
        const workers = Number(value.scanWorkers)
        if (!Number.isInteger(workers) || workers < 1 || workers > 8) throw Object.assign(new Error('扫描线程数只能是 1~8'), { status: 400 })
        next.scanWorkers = workers
      }
      if (value.grouping !== undefined) {
        if (!['folder', 'album', 'track'].includes(value.grouping)) throw Object.assign(new Error('分组方式只能是 folder、album 或 track'), { status: 400 })
        next.grouping = value.grouping
      }
      if (value.excludedDirs !== undefined) {
        if (!Array.isArray(value.excludedDirs) || value.excludedDirs.length > 50 || value.excludedDirs.some((name) => typeof name !== 'string' || !name.trim() || /[\\/]/.test(name))) throw Object.assign(new Error('排除目录必须是文件夹名数组'), { status: 400 })
        next.excludedDirs = value.excludedDirs.map((name) => name.trim())
      }
      if (value.foobarBaseUrl !== undefined) {
        if (!value.foobarBaseUrl) next.foobarBaseUrl = null
        else {
          const url = new URL(value.foobarBaseUrl)
          if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password || url.search || url.hash) throw new Error('foobar 仅允许本机 HTTP 地址，例如 http://127.0.0.1:8880')
          next.foobarBaseUrl = url.origin
        }
      }
      await writeJsonAtomic(path.join(this.dataDir, 'config.json'), next)
      const rootsChanged = value.roots !== undefined && JSON.stringify(next.roots) !== JSON.stringify(this.config.roots)
      this.config = next
      this.musicBrainzContact = next.musicBrainzContact || this.environmentContact
      if (value.shelves !== undefined || rootsChanged) this.onChange()
      if (rootsChanged || value.watchLibrary !== undefined || value.excludedDirs !== undefined) this.watcher?.start()
      return next
    } finally { this.configUpdateCount -= 1 }
  }

  /** 启动时是否值得自动扫一遍：索引够新就跳过，避免每次开程序都遍历整库。 */
  startWatching() { this.watcher?.close(); this.watcher = new LibraryWatch(this) }

  shouldAutoScan() {
    if (this.migrationError || !this.config.autoScanOnStart) return false
    if (this.interruptedScan) return true
    if (this.justMigrated) return false
    const scannedAt = Date.parse(this.index.scannedAt ?? '')
    if (!Number.isFinite(scannedAt)) return true
    const minInterval = Number(process.env.RHINE_AUTO_SCAN_MIN_INTERVAL_MS ?? 3_600_000)
    if (!Number.isFinite(minInterval) || minInterval <= 0) return true
    return Date.now() - scannedAt > minInterval
  }

  /** 轻量状态：进度、任务状态、计数；不包含任何专辑数据。 */
  state() {
    const catalog = this.catalog()
    const { albums, total: tracks } = catalog
    // 进度轮询只统计实际有卡片的列，规则或索引变化时才重新计算。
    if (catalog.countedRules !== this.rules || catalog.countedRevision !== this.revision) {
      const columns = new Set()
      for (const album of albums) columns.add(resolveGenre(album, this.rules))
      catalog.genreCount = columns.size
      catalog.countedRules = this.rules
      catalog.countedRevision = this.revision
    }
    return {
      revision: this.revision, sessionId: this.sessionId,
      interruptedScan: this.interruptedScan ?? null,
      counts: { albums: albums.length, tracks, genres: catalog.genreCount },
      scan: { ...this.scanStatus },
      polish: { ...(this.polishStatus ?? { running: false }) },
      metadata: { ...this.metadataStatus },
      onlineEnabled: !!this.config.onlineEnabled,
      scanWorkers: this.config.scanWorkers ?? 2,
      watchLibrary: !!this.config.watchLibrary,
      autoScanOnStart: !!this.config.autoScanOnStart,
      enrich: { ...this.enrichStatus },
      introductions: { ...this.introductionsStatus },
      credits: { ...this.creditsStatus },
    }
  }

  /** 单专辑的客户端视图（与快照里的一张专辑同形）。 */
  albumView(album, genreId, summary = false) {
    const resolved = genreId ?? resolveGenre(album, this.rules)
    const meta = this.albumMeta?.[album.id] ?? (album._previousAlbumId && this.albumMeta?.[album._previousAlbumId])
    const patch = {}
    if (meta) {
      if (typeof meta.title === 'string' && meta.title.trim()) patch.title = meta.title.trim()
      if (typeof meta.artist === 'string' && meta.artist.trim()) patch.artist = meta.artist.trim()
      if (Number.isFinite(meta.year) && meta.year > 0) patch.year = meta.year
    }
    return {
      id: album.id, title: album.title, artist: album.artist, year: album.year, discCount: album.discCount,
      description: album.descriptionSource?.url ? album.description : undefined, descriptionSource: album.descriptionSource?.url ? album.descriptionSource : undefined,
      localNote: album.localNote,
      introduction: album.introduction,
      genreId: resolved, rawGenres: unique([...(album._onlineGenres ?? []), ...(album._localGenres ?? [])]),
      folder: album.folder, root: album._root,
      coverUrl: album._cover ? `/api/artwork/${album.id}?v=${album._cover.version}` : undefined,
      trackCount: album.tracks?.length ?? 0,
      tracks: summary ? [] : (album.tracks ?? []).map((track) => ({
        id: track.id, title: track.title, artist: track.artist,
        trackNumber: track.trackNumber, discNumber: track.discNumber,
        duration: track.duration, format: track.format,
        browserPlayable: track.browserPlayable, audioUrl: track.audioUrl,
        codec: track.codec, bitsPerSample: track.bitsPerSample, sampleRate: track.sampleRate,
        bitrate: track.bitrate, numberOfChannels: track.numberOfChannels, lossless: track.lossless,
        localDecodable: true,
        ...(this.albumLayout === 'legacy' ? { decodedAudioUrl: '/api/decoded-audio/' + track.id } : {}),
      })),
      ...patch,
      producers: album.producers ?? [], offline: !!album.offline,
      creditsLookup: album.creditsLookup,
      online: album.online ?? { status: 'unqueried' },
    }
  }

  /** 与快照同结构，但专辑只带 trackCount，不含曲目数组。 */
  summarySnapshot() {
    return this.snapshot(true)
  }

  /** 全库曲目的轻量分页（搜索、抽屉、整列播放用），只带展示与播放必需字段。 */
  trackIndexPage(offset = 0, limit = 20000) {
    return this.catalog().page(offset, limit, 50000, (track, album) => ({
      id: track.id, albumId: album.id, title: track.title, artist: track.artist,
      trackNumber: track.trackNumber, discNumber: track.discNumber,
      duration: track.duration, format: track.format,
      browserPlayable: track.browserPlayable, audioUrl: track.audioUrl, localDecodable: true,
    }))
  }

  albumDetail(albumId) {
    const album = this.catalog().byAlbum.get(albumId)
    return album ? this.albumView(album) : null
  }

  /** 全库曲目搜索（服务端做，最多返回 limit 条）。 */
  searchTracks(query, limit = 300) {
    const needle = String(query ?? '').trim().toLocaleLowerCase()
    if (!needle) return []
    const found = []
    for (const album of this.index.albums) {
      if (!this.config.roots.includes(album._root)) continue
      const albumHit = album.title?.toLocaleLowerCase().includes(needle) || album.artist?.toLocaleLowerCase().includes(needle)
      for (const track of album.tracks ?? []) {
        if (track.title?.toLocaleLowerCase().includes(needle) || track.artist?.toLocaleLowerCase().includes(needle) || albumHit) {
          found.push({ id: track.id, albumId: album.id, title: track.title, artist: track.artist, album: album.title, duration: track.duration, format: track.format })
          if (found.length >= Math.max(1, Math.min(2000, Number(limit) || 300))) return found
        }
      }
    }
    return found
  }

  /** 某一列（流派）的曲目分页，用于按列懒加载。 */
  columnTracks(genreId, offset = 0, limit = 500) {
    const column = this.catalog().column(genreId, this.rules, this.revision, resolveGenre)
    return column.page(offset, limit, 5000, (track, album) => ({
      id: track.id, albumId: album.id, title: track.title, artist: track.artist,
      album: album.title, duration: track.duration, format: track.format,
    }))
  }

  catalog() {
    if (!this.catalogCache?.matches(this.index, this.config.roots)) {
      this.catalogCache = new LibraryIndex(this.index, this.config.roots)
    }
    return this.catalogCache
  }

  snapshot(summary = false, since) {
    const catalog = this.catalog()
    const delta = since !== undefined && since === this.scanDelta?.base ? this.scanDelta : null
    let views
    if (delta) {
      views = this.buildViews(catalog, summary, delta.reused)
      views.albumOrder = catalog.albums.map(album => album.id)
    } else {
      const key = summary ? 'summaryCache' : 'snapshotCache'
      const cache = this[key]
      if (cache?.catalog !== catalog || cache.rules !== this.rules) {
        this[key] = { catalog, rules: this.rules, views: this.buildViews(catalog, summary) }
      }
      views = this[key].views
    }
    // Task progress may change even when the catalog hasn't changed.
    return {
      version: 1, ...views, revision: this.revision, sessionId: this.sessionId,
      roots: this.config.roots.map((root) => this.index.roots.find((entry) => entry.path === root) ?? { path: root, status: 'unscanned' }),
      shelves: (this.config.shelves ?? []).map((entry) => ({ ...entry })),
      scan: { ...this.scanStatus }, polish: { ...(this.polishStatus ?? { running: false }) }, metadata: { ...this.metadataStatus }, onlineEnabled: !!this.config.onlineEnabled, scanWorkers: this.config.scanWorkers ?? 2, watchLibrary: !!this.config.watchLibrary, autoScanOnStart: !!this.config.autoScanOnStart, enrich: { ...this.enrichStatus },
      introductions: { ...this.introductionsStatus },
      credits: { ...this.creditsStatus },
    }
  }

  buildViews(catalog, summary, reused) {
    const counts = new Map()
    const generated = new Map()
    const albums = []
    for (const album of catalog.albums) {
      const genreId = resolveGenre(album, this.rules)
      counts.set(genreId, (counts.get(genreId) ?? 0) + 1)
      if (genreId.startsWith('source-')) generated.set(genreId, { id: genreId, name: album._folderCategory ?? album._onlineGenres?.[0] ?? album._localGenres?.[0] ?? album.rawGenres[0] })
      if (!reused?.has(album)) albums.push(this.albumView(album, genreId, summary))
    }
    const genres = [...this.rules.genres, ...generated.values()].filter((genre) => counts.has(genre.id)).map((genre) => ({ ...genre, albumCount: counts.get(genre.id) ?? 0 }))
    catalog.genreCount = counts.size
    catalog.countedRules = this.rules
    catalog.countedRevision = this.revision
    return { albums, genres }
  }

  async scan({ roots, stateOnly = false, mode = 'check' } = {}) {
    this.assertNoIntroductionImport()
    if (this.scanPromise) {
      await this.scanPromise
      return stateOnly ? this.state() : this.snapshot()
    }
    const beforeScan = this.index
    const changes = this.watcher?.take(mode === 'quick' && roots === undefined && !this.interruptedScan)
    if (changes?.size === 0) {
      this.watcher.trusted = true
      return stateOnly ? this.state() : this.snapshot()
    }
    clearTimeout(this.releaseParsers)
    const watchVersion = this.watcher?.version
    this.rebuild = mode === 'rebuild'
    this.scanStatus = { running: true, stopping: false, startedAt: timestamp(), progress: { phase: 'walk', done: 0, total: 0 } }
    this.journalBuffer = []
    this.journalChain = Promise.resolve()
    this.scanStopped = false
    this.scanAbort = new AbortController()
    const base = this.sessionId + '/' + this.revision
    const originalRules = this.rules
    const reused = new WeakSet()
    this.scanPromise = (async () => {
      try {
        if (this.database && this.interruptedScan) {
          this.index.interrupted = this.interruptedScan
          await this.saveIndex()
        }
        try { await fs.rm(this.journalPath(), { force: true }) } catch { /* 旧日志清不掉也不影响本次 */ }
        if (roots !== undefined) await this.updateConfig({ roots })
        await this.reloadRules()
        const nextAlbums = []
        const nextRoots = []
        const diagnostics = []
        for (const root of this.config.roots) {
          const previous = this.index.albums.filter((album) => album._root === root)
          const rootStartedAt = Date.now()
          if (changes && !changes.has(root)) {
            for (const album of previous) { reused.add(album); nextAlbums.push(album) }
            nextRoots.push(this.index.roots.find(r=>r.path===root) ?? {path:root,status:'online'})
            continue
          }
          const scope = changes ? changedScope(root, changes.get(root), artworkDirs) : null
          if (this.scanAbort?.signal.aborted) {
            for (const album of previous) nextAlbums.push({ ...album, offline: !!album.offline })
            nextRoots.push({ path: root, status: 'online' })
            diagnostics.push({ path: root, status: 'online', aborted: true, albums: previous.length, tracks: previous.reduce((total, album) => total + (album.tracks?.length ?? 0), 0), folders: 0, skipped: [], skippedTotal: 0, unreadable: [], unreadableTotal: 0, unknownExtensions: [], durationMs: Date.now() - rootStartedAt })
            continue
          }
          try {
            const stat = await fs.stat(root)
            if (!stat.isDirectory()) throw new Error('根目录不是文件夹')
            // On cold scans parse completed directories while the walker enumerates
            // siblings. Only publish the replacement once enumeration succeeds.
            const folderStats = new Map()
            const folderConcurrency = Math.max(1, Math.min(16, Number(process.env.RHINE_FOLDER_CONCURRENCY || (root.startsWith('\\\\') ? 2 : this.config.scanWorkers * 2 || 4))))
            const pendingReads = new Set()
            const cold = this.database && this.albumLayout === 'deep' && !previous.length
            let failure
            const scheduleEntries = async entries => {
              for (const entry of entries) {
                while (pendingReads.size >= folderConcurrency) await Promise.race(pendingReads)
                if (failure || this.scanAbort.signal.aborted) break
                const task = this.readAlbum(root,entry,null,null,folderStats,reused).then(async album=>{
                  entry.parsed = album
                  setFolderIdentity(album)
                  await this.queueJournal(album)
                }).catch(error=>{ failure ??= error }).finally(()=>pendingReads.delete(task))
                pendingReads.add(task)
              }
            }
            let walk
            try { walk = await walkAlbums(root, new Set(this.config.excludedDirs ?? []), this.scanAbort?.signal, (count) => {
              this.scanStatus.progress = { phase: 'walk', done: count, total: 0, folders: count }
            }, this.albumLayout, scope, cold ? scheduleEntries : null)
            } finally { await Promise.all(pendingReads) }
            if (failure) throw failure
            if (walk.unreadableTotal) throw Object.assign(Error('部分子目录不可读，已保留该音乐库原有记录'),{code:'EACCES'})
            const folders = walk.folders
            const totalTracks = folders.reduce((total, folder) => total + folder.tracks.length, 0)
            this.scanStatus.progress = { phase: 'read', done: 0, total: totalTracks }
            const previousById = this.catalog().byAlbum
            const previousByFolder = new Map()
            if (this.albumLayout === 'legacy') for (const album of previous) {
              const key = album.folder
              if (!key) continue
              const list = previousByFolder.get(key)
              if (list) list.push(album)
              else previousByFolder.set(key, [album])
            }
            const categories = new Set(folders.filter(entry => entry.folder !== root).map(entry => categoryOf(root, entry.folder)))
            await this.ensureCategories([...categories])
            const grouping = ['album', 'track'].includes(this.config.grouping) ? this.config.grouping : 'folder'
            // 「一首一个文件夹」的曲库里，逐文件夹串行读完全等不到并行：
            // 每个文件夹都要 readdir + stat，机械盘上是几十毫秒。这里按文件夹并发。
            const readFolders = new Array(folders.length)
            let folderCursor = 0
            const signal = this.scanAbort?.signal
            const folderWorker = async () => {
              for (;;) {
                if (signal?.aborted) return
                const position = folderCursor++
                if (position >= folders.length) return
                const folder = folders[position]
                if (folder.parsed) {
                  readFolders[position] = folder.parsed
                  this.scanStatus.progress.done += folder.tracks.length
                  continue
                }
                const old = previousById.get(albumEntryId(folder))
                if (!this.rebuild) {
                  if (old && old.tracks.length === folder.tracks.length) {
                    // Directory mtime does not change on in-place tag edits.
                    const byPath = old.tracks.length > 1 ? new Map(old.tracks.map(t=>[t._path,t])) : null
                    for (const file of folder.tracks) {
                      abortIfNeeded(signal)
                      const track = byPath ? byPath.get(file) : old.tracks[0]
                      if (!track || track._path !== file) { folder.changed = true; break }
                      const info = await fs.stat(file)
                      if (track._fingerprint !== String(info.size)+':'+info.mtimeMs) { folder.changed = true; break }
                    }
                  }
                }
                readFolders[position] = await this.readAlbum(
                  root, folder,
                  old,
                  previousByFolder.get(folder.folder), folderStats, reused,
                )
                // 增量日志：只追加这一张专辑，不再周期性重写整份索引。
                const album = readFolders[position]
                if (this.albumLayout === 'deep' && !reused.has(album)) setFolderIdentity(album)
                // Cached albums already exist in the committed index. After an
                // interruption some may only exist in the previous journal.
                if ((!this.database && this.interruptedScan) || !reused.has(album)) await this.queueJournal(album)
              }
            }
            const workers = await Promise.allSettled(Array.from({ length: Math.min(folderConcurrency, folders.length) }, folderWorker))
            const rejected = workers.find(result=>result.status==='rejected')
            if (rejected) throw rejected.reason
            const splitCards = []
            const scannedAlbums = []
            for (let position = 0; position < folders.length; position += 1) {
              const album = readFolders[position]
              if (!album) continue
              if (this.albumLayout === 'deep' || reused.has(album)) {
                scannedAlbums.push(album)
                continue
              }
              const cards = groupLegacyFolder(album, grouping, categoryOf(root, folders[position].folder))
              // 一个文件夹拆成了多张卡片：说明文件夹里混着不同专辑，封面要各用各的。
              const split = cards.length > 1 || cards.some((card) => card.tracks.length < album.tracks.length)
              for (const card of cards) {
                scannedAlbums.push(card)
                if (split) splitCards.push(card)
              }
              readFolders[position] = undefined
            }
            // 封面要再读一次文件，机械盘上串行会拖出几十秒；这里按小并发池跑。
            const coverConcurrency = Math.max(1, Math.min(16, Number(process.env.RHINE_COVER_CONCURRENCY || 6)))
            let coverCursor = 0
            await Promise.all(Array.from({ length: Math.min(coverConcurrency, splitCards.length) }, async () => {
              for (;;) {
                if (signal?.aborted) return
                const index = coverCursor++
                if (index >= splitCards.length) return
                try { await this.ensureAlbumCover(splitCards[index], true) } catch { /* 封面失败不影响曲库 */ }
              }
            }))
            let rootAlbums = scannedAlbums
            if (scope && !signal?.aborted) {
              const kept = previous.filter(album => !scope.includes(album.folder))
              for (const album of kept) reused.add(album)
              rootAlbums = mergeFolderOrder(kept, scannedAlbums)
            }
            if (signal?.aborted) {
              // 中途终止：已扫到的覆盖旧数据，没扫到的继续沿用上次结果。
              const scannedIds = new Set(scannedAlbums.map((album) => album.id))
              const kept = previous.filter((album) => !scannedIds.has(album.id))
              rootAlbums = kept.concat(scannedAlbums)
            }
            if (mode === 'quick' && (previous.length >= 100 && rootAlbums.length < previous.length / 2 ||
                previous.reduce((count,a)=>count+a.tracks.length,0) >= 1000 &&
                rootAlbums.reduce((count,a)=>count+a.tracks.length,0) < previous.reduce((count,a)=>count+a.tracks.length,0)/2))
              throw Error('检测到大量文件消失，已保留索引。请确认磁盘连接后执行检查音乐库。')
            for (const album of rootAlbums) nextAlbums.push(album)
            nextRoots.push({ path: root, status: 'online' })
            diagnostics.push({
              path: root,
              status: 'online',
              albums: rootAlbums.length,
              tracks: rootAlbums.reduce((total, album) => total + (album.tracks?.length ?? 0), 0),
              folders: walk.visitedFolders,
              skipped: walk.skipped,
              skippedTotal: walk.skippedTotal,
              unreadable: walk.unreadable,
              unreadableTotal: walk.unreadableTotal,
              unknownExtensions: walk.unknownExtensions,
              durationMs: Date.now() - rootStartedAt,
            })
          } catch (error) {
            if (this.scanAbort?.signal.aborted || error?.name === 'AbortError') {
              // 终止不是目录故障：保留上一次的完整结果，不要把它标成离线。
              nextRoots.push({ path: root, status: 'online' })
              for (const album of previous) nextAlbums.push({ ...album, offline: !!album.offline })
              diagnostics.push({
                path: root, status: 'online', aborted: true,
                albums: previous.length,
                tracks: previous.reduce((total, album) => total + (album.tracks?.length ?? 0), 0),
                folders: 0, skipped: [], skippedTotal: 0, unreadable: [], unreadableTotal: 0, unknownExtensions: [], durationMs: Date.now() - rootStartedAt,
              })
            } else {
              nextRoots.push({ path: root, status: 'offline', error: error.message, code: error.code })
              for (const album of previous) nextAlbums.push({ ...album, offline: true })
              diagnostics.push({ path: root, status: 'offline', error: error.message, code: error.code, albums: 0, tracks: 0, durationMs: Date.now() - rootStartedAt })
            }
          }
        }
        // A concurrent online request may have updated the prior objects.
        const currentById = this.catalog().byAlbum
        for (const album of nextAlbums) {
          if (reused.has(album)) continue
          const current = currentById.get(album.id)
          if (current?.online?.checkedAt && (!album.online?.checkedAt || current.online.checkedAt > album.online.checkedAt)) {
            album.online = current.online
            album._onlineGenres = current._onlineGenres
            album.description = current.description
            album.descriptionSource = current.descriptionSource
            album.producers = uniqueProducers([...(album.producers ?? []).filter((person) => person.source !== 'MusicBrainz'), ...current.producers.filter((person) => person.source === 'MusicBrainz')])
          }
          if (current?.introduction?.checkedAt && current.title === album.title && current.artist === album.artist && current.year === album.year && (!album.introduction?.checkedAt || current.introduction.checkedAt > album.introduction.checkedAt)) {
            album.introduction = current.introduction
            album.description = current.description
            album.descriptionSource = current.descriptionSource
          }
          if (current?.creditsLookup?.checkedAt && creditsIdentity(current) === creditsIdentity(album) && (!album.creditsLookup?.checkedAt || current.creditsLookup.checkedAt >= album.creditsLookup.checkedAt)) {
            album.creditsLookup = current.creditsLookup
            album.producers = uniqueProducers([...(album.producers ?? []).filter((person) => person.source !== 'QQ Music'), ...(current.producers ?? []).filter((person) => person.source === 'QQ Music')])
          }
        }
        const stopped = !!this.scanAbort?.signal.aborted
        this.index = { version: 1, albums: nextAlbums, roots: nextRoots, scannedAt: timestamp() }
        // 先确保增量日志落盘。终止时不再序列化几十万首的整份索引：
        // 下一次启动会把日志合并进主索引，已扫到的进度不会丢。
        await this.flushJournal()
        if (!stopped) {
          const dirty = this.database && !this.interruptedScan
            ? new Set(nextAlbums.filter(album => !reused.has(album)).map(album => album.id)) : undefined
          await this.saveIndex(dirty)
          try { await fs.rm(this.journalPath(), { force: true }) } catch { /* 保留也不影响下次扫描 */ }
          if (this.watcher?.active && this.watcher.version === watchVersion && !this.watcher.failed && nextRoots.every(r=>r.status==='online')) this.watcher.trusted = true
          this.justMigrated = false
          this.interruptedScan = undefined
          try { await fs.unlink(path.join(this.dataDir, 'library-index.partial.json')) } catch { /* 没有就算了 */ }
          this.scanStatus.finishedAt = timestamp()
        } else {
          this.scanStatus.stopped = true
          this.scanStatus.finishedAt = timestamp()
          this.interruptedScan = {
            albums: nextAlbums.length,
            tracks: nextAlbums.reduce((total, album) => total + (album.tracks?.length ?? 0), 0),
            savedAt: null,
          }
        }
        if (stopped && this.database) {
          // The walker may have stopped before returning its partially parsed entries.
          const completed = await this.recoverFromJournal()
          if (completed.length) {
            const byId = new Map(nextAlbums.map(a=>[a.id,a]))
            for (const album of completed) byId.set(album.id,album)
            this.index.albums = [...byId.values()]
            this.interruptedScan.albums = byId.size
            this.interruptedScan.tracks = this.index.albums.reduce((n,a)=>n+a.tracks.length,0)
          }
          this.index.interrupted = this.interruptedScan
          await this.saveIndex()
        }
        this.scanStatus.diagnostics = diagnostics
        try { await this.saveScanReport() } catch { /* 诊断落盘失败不影响曲库 */ }
      } catch (error) {
        if (this.database) this.index = beforeScan
        this.scanStatus.error = error.message
        this.scanStatus.finishedAt ??= timestamp()
        try { await this.saveScanReport() } catch { /* 诊断落盘失败不影响曲库 */ }
      } finally {
        this.scanStatus.running = false
        this.scanStatus.stopping = false
        this.scanPromise = null
        // Share the worker pool across copy bursts but not a whole listening session.
        if (this.metadataPool) {
          this.releaseParsers = setTimeout(() => {
            if (!this.scanPromise && !this.metadataPool?.pending.size) void this.closeParsers()
          },30000)
          this.releaseParsers.unref()
        }
        const canReuse = !this.scanStatus.error && !this.scanStatus.stopped &&
          this.rules === originalRules && base === this.sessionId + '/' + this.revision
        // A verification with no differences must not invalidate the catalog,
        // hydrated track list, selection, or trigger a full summary download.
        const same = this.database && canReuse && !this.interruptedScan &&
          beforeScan.albums.length === this.index.albums.length &&
          this.index.albums.every((album,i)=>album === beforeScan.albums[i]) &&
          JSON.stringify(beforeScan.roots) === JSON.stringify(this.index.roots)
        if (same) {
          beforeScan.scannedAt = this.index.scannedAt
          delete beforeScan.interrupted
          this.index = beforeScan
          this.database.loaded = beforeScan
        } else this.onChange()
        if (canReuse && !same) this.scanDelta = { base, reused }
      }
    })()
    await this.scanPromise
    return stateOnly ? this.state() : this.snapshot()
  }

  /** 终止正在进行的扫描：已扫到的曲目保留，稍后可以继续。 */
  async stopScan() {
    if (!this.scanPromise || !this.scanStatus.running) return this.state()
    this.scanStopped = true
    this.scanStatus.stopping = true
    this.scanAbort?.abort()
    // 解析 worker 里的 parseFile 不响应 abort；直接停掉线程，
    // 让卡在某个文件上的读取立刻结束。下一次扫描会重新建池。
    try {
      const pool = this.metadataPool
      this.metadataPool = null
      await pool?.close()
    } catch { /* 线程本来就没起来 */ }
    try {
      await this.scanPromise
    } catch { /* 扫描收尾的异常已经记在 scanStatus.error */ }
    return this.state()
  }

  /**
   * 核对需要补全的曲目：缺年份 / 缺专辑 / 歌手是英文写法。
   * 每轮最多处理 30 首，核对过的打上 checkedAt 不再重复查询。
   * 结果写进 track-meta.json（只覆盖展示，不改音频文件）。
   */
  /**
   * 只核对本次扫描新增的曲目：查缺补漏（年份、专辑、英文歌手名）。
   * 结果写入 track-meta.json 覆盖层，不改音频文件；核对过的记 checkedAt 不再重查。
   */
  /**
   * 手动「补全资料」：先按需核对每首歌的歌手/专辑/年份，再补在线流派与制作信息。
   * 和扫描分开跑，扫描本身只负责把文件变成曲库。
   */
  async polish({ albumIds, limit = 400, recheckComplete = false, includeIntroduction = false } = {}) {
    this.assertNoIntroductionImport()
    if (this.polishPromise) return this.polishPromise
    this.polishAbort = new AbortController()
    const signal = this.polishAbort.signal
    this.polishStatus = { running: true, stage: "metadata", checked: 0, updated: 0, stopping: false, startedAt: timestamp() }
    this.polishPromise = (async () => {
      try {
        this.polishStatus.stage = "metadata"
        await this.verifyNewTracks({ previousIndex: { albums: [] }, limit, albumIds, signal })
        this.polishStatus.checked = this.metadataStatus?.checked ?? 0
        this.polishStatus.updated = this.metadataStatus?.updated ?? 0
        this.polishStatus.stage = "online"
        if (this.config.onlineEnabled) await this.enrich({ albumIds, recheckComplete, includeIntroduction, signal })
        this.polishStatus.onlineCompleted = this.enrichStatus?.completed ?? 0
        this.polishStatus.stage = "done"
      } catch (error) {
        if (signal.aborted) this.polishStatus.stopped = true
        else this.polishStatus.error = error.message
      } finally {
        this.polishStatus.running = false
        this.polishStatus.stopping = false
        this.polishStatus.finishedAt = timestamp()
        this.polishAbort = null
        this.polishPromise = null
        this.onChange()
      }
      return this.snapshot()
    })()
    return this.polishPromise
  }

  stopPolish() {
    if (!this.polishPromise) return this.snapshot()
    this.polishStatus = { ...this.polishStatus, stopping: true }
    this.polishAbort?.abort()
    this.onChange()
    return this.snapshot()
  }

  async verifyNewTracks({ previousIndex, limit = 40, albumIds, signal } = {}) {
    if (this.metadataPromise) return this.metadataPromise
    const known = new Set(
      (previousIndex?.albums ?? []).flatMap((album) => album.tracks.map((track) => track.relativePath)),
    )
    const fresh = (this.index.albums ?? [])
      .filter((album) => !albumIds || albumIds.includes(album.id))
      .flatMap((album) => album.tracks)
      .filter((track) => !known.has(track.relativePath) && !this.trackMeta?.[track.id]?.checkedAt)
      .slice(0, limit)
    if (!fresh.length) return null

    this.metadataStatus = { running: true, checked: 0, updated: 0 }
    this.metadataPromise = (async () => {
      const next = { ...(this.trackMeta ?? {}) }
      let updated = 0
      for (const track of fresh) {
        if (signal?.aborted) break
        this.metadataStatus.checked += 1
        let suggestion = null
        try {
          suggestion = await lookupTrack({ title: track.title, artist: track.artist, album: track._common?.album })
        } catch {
          suggestion = null
        }
        const patch = suggestion
          ? buildPatch({ year: track._common?.year, album: track._common?.album, artist: track.artist }, suggestion)
          : {}
        next[track.id] = { ...(next[track.id] ?? {}), ...patch, checkedAt: timestamp() }
        if (Object.keys(patch).length) updated += 1
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
      this.metadataStatus.running = false
      this.metadataStatus.updated = updated
      this.trackMeta = next
      await writeJsonAtomic(path.join(this.dataDir, 'track-meta.json'), next)
      this.metadataPromise = null
      if (updated) await this.scan()
      return this.snapshot()
    })()
    return this.metadataPromise
  }

  async closeParsers() {
    clearTimeout(this.releaseParsers)
    const pool = this.metadataPool
    this.metadataPool = null
    await pool?.close()
  }

  /** 按当前设置解析标签：1 线程时直接在主线程跑，>1 时走 worker 池。 */
  async parseMetadata(file, options) {
    // 终止后不要再新建解析池：否则正在排队的 readOne 会在 close 之后
    // 把新池拉起来，stopScan 仍要等它读完。
    if (this.scanStatus?.running && this.scanAbort?.signal.aborted) throw SCAN_ABORTED
    const size = Math.max(1, Math.min(8, Number(this.config?.scanWorkers ?? 2)))
    // 自定义解析器无法传给 worker，必须保留调用方提供的标签解析逻辑。
    if (this.parseFile !== parseFile) return readMetadata(file, options, this.parseFile.bind(this))
    if (size <= 1) return readMetadata(file, options)
    if (!this.metadataPool || this.metadataPool.size !== size) {
      // 先发布新池，避免并发读首批文件时每首各起一组 worker。
      const previous = this.metadataPool
      this.metadataPool = new MetadataPool(size, readMetadata)
      await Promise.all([this.metadataPool.ensure(), previous?.close()])
    }
    return this.metadataPool.parse(file, options)
  }

  /**
   * 分组后确定封面。一张专辑只付一次读取成本。
   * preferEmbedded=true 表示这张卡片是从大文件夹里拆出来的（同文件夹里有别的专辑），
   * 这时文件夹里的封面图往往属于其中某一张，应该改用曲目自己的内嵌封面。
   */
  async ensureAlbumCover(album, preferEmbedded = false) {
    if (!album || !album.tracks?.length) return
    if (album._cover && !preferEmbedded) return
    for (const track of album.tracks.slice(0, 2)) {
      try {
        const metadata = await this.parseMetadata(track._path, { duration: true, skipCovers: false })
        const common = metadata.common ?? {}
        const picture = common.picture?.find((image) => /front/i.test(image.type ?? '')) ?? common.picture?.[0]
        if (!picture?.data?.length || picture.data.length >= 30 * 1024 * 1024) continue
        const mime = picture.format === 'image/jpg' ? 'image/jpeg' : picture.format
        const extension = ({ 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' })[mime]
        if (!extension) continue
        const version = hash(picture.data)
        const target = path.join(this.dataDir, 'artwork', `${version}${extension}`)
        await fs.mkdir(path.dirname(target), { recursive: true })
        if (!(await exists(target))) await fs.writeFile(target, picture.data, { mode: 0o600 })
        // 相对路径写进索引：数据目录被拷贝/移动后仍然指向自己的 artwork 缓存。
        album._cover = { path: path.join('artwork', path.basename(target)), mime, version, embedded: true }
        return
      } catch { /* 单首失败就试下一首 */ }
    }
  }

  async readAlbum(root, entry, previous, previousFolderAlbums, folderStats = new Map(), reused) {
    abortIfNeeded(this.scanAbort?.signal)
    const id = albumEntryId(entry)
    const titleFor = (albumTracks) => entry.singleFile
      ? singleTitle(albumTracks[0])
      : folderName(entry.folder)
    const upgradeTrackVersion = (track) => track?._metadataVersion === METADATA_VERSION || !COMPATIBLE_METADATA_VERSIONS.has(track?._metadataVersion)
      ? track
      : { ...track, _metadataVersion: METADATA_VERSION }
    // 整张专辑的快速路径：文件夹没有被改动（mtime 相同）且文件清单一致时，
    // 直接复用上次解析结果，连逐首 stat 都省掉——机械盘上这是数量级的差别。
    // 无论首扫还是重扫都记下文件夹 mtime：首扫省这一次 stat 会让下一次扫描
    // 永远匹配不上，白白重读整库。每个文件夹一次 stat，相对整库文件数可以忽略。
    abortIfNeeded(this.scanAbort?.signal)
    let folderMtime
    try {
      // Loose singles share a parent. Reuse one pending stat per parent per scan.
      if (entry.singleFile && !folderStats.has(entry.folder)) {
        folderStats.set(entry.folder, fs.stat(entry.folder))
      }
      folderMtime = (await (entry.singleFile ? folderStats.get(entry.folder) : fs.stat(entry.folder))).mtimeMs
    } catch {
      folderMtime = undefined
    }
    abortIfNeeded(this.scanAbort?.signal)
    const filesSignature = hash(entry.tracks.map((file) => path.basename(file)).join('\n'))
    // 外部图片可以原地替换，子目录变化也不一定更新上级目录时间。
    const fileArtwork = async file => {
      if (!file) return undefined
      try {
        const stat = await fs.stat(file)
        if (!stat.isFile() || !stat.size) return undefined
        return { path: file, mime: imageMime(file), version: hash(`${file}:${stat.size}:${stat.mtimeMs}`), embedded: false }
      } catch { return undefined }
    }
    const primary = await fileArtwork(entry.cover)
    // 已有内嵌图时不访问低优先级文件。首次扫描同样等到确认缺图再读候选图。
    const checkFallback = !primary && previous?._coverProbed === 2 && !previous._cover?.embedded
    const fallback = checkFallback ? await fileArtwork(entry.fallbackCover) : undefined
    const coverMatchesEntry = album => {
      if (album?._coverProbed !== 2) return false
      if (primary) return album._cover?.version === primary.version
      if (album._cover?.embedded) return true
      return album._cover?.version === fallback?.version
    }
    // 分组模式下同一文件夹会对应多张卡片，所以按文件夹合并出完整曲目列表再判断。
    if (!this.rebuild && !entry.changed && !entry.singleFile && previousFolderAlbums?.length && (previousFolderAlbums.length > 1 || !previous) && folderMtime !== undefined) {
      const sample = previousFolderAlbums[0]
      const signatureMatches = sample._filesSignature === filesSignature &&
        (sample._folderTrackCount ?? sample.tracks?.length ?? -1) === entry.tracks.length
      const mtimeMatches = typeof sample._folderMtime === 'number' &&
        Math.abs(sample._folderMtime - folderMtime) < 1
      if (signatureMatches && mtimeMatches && coverMatchesEntry(sample)) {
        const seen = new Set()
        const merged = []
        for (const album of previousFolderAlbums) {
          for (const track of album.tracks ?? []) {
            if (seen.has(track._path)) continue
            seen.add(track._path)
            merged.push({ ...track, albumId: id })
          }
        }
        if (merged.length === entry.tracks.length && !merged.some(needsDffRepair)) {
          const album = {
            ...sample,
            offline: false,
            title: titleFor(merged),
            tracks: merged.map(upgradeTrackVersion),
            _folderMtime: folderMtime,
            _filesSignature: filesSignature,
            _folderTrackCount: entry.tracks.length,
          }
          repairWavAlbum(album)
          return album
        }
      }
    }
    if (
      previous && !this.rebuild && !entry.changed &&
      (this.albumLayout !== 'legacy' || previous.tracks.every(t=>COMPATIBLE_METADATA_VERSIONS.has(t._metadataVersion))) &&
      folderMtime !== undefined &&
      typeof previous._folderMtime === 'number' &&
      Math.abs(previous._folderMtime - folderMtime) < 1 &&
      previous._filesSignature === filesSignature &&
      coverMatchesEntry(previous) &&
      Array.isArray(previous.tracks) &&
      previous.tracks.length === entry.tracks.length && !previous.tracks.some(needsDffRepair)
    ) {
      // A previously grouped card can be shared with the next generation
      // only when its folder, layout, and tag schema are still identical.
      if (reused && this.albumLayout === 'deep' && !previous.offline &&
          previous._root === root && previous.title === titleFor(previous.tracks) &&
          previous._folderCategory === categoryOf(root, entry.folder) &&
          previous.tracks.every(track => track.albumId === id && track._metadataVersion === METADATA_VERSION)) {
        reused.add(previous)
        return previous
      }
      const album = {
        ...previous,
        offline: false,
        title: titleFor(previous.tracks),
        tracks: previous.tracks.map((track) => {
          const upgraded = upgradeTrackVersion(track)
          return { ...upgraded, albumId: id }
        }),
        _folderMtime: folderMtime,
        _filesSignature: filesSignature,
        _folderTrackCount: entry.tracks.length,
      }
      repairWavAlbum(album)
      return album
    }
    let cover = primary
    const storePicture = async (common) => {
      const images = (common.picture ?? []).filter(image => image?.data?.length && image.data.length < 30 * 1024 * 1024 &&
        ['image/jpg', 'image/jpeg', 'image/png', 'image/webp'].includes(image.format))
      const picture = images.find(image => /front/i.test(image.type ?? '')) ?? images[0]
      if (!picture) return null
      const mime = picture.format === 'image/jpg' ? 'image/jpeg' : picture.format
      const extension = ({ 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' })[mime]
      const version = hash(picture.data)
      const target = path.join(this.dataDir, 'artwork', `${version}${extension}`)
      await fs.mkdir(path.dirname(target), { recursive: true })
      if (!(await exists(target))) await fs.writeFile(target, picture.data, { mode: 0o600 })
      return { path: target, mime, version, embedded: true }
    }
    const tracks = []
    const results = new Array(entry.tracks.length)
    let cursor = 0
    const previousByPath = new Map()
    for (const track of previous?.tracks ?? []) previousByPath.set(track._path, track)

    // 每首歌的读取互相独立，按小并发池跑，避免几万首时完全串行
    const readOne = async (file, wantsCover) => {
      abortIfNeeded(this.scanAbort?.signal)
      if (this.scanStatus?.progress?.phase === 'read') this.scanStatus.progress.done += 1
      const stat = await fs.stat(file)
      abortIfNeeded(this.scanAbort?.signal)
      const fingerprint = `${stat.size}:${stat.mtimeMs}`
      const old = this.rebuild ? undefined : previousByPath.get(file)
      const trackId = `track-${hash(file)}`
      const override = this.trackMeta?.[trackId]
      const applyOverride = (track) => {
        if (!override) return track
        if (override.artist) track.artist = override.artist
        if (override.album) {
          track._tagAlbum ??= track._common.album ?? ''
          track._common.album = override.album
        }
        if (Number.isFinite(override.year)) track._common.year = override.year
        return track
      }
      const needsEmbeddedCover = wantsCover && !old?._embeddedCover && !old?._coverChecked
      if (old?._fingerprint === fingerprint && COMPATIBLE_METADATA_VERSIONS.has(old._metadataVersion) && !needsEmbeddedCover && !needsDffRepair(old)) {
        const cached = old._metadataVersion === METADATA_VERSION && old.albumId === id ? old : { ...old, albumId: id, _metadataVersion: METADATA_VERSION }
        repairWavTrack(cached)
        return { track: applyOverride(cached), embedded: old._embeddedCover }
      }
      let metadata
      let metadataError
      try { metadata = await this.parseMetadata(file, { duration: true, skipCovers: !wantsCover }) }
      catch (error) { metadataError = error.message; metadata = { common: {}, format: {} } }
      abortIfNeeded(this.scanAbort?.signal)
      // WAV 的 INFO 标签没有编码声明：先修 GBK/latin1 误读，再进入字段映射。
      if (path.extname(file).toLowerCase() === '.wav') repairWavMetadata(metadata)
      const common = metadata.common ?? {}
      const embedded = wantsCover ? await storePicture(common) : null
      const extension = path.extname(file).toLowerCase()
      const discPrefix = path.basename(file).match(/^(\d{1,2})[-_](\d{1,3})(?:[\s._-]|$)/)
      const discNumber = numberOrUndefined(common.disk?.no) ?? (discPrefix ? numberOrUndefined(Number(discPrefix[1])) : undefined)
      const trackNumber = numberOrUndefined(common.track?.no) ?? (discPrefix ? numberOrUndefined(Number(discPrefix[2])) : undefined)
      const track = {
        id: trackId, albumId: id, title: text(common.title) || path.parse(file).name,
        artist: text(common.artist) || text(common.albumartist) || '未知艺术家',
        trackNumber, discNumber,
        duration: Number.isFinite(metadata.format?.duration) ? metadata.format.duration : 0,
        format: extension.slice(1).toUpperCase(), codec: metadata.format?.codec,
        bitsPerSample: numberOrUndefined(metadata.format?.bitsPerSample), sampleRate: numberOrUndefined(metadata.format?.sampleRate),
        bitrate: numberOrUndefined(metadata.format?.bitrate), numberOfChannels: numberOrUndefined(metadata.format?.numberOfChannels),
        lossless: typeof metadata.format?.lossless === 'boolean' ? metadata.format.lossless : undefined,
        browserPlayable: BROWSER_EXTENSIONS.has(extension), audioUrl: `/api/audio/${trackId}`,
        relativePath: path.relative(root, file),
        _path: file, _fingerprint: fingerprint, _metadataVersion: METADATA_VERSION,
        _common: {
          album: text(common.album), albumartist: text(common.albumartist), year: numberOrUndefined(common.year),
          genres: unique((common.genre ?? []).map(text)), producers: unique((common.producer ?? []).map(text)),
          credits: readLocalCredits(metadata, text(common.title) || path.parse(file).name, trackId),
          releaseId: firstString(common.musicbrainz_albumid), releaseGroupId: firstString(common.musicbrainz_releasegroupid),
          discTotal: numberOrUndefined(common.disk?.of), discNumberSource: common.disk?.no ? 'tag' : discPrefix ? 'filename' : undefined,
          comments: (common.comment ?? []).map((comment) => typeof comment === 'string' ? comment : text(comment.text)).filter(Boolean),
          ...(metadataError ? { metadataError } : {}),
        },
        _embeddedCover: embedded,
        _coverChecked: wantsCover && !metadataError,
      }
      // 覆盖层：自动核对过的歌手/专辑/年份优先于文件标签
      applyOverride(track)
      return { track, embedded }
    }

    // 按文件名顺序读取到第一张可用内嵌封面为止。命中后其余曲目并行跳过图片。
    // 封面检查与标签读取共用一次解析，已检查过且没有图片的文件也能命中缓存。
    while (!cover && cursor < entry.tracks.length) {
      // Keep first-cover priority. After the first miss, bound parallel probes
      // by the configured parser pool even for a huge folder without artwork.
      const width = cursor === 0 ? 1 : this.config.scanWorkers || 2
      const batch = await Promise.all(entry.tracks.slice(cursor,cursor+width).map(file=>readOne(file,true)))
      for (const result of batch) {
        results[cursor++] = result
        cover ??= result.embedded
      }
    }
    const parallel = Math.max(1, Math.min(8, Number(process.env.RHINE_SCAN_CONCURRENCY || 4)))
    const workers = Array.from({ length: Math.min(parallel, entry.tracks.length - cursor) }, async () => {
      while (cursor < entry.tracks.length) {
        const index = cursor++
        results[index] = await readOne(entry.tracks[index], false)
      }
    })
    await Promise.all(workers)
    abortIfNeeded(this.scanAbort?.signal)
    for (const result of results) tracks.push(result.track)
    if (!cover) cover = checkFallback ? fallback : await fileArtwork(entry.fallbackCover)
    tracks.sort(this.albumLayout === 'deep' ? trackOrder : (a, b) =>
      (a.discNumber ?? 1) - (b.discNumber ?? 1) || (a.trackNumber ?? 9999) - (b.trackNumber ?? 9999) || titleCollator.compare(a.relativePath, b.relativePath))
    const first = tracks[0]
    const localGenres = this.albumLayout === 'deep' ? [] : unique(tracks.flatMap((track) => track._common.genres))
    const releaseId = tracks.map((track) => track._common.releaseId).find((value) => MBID.test(value))
    const releaseGroupId = tracks.map((track) => track._common.releaseGroupId).find((value) => MBID.test(value))
    const sharedArtist = tracks.length > (this.albumLayout === 'deep' ? 0 : 1) && tracks.every((track) => (track._common.albumartist || track.artist) === (first?._common.albumartist || first?.artist))
    const title = titleFor(tracks)
    const artist = entry.singleFile
      ? first?.artist
      : sharedArtist
        ? first?._common.albumartist || first?.artist
        : '群星'
    const unchangedIdentity = previous && title === previous.title && artist === previous.artist && first?._common.year === previous.year && tracks.length === previous.tracks.length && (!releaseId || releaseId === previous.online?.releaseId)
    const unchangedCredits = previous && creditsIdentity(previous) === creditsIdentity({ tracks })
    const album = {
      id, title, artist, year: first?._common.year,
      _previousAlbumId: tracks.length === 1 && previous?.tracks?.[0]?.id === first.id ? previous._previousAlbumId : undefined,
      _folderMtime: folderMtime,
      _filesSignature: filesSignature,
      _coverProbed: 2,
      _folderTrackCount: entry.tracks.length,
      discCount: tracks.reduce((max, track) => Math.max(max, track._common.discTotal ?? track.discNumber ?? 1), 1),
      localNote: unique(tracks.flatMap((track) => track._common.comments ?? [])).join('\n') || undefined,
      description: unchangedIdentity && previous.descriptionSource?.url ? previous.description : undefined,
      descriptionSource: unchangedIdentity && previous.descriptionSource?.url ? previous.descriptionSource : undefined,
      introduction: unchangedIdentity ? previous.introduction : undefined,
      genreId: 'unclassified', rawGenres: localGenres,
      folder: entry.folder, tracks, offline: false,
      producers: uniqueProducers([
        ...tracks.flatMap((track) => track._common.credits ?? track._common.producers.map((name) => ({ name, role: '制作人', source: 'local', trackTitle: track.title, trackId: track.id }))),
        ...(unchangedIdentity ? (previous.producers ?? []).filter((person) => !['local', 'QQ Music'].includes(person.source)) : []),
        ...(unchangedCredits ? (previous.producers ?? []).filter((person) => person.source === 'QQ Music') : []),
      ]),
      creditsLookup: unchangedCredits ? previous.creditsLookup : undefined,
      online: unchangedIdentity ? previous.online : { status: 'unqueried', releaseId, releaseGroupId },
      _root: root, _cover: cover, _localGenres: localGenres,
      _onlineGenres: unchangedIdentity ? previous._onlineGenres ?? [] : [],
    }
    repairWavAlbum(album)
    return album
  }

  trackFile(id) {
    const match = this.catalog().lookup(id)
    if (!match) return null
    return { path: match.track._path, mime: audioMime(match.track._path), allowedRoot: match.album._root }
  }

  lyricContext(id) {
    const match = this.catalog().lookup(id)
    if (!match) return {}
    const { track, album } = match
    const view = this.albumView(album, undefined, true)
    return {
      // 目录名可以是“开车听”等自定义分类。在线匹配优先使用曲目自身的专辑标签。
      album: { id: album.id, title: track._common?.album || view.title, artist: track._common?.albumartist || view.artist },
      track: { id, title: track.title, artist: track.artist, duration: track.duration },
      descriptor: this.trackFile(id),
    }
  }

  /** 列出某个音乐根目录下的一层子目录，附带专辑数量，供拆分面板选择。 */
  async folderListing(root, relative = '') {
    if (!this.config.roots.includes(root)) throw Object.assign(new Error('该目录不在音乐文件夹中'), { status: 400 })
    const clean = String(relative ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (clean.split('/').includes('..') || path.isAbsolute(clean)) throw Object.assign(new Error('目录路径不正确'), { status: 400 })
    const resolvedRoot = path.resolve(root)
    const resolvedBase = path.resolve(path.join(root, ...clean.split('/').filter(Boolean)))
    const relToRoot = path.relative(resolvedRoot, resolvedBase)
    if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) throw Object.assign(new Error('目录路径不正确'), { status: 400 })
    let entries = []
    try {
      const dirents = await fs.readdir(resolvedBase, { withFileTypes: true })
      entries = dirents.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !/^\$/.test(entry.name))
        .map((entry) => ({ name: entry.name, path: [clean, entry.name].filter(Boolean).join('/') }))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
    } catch (error) {
      throw Object.assign(new Error('无法读取该目录：' + error.message), { status: 400 })
    }
    const prefix = clean ? clean.toLowerCase() + '/' : ''
    const counts = new Map()
    let total = 0
    for (const album of this.index.albums) {
      if (album._root !== root) continue
      const rel = path.relative(resolvedRoot, path.resolve(album.folder ?? '')).split(path.sep).join('/').toLowerCase()
      if (rel.startsWith('..')) continue
      if (clean && !(rel === clean.toLowerCase() || rel.startsWith(prefix))) continue
      total += 1
      const rest = rel.slice(prefix.length)
      const first = rest.split('/')[0]
      if (first) counts.set(first, (counts.get(first) ?? 0) + 1)
    }
    return {
      root,
      path: clean,
      parent: clean ? clean.split('/').slice(0, -1).join('/') : null,
      total,
      entries: entries.map((entry) => ({ ...entry, albumCount: counts.get(entry.name.toLowerCase()) ?? 0 })),
    }
  }

  artworkFile(id) {
    const album = this.catalog().byAlbum.get(id)
    const cover = album?._cover
    if (!cover) return null
    // 嵌入封面缓存在 data\artwork 下：索引里可能还留着旧数据目录的绝对路径，
    // 拷贝/移动数据目录后按文件名重新指向当前目录，避免被判成“移出目录”。
    if (cover.embedded) {
      const rebased = path.join(this.dataDir, 'artwork', path.basename(cover.path ?? ''))
      return { ...cover, path: rebased, allowedRoot: this.dataDir }
    }
    return { ...cover, allowedRoot: album._root }
  }

  async musicBrainz(endpoint, params = {}) {
    const url = new URL(`https://musicbrainz.org/ws/2/${endpoint}`)
    for (const [key, value] of Object.entries({ ...params, fmt: 'json' })) url.searchParams.set(key, value)
    return this.onlineJson(url)
  }

  async onlineJson(url) {
    if (!this.musicBrainzContact) throw new Error('请先配置自己的联系邮箱或项目网址，以满足 MusicBrainz User-Agent 要求')
    const wait = Math.max(0, this.lastMusicBrainzRequest + 1100 - Date.now())
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait))
    this.lastMusicBrainzRequest = Date.now()
    const response = await this.fetcher(url, {
      headers: { 'User-Agent': `RhineLocalMusic/0.1 (${this.musicBrainzContact})`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000), redirect: 'error',
    })
    if (!response.ok) throw new Error(`${url.hostname} HTTP ${response.status}，保留本地资料，可稍后重试`)
    return response.json()
  }

  async albumIntroduction(group) {
    // Only follow links already attached to the confidently matched album group;
    // title-only encyclopedia searches can silently pick an unrelated work.
    const relations = group?.relations ?? []
    let language
    let title
    const wikidata = relations.find((relation) => relation.type === 'wikidata')?.url?.resource
    const qid = wikidata?.match(/^https?:\/\/(?:www\.)?wikidata\.org\/wiki\/(Q\d+)\/?$/)?.[1]
    if (qid) {
      const entity = await this.onlineJson(new URL(`https://www.wikidata.org/wiki/Special:EntityData/${qid}.json`))
      const links = entity.entities?.[qid]?.sitelinks
      if (links?.zhwiki?.title) { language = 'zh'; title = links.zhwiki.title }
      else if (links?.enwiki?.title) { language = 'en'; title = links.enwiki.title }
    }
    if (!title) {
      const candidates = relations.map((relation) => relation.url?.resource).filter(Boolean).map((resource) => {
        try {
          const url = new URL(resource)
          const match = /^(zh|en)\.wikipedia\.org$/.exec(url.hostname)
          return match && url.pathname.startsWith('/wiki/') ? { language: match[1], title: decodeURIComponent(url.pathname.slice(6)).replaceAll('_', ' ') } : null
        } catch { return null }
      }).filter(Boolean).sort((a, b) => (a.language === 'zh' ? -1 : 1) - (b.language === 'zh' ? -1 : 1))
      if (candidates[0]) ({ language, title } = candidates[0])
    }
    if (!title) return null
    const api = new URL(`https://${language}.wikipedia.org/w/api.php`)
    const params = { action: 'query', format: 'json', formatversion: '2', prop: 'extracts|info|pageprops', inprop: 'url', ppprop: 'disambiguation', exintro: '1', explaintext: '1', exchars: '800', redirects: '1', titles: title }
    for (const [key, value] of Object.entries(params)) api.searchParams.set(key, value)
    const data = await this.onlineJson(api)
    const page = data.query?.pages?.find((entry) => !entry.missing && !Object.hasOwn(entry.pageprops ?? {}, 'disambiguation') && text(entry.extract))
    if (!page) return null
    return {
      description: text(page.extract),
      descriptionSource: { name: language === 'zh' ? '维基百科' : 'Wikipedia', url: `https://${language}.wikipedia.org/wiki/${encodeURIComponent(page.title.replaceAll(' ', '_'))}`, checkedAt: timestamp(), license: 'CC BY-SA（以来源页为准）' },
    }
  }

  async enrich({ albumIds, force = false, recheckComplete = false, includeIntroduction = true, signal } = {}) {
    this.assertNoIntroductionImport()
    if (this.enrichPromise) return this.enrichPromise
    if (albumIds !== undefined && (!Array.isArray(albumIds) || albumIds.some((id) => typeof id !== 'string'))) throw new Error('albumIds 必须是专辑 ID 数组')
    if (typeof recheckComplete !== 'boolean') throw new Error('recheckComplete 必须为布尔值')
    // 匹配成功即视为已有完整在线资料；未匹配、失败和待查询的仍会重试。
    const complete = (album) => album.online?.status === 'matched' && !!album.online?.checkedAt
    const retryDue = (album) => {
      const checked = Date.parse(album.online?.checkedAt) || 0
      if (!checked) return true
      const ttl = album.online?.status === 'error' ? 10 * 60_000 : 7 * 86400_000
      return Date.now() >= checked + ttl
    }
    const selected = this.index.albums.filter((album) => !album.offline &&
      (!albumIds || albumIds.includes(album.id)) &&
      (force || recheckComplete || (!complete(album) && retryDue(album))))
    this.enrichStatus = { running: true, completed: 0, total: selected.length }
    this.enrichPromise = (async () => {
      // Yield once even for an empty queue so finally clears the assigned promise.
      await Promise.resolve()
      // 每补完一批才落盘一次：索引是整份重写，逐张写会把在线补全拖成几十分钟
      const batchSize = 20
      let pending = 0
      let changedIds = new Set()
      try {
        for (const album of selected) {
          if (signal?.aborted) break
          await this.enrichAlbum(album, { includeIntroduction })
          this.enrichStatus.completed += 1
          changedIds.add(album.id)
          pending += 1
          if (pending >= batchSize) {
            pending = 0
            await this.saveIndex(changedIds)
            changedIds = new Set()
          }
          this.onChange()
        }
      } catch (error) { this.enrichStatus.error = error.message }
      finally {
        if (pending) { try { await this.saveIndex(changedIds) } catch { /* 落盘失败不影响已完成的进度 */ } }
        this.enrichStatus.running = false
        this.enrichPromise = null
      }
      return this.snapshot()
    })()
    return this.enrichPromise
  }

  async updateCredits({ albumIds, force = false } = {}) {
    this.assertNoIntroductionImport()
    if (albumIds !== undefined && (!Array.isArray(albumIds) || albumIds.length > 10000 || albumIds.some((id) => typeof id !== 'string'))) throw new Error('albumIds 必须是专辑 ID 数组')
    if (typeof force !== 'boolean') throw new Error('force 必须为布尔值')
    if (this.creditsPromise) return this.creditsPromise
    const selected = this.index.albums.filter((album) => {
      if (album.offline || !this.config.roots.includes(album._root) || (albumIds && !albumIds.includes(album.id))) return false
      if (force) return true
      const cached = album.creditsLookup
      if (!cached?.checkedAt) return true
      if (cached.status === 'matched') return false
      const ttl = cached.status === 'error' || cached.error ? 10 * 60_000 : 7 * 86400_000
      return Date.now() >= Math.max(Date.parse(cached.checkedAt) + ttl || 0, Date.parse(cached.retryAt) || 0)
    }).map((album) => ({
      id: album.id, title: album.title, artist: album.artist, identity: creditsIdentity(album),
      tracks: album.tracks.map((track) => ({ id: track.id, title: track.title, artist: track.artist, duration: track.duration, _common: { album: track._common?.album } })),
    }))
    this.creditsStatus = { running: true, completed: 0, total: selected.length, updated: 0, notFound: 0, failed: 0 }
    this.creditsPromise = (async () => {
      await Promise.resolve()
      let consecutiveFailures = 0
      try {
        for (const album of selected) {
          Object.assign(this.creditsStatus, { currentAlbum: album.title, trackCompleted: 0, trackTotal: album.tracks.length })
          this.onChange()
          let result
          try {
            result = await this.creditsProvider.lookup(album, { force, onProgress: ({ completed, total }) => {
              this.creditsStatus.trackCompleted = completed
              this.creditsStatus.trackTotal = total
              this.onChange()
            } })
          } catch (error) { result = { status: 'error', error: error.message, retryAt: error.retryAt } }
          if (!['matched', 'partial', 'not-found', 'uncertain', 'error'].includes(result?.status)) result = { status: 'error', error: '制作资料来源返回无效状态' }
          const current = this.catalog().byAlbum.get(album.id)
          let before, outcome
          if (current && creditsIdentity(current) === album.identity) {
            before = { producers: current.producers, lookup: current.creditsLookup }
            const tracksById = new Map(current.tracks.map((track) => [track.id, track]))
            const credits = (Array.isArray(result.credits) ? result.credits : []).filter((person) => tracksById.has(person.trackId) && text(person.name) && text(person.role)).map((person) => ({
              name: text(person.name), role: text(person.role), source: 'QQ Music', trackId: person.trackId,
              trackTitle: tracksById.get(person.trackId).title,
              ...(typeof person.url === 'string' && /^https:\/\/y\.qq\.com\/n\/ryqq\/songDetail\/[A-Za-z0-9]+$/.test(person.url) ? { url: person.url } : {}),
            }))
            current.creditsLookup = {
              source: 'QQ Music', status: result.status, checkedAt: result.checkedAt ?? timestamp(),
              matchedTracks: Math.max(0, Math.min(album.tracks.length, Number(result.matchedTracks) || 0)), totalTracks: album.tracks.length,
              ...(result.error ? { error: result.error } : {}), ...(result.retryAt ? { retryAt: result.retryAt } : {}),
            }
            if (credits.length) {
              // A partial/network failure must not erase previously known credits.
              const refreshedTracks = new Set(credits.map((person) => person.trackId))
              current.producers = uniqueProducers([
                ...(current.producers ?? []).filter((person) => person.source !== 'QQ Music' || (result.status !== 'matched' && !refreshedTracks.has(person.trackId))),
                ...credits,
              ])
              outcome = 'updated'
            } else if (result.status === 'matched') {
              current.creditsLookup.status = 'not-found'
              outcome = 'notFound'
            } else if (result.status === 'error') outcome = 'failed'
            else outcome = 'notFound'
          }
          this.creditsStatus.completed += 1
          if (result.error) this.creditsStatus.error = result.error
          consecutiveFailures = result.status === 'error' ? consecutiveFailures + 1 : 0
          try { await this.saveIndex(new Set([current.id])) }
          catch (error) {
            if (before) {
              current.producers = before.producers
              current.creditsLookup = { ...before.lookup, source: 'QQ Music', status: 'error', checkedAt: timestamp(), error: `本地制作信息缓存写入失败：${error.message}` }
              this.creditsStatus.failed += 1
            }
            throw error
          }
          if (outcome) this.creditsStatus[outcome] += 1
          this.onChange()
          if (Date.parse(result.retryAt) > Date.now() || consecutiveFailures >= 3) {
            const remaining = selected.length - this.creditsStatus.completed
            this.creditsStatus.error = `${result.error || '资料来源暂时不可用'}${remaining ? `；剩余 ${remaining} 张已暂停，已有资料保留。` : ''}`
            break
          }
        }
      } catch (error) { this.creditsStatus.error = `制作信息更新未完成：${error.message}` }
      finally {
        this.creditsStatus.running = false
        delete this.creditsStatus.currentAlbum
        delete this.creditsStatus.trackCompleted
        delete this.creditsStatus.trackTotal
        this.creditsPromise = null
        this.onChange()
      }
      return this.snapshot()
    })()
    return this.creditsPromise
  }

  async updateIntroductions({ albumIds, force = false } = {}) {
    this.assertNoIntroductionImport()
    if (this.introductionsPromise) return this.introductionsPromise
    if (albumIds !== undefined && (!Array.isArray(albumIds) || albumIds.length > 10000 || albumIds.some((id) => typeof id !== 'string'))) throw new Error('albumIds 必须是专辑 ID 数组')
    if (typeof force !== 'boolean') throw new Error('force 必须为布尔值')
    const selected = this.index.albums.filter((album) => {
      if (!this.config.roots.includes(album._root) || (albumIds && !albumIds.includes(album.id))) return false
      if (hasExternalIntroduction(album)) return false
      if (force) return true
      if (album.description && album.descriptionSource?.url) return false
      const cached = album.introduction
      return !cached || cached.status === 'error' || !cached.checkedAt || Date.now() - Date.parse(cached.checkedAt) > 7 * 86400_000
    }).map((album) => ({ id: album.id, title: album.title, artist: album.artist, year: album.year }))
    this.introductionsStatus = { running: true, completed: 0, total: selected.length, updated: 0, notFound: 0, failed: 0 }
    this.introductionsPromise = (async () => {
      await Promise.resolve()
      let consecutiveFailures = 0
      let introducedSinceSave = 0
      let changedIds = new Set()
      try {
        for (const album of selected) {
          this.introductionsStatus.currentAlbum = album.title
          this.onChange()
          let result
          try { result = await this.introductionProvider.lookup(album) }
          catch (error) { result = { status: 'error', checkedAt: timestamp(), error: error.message } }
          if (!['matched', 'not-found', 'uncertain', 'error'].includes(result?.status)) result = { status: 'error', checkedAt: timestamp(), error: '专辑介绍来源返回无效状态' }
          const current = this.catalog().byAlbum.get(album.id)
          changedIds.add(album.id)
          if (current && !hasExternalIntroduction(current) && current.title === album.title && current.artist === album.artist && current.year === album.year) {
            current.introduction = { status: result.status, checkedAt: result.checkedAt ?? timestamp(), ...(result.error ? { error: result.error } : {}), ...(result.candidateUrl ? { candidateUrl: result.candidateUrl } : {}) }
            if (result.status === 'matched' && result.description && result.descriptionSource?.url) {
              current.description = result.description
              current.descriptionSource = result.descriptionSource
              this.introductionsStatus.updated += 1
            } else if (result.status === 'error' || result.status === 'matched') {
              current.introduction.status = 'error'
              current.introduction.error ||= '来源未提供可引用的专辑介绍'
              this.introductionsStatus.failed += 1
            } else this.introductionsStatus.notFound += 1
          }
          this.introductionsStatus.completed += 1
          if (result.status === 'error') {
            consecutiveFailures += 1
            this.introductionsStatus.error = result.error
          } else consecutiveFailures = 0
          introducedSinceSave += 1
          if (introducedSinceSave >= 20) {
            introducedSinceSave = 0
            await this.saveIndex(changedIds)
            changedIds = new Set()
          }
          this.onChange()
          if (consecutiveFailures >= 3 && this.introductionsStatus.completed < selected.length) {
            this.introductionsStatus.error = `百科来源连续 3 次访问失败，已暂停剩余 ${selected.length - this.introductionsStatus.completed} 张，避免重复超时。${result.error ?? ''}`
            break
          }
        }
        // 正常结束或连续失败提前停止时，保存最后不足 20 张的结果。
        if (introducedSinceSave) await this.saveIndex(changedIds)
      } catch (error) { this.introductionsStatus.error = `更新未完成：${error.message}` }
      finally {
        this.introductionsStatus.running = false
        delete this.introductionsStatus.currentAlbum
        this.introductionsPromise = null
        this.onChange()
      }
      return this.snapshot()
    })()
    return this.introductionsPromise
  }

  async enrichAlbum(album, { includeIntroduction = true } = {}) {
    this.assertNoIntroductionImport()
    const checkedAt = timestamp()
    try {
      let releaseId = album.online?.releaseId
      if (!releaseId) {
        const escape = (value) => value.replace(/[+\-&|!(){}\[\]^"~*?:\\/]/g, '\\$&')
        const found = await this.musicBrainz('release', { query: `release:"${escape(album.title)}" AND artist:"${escape(album.artist)}"`, limit: '5' })
        const candidates = (found.releases ?? []).filter((candidate) =>
          normalized(candidate.title) === normalized(album.title) &&
          normalized((candidate['artist-credit'] ?? []).map((credit) => credit.name ?? credit.artist?.name ?? '').join('')) === normalized(album.artist) &&
          Number(candidate['track-count']) === album.tracks.length &&
          (!album.year || !candidate.date || candidate.date.startsWith(String(album.year))) && Number(candidate.score ?? 0) >= 95)
        // Multiple pressings are not interchangeable for production credits.
        if (candidates.length !== 1) {
          album.online = { ...album.online, status: found.releases?.length ? 'uncertain' : 'not-found', checkedAt }
          return
        }
        releaseId = candidates[0].id
      }
      if (!MBID.test(releaseId)) throw new Error('无效的 MusicBrainz Release ID')
      const release = await this.musicBrainz(`release/${releaseId}`, { inc: 'artist-credits+recordings+recording-level-rels+artist-rels+release-groups+genres' })
      const releaseGroupId = release['release-group']?.id ?? album.online?.releaseGroupId
      const group = releaseGroupId && MBID.test(releaseGroupId) ? await this.musicBrainz(`release-group/${releaseGroupId}`, { inc: 'genres+artist-rels+url-rels' }) : null
      const genres = [...(release.genres ?? []), ...(group?.genres ?? [])].sort((a, b) => (b.count ?? 0) - (a.count ?? 0)).map((genre) => text(genre.name))
      const producers = []
      const collect = (relations = [], trackTitle) => {
        for (const relation of relations) if (/producer/i.test(relation.type ?? '') && relation.artist?.name) {
          producers.push({ name: relation.artist.name, role: relation.type, source: 'MusicBrainz', trackTitle, url: `https://musicbrainz.org/artist/${relation.artist.id}` })
        }
      }
      collect(release.relations)
      collect(group?.relations)
      for (const medium of release.media ?? []) for (const track of medium.tracks ?? []) collect(track.recording?.relations, track.title ?? track.recording?.title)
      const online = { status: 'matched', releaseId, releaseGroupId, checkedAt, sourceUrl: `https://musicbrainz.org/release/${releaseId}` }
      let introduction
      if (includeIntroduction) {
        try {
          if (!hasExternalIntroduction(album)) introduction = await this.albumIntroduction(group)
          online.descriptionStatus = introduction || hasExternalIntroduction(album) ? 'available' : 'not-found'
        } catch (error) {
          online.descriptionStatus = 'error'
          online.descriptionError = error.message
        }
      }
      // Commit after all awaited requests, to the current record after any scan.
      const current = this.index.albums.find((entry) => entry.id === album.id)
      if (!current || current.title !== album.title || current.artist !== album.artist || current.year !== album.year) return
      current._onlineGenres = unique(genres)
      current.producers = uniqueProducers([...(current.producers ?? []).filter((person) => person.source !== 'MusicBrainz'), ...producers])
      current.online = online
      if (introduction && !hasExternalIntroduction(current)) Object.assign(current, introduction)
      Object.assign(album, { _onlineGenres: current._onlineGenres, producers: current.producers, online: current.online, description: current.description, descriptionSource: current.descriptionSource })
    } catch (error) {
      album.online = { ...album.online, status: 'error', checkedAt, error: error.message }
      this.enrichStatus.error = error.message
    }
  }
}

function uniqueProducers(producers) {
  const seen = new Set()
  return producers.filter((producer) => {
    const key = JSON.stringify([producer.name, producer.role, producer.trackId ?? producer.trackTitle ?? '', producer.source])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
