import path from 'node:path'
import { promises as fs, createReadStream } from 'node:fs'
import { setImmediate as yieldIO } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'

// Split the one large top-level array at record boundaries. Legacy snapshots can
// exceed V8's maximum string size. Never treat a broken input as an empty library.
export async function legacyIndex(file, fallback) {
  let size
  try { size = (await fs.stat(file)).size }
  catch (e) { if (e.code === 'ENOENT') return fallback; throw e }
  if (size < 32 * 1024 ** 2) return JSON.parse(await fs.readFile(file, 'utf8'))
  let header = '', pending = '', rest = '', phase = 'header'
  const albums = []
  let depth = 0, quoted = false, escape = false, comma = false
  for await (let chunk of createReadStream(file, { encoding: 'utf8', highWaterMark: 1024 ** 2 })) {
    if (phase === 'done') { rest += chunk; continue }
    if (phase === 'header') {
      header += chunk
      const found = /"albums"\s*:\s*\[/.exec(header)
      if (!found) continue
      const end = found.index + found[0].length
      chunk = header.slice(end)
      header = header.slice(0,end)
      phase = 'records'
    }
    let start = 0
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i]
      if (quoted) {
        if (escape) escape = false
        else if (ch === '\\') escape = true
        else if (ch === '"') quoted = false
      } else if (ch === '"') quoted = true
      else if (ch === '{' || ch === '[') depth++
      else if (depth === 0 && (ch === ',' || ch === ']')) {
        const value = pending + chunk.slice(start,i)
        if (value.trim()) albums.push(JSON.parse(value))
        else if (ch === ',' || comma) throw Error('旧曲库条目不完整')
        pending = ''
        start = i+1
        comma = ch === ','
        if (!comma) { phase = 'done'; rest = chunk.slice(i); break }
      } else if (ch === '}' || ch === ']') depth--
    }
    if (phase === 'records') pending += chunk.slice(start)
  }
  if (phase !== 'done') throw Error('旧曲库文件不完整，已保留原件')
  return { ...JSON.parse(header + rest), albums }
}

// One album per row preserves all tag/cover and third-party fields without a
// second in-memory model. Order is separate so inserts don't rewrite audio data.
export class LibraryDatabase {
  constructor(dir, DatabaseSync) {
    this.file = path.join(dir,'library.sqlite')
    this.DatabaseSync = DatabaseSync
    this.ids = new Set()
  }

  async load() {
    try { await fs.access(this.file) } catch (e) { if (e.code === 'ENOENT') return null; throw e }
    // SQLite must be allowed to roll back uncommitted pages after a crash.
    // Keep ordinary opens read-only, and read header and albums in one snapshot.
    const recover = await fs.access(this.file+'-journal').then(()=>true, error=>{
      if (error.code === 'ENOENT') return false
      throw error
    })
    const db = new this.DatabaseSync(this.file,{ readOnly:!recover })
    try {
      db.exec('BEGIN')
      if (db.prepare('PRAGMA user_version').get().user_version !== 1) throw Error('曲库数据库版本不兼容，已保留原件')
      const info = db.prepare('SELECT * FROM library').get()
      const header = JSON.parse(info.header)
      const ids = JSON.parse(info.ids)
      const byId = new Map()
      let count = 0
      for (const row of db.prepare('SELECT id, payload FROM albums').iterate()) {
        const album = JSON.parse(row.payload)
        if (album.id !== row.id || !Array.isArray(album.tracks)) throw Error('曲库记录校验失败')
        byId.set(album.id,album)
        count += album.tracks.length
        if (byId.size % 512 === 0) await yieldIO()
      }
      this.ids = new Set(ids)
      if (this.ids.size !== ids.length || ids.length !== byId.size || count !== info.tracks ||
          ids.some(id => !byId.has(id))) throw Error('曲库数量或 ID 校验失败')
      db.exec('COMMIT')
      this.generation = info.generation
      this.total = count
      this.loaded = { ...header, albums:ids.map(id=>byId.get(id)) }
      return this.loaded
    } finally { db.close() }
  }

