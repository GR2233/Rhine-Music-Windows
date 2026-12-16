import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs/promises'
import { createReplayGain, integratedGain } from './replaygain.mjs'
import { gainFactor, ReplayGain } from '../src/music-replaygain.ts'

test('peak protection, bypass, preamp and silence', () => {
  const settings = { mode:'track', preamp:6, protect:true }
  assert.equal(gainFactor(settings,{db:4,peak:.8}),1.25)
  assert.equal(gainFactor(settings,{db:4,peak:null}),1)
  assert.equal(gainFactor({...settings,mode:'off'},{db:-12,peak:1}),1)
  assert.equal(gainFactor({...settings,protect:false},{db:-6,peak:1}),1)
  assert.equal(integratedGain([{blocks:{},peak:0}]),null)
})

test('late analysis cannot affect a different song or quality', async t => {
  const original = globalThis.fetch
  t.after(() => {globalThis.fetch = original})
  const requests = []
  globalThis.fetch = () => new Promise(resolve => requests.push(db => resolve({ok:true,json:async()=>({db,peak:.5})})))
  const seen = []
  const gain = new ReplayGain(track => seen.push(track.id))
  const song = {id:'qq-a',audioUrl:'/api/online/qq/stream?mid=a&quality=128'}
  gain.observe(song)
  assert.equal(requests.length,0)
  gain.settings.mode = 'track'
  gain.observe(song)
  song.audioUrl = song.audioUrl.replace('128','320')
  gain.observe(song)
  requests[1](-6)
  requests[0](5)
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(seen,['qq-a'])
  assert.ok(Math.abs(gain.factor(song)-.5012)<.001)
  gain.observe(null)
  assert.equal(gain.factor(song),1)
})

test('offline stereo WAV scan, cache and album gain without modifying source', {skip:process.platform!=='win32'}, async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(),'rhine-level-'))
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true}))
  const tracks = [{id:'a'},{id:'b'}]
  const store = {
    trackFile: id => ({path:path.join(dataDir,id+'.wav'),allowedRoot:dataDir}),
    catalog: () => ({lookup:()=>({album:{tracks}})})
  }
  const sources = []
  for (const {id} of tracks) {
    const wav = Buffer.alloc(44+48000*4*2)
    wav.write('RIFF'); wav.writeUInt32LE(wav.length-8,4); wav.write('WAVEfmt ',8)
    wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(2,22)
    wav.writeUInt32LE(48000,24); wav.writeUInt32LE(192000,28); wav.writeUInt16LE(4,32)
    wav.writeUInt16LE(16,34); wav.write('data',36); wav.writeUInt32LE(wav.length-44,40)
    for(let i=44;i<wav.length;i+=4) {
      const x = Math.round((id==='a'?16384:8192)*Math.sin(Math.PI*(i-44)/96))
      wav.writeInt16LE(x,i); wav.writeInt16LE(x,i+2)
    }
    sources.push(wav)
    await fs.writeFile(store.trackFile(id).path,wav)
  }
  const options = {store,dataDir,windowsBinary:path.resolve(import.meta.dirname,'../native/windows/bin/RhineWasapi.exe')}
  const measure = createReplayGain(options)
  const get = (id,mode='track')=>measure(id,null,mode,()=>false)
  const a = await get('a'), b = await get('b')
  assert.ok(Math.abs(a.db+12)<.2)
  assert.ok(Math.abs(b.db-a.db-6.02)<.15)
  assert.equal(a.peak,.5)
  const album = await get('a','album')
  assert.deepEqual(album,await get('b','album'))
  assert.ok(a.db<album.db && album.db<b.db)
  const cached = createReplayGain({...options,windowsBinary:'missing.exe'})
  assert.deepEqual(a,await cached('a',null,'track',()=>false))
  assert.deepEqual(await fs.readFile(store.trackFile('a').path),sources[0])
  console.log('Measured dB',a.db,b.db,album.db)
})

