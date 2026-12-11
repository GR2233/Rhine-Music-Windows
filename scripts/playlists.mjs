/**
 * 自建歌单存储：单文件 JSON，原子写入。
 * 只保存曲目 ID 列表，不复制音频；曲目被移走后由前端过滤掉。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const TRACK_ID = /^track-[a-zA-Z0-9]+$/
const MAX_NAME = 60
const MAX_PLAYLISTS = 500

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    return fallback
  }
}

async function writeJsonAtomic(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  await fs.rename(temporary, file)
}

const cleanName = (value) => {
  const name = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (!name) throw new Error('歌单名称不能为空')
  if (name.length > MAX_NAME) throw new Error(`歌单名称不能超过 ${MAX_NAME} 个字`)
  return name
}

export class PlaylistStore {
  constructor(dataDir) {
    this.dataDir = dataDir
    this.file = path.join(dataDir, 'playlists.json')
    this.data = { version: 1, playlists: [] }
  }

  async init() {
    const value = await readJson(this.file, null)
    if (value && value.version === 1 && Array.isArray(value.playlists)) {
      this.data = {
        version: 1,
        playlists: value.playlists
          .filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string')
          .map((item) => ({
            id: item.id,
            name: item.name,
            trackIds: Array.isArray(item.trackIds) ? item.trackIds.filter((id) => TRACK_ID.test(id)) : [],
            createdAt: item.createdAt ?? new Date().toISOString(),
            updatedAt: item.updatedAt ?? new Date().toISOString(),
          })),
      }
    }
    return this
  }

  list() {
    return this.data.playlists.map((item) => ({ ...item, trackIds: [...item.trackIds] }))
  }

  get(id) {
    return this.data.playlists.find((item) => item.id === id)
  }

  async create(rawName) {
    const name = cleanName(rawName)
    if (this.data.playlists.length >= MAX_PLAYLISTS) throw new Error('歌单数量已达上限')
    const now = new Date().toISOString()
    const playlist = { id: `pl-${randomUUID().slice(0, 8)}`, name, trackIds: [], createdAt: now, updatedAt: now }
    this.data.playlists.push(playlist)
    await this.save()
    return { ...playlist, trackIds: [] }
  }

  async rename(id, rawName) {
    const playlist = this.get(id)
    if (!playlist) throw new Error('歌单不存在')
    playlist.name = cleanName(rawName)
    playlist.updatedAt = new Date().toISOString()
    await this.save()
    return { ...playlist, trackIds: [...playlist.trackIds] }
  }

  async remove(id) {
    const index = this.data.playlists.findIndex((item) => item.id === id)
    if (index === -1) throw new Error('歌单不存在')
    this.data.playlists.splice(index, 1)
    await this.save()
    return { ok: true }
  }

  async addTrack(id, trackId) {
    const playlist = this.get(id)
    if (!playlist) throw new Error('歌单不存在')
    if (!TRACK_ID.test(String(trackId ?? ''))) throw new Error('曲目 ID 不合法')
    if (!playlist.trackIds.includes(trackId)) {
      playlist.trackIds.push(trackId)
      playlist.updatedAt = new Date().toISOString()
      await this.save()
    }
    return { ...playlist, trackIds: [...playlist.trackIds] }
  }

  async removeTrack(id, trackId) {
    const playlist = this.get(id)
    if (!playlist) throw new Error('歌单不存在')
    playlist.trackIds = playlist.trackIds.filter((item) => item !== trackId)
    playlist.updatedAt = new Date().toISOString()
    await this.save()
    return { ...playlist, trackIds: [...playlist.trackIds] }
  }

  async save() {
    await writeJsonAtomic(this.file, this.data)
  }
}
