import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { MusicLibraryStore } from './music-library.mjs'

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'rhine-db-'))
  const root = path.join(dir,'songs'), dataDir = path.join(dir,'db')
  const folder = path.join(root,'genre','a'), other = path.join(root,'genre','b')
  await Promise.all([folder,other].map(p=>fs.mkdir(p,{recursive:true})))
  const song = path.join(folder,'01.mp3')
  await fs.writeFile(song,'a')
  await fs.writeFile(path.join(other,'02.mp3'),'b')
  let reads = 0
  const open = (sqlite=true) => new MusicLibraryStore({sqlite,dataDir,defaultRoots:[root],
    metadataParser:async file=>{ reads++;return {common:{title:await fs.readFile(file,'utf8')},format:{}} }
  }).init()
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5}))
  return {open,root,folder,song,dataDir,other,reads:()=>reads}
}

test('migration keeps original bytes, IDs and cached tags; change, rebuild and offline drive',async t=>{
  const {open,root,song,dataDir,reads}=await fixture(t)
  const legacy=await open(false)
  await legacy.scan()
  const json=path.join(dataDir,'library-index.json')
  const original=await fs.readFile(json,'utf8')
  const store=await open()
  assert.ok(store.database)
  store.config.autoScanOnStart = true
  store.index.scannedAt = '2020-01-01'
  assert.equal(store.shouldAutoScan(),false)
  const ids=s=>s.index.albums.flatMap(a=>[a.id,...a.tracks.map(x=>x.id)])
  assert.deepEqual(ids(legacy),ids(store))
  assert.equal(reads(),2)
  const revision=store.revision
  await store.scan()
  assert.equal(store.revision,revision)
  assert.equal(reads(),2)
  assert.equal(store.database.lastWrite.albums,0)
  await fs.writeFile(song,'new title')
  await store.scan()
  assert.equal(store.database.lastWrite.albums,1)
  assert.equal(reads(),3)
  assert.equal((await open()).index.albums[0].tracks[0].title,'new title')
  await store.scan({mode:'rebuild'})
  assert.equal(reads(),5)
  await fs.rename(root,root+'-offline')
  await store.scan()
  assert.ok(store.index.albums.every(a=>a.offline))
  assert.deepEqual(ids(legacy),ids(await open()))
  await fs.rename(root+'-offline',root)
  await store.scan()
  assert.ok(store.index.albums.every(a=>!a.offline))
  assert.equal(reads(),5)
  assert.equal(await fs.readFile(json,'utf8'),original)
})

test('scoped refresh merges additions, deletes and renames in folder order',async t=>{
  const {open,root,folder,song,other,reads}=await fixture(t)
  const s=await open()
  await s.updateConfig({watchLibrary:true})
  s.startWatching()
  t.after(()=>s.watcher.close())
  await s.scan()
  const previous=s.index.albums[1]
  await fs.writeFile(song,'abc')
  s.watcher.note(root,path.relative(root,song))
  await s.scan({mode:'quick'})
  assert.equal(s.index.albums[1],previous)
  assert.equal(reads(),3)
  const dest=path.join(root,'genre','c')
  await fs.rename(folder,dest)
  for(const f of [folder,dest]) s.watcher.note(root,path.relative(root,f))
  await s.scan({mode:'quick'})
  assert.deepEqual(s.index.albums.map(a=>a.folder),[other,dest])
  await fs.unlink(path.join(dest,'01.mp3'))
  s.watcher.note(root,path.relative(root,path.join(dest,'01.mp3')))
  await s.scan({mode:'quick'})
  assert.deepEqual((await open()).index.albums.map(a=>a.folder),[other])
})

test('real recursive watcher coalesces writes and detects edited tags',async t=>{
  const {open,song,reads}=await fixture(t)
  const s=await open()
  await s.updateConfig({watchLibrary:true})
  s.startWatching()
  t.after(()=>s.watcher.close())
  await s.scan()
  await fs.writeFile(song,'changed')
  await fs.writeFile(song,'final')
  for(let i=0;i<60 && s.index.albums[0].tracks[0].title!=='final';i++) await delay(100)
  await s.scanPromise
  assert.equal(s.index.albums[0].tracks[0].title,'final')
  assert.equal(reads(),3)
})

