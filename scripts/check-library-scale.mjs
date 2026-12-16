// Isolated synthetic records only. No access to configured libraries.
import { mkdtemp, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { MusicLibraryStore } from './music-library.mjs'

const count = Number(process.argv[2] || 10000)
assert(Number.isInteger(count) && count > 0 && count <= 1000000)
const dataDir = await mkdtemp(path.join(tmpdir(), 'rhine-scale-'))
const root = path.join(dataDir, 'absent')
const legacy = path.join(dataDir, 'library-index.json')
let reads = 0
const open = () => new MusicLibraryStore({ dataDir, defaultRoots: [root], sqlite: true,
  metadataParser: async () => { reads++; throw Error('Unexpected source read') } }).init()
try {
  await writeFile(legacy, '{"version":1,"roots":[],"scannedAt":"2026-01-01","albums":[')
  let chunk = ''
  for (let i = 0; i < count; i += 20) {
    const folder = path.join(root, 'genre', 'album'+i)
    const id = 'album-'+i
    const tracks = Array.from({ length: Math.min(20, count-i) }, (_, j) => ({
      id: 'track-'+(i+j), albumId: id, title:'Track '+(i+j), artist:'Sample', duration: 180,
      _path:path.join(folder,j+'.flac'), _metadataVersion:5, _fingerprint:'1024:1',
      _common:{ genres:[], producers:[] }
    }))
    chunk += (i ? ',' : '') + JSON.stringify({id, folder, _root:root, title:'album'+i, artist:'Sample', tracks})
    if (chunk.length > 1048576) { await writeFile(legacy,chunk,{flag:'a'}); chunk='' }
  }
  await writeFile(legacy, chunk + ']}', {flag:'a'})
  const before = await stat(legacy)
  const timings = {}
  const timed = async (name, fn) => {
    const t = performance.now()
    const result = await fn()
    timings[name] = Math.round(performance.now()-t)
    return result
  }
  let store = await timed('openMs',open)
  assert.equal(store.index.albums.reduce((n,a)=>n+a.tracks.length,0),count)
  const changed = store.catalog().byAlbum.get(store.index.albums[0].id)
  changed.description = 'modified'
  await timed('writeOneMs',()=>store.saveIndex(new Set([changed.id])))
  const dbStats = store.database?.lastWrite
  store = null
  global.gc?.()
  store = await timed('reopenMs',open)
  assert.equal(store.index.albums[0].description,'modified')
  assert.equal(store.index.albums.at(-1).tracks.at(-1).id,'track-'+(count-1))
  assert.equal(reads,0)
  if (dbStats) {
    assert.equal(dbStats.albums, 1)
    assert.equal((await stat(legacy)).mtimeMs,before.mtimeMs)
  }
  console.log({count, ...timings, reads, dbStats, peakMB: Math.round(process.resourceUsage().maxRSS/1024)})
} finally { await rm(dataDir,{recursive:true,force:true}) }