  async save(index, dirty, initial = false, byAlbum = null) {
    const file = initial ? this.file + '.' + randomUUID() + '.tmp' : this.file
    const db = new this.DatabaseSync(file)
    const { albums, ...header } = index
    // In-place metadata edits have no structural changes. Walk only their IDs.
    const patch = !initial && dirty && byAlbum && this.loaded === index &&
      albums.length === this.ids.size && [...dirty].every(id=>this.ids.has(id) && byAlbum.has(id))
    const ids = patch ? this.ids : new Set()
    const generation = randomUUID()
    let count = patch ? this.total : 0, changed = 0, removed = 0, committed = false
    try {
      db.exec('BEGIN IMMEDIATE')
      if (initial) {
        db.exec(`PRAGMA user_version=1;
          CREATE TABLE library (generation TEXT, header TEXT, ids TEXT, tracks INTEGER);
          CREATE TABLE albums (id TEXT PRIMARY KEY, folder TEXT, payload TEXT NOT NULL);
          CREATE INDEX folders ON albums(folder);`)
      } else if (db.prepare('SELECT generation FROM library').get()?.generation !== this.generation) {
        throw Error('曲库已被其他实例修改，请重新打开播放器')
      }
      const put = db.prepare(`INSERT INTO albums VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET
        payload=excluded.payload,folder=excluded.folder WHERE payload<>excluded.payload`)
      const drop = db.prepare('DELETE FROM albums WHERE id=?')
      let orderChanged = this.ids.size !== albums.length
      const original = this.ids.values()
      if (patch) {
        for (const id of dirty) {
          const album = byAlbum.get(id)
          changed += put.run(id,album.folder ?? null,JSON.stringify(album)).changes
        }
      } else for (const album of albums) {
        const id = album.id
        if (!id || ids.has(id) || !Array.isArray(album.tracks)) throw Error('曲库 ID 重复或记录不完整')
        ids.add(id)
        count += album.tracks.length
        if (!orderChanged && original.next().value !== id) orderChanged = true
        if (!dirty || dirty.has(id) || !this.ids.has(id)) {
          const payload = JSON.stringify(album)
          changed += put.run(id, album.folder ?? null, payload).changes
        }
        if (ids.size % 256 === 0) await yieldIO()
      }
      if (!patch) for (const id of this.ids) if (!ids.has(id)) removed += drop.run(id).changes
      if (initial || orderChanged) {
        db.exec('DELETE FROM library')
        db.prepare('INSERT INTO library VALUES (?,?,?,?)').run(generation,JSON.stringify(header),JSON.stringify([...ids]),count)
      } else {
        db.prepare('UPDATE library SET generation=?,header=?,tracks=?').run(generation,JSON.stringify(header),count)
      }
      if (initial) {
        const check = db.prepare("SELECT count(*) n, total(json_array_length(payload,'$.tracks')) t FROM albums WHERE id=json_extract(payload,'$.id')").get()
        if (check.n !== ids.size || check.t !== count || db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw Error('迁移完整性检查失败')
      }
      db.exec('COMMIT')
      committed = true
    } finally {
      db.close()
      if (initial && !committed) await fs.unlink(file).catch(()=>{})
    }
    if (initial) {
      try {
        // Exclusive creation also protects a concurrent migration. FAT volumes
        // without hard links need an atomic rename of the finished temporary DB.
        try { await fs.link(file,this.file) }
        catch (e) {
          if (!['EPERM','ENOTSUP','EINVAL','ENOSYS'].includes(e.code)) throw e
          await fs.rename(file,this.file)
        }
      } finally { await fs.unlink(file).catch(()=>{}) }
    }
    this.loaded = index
    this.generation = generation
    this.ids = ids
    this.total = count
    this.lastWrite = { albums:changed, removed }
  }
}
