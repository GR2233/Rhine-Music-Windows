import test from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import { promises as fs } from 'node:fs'
import { MusicLibraryStore } from './music-library.mjs'
import { createMusicServer, parseRange } from './music-server.mjs'
import { createDsdFixture } from './fixtures/dsd.mjs'
import { repairWavText } from './wav-tags.mjs'

async function fixture(t, options = {}) {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'rhine-music-test-'))
  t.after(() => fs.rm(temporary, { force: true, recursive: true }))
  const root = path.join(temporary, 'music')
  await fs.mkdir(root)
  const store = await new MusicLibraryStore({ dataDir: path.join(temporary, 'index'), defaultRoots: [root], albumLayout: 'legacy', ...options }).init()
  store.config.scanWorkers = 1
  return { temporary, root, store }
}

async function fakeAlbum(root, name = 'Album', files = ['01.flac']) {
  const folder = path.join(root, name)
  await fs.mkdir(folder, { recursive: true })
  for (const file of files) await fs.writeFile(path.join(folder, file), Buffer.from('only a temporary metadata fixture'))
  return folder
}

function wavFixture() {
  const sampleRate = 48000
  const dataSize = sampleRate * 2
  const bytes = Buffer.alloc(44 + dataSize)
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(sampleRate, 24); bytes.writeUInt32LE(sampleRate * 2, 28)
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(dataSize, 40)
  return bytes
}

function wavWithInfo(tags) {
  const sampleRate = 8000
  const dataSize = 1600
  const infoParts = [Buffer.from('INFO')]
  for (const [id, value] of Object.entries(tags)) {
    const raw = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'latin1')
    const chunk = Buffer.alloc(8 + raw.length + (raw.length % 2))
    chunk.write(id, 0)
    chunk.writeUInt32LE(raw.length, 4)
    raw.copy(chunk, 8)
    infoParts.push(chunk)
  }
  const info = Buffer.concat(infoParts)
  const list = Buffer.alloc(8 + info.length)
  list.write('LIST', 0); list.writeUInt32LE(info.length, 4); info.copy(list, 8)
  const fmt = Buffer.alloc(24)
  fmt.write('fmt ', 0); fmt.writeUInt32LE(16, 4); fmt.writeUInt16LE(1, 8); fmt.writeUInt16LE(1, 10)
  fmt.writeUInt32LE(sampleRate, 12); fmt.writeUInt32LE(sampleRate * 2, 16); fmt.writeUInt16LE(2, 20); fmt.writeUInt16LE(16, 22)
  const data = Buffer.alloc(8 + dataSize)
  data.write('data', 0); data.writeUInt32LE(dataSize, 4)
  const bytes = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), fmt, list, data])
  bytes.writeUInt32LE(bytes.length - 8, 4)
  return bytes
}

test('WAV INFO tags decoded as latin1 are restored from GB18030 bytes', async (t) => {
  assert.equal(repairWavText('ÖÐÎÄ¸èÃû'), '中文歌名')
  assert.equal(repairWavText('Café'), 'Café')
  assert.equal(repairWavText('Motörhead'), 'Motörhead')
  assert.equal(repairWavText('中文歌名'), '中文歌名')

  const { root, store } = await fixture(t)
  const folder = await fakeAlbum(root, 'GBK WAV', [])
  const tags = {
    INAM: Buffer.from('D6D0CEC4B8E8C3FB', 'hex'),
    IART: Buffer.from('D6D0CEC4B8E8CAD6', 'hex'),
    IPRD: Buffer.from('D6D0CEC4D7A8BCAD', 'hex'),
  }
  await fs.writeFile(path.join(folder, '1-01 song.wav'), wavWithInfo(tags))
  await fs.writeFile(path.join(folder, '1-02 song.wav'), wavWithInfo(tags))
  store.config.grouping = 'album'
  await store.scan()
  const album = store.snapshot().albums[0]
  assert.equal(album.tracks[0].title, '中文歌名')
  assert.equal(album.tracks[0].artist, '中文歌手')
  assert.equal(album.title, '中文专辑')
})

