import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { parseFile } from 'music-metadata'
import { checkedSource } from './music-audio.mjs'
import { writeJsonAtomic } from './music-library.mjs'

// Combine 400 ms blocks before applying the relative gate, including across
// tracks on an album. The analyzer already discarded blocks below -70 LUFS.
export function integratedGain(measurements) {
  const bins = new Map()
  for (const { blocks } of measurements) {
    for (const [bin, count] of Object.entries(blocks)) bins.set(+bin, (bins.get(+bin) || 0) + count)
  }
  function mean(threshold) {
    let sum = 0, total = 0
    for (const [bin, count] of bins) {
      const power = 10 ** (bin / 100)
      if (power >= threshold) { sum += count * power; total += count }
    }
    return total ? sum / total : 0
  }
  const power = mean(mean(0) / 10)
  if (!power) return null
  return { db: -18 - 10 * Math.log10(power), peak: Math.max(...measurements.map(m => m.peak)) }
}

// One serialized lane per priority. A cancelled or hung decoder is never reused.
function measurementLane(binary) {
  let child, idle, active
  function dispose() {
    clearTimeout(idle)
    const old = child
    child = null
    old?.kill()
    active?.(null)
  }
  function start() {
    const worker = spawn(binary,['--measure-loop'],{windowsHide:true,stdio:['pipe','pipe','ignore']})
    child = worker
    let buffer = ''
    const lost = () => { if (worker === child) dispose() }
    worker.once('error',lost)
    worker.once('close',lost)
    worker.stdin.on('error',lost)
    worker.stdout.setEncoding('utf8')
    worker.stdout.on('data', chunk => {
      if (worker !== child) return
      buffer += chunk
      if (!buffer.includes('\n')) return
      let result
      try { result = JSON.parse(buffer) } catch { return lost() }
      buffer = ''
      active?.(result)
    })
  }
  function measure(source,signal) {
    return new Promise((resolve,reject)=>{
      if (signal?.aborted) return reject(Error('cancelled'))
      clearTimeout(idle)
      if (!child) start()
      const timeout = setTimeout(dispose,60000)
      active = result => {
        active = null
        clearTimeout(timeout)
        signal?.removeEventListener('abort',dispose)
        if (child) idle = setTimeout(dispose,6000)
        if (result?.blocks && Number.isFinite(result.peak)) resolve(result)
        else reject(Error('无法测量此音频'))
      }
      signal?.addEventListener('abort',dispose,{once:true})
      child.stdin.write(JSON.stringify(source)+'\n')
    })
  }
  return {measure,dispose}
}

// Platform gain is relative dB, peak is linear. Zero gain is often a placeholder.
export function platformGain(volume) {
  const db = volume?.gain, peak = volume?.peak
  if (!Number.isFinite(db) || db === 0 || db < -30 || db > 12 ||
      !Number.isFinite(peak) || peak <= 0 || peak > 2) return null
  return { db, peak }
}

export function createReplayGain({ store, dataDir, windowsBinary, onlineSource, decoder, neteaseVolume }) {
  const jobs = new Map()
  const urgent = measurementLane(windowsBinary), speculative = measurementLane(windowsBinary)
  const albumGains = new WeakMap()
  // Keep speculative decoding out of the foreground cache lookup path.
  let foreground = Promise.resolve(), background = Promise.resolve()
  async function inspect(id, quality, album, cancelled, volume, preview, signal) {
    const online = /^(qq-[a-zA-Z0-9]{1,64}|ne-\d{1,24})$/.test(id)
    const local = online ? null : await checkedSource(store.trackFile(id))
    const identity = local ? [local.file, local.stat.size, local.stat.mtimeMs] : [id,quality]
    const hash = createHash('sha256').update(JSON.stringify(identity)).digest('hex')
    const cache = path.join(dataDir, 'replaygain-v1', hash + '.json')
    const key = hash + (album ? 'a' : 't')
    if (jobs.has(key)) return jobs.get(key)
    const lookup = async () => {
      let info
      try { info = JSON.parse(await fs.readFile(cache,'utf8')) } catch {}
      if (info?.measurement || info?.[album ? 'album' : 'track']) return info
      if (online) {
        if (id.startsWith('ne-') && neteaseVolume)
          volume = await neteaseVolume(id.slice(3), quality).catch(() => null)
        const track = platformGain(volume)
        if (track) {
          // QQ values come from the playlist client. Do not persist client input.
          if (id.startsWith('ne-')) await writeJsonAtomic(cache, { track }).catch(() => {})
          return { track }
        }
      }
      const run = async () => {
        if (!info) {
          info = {}
          if (local) {
            const tags = (await parseFile(local.file, { skipCovers:true }).catch(() => null))?.common
            for (const type of ['track','album']) {
              const db = tags?.['replaygain_' + type + '_gain']?.dB
              const peak = tags?.['replaygain_' + type + '_peak']?.ratio
              if (Number.isFinite(db)) info[type] = { db, peak: Number.isFinite(peak) && peak > 0 ? peak : null }
            }
          }
        }
        const tag = info[album ? 'album' : 'track']
        if (!tag && !info.measurement && windowsBinary) {
          // Let current playback establish its stream before background work.
          if (online && preview) await new Promise(resolve => setTimeout(resolve, 600))
          if (cancelled()) throw new Error('cancelled')
          let decoded
          try {
            if (local && !/\.(wav|mp3|flac|m4a|aac|wma)$/i.test(local.file))
              decoded = await decoder.prepare(store.trackFile(id), { retain: true, signal })
            info.measurement = await (preview ? speculative : urgent).measure(decoded?.path ?? local?.file ?? onlineSource(id,quality), signal)
          } finally { decoded?.release?.() }
          await writeJsonAtomic(cache, info)
        }
        return info
      }
      const task = (preview ? background : foreground).then(run)
      if (preview) background = task.catch(() => {})
      else foreground = task.catch(() => {})
      return task
    }
    const task = lookup().finally(() => jobs.delete(key))
    jobs.set(key,task)
    return task
  }

  const resolveGain = async (id, quality, mode, cancelled, volume, preview = false, signal) => {
    if (!/^[a-zA-Z0-9-]{1,100}$/.test(id)) return null
    const album = mode === 'album' && !/^(qq|ne)-/.test(id)
    const info = await inspect(id,quality,album,cancelled,volume,preview,signal)
    if (!album) return info.track ?? (info.measurement && integratedGain([info.measurement]))
    if (info.album) return info.album
    const tracks = store.catalog().lookup(id)?.album.tracks ?? []
    if (tracks.length <= 1) return info.track ?? (info.measurement && integratedGain([info.measurement]))
    // Track lists are replaced by a rescan when a fingerprint changes.
    if (albumGains.has(tracks)) return albumGains.get(tracks)
    const measurements = []
    for (const item of tracks) {
      if (cancelled()) return null
      const result = item.id === id ? info : await inspect(item.id,quality,true,cancelled,undefined,preview,signal)
      if (result.album) return result.album
      if (!result.measurement) return null
      measurements.push(result.measurement)
    }
    const gain = integratedGain(measurements)
    if (gain) albumGains.set(tracks,gain)
    return gain
  }
  resolveGain.dispose = () => { urgent.dispose(); speculative.dispose() }
  return resolveGain
}
