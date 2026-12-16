import {NativeAudioOutput} from './music-audio.mjs'
import assert from 'node:assert/strict'
import {setTimeout as sleep} from 'node:timers/promises'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
// Explicit Windows integration check. All samples and the host volume are zero.
const allowedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rhine-wasapi-'))
const file = path.join(allowedRoot, 'silence.wav')
const wav = Buffer.alloc(44 + 48000 * 4 * 3)
wav.write('RIFF')
wav.writeUInt32LE(wav.length - 8, 4)
wav.write('WAVEfmt ', 8)
wav.writeUInt32LE(16, 16)
wav.writeUInt16LE(1, 20)
wav.writeUInt16LE(2, 22)
wav.writeUInt32LE(48000, 24)
wav.writeUInt32LE(192000, 28)
wav.writeUInt16LE(4, 32)
wav.writeUInt16LE(16, 34)
wav.write('data', 36)
wav.writeUInt32LE(wav.length - 44, 40)
fs.writeFileSync(file, wav)
// A long stream verifies off-cache jumps. The three modes cover servers
// honoring, ignoring, and incorrectly reporting the requested range.
const long = Buffer.alloc(44+48000*4*48)
wav.copy(long,0,0,44)
long.writeUInt32LE(long.length-8,4)
long.writeUInt32LE(long.length-44,40)
let requests=0, mode='short'
let notifyOpening
const ranges=[]
const server=http.createServer((req,res)=>{
 requests++
 output.watchOpening(new URL(req.url, 'http://127.0.0.1'), res)
 if(res.writableEnded)return
 if(mode==='hold'){
   notifyOpening()
   const timeout=setTimeout(()=>res.destroy(),5000)
   res.once('close',()=>clearTimeout(timeout))
   return
 }
 const data=mode==='short'?wav:long
 const requested=Number(req.headers.range?.match(/bytes=(\d+)/)?.[1]||0)
 ranges.push(requested)
 const start=mode==='ignore'?0:requested
 res.setHeader('Content-Type','audio/wav')
 res.setHeader('Accept-Ranges','bytes')
 res.setHeader('Content-Length',data.length-start)
 if(start){
   res.statusCode=206
   const offset=mode==='invalid'?start+1:start
   res.setHeader('Content-Range','bytes '+offset+'-'+(data.length-1)+'/'+data.length)
 }
 if((mode==='stall' || mode==='reserve') && !start){
   // Deliver a prefix, then pause the source for several seconds. Decoded
   // samples should sustain playback as the decoder waits for the next page.
   const cut=(mode==='reserve'?8:3)*262144+137
   res.write(data.subarray(0,cut))
   const timer=setTimeout(()=>res.end(data.subarray(cut)),mode==='reserve'?2200:4900)
   res.once('close',()=>clearTimeout(timer))
 }else res.end(data.subarray(start))
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const output=new NativeAudioOutput({windowsBinary:path.resolve(import.meta.dirname,'../native/windows/bin/RhineWasapi.exe'),trackFile:()=>({path:file,allowedRoot}),onlineSource:(id,q)=>{assert.equal(q,'320');return 'http://127.0.0.1:'+server.address().port+'/api/online/qq/stream?mid=test&quality=320'}})
const send=(action,params={})=>output.command({action,...params})
try{
assert.ok((await output.devices()).length)
await assert.rejects(send('device',{deviceId:'../test'}))
await send('device',{deviceId:'default'})
await send('play',{trackId:'local1',transitionMode:'gapless',volume:0})
await sleep(250)
assert.equal((await send('replayGain',{trackId:'local1',replayGain:0.5})).replayGain,0.5)
assert.equal((await send('replayGain',{trackId:'stale',replayGain:1})).replayGain,0.5)
await assert.rejects(send('replayGain',{trackId:'local1',replayGain:10}))
const protectedWhilePlaying=(await send('state')).playbackProtected
const paused=await send('pause')
assert.equal(paused.playbackProtected,false)
assert.equal(typeof paused.lateCallbacks,'number')
assert.ok(paused.currentTime<1.3,'position must not include decoder lookahead')
const routed=await send('device',{deviceId:'default'})
assert.equal(routed.playing,false)
assert.equal(routed.deviceId,'default')
assert.equal(routed.currentTime,paused.currentTime)
await send('seek',{position:1})
assert.equal((await send('state')).currentTime,1)
await send('play',{trackId:'local1',transitionMode:'gapless',volume:0})
assert.equal((await send('state')).playbackProtected,protectedWhilePlaying)
console.log('playback QoS during play/resume',protectedWhilePlaying,'released on pause')
await send('prepareNext',{trackId:'local2',afterTrackId:'local1',replayGain:0.25})
await sleep(2400)
assert.equal((await send('state')).trackId,'local2')
assert.equal((await send('state')).replayGain,0.25)
console.log('shared, seek, gapless and per-track gains OK')
const started=performance.now()
const switched=await send('play',{trackId:'manual',manual:true,transitionMode:'fade-in-out',volume:0})
assert.equal(switched.trackId,'manual')
assert.ok(switched.playing)
console.log('manual shared switch ms',Math.round(performance.now()-started))
await send('stop',{manual:true,transitionMode:'fade-in-out'})
assert.equal((await send('state')).playing,false)
await send('stop')
await send('play',{trackId:'qq-test',quality:'320',volume:0})
await sleep(500)
assert.ok((await send('state')).currentTime>0)
await send('seek',{position:1.6})
await sleep(400)
assert.ok((await send('state')).currentTime>=1.6)
assert.equal(requests,1)
console.log("online seek and single request OK")
await send('stop')
for(mode of ['range','ignore','invalid']){
 ranges.length=0
 await send('play',{trackId:'ne-123',quality:'320',volume:0})
 await sleep(200)
 for(const position of [36,37,39]) {
   await send('seek',{position})
   await sleep(200)
   const result=await send('state')
   assert.ok(result.playing && result.currentTime>position && result.currentTime<position+2)
 }
 assert.ok(ranges.some(start=>start>6*1024*1024),'far seek must skip the gap')
 if(mode==='invalid')assert.ok(ranges.includes(0,1),'invalid range must be re-opened from zero')
 if(mode!=='range')assert.equal(ranges.filter(Boolean).length,1,'remember unsupported ranges')
 await send('stop')
 console.log('online long seek',mode,'OK',ranges)
}
for (const action of ['play','prepareNext']) {
 mode='hold'
 if(action==='prepareNext')await send('play',{trackId:'local1',transitionMode:'gapless',volume:0})
 const ready=new Promise(resolve=>{notifyOpening=resolve})
 const pending=assert.rejects(send(action,{trackId:'qq-slow',afterTrackId:'local1',quality:'320',volume:0}))
 await ready
 const then=performance.now()
 mode='short'
 await send('cancelNext',{supersede:action==='play'})
 const result=await send('play',{trackId:'qq-fast',quality:'320',transitionMode:'gapless',volume:0})
 await pending
 assert.equal(result.trackId,'qq-fast')
 assert.equal(output.openings.size,0)
 assert.ok(performance.now()-then<3000,'stale opening blocked a new selection')
 console.log('interrupted slow',action,'ms',Math.round(performance.now()-then))
 await send('stop')
}
mode='reserve'
ranges.length=0
await send('play',{trackId:'qq-reserve',quality:'320',volume:0})
await sleep(5400)
const buffered=await send('state')
assert.ok(buffered.playing && buffered.currentTime>5)
assert.equal(buffered.underruns,0)
assert.deepEqual(ranges,[0],'do not restart a healthy buffered stream on a short interruption')
assert.equal((await send('stop')).playbackProtected,false)
console.log('buffered stream tolerated short interruption without reconnecting')
mode='stall'
ranges.length=0
await send('play',{trackId:'qq-stall',quality:'320',volume:0})
await sleep(6200)
const stable=await send('state')
assert.ok(stable.playing && stable.currentTime>5.8)
assert.equal(stable.underruns,0)
assert.deepEqual(ranges,[0,3*262144],'resume from the last complete page, without restarting')
assert.equal(stable.switches,0,'unchanged default should not trigger repeated reopens')
await send('stop')
console.log('PCM read-ahead, position, unchanged default and interrupted stream OK')
}finally{output.dispose();server.closeAllConnections();server.close();fs.rmSync(allowedRoot,{recursive:true,force:true,maxRetries:5})}