test('stopping a scan keeps the previous index online and returns promptly', async (t) => {
  const { root, store } = await fixture(t)
  const folder = await fakeAlbum(root, 'Existing Album', [])
  await fs.writeFile(path.join(folder, 'song.wav'), wavFixture())
  await store.scan()
  const existingId = store.snapshot().albums[0]?.id
  assert.ok(existingId)
  for (let index = 0; index < 800; index += 1) await fs.mkdir(path.join(root, `bulk-${index}`))

  const pending = store.scan()
  const started = Date.now()
  while (store.scanStatus.progress?.phase === 'walk' && (store.scanStatus.progress.done ?? 0) === 0 && Date.now() - started < 1000) {
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  const stoppedAt = Date.now()
  await store.stopScan()
  await pending
  const state = store.snapshot()
  assert.equal(state.roots[0].status, 'online')
  assert.ok(state.albums.some((album) => album.id === existingId))
  assert.ok(Date.now() - stoppedAt < 5000)
})

test('real WAV parsing exposes duration, lossless technical metadata, and byte-accurate Range playback', async (t) => {
  const { root, store, temporary } = await fixture(t)
  const folder = await fakeAlbum(root, 'Test WAV', [])
  const bytes = wavFixture()
  await fs.writeFile(path.join(folder, '1-01 Test.wav'), bytes)
  await store.scan()
  const track = store.snapshot().albums[0].tracks[0]
  assert.equal(track.format, 'WAV')
  assert.equal(track.duration, 1)
  assert.equal(track.sampleRate, 48000)
  assert.equal(track.bitsPerSample, 16)
  assert.equal(track.lossless, true)
  assert.equal(track.discNumber, 1)
  assert.equal(track.trackNumber, 1)
  assert.equal(track.browserPlayable, true)
  assert.equal('_path' in track, false)
  const distDir = path.join(temporary, 'dist')
  await fs.mkdir(distDir)
  await fs.writeFile(path.join(distDir, 'index.html'), '<h1>fixture</h1>')
  const { server } = await createMusicServer({ store, distDir, autoScan: false })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)) })
  const origin = `http://127.0.0.1:${server.address().port}`
  const ranged = await fetch(`${origin}${track.audioUrl}`, { headers: { Range: 'bytes=0-43' } })
  assert.equal(ranged.status, 206)
  assert.equal(ranged.headers.get('content-range'), `bytes 0-43/${bytes.length}`)
  assert.deepEqual(Buffer.from(await ranged.arrayBuffer()), bytes.subarray(0, 44))
  const suffix = await fetch(`${origin}${track.audioUrl}`, { headers: { Range: 'bytes=-9' } })
  assert.equal(suffix.status, 206)
  assert.equal((await suffix.arrayBuffer()).byteLength, 9)
  const invalid = await fetch(`${origin}${track.audioUrl}`, { headers: { Range: `bytes=${bytes.length}-` } })
  assert.equal(invalid.status, 416)
  assert.equal(invalid.headers.get('content-range'), `bytes */${bytes.length}`)
  assert.equal((await fetch(`${origin}/api/audio/not-indexed`)).status, 404)
  assert.equal((await fetch(`${origin}/api/library`, { headers: { Origin: 'https://unrelated.example' } })).status, 403)
  assert.equal((await fetch(`${origin}/api/library/scan`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' })).status, 415)
  assert.equal((await fetch(`${origin}/api/foobar/player`)).status, 503)
  const library = await (await fetch(`${origin}/api/library`)).json()
  assert.equal(library.albums.length, 1)
  store.introductionProvider = { lookup: async () => ({ status: 'matched', description: 'A synthetic encyclopedia introduction.', descriptionSource: { name: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Test_fixture' } }) }
  const introduction = await fetch(`${origin}/api/library/introductions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ albumIds: [library.albums[0].id], force: true }) })
  assert.equal(introduction.status, 202, 'introduction updates must not require a MusicBrainz contact')
  await store.introductionsPromise
  assert.equal(store.snapshot().introductions.updated, 1)
  assert.equal(store.snapshot().albums[0].description, 'A synthetic encyclopedia introduction.')
  const malformedUpdate = await fetch(`${origin}/api/library/introductions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"force":"yes"}' })
  assert.equal(malformedUpdate.status, 400)
})

test('incremental scan detects additions/removals, caches unchanged tags, and preserves a disconnected root', async (t) => {
  let reads = 0
  const { root, store } = await fixture(t, { metadataParser: async () => { reads += 1; return { common: { album: 'Album', artist: 'Artist', genre: ['Mandopop'] }, format: { duration: 10 } } } })
  const first = await fakeAlbum(root, 'First')
  await store.scan()
  assert.equal(reads, 1)
  const firstId = store.snapshot().albums[0].id
  await store.scan()
  assert.equal(reads, 1, 'unchanged metadata should be read from the cached index')
  await fakeAlbum(root, 'Second')
  await store.scan()
  assert.equal(store.snapshot().albums.length, 2)
  assert.equal(reads, 2)
  await fs.rm(first, { recursive: true })
  await store.scan()
  assert.equal(store.snapshot().albums.length, 1)
  assert.ok(store.snapshot().albums.every((album) => album.id !== firstId))
  const disconnected = `${root}-disconnected`
  await fs.rename(root, disconnected)
  await store.scan()
  assert.equal(store.snapshot().albums.length, 1)
  assert.equal(store.snapshot().roots[0].status, 'offline')
  assert.equal(store.snapshot().albums[0].offline, true)
  await fs.rename(disconnected, root)
  await store.scan()
  assert.equal(store.snapshot().albums[0].offline, false)
})

test('v3 metadata upgrades from the saved index without source reparsing and derives v4 playback fields', async (t) => {
  let reads = 0
  const metadataParser = async (file) => {
    reads += 1
    return { common: { album: 'Cached album', artist: 'Cached artist', genre: ['Jazz'], composer: ['Cached composer'] }, format: { codec: file.endsWith('.dsf') ? 'DSD' : file.endsWith('.ape') ? 'APE' : 'FLAC', duration: 123, bitsPerSample: 24, sampleRate: 96000, numberOfChannels: 2, lossless: true } }
  }
  const { root, store } = await fixture(t, { metadataParser })
  const folder = await fakeAlbum(root, 'Cached', ['01.flac', '02.dsf'])
  await store.scan()
  const before = JSON.parse(JSON.stringify(store.snapshot()))
  const sourceBefore = await fs.readFile(path.join(folder, '01.flac'))
  for (const track of store.index.albums[0].tracks) {
    track._metadataVersion = 3
    if (track.format === 'DSF') track.localDecodable = false
  }
  await store.saveIndex()
  reads = 0
  const restored = await new MusicLibraryStore({ dataDir: store.dataDir, metadataParser, albumLayout: 'legacy' }).init()
  restored.config.scanWorkers = 1
  assert.deepEqual(JSON.parse(JSON.stringify(restored.snapshot().albums)), before.albums, 'cached library remains available before the startup scan')
  await restored.scan()
  assert.equal(reads, 0, 'v3 contains the same parsed tag schema; do not re-read source tags merely for v4 routes')
  assert.deepEqual(JSON.parse(JSON.stringify(restored.snapshot().albums)), before.albums, 'technical fields, local credits and album identity survive migration')
  assert.ok(restored.index.albums[0].tracks.every((track) => track._metadataVersion >= 4))
  const snapshot = restored.snapshot()
  const [flac, dsd] = snapshot.albums[0].tracks
  assert.equal(flac.decodedAudioUrl, `/api/decoded-audio/${flac.id}`)
  assert.equal(flac.localDecodable, true)
  assert.equal(dsd.localDecodable, true)
  assert.equal(dsd.browserPlayable, false)
  for (const track of snapshot.albums[0].tracks) {
    for (const key of ['_path', '_fingerprint', '_common', '_embeddedCover', '_metadataVersion']) assert.equal(key in track, false, `${key} remains private`)
  }
  assert.deepEqual(await fs.readFile(path.join(folder, '01.flac')), sourceBefore, 'migration never rewrites the source')
  await fs.writeFile(path.join(folder, '03.ape'), 'new APE metadata fixture')
  await restored.scan()
  assert.equal(reads, 1, 'newly supported formats still require their own metadata read')
  assert.equal(restored.snapshot().albums[0].tracks.find((track) => track.format === 'APE').codec, 'APE')
  assert.equal(restored.snapshot().albums[0].tracks.find((track) => track.format === 'APE').localDecodable, true)
  await fs.appendFile(path.join(folder, '01.flac'), 'changed source')
  await restored.scan()
  assert.equal(reads, 2, 'changed source fingerprints are not hidden by schema compatibility')
  restored.index.albums[0].tracks.find((track) => track.format === 'FLAC')._metadataVersion = 2
  await restored.scan()
  assert.equal(reads, 3, 'pre-v3 schemas still reparse the missing credits metadata')
})

test('folder covers override embedded art; removing a cover reveals cached or newly extracted embedded art', async (t) => {
  const embedded = Buffer.from('embedded-test-image')
  const { root, store } = await fixture(t, { metadataParser: async (_file, options) => ({ common: { picture: options.skipCovers ? [] : [{ format: 'image/png', type: 'Cover (front)', data: embedded }] }, format: {} }) })
  const folder = await fakeAlbum(root)
  const cover = path.join(folder, 'Cover.png')
  await fs.writeFile(cover, 'folder-test-image')
  await store.scan()
  const album = store.snapshot().albums[0]
  assert.equal(store.artworkFile(album.id).path, cover)
  assert.equal(store.artworkFile(album.id).embedded, false)
  store.index.albums[0].tracks[0]._metadataVersion = 3
  await fs.unlink(cover)
  await store.scan()

  assert.equal(store.artworkFile(album.id).embedded, true)
  assert.deepEqual(await fs.readFile(store.artworkFile(album.id).path), embedded)
})

test('manual genres survive rescans and online refresh; editing the rules needs no audio rewrite', async (t) => {
  const { root, store } = await fixture(t, { metadataParser: async () => ({ common: { genre: ['国语流行音乐'], album: 'Album', artist: 'Artist' }, format: {} }) })
  await fakeAlbum(root)
  await store.scan()
  const album = store.snapshot().albums[0]
  assert.equal(album.genreId, 'mandopop')
  await store.updateRules({ ...store.rules, albumOverrides: { [album.id]: 'jazz' } })
  store.index.albums[0]._onlineGenres = ['Rock']
  assert.equal(store.snapshot().albums[0].genreId, 'jazz')
  await store.scan()
  assert.equal(store.snapshot().albums[0].genreId, 'jazz')
  const rulesFile = path.join(store.dataDir, 'genre-rules.json')
  const rules = JSON.parse(await fs.readFile(rulesFile, 'utf8'))
  rules.albumOverrides[album.id] = 'classical'
  await fs.writeFile(rulesFile, JSON.stringify(rules))
  await store.reloadRules()
  assert.equal(store.snapshot().albums[0].genreId, 'classical')
  assert.ok(await fs.stat(`${rulesFile}.backup`))
})

test('DSD is indexed without promising browser playback, and overlapping scans coalesce', async (t) => {
  let release
  let reads = 0
  const gate = new Promise((resolve) => { release = resolve })
  const { root, store } = await fixture(t, { metadataParser: async () => { reads += 1; await gate; return { common: {}, format: { codec: 'DSD', sampleRate: 2822400 } } } })
  await fakeAlbum(root, 'Genre/DSD', ['01.dsf', '02.dff'])
  const first = store.scan()
  const second = store.scan()
  release()
  await Promise.all([first, second])
  assert.equal(reads, 2)
  assert.deepEqual(store.snapshot().albums[0].tracks.map((track) => track.browserPlayable), [false, false])
  assert.deepEqual(store.snapshot().albums[0].tracks.map((track) => track.localDecodable), [true, true])
  const reloaded = await new MusicLibraryStore({ dataDir: store.dataDir }).init()
  assert.equal(reloaded.snapshot().albums.length, 1, 'cached library is available before another scan')
  assert.deepEqual(reloaded.snapshot().albums[0].tracks.map((track) => track.localDecodable), [true, true], 'DSF and DFF are immediately available through local decoding after startup')
})

test('DSF and padded DFF keep their duration and sample rate with one or two scan workers', async t => {
  for (const workers of [1, 2]) {
    const { root, store } = await fixture(t)
    store.config.scanWorkers = workers
    t.after(() => store.metadataPool?.close())
    for (const format of ['dsf', 'dff']) {
      const { buffer } = createDsdFixture({ format, duration: 0.25 })
      await fs.writeFile(path.join(root, '01.' + format.toUpperCase()), buffer)
    }
    await Promise.all([store.scan(), store.scan()])
    const tracks = store.snapshot().albums.flatMap(album => album.tracks)
    assert.deepEqual(tracks.map(track => track.format).sort(), ['DFF', 'DSF'])
    for (const track of tracks) {
      assert.equal(track.sampleRate, 2822400)
      assert.equal(track.duration, 0.25)
      assert.equal(track.localDecodable, true)
      assert.equal(track.browserPlayable, false)
    }
  }
})

test('ambiguous online matches never assign guessed production credits or genres', async (t) => {
  let calls = 0
  const candidate = { title: 'Album', id: 'ad934c98-0bbd-4060-8ebf-c5a23d2f2b6b', score: 100, 'track-count': 1, 'artist-credit': [{ name: 'Artist' }] }
  const { root, store } = await fixture(t, {
    metadataParser: async () => ({ common: { album: 'Album', artist: 'Artist', genre: ['Jazz'] }, format: {} }),
    musicBrainzContact: 'test@example.invalid',
    fetcher: async () => { calls += 1; return { ok: true, json: async () => ({ releases: [candidate, { ...candidate, id: 'bd934c98-0bbd-4060-8ebf-c5a23d2f2b6b' }] }) } },
  })
  await fakeAlbum(root)
  await store.scan()
  await store.enrich()
  const album = store.snapshot().albums[0]
  assert.equal(calls, 1)
  assert.equal(album.online.status, 'uncertain')
  assert.equal(album.genreId, 'jazz')
  assert.deepEqual(album.producers, [])
})

test('album introductions follow matched release-group links, retain attribution, and never use local comments', async (t) => {
  const releaseId = 'ad934c98-0bbd-4060-8ebf-c5a23d2f2b6b'
  const groupId = 'bd934c98-0bbd-4060-8ebf-c5a23d2f2b6b'
  const requests = []
  const { root, store } = await fixture(t, {
    metadataParser: async () => ({ common: { album: 'Album', artist: 'Artist', musicbrainz_albumid: releaseId, comment: [{ text: 'A mastering note, not an introduction.' }] }, format: { lossless: false, codec: 'MPEG-4/AAC' } }),
    musicBrainzContact: 'test@example.invalid',
    fetcher: async (url) => {
      requests.push({ url: url.href, time: Date.now() })
      let result
      if (url.pathname === `/ws/2/release/${releaseId}`) result = { 'release-group': { id: groupId }, genres: [{ name: 'Jazz', count: 2 }], relations: [], media: [] }
      else if (url.pathname === `/ws/2/release-group/${groupId}`) result = { relations: [{ type: 'wikidata', url: { resource: 'https://www.wikidata.org/wiki/Q123' } }] }
      else if (url.hostname === 'www.wikidata.org') result = { entities: { Q123: { sitelinks: { zhwiki: { title: '测试专辑' } } } } }
      else if (url.hostname === 'zh.wikipedia.org') result = { query: { pages: [{ title: '测试专辑', extract: 'This is an attributed online fixture introduction.' }] } }
      else throw new Error(`Unexpected network target ${url}`)
      return { ok: true, json: async () => result }
    },
  })
  await fakeAlbum(root, 'Album', ['01.m4a'])
  await store.scan()
  const before = store.snapshot().albums[0]
  assert.equal(before.description, undefined)
  assert.equal(before.localNote, 'A mastering note, not an introduction.')
  assert.equal(before.tracks[0].lossless, false)
  await store.updateRules({ ...store.rules, albumOverrides: { [before.id]: 'classical' } })
  await store.enrich()
  const after = store.snapshot().albums[0]
  assert.equal(after.description, 'This is an attributed online fixture introduction.')
  assert.equal(after.descriptionSource.name, '维基百科')
  assert.ok(after.descriptionSource.url.startsWith('https://zh.wikipedia.org/wiki/'))
  assert.equal(after.online.descriptionStatus, 'available')
  assert.equal(after.genreId, 'classical')
  assert.equal(requests.length, 4)
  for (let i = 1; i < requests.length; i += 1) assert.ok(requests[i].time - requests[i - 1].time >= 1000)
  await store.enrich()
  assert.equal(requests.length, 4, 'automatic enrichment does not refetch a cached match')
  assert.equal(store.enrichPromise, null, 'empty enrichment queues do not leave a stale in-flight promise')
})

test('folder layout splits root and column singles and keeps deeper direct tracks together', async (t) => {
  const { root, store } = await fixture(t, {
    albumLayout: 'deep',
    metadataParser: async (file) => ({
      common: { album: 'Tag Album', title: path.parse(file).name, artist: 'Artist' },
      format: {},
    }),
  })
  store.config.grouping = 'album'
  const writeTracks = async (relative, names) => {
    const folder = path.join(root, relative)
    await fs.mkdir(folder, { recursive: true })
    for (const name of names) await fs.writeFile(path.join(folder, name), Buffer.from('fixture'))
  }
  await writeTracks('', ['root.mp3', 'root2.mp3'])
  await writeTracks('Album', ['x.mp3', 'y.mp3'])
  await writeTracks('Album/Cover', ['cover.jpg'])
  await writeTracks('Album/Lyrics', ['x.lrc'])
  await writeTracks('Album/Deep', ['only.mp3'])
  await writeTracks('Genre/OnlyOne', ['only.mp3'])
  await writeTracks(path.join('Artist', 'Level2'), ['a.mp3', 'b.mp3'])
  await writeTracks(path.join('Artist', 'Level2', 'Deep'), ['c.mp3', 'd.mp3'])
  await writeTracks(path.join('Artist', 'Level2', 'Mixed'), ['loose.mp3'])
  await writeTracks(path.join('Artist', 'Level2', 'Mixed', 'Further'), ['e.mp3'])
  await store.scan()
  const albums = store.snapshot().albums
  const at = (...parts) => albums.filter((album) => path.resolve(album.folder) === path.resolve(root, ...parts))
  const rootTracks = at()
  assert.equal(rootTracks.length, 2)
  assert.ok(rootTracks.every(a => a.tracks.length === 1 && a.title === 'Tag Album'))
  assert.equal(rootTracks[0].rawGenres[0], path.basename(root))
  assert.equal(store.snapshot().genres.find(g => g.id === rootTracks[0].genreId).name, path.basename(root))
  assert.deepEqual(rootTracks.map(a => a.tracks[0].title), ['root', 'root2'])
  const level1 = at('Album')
  assert.equal(level1.length, 2)
  assert.ok(level1.every(a => a.tracks.length === 1 && a.title === 'Tag Album' && !a.coverUrl))
  assert.notEqual(level1[0].id, level1[1].id)
  assert.deepEqual(level1.map(a => a.tracks[0].title), ['x', 'y'])
  assert.equal(level1[0].genreId, at('Album', 'Deep')[0].genreId)
  assert.equal(at('Album', 'Cover').length + at('Album', 'Lyrics').length, 0)
  assert.notEqual(at('Album', 'Deep')[0].id, at('Artist', 'Level2', 'Deep')[0].id)
  assert.equal(albums.length, 10)
  const ids = albums.flatMap(album => album.tracks.map(track => track.id))
  assert.equal(ids.length, 12)
  assert.equal(new Set(ids).size, ids.length)
  const onlyOne = at('Genre', 'OnlyOne')
  assert.equal(onlyOne.length, 1, 'a leaf album with one track is still one album')
  assert.equal(onlyOne[0].tracks.length, 1)
  assert.equal(onlyOne[0].title, 'OnlyOne', 'a one-track album uses its folder name')
  const level2 = at('Artist', 'Level2')
  assert.equal(level2.length, 1)
  assert.equal(level2[0].tracks.length, 2)
  assert.equal(level2[0].title, 'Level2')
  const deep = at('Artist', 'Level2', 'Deep')
  assert.equal(deep.length, 1, 'a deepest folder below level 2 remains one album')
  assert.equal(deep[0].tracks.length, 2)
  assert.equal(deep[0].title, 'Deep', 'multi-track album uses its folder name')
  const mixed = at('Artist', 'Level2', 'Mixed')
  assert.equal(mixed.length, 1)
  assert.equal(mixed[0].tracks.length, 1)
  assert.equal(mixed[0].title, 'Mixed')
  const further = at('Artist', 'Level2', 'Mixed', 'Further')
  assert.equal(further.length, 1)
  assert.equal(further[0].tracks.length, 1)
  assert.equal(further[0].title, 'Further', 'a one-track leaf uses its folder name')
})

test('folder names take priority over aliases, embedded genres and online categories in every view', async t => {
  const { root, store } = await fixture(t, {
    albumLayout: 'deep',
    metadataParser: async file => ({ common: { album: path.basename(file), artist: path.basename(file), genre: ['Rock'] }, format: {} }),
  })
  store.config.grouping = 'track'
  await fakeAlbum(root, '古典音乐', ['a.flac', 'b.flac'])
  await fakeAlbum(root, '古典音乐/全集/CD1', ['1.flac'])
  await fakeAlbum(root, '古典音乐/全集/CD2', ['2.flac'])
  await fakeAlbum(root, '古典/精选', ['3.flac'])
  await store.scan()
  const album = store.index.albums.find(a => a.title === 'a.flac')
  album._onlineGenres = ['Jazz']
  store.onChange()
  const { albums, genres } = store.snapshot()
  const column = genres.find(g => g.name === '古典音乐')
  assert.equal(store.state().counts.genres, 2)
  assert.equal(store.lyricContext(album.tracks[0].id).album.title, 'a.flac')
  assert.equal(column.albumCount, 4)
  assert.equal(genres.find(g => g.name === '古典').albumCount, 1)
  assert.deepEqual(albums.filter(a => a.genreId === column.id).map(a => a.title).sort(), ['CD1', 'CD2', 'a.flac', 'b.flac'])
  assert.equal(store.columnTracks(column.id).total, 4)
  assert.equal(store.albumDetail(album.id).genreId, column.id)
  assert.equal(store.summarySnapshot().albums.find(a => a.id === album.id).genreId, column.id)
  await store.updateRules({ ...store.rules, albumOverrides: { [album.id]: 'jazz' } })
  await store.scan()
  assert.equal(store.albumDetail(album.id).genreId, 'jazz')
  assert.equal(store.columnTracks(column.id).total, 3)
  assert.equal(store.state().counts.genres, 3)
})

test('old folder cards split at startup without reading music, changing track IDs or leaking shared art', async t => {
  let reads = 0
  const metadataParser = async file => {
    reads++
    return { common: { title: path.basename(file), album: 'Tag', artist: 'Artist' }, format: {} }
  }
  const { root, store } = await fixture(t, { albumLayout: 'deep', metadataParser })
  await fs.writeFile(path.join(root, 'root.mp3'), 'fixture')
  await fakeAlbum(root, 'Folder', ['a.mp3', 'b.mp3'])
  await store.scan()
  const previous = store.snapshot()
  const index = structuredClone(store.index)
  const groups = new Map()
  for (const card of index.albums) {
    const folder = card.folder
    const id = 'album-' + createHash('sha256').update(folder).digest('hex').slice(0, 24)
    if (!groups.has(folder)) groups.set(folder, { ...card, id, title: path.basename(folder), _single: undefined,
      description: 'Old folder', descriptionSource: { url: 'https://example.invalid' },
      _cover: { path: path.join(folder, 'cover.jpg'), embedded: false }, tracks: [] })
    groups.get(folder).tracks.push({ ...card.tracks[0], albumId: id })
  }
  index.albums = [...groups.values()]
  const old = JSON.stringify(index)
  await fs.writeFile(path.join(store.dataDir, 'library-index.json'), old)
  const open = () => new MusicLibraryStore({ dataDir: store.dataDir, metadataParser }).init()
  const migrated = await open()
  const identity = albums => albums.map(a => [a.id, a.title, a.tracks.map(t => t.id)])
  assert.deepEqual(identity(migrated.snapshot().albums), identity(previous.albums))
  assert.equal(migrated.snapshot().albums.length, 3)
  assert.ok(migrated.snapshot().albums.every(a => a.title === 'Tag' && !a.coverUrl))
  assert.ok(migrated.snapshot().albums.filter(a => a.folder !== root).every(a => !a.description))
  assert.equal(await fs.readFile(path.join(store.dataDir, 'library-index.before-single-cards.json'), 'utf8'), old)
  assert.equal(reads, 3)
  await migrated.scan()
  assert.equal(reads, 3)
  const reopened = await open()
  assert.deepEqual(identity(reopened.snapshot().albums), identity(previous.albums))
  assert.equal(reopened.trackIndexPage().total, 3)
  for (const album of reopened.index.albums) assert.ok(album.tracks.every(t => t.albumId === album.id))
})

test('single titles and artwork use only their own tags and matching basename', async t => {
  const { root, store } = await fixture(t, {
    albumLayout: 'deep',
    metadataParser: async (file, options) => {
      const stem = path.parse(file).name
      return { common: {
        artist: 'Artist', title: stem === 'c' ? '' : 'Title ' + stem,
        album: stem === 'a' ? 'Album A' : ' ',
        picture: stem === 'a' && !options.skipCovers ? [{ format: 'image/png', data: Buffer.from('A') }] : [],
      }, format: {} }
    },
  })
  const folder = await fakeAlbum(root, 'music', ['a.flac', 'b.flac', 'c.flac'])
  await fs.writeFile(path.join(root, 'a.flac'), 'fixture')
  for (const file of ['a.jpg', 'B.webp', 'cover.png', 'other.jpg']) await fs.writeFile(path.join(folder, file), 'fixture')
  await store.scan()
  const singles = store.snapshot().albums
  assert.equal(singles.length, 4)
  const [a, b, c] = singles.filter(item => item.folder === folder)
  assert.notEqual(a.genreId, singles.find(item => item.folder === root).genreId)
  assert.deepEqual([a.title, b.title, c.title], ['Album A', 'Title b', 'c'])
  assert.equal(store.artworkFile(a.id).embedded, true)
  assert.equal(store.artworkFile(b.id).path, path.join(folder, 'B.webp'))
  assert.equal(store.artworkFile(c.id), null)
  assert.equal(store.artworkFile(singles.find(item => item.folder === root).id).embedded, true)
  await store.scan()
  assert.deepEqual(store.snapshot().albums, singles)
})

test('album cover order respects explicit files, later embedded images, artwork folders and safe fallbacks', async t => {
  const probes = []
  const { root, store } = await fixture(t, {
    albumLayout: 'deep',
    metadataParser: async (file, options) => {
      if (!options.skipCovers) probes.push(path.basename(file))
      const picture = !options.skipCovers && file.endsWith('02.flac')
        ? [{ format: 'image/png', type: 'Cover (front)', data: Buffer.from('second') }] : []
      return { common: { title: path.basename(file), picture }, format: {} }
    },
  })
  const folder = await fakeAlbum(root, 'Genre/Album', ['01.flac', '02.flac', '03.flac'])
  const art = await fakeAlbum(root, 'Genre/Album/Artwork', ['front.JPG'])
  for (const file of ['Folder.jpg', 'COVER.PNG', 'other.webp', 'back.jpg', '歌词.jpg', 'CD1.png', 'Disc.jpg']) {
    await fs.writeFile(path.join(folder, file), 'fixture')
  }
  const scan = async () => {
    await store.scan()
    assert.equal(store.snapshot().albums.length, 1)
    return store.artworkFile(store.snapshot().albums[0].id)
  }
  assert.equal((await scan()).path, path.join(folder, 'COVER.PNG'))
  await fs.unlink(path.join(folder, 'COVER.PNG'))
  assert.equal((await scan()).path, path.join(folder, 'Folder.jpg'))
  assert.deepEqual(probes, [])
  await fs.unlink(path.join(folder, 'Folder.jpg'))
  assert.equal((await scan()).embedded, true)
  assert.deepEqual(probes, ['01.flac', '02.flac'])
  assert.equal((await scan()).embedded, true)
  assert.equal(probes.length, 2)
  await fs.unlink(path.join(folder, '02.flac'))
  const external = await scan()
  assert.equal(external.path, path.join(art, 'front.JPG'))
  await fs.writeFile(external.path, 'different image')
  assert.notEqual((await scan()).version, external.version)
  await fs.unlink(external.path)
  assert.equal((await scan()).path, path.join(folder, 'other.webp'))
  await fs.unlink(path.join(folder, 'other.webp'))
  assert.equal(await scan(), null)
  assert.deepEqual(probes, ['01.flac', '02.flac', '03.flac'])
})

test('last scan diagnostics are saved and visible after reopening the library', async (t) => {
  const { temporary, root, store } = await fixture(t, {
    albumLayout: 'deep',
    metadataParser: async (file) => ({
      common: { album: 'Persisted Album', title: path.parse(file).name, artist: 'Artist' },
      format: {},
    }),
  })
  const folder = path.join(root, 'Persisted')
  await fs.mkdir(folder, { recursive: true })
  await fs.writeFile(path.join(folder, '01.mp3'), Buffer.from('fixture'))
  await store.scan()
  assert.equal(store.scanStatus.diagnostics.length, 1)
  assert.ok(store.scanStatus.finishedAt)

  const reopened = await new MusicLibraryStore({
    dataDir: path.join(temporary, 'index'),
    defaultRoots: [root],
    albumLayout: 'deep',
  }).init()
  assert.equal(reopened.scanStatus.running, false)
  assert.equal(reopened.scanStatus.diagnostics.length, 1)
  assert.equal(reopened.scanStatus.diagnostics[0].path, root)
  assert.ok(reopened.scanStatus.finishedAt)
})

test('Range validation rejects malformed and multipart requests and clips an excessive end', () => {
  assert.equal(parseRange('bytes=0-2,4-5', 10), false)
  assert.equal(parseRange('bytes=-0', 10), false)
  assert.equal(parseRange('bytes=7-2', 10), false)
  assert.equal(parseRange('bytes=0-', 0), false)
  assert.deepEqual(parseRange('bytes=7-99', 10), { start: 7, end: 9 })
})

test('indexed pages, delta scans and root removal agree with full snapshots', async (t) => {
  const { store, root } = await fixture(t, {
    albumLayout: 'deep',
    metadataParser: async file => ({ common: { title: path.basename(file) }, format: {} }),
  })
  const first = await fakeAlbum(root, 'Genre/First', ['a.mp3', 'b.mp3'])
  await fakeAlbum(root, 'Genre/Second', ['c.mp3'])
  await store.scan({ stateOnly: true })
  const summary = store.summarySnapshot()
  assert.equal(store.snapshotCache, null)
  assert.deepEqual(summary.albums.map(album => album.tracks), [[], []])
  const before = store.snapshot()
  const tracks = before.albums.flatMap(album => album.tracks)
  const ids = tracks.map(track => track.id)
  assert.deepEqual(store.trackIndexPage(1, 2).tracks.map(track => track.id), ids.slice(1))
  assert.deepEqual(store.trackIndexPage(3, 2).tracks, [])
  assert.deepEqual(store.columnTracks(before.albums[0].genreId, 1, 1).tracks.map(track => track.id), [ids[1]])
  assert.equal(store.lyricContext(ids[0]).track.title, tracks[0].title)
  assert.equal(store.trackFile(ids[0]).allowedRoot, root)

  await fs.unlink(path.join(first, 'a.mp3'))
  await fs.writeFile(path.join(first, 'new.mp3'), 'fixture')
  await store.scan({ stateOnly: true })
  const delta = store.snapshot(false, before.sessionId + '/' + before.revision)
  assert.equal(delta.albums.length, 1)
  const byId = new Map([...before.albums, ...delta.albums].map(album => [album.id, album]))
  assert.deepEqual(delta.albumOrder.map(id => byId.get(id)), store.snapshot().albums)
  assert.equal(store.snapshot(false, 'unrelated/0').albumOrder, undefined)
  assert.equal(store.trackFile(ids[0]), null)
  await store.updateConfig({ roots: [] })
  assert.equal(store.state().counts.tracks, 0)
  assert.equal(store.trackFile(ids[2]), null)
  assert.equal(store.albumDetail(before.albums[1].id), null)
  assert.equal(store.snapshot().albums.length, 0)
})
