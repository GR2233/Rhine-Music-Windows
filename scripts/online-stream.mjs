import { fetchDirect } from './online-network.mjs'
import { pipeline } from 'node:stream/promises'

// Keep at most one unconsumed start per provider. Fetch applies backpressure
// once its initial receive buffer fills. A play claims the existing response,
// so there is no second download and no stitching of different encodings.
const starts = new Map()
export function warmStream(url, headers) {
  const key = headers.Referer
  const old = starts.get(key)
  if (old?.url === url) return
  old?.cancel()
  const controller = new AbortController()
  const item = { url, cancel() {
    clearTimeout(item.timer)
    controller.abort()
    if (starts.get(key) === item) starts.delete(key)
  } }
  starts.set(key, item)
  item.timer = setTimeout(item.cancel, 15000)
  item.timer.unref?.()
  item.ready = fetchDirect(url, { headers: { ...headers, Range: 'bytes=0-' }, signal: controller.signal })
    .then(async audio => {
      if (!audio.ok || (audio.status === 206 && !/^bytes 0-/.test(audio.headers.get('content-range') || ''))) {
        await audio.body?.cancel()
        item.cancel()
        return null
      }
      return audio
    }).catch(() => { item.cancel(); return null })
}

function claimStart(request, url, headers) {
  if (request.headers.range && request.headers.range !== 'bytes=0-') return
  if (request.url?.includes('&analysis=1')) return
  const item = starts.get(headers.Referer)
  if (item?.url !== url) return
  starts.delete(headers.Referer)
  clearTimeout(item.timer)
  return item
}

// Only bound the time to first response. A paused or throttled track can live
// much longer. pipeline propagates backpressure and cancels on disconnect.
export async function streamAudio(request, response, url, headers) {
  if (response.destroyed || response.writableEnded) return
  const controller = new AbortController()
  const start = claimStart(request, url, headers)
  // A superseded native opening can finish locally before the upstream
  // has even sent headers. In that case its network work is obsolete too.
  let streaming = false
  const cancel = () => { if (!streaming || !response.writableFinished) { controller.abort(); start?.cancel() } }
  response.once('close', cancel)
  const timer = setTimeout(cancel, 20000)
  try {
    if (request.headers.range) headers.Range = request.headers.range
    let audio = start ? await start.ready : null
    if (audio?.status === 206 && !request.headers.range) {
      const match = /^bytes 0-(\d+)\/(\d+)$/.exec(audio.headers.get('content-range') || '')
      if (!match || Number(match[1]) + 1 !== Number(match[2])) {
        await audio.body?.cancel()
        audio = null
      }
    }
    if (!audio) audio = await fetchDirect(url, { headers, signal: controller.signal })
    clearTimeout(timer)
    if (!audio.ok || response.destroyed || response.writableEnded) {
      await audio.body?.cancel()
      if (response.destroyed || response.writableEnded) return
      throw Object.assign(new Error(`音频服务返回 ${audio.status}`), { upstreamStatus: audio.status })
    }
    const outgoing = { 'Content-Type': audio.headers.get('content-type') ?? 'audio/mpeg' }
    for (const name of ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
      const value = audio.headers.get(name)
      if (value) outgoing[name] = value
    }
    if (!request.headers.range) delete outgoing['content-range']
    streaming = true
    response.writeHead(audio.status === 206 && request.headers.range ? 206 : 200, outgoing)
    if (!audio.body) return response.end()
    await pipeline(audio.body, response)
  } finally {
    clearTimeout(timer)
    response.off('close', cancel)
  }
}