// Minimal FLAC metadata with Vorbis comments. No decoder is needed for tags.
test('embedded ReplayGain tags take priority over decoding', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(),'rhine-tags-'))
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true}))
  const file = path.join(dataDir,'tagged.flac')
  const le = n => { const b=Buffer.alloc(4); b.writeUInt32LE(n); return b }
  const comments = ['REPLAYGAIN_TRACK_GAIN=-7.25 dB','REPLAYGAIN_TRACK_PEAK=0.923',
    'REPLAYGAIN_ALBUM_GAIN=-4 dB','REPLAYGAIN_ALBUM_PEAK=0.99']
  const tags = Buffer.concat([le(0),le(comments.length),...comments.flatMap(v=>[le(v.length),Buffer.from(v)])])
  const header = Buffer.alloc(42)
  header.write('fLaC'); header[7]=34; header.writeUInt32BE(48000*4096+752,18)
  await fs.writeFile(file,Buffer.concat([header,Buffer.from([132,0,0,tags.length]),tags]))
  const measure = createReplayGain({dataDir,store:{trackFile:()=>({path:file,allowedRoot:dataDir})}})
  assert.deepEqual(await measure('test',null,'track',()=>false),{db:-7.25,peak:.923})
  assert.deepEqual(await measure('test',null,'album',()=>false),{db:-4,peak:.99})
})

test('manual play waits for metadata, locks on timeout and reuses a late result only next time', async t => {
  const original = globalThis.fetch
  t.after(()=>{globalThis.fetch=original})
  const resolve = new Map(), updates = []
  globalThis.fetch = (_,options) => new Promise(done=>{
    const {trackId}=JSON.parse(options.body)
    resolve.set(trackId, db=>done({ok:true,json:async()=>({db,peak:.8})}))
  })
  const gain = new ReplayGain(track=>updates.push(track.id))
  gain.settings.mode='track'
  const [a,b,c]=['a','b','c'].map(id=>({id,audioUrl:'/api/online/qq/stream?mid='+id}))
  gain.observe(a,b,c)
  assert.deepEqual([...resolve.keys()],['a','b','c'])
  const first=gain.beforeStart(a,()=>true)
  resolve.get('a')(-6)
  await first
  assert.ok(Math.abs(gain.factor(a)-.5012)<.001)
  gain.observe(b,c,a)
  await gain.beforeStart(b,()=>true)
  assert.equal(gain.factor(b),1)
  resolve.get('b')(-10)
  await new Promise(r=>setImmediate(r))
  assert.equal(gain.factor(b),1)
  assert.ok(!updates.includes('b'))
  gain.observe(a,b,c)
  gain.observe(b,c,a)
  await gain.beforeStart(b,()=>true)
  assert.ok(Math.abs(gain.factor(b)-.3162)<.001)
  gain.clear()
})

test('online gain validates hints, skips placeholder values and uses cache before provider', async t => {
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'rhine-platform-'))
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true}))
  let calls=0
  const measure=createReplayGain({dataDir,neteaseVolume:async()=>{calls++;return {gain:-4,peak:.9}}})
  for (const gain of [0, NaN, -999, 99, null])
    assert.ok(!await measure('qq-test','best','track',()=>false,{gain,peak:1}))
  assert.deepEqual(await measure('qq-test','128','track',()=>false,{gain:-6,peak:.91}),{db:-6,peak:.91})
  for (const quality of ['standard','standard','lossless'])
    assert.deepEqual(await measure('ne-1',quality,'track',()=>false),{db:-4,peak:.9})
  assert.equal(calls,2)
})

test('disabling normalization cancels current and speculative requests', async t => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  const signals = []
  globalThis.fetch = (_, {signal}) => new Promise((_, reject) => {
    signals.push(signal)
    signal.addEventListener('abort', () => reject(signal.reason), {once:true})
  })
  const gain = new ReplayGain(()=>{})
  const queue = ['a','b','c'].map(id=>({id, audioUrl:'/api/online/qq/stream?mid='+id}))
  gain.settings.mode = 'track'
  gain.observe(...queue)
  gain.settings.mode = 'off'
  gain.observe(...queue)
  assert.equal(signals.length,3)
  assert.ok(signals.every(s=>s.aborted))
})