test('a stale writer cannot replace another committed generation',async t=>{
  const {open}=await fixture(t)
  const a=await open(), b=await open()
  await a.scan()
  await assert.rejects(b.saveIndex(),/其他实例/)
  assert.equal((await open()).index.albums.length,2)
})

test('stop, reopen and resume keep previously committed tracks',async t=>{
  const {open,reads}=await fixture(t)
  const s=await open()
  await s.scan()
  const running=s.scan()
  await s.stopScan()
  await running
  const restored=await open()
  assert.ok(restored.interruptedScan)
  await restored.scan()
  assert.equal(reads(),2)
  assert.equal((await open()).interruptedScan,undefined)
})

test('invalid legacy snapshot is preserved, never replaced with empty data',async t=>{
  const {open,dataDir}=await fixture(t)
  await fs.mkdir(dataDir)
  const json=path.join(dataDir,'library-index.json')
  await fs.writeFile(json,'{"version":1,"albums":[')
  await assert.rejects(open())
  await assert.rejects(fs.access(path.join(dataDir,'library.sqlite')))
})

test('interrupted SQL transaction and duplicate identity leave the committed DB intact',async t=>{
  const {open}=await fixture(t)
  const s=await open()
  await s.scan()
  const first=s.index.albums[0]
  first.title='should roll back'
  s.index.albums.push(first)
  await assert.rejects(s.saveIndex())
  const next=await open()
  assert.equal(next.index.albums.length,2)
  assert.notEqual(next.index.albums[0].title,first.title)
})

test('summary delta after edit agrees with the full catalog; repeated checks do not invalidate it',async t=>{
  const {open,song}=await fixture(t)
  const s=await open()
  await s.scan()
  const previous=s.summarySnapshot()
  await fs.writeFile(song,'new name')
  await s.scan()
  const delta=s.snapshot(true,previous.sessionId+'/'+previous.revision)
  assert.equal(delta.albums.length,1)
  assert.equal(delta.albums[0].tracks.length,0)
  assert.deepEqual(delta.albumOrder,s.summarySnapshot().albums.map(a=>a.id))
  const revision=s.revision
  await s.scan()
  assert.equal(s.revision,revision)
  const first=s.index.albums[0].tracks[0]
  assert.equal(s.catalog().lookup(first.id).track.title,'new name')
  assert.equal(s.catalog().lookup(first.id).album.id,first.albumId)
})

test('an interruption during cold directory enumeration retains completed metadata on reopen',async t=>{
  const {open,root,reads}=await fixture(t)
  for(let i=0;i<36;i++) {
    const folder=path.join(root,'genre','extra'+i)
    await fs.mkdir(folder)
    await fs.writeFile(path.join(folder,'01.wav'),'sample')
  }
  const s=await open()
  const enqueue=s.queueJournal.bind(s)
  let n=0
  s.queueJournal=async album=>{
    await enqueue(album)
    if(++n===12) s.scanAbort.abort()
  }
  await s.scan()
  const restored=await open()
  const kept=restored.index.albums.length
  assert.ok(kept>=12 && kept<38)
  assert.ok(restored.scanStatus.stopped)
  const before=reads()
  await restored.scan()
  assert.equal(restored.index.albums.length,38)
  assert.equal(reads()-before,38-kept)
})

test('restart after process exit during a write recovers the last committed catalog',async t=>{
  const {open,dataDir,reads}=await fixture(t)
  const s=await open()
  await s.scan()
  const file=path.join(dataDir,'library.sqlite')
  // Force dirty pages to disk. Exit before COMMIT leaves a hot rollback journal.
  const {spawnSync}=await import('node:child_process')
  const child=spawnSync(process.execPath,['-e',`
    const db=new (require('node:sqlite').DatabaseSync)(process.argv[1])
    db.exec("PRAGMA cache_size=2; BEGIN IMMEDIATE; UPDATE albums SET payload=zeroblob(1048576)")
    process.exit(71)
  `,file],{encoding:'utf8',windowsHide:true,timeout:15000})
  assert.equal(child.status,71,child.error?.message ?? child.stderr)
  assert.ok((await fs.stat(file+'-journal')).size>512)
  const restored=await open()
  assert.deepEqual(restored.index.albums.map(a=>a.id),s.index.albums.map(a=>a.id))
  assert.equal(reads(),2)
  await restored.scan()
  assert.equal(reads(),2)
})
