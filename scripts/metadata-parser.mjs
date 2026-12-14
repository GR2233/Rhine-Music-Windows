import { open } from 'node:fs/promises'
import { parseFile } from 'music-metadata'

// 某些 DFF 的奇数长度 CMPR 块后有填充字节，旧解析器会把它当作下一块的开头。
const DFF_PADDING_ERROR = 'FourCC contains invalid characters: 00 '
export function needsDffRepair(track) {
  return track?.format === 'DFF' && !track.duration && track._common?.metadataError?.startsWith(DFF_PADDING_ERROR)
}

// 仅在上述错误时读取有限的文件头。跳过填充，不读取音频载荷或推断压缩格式。
async function readDffHeader(file) {
  const handle = await open(file, 'r')
  try {
    const { size } = await handle.stat()
    const data = Buffer.alloc(Math.min(size, 65536))
    const { bytesRead } = await handle.read(data, 0, data.length, 0)
    const id = start => data.toString('latin1', start, start + 4)
    if (bytesRead < 16 || id(0) !== 'FRM8' || id(12) !== 'DSD ') return
    const end = 12 + Number(data.readBigUInt64BE(4))
    if (end > size) return
    function* chunks(start, limit) {
      while (start + 12 <= Math.min(limit, bytesRead)) {
        const length = Number(data.readBigUInt64BE(start + 4))
        const body = start + 12
        if (body + length > limit) return
        yield { name: id(start), body, length }
        start = body + length + length % 2
      }
    }
    let sampleRate, numberOfChannels, compression
    for (const { name, body, length } of chunks(16, end)) {
      if (name === 'PROP' && length >= 4 && body + length <= bytesRead && id(body) === 'SND ') {
        for (const prop of chunks(body + 4, body + length)) {
          if (prop.name === 'FS  ' && prop.length === 4) sampleRate = data.readUInt32BE(prop.body)
          if (prop.name === 'CHNL' && prop.length >= 2) numberOfChannels = data.readUInt16BE(prop.body)
          if (prop.name === 'CMPR' && prop.length >= 4) compression = id(prop.body)
        }
      }
      if (name === 'DSD ' && compression === 'DSD ' && sampleRate && numberOfChannels && length && length % numberOfChannels === 0) {
        const bitrate = sampleRate * numberOfChannels
        return { common: {}, format: { codec: 'DSD', lossless: true, bitsPerSample: 1, numberOfChannels, sampleRate, bitrate, duration: length * 8 / bitrate } }
      }
    }
  } finally { await handle.close() }
}

export async function readMetadata(file, options, parse = parseFile) {
  const full = { ...options, includeChapters: false, skipPostHeaders: false }
  // DSD 的标签可能在尾部，无标签也很常见，直接完整解析一次。
  if (/\.dsf$/i.test(file)) return parse(file, full)
  if (/\.dff$/i.test(file)) {
    try { return await parse(file, full) }
    catch (error) {
      if (parse !== parseFile || !error.message?.startsWith(DFF_PADDING_ERROR)) throw error
      const metadata = await readDffHeader(file)
      if (metadata) return metadata
      throw new Error(`DFF: ${error.message}`, { cause: error })
    }
  }
  const metadata = await parse(file, { ...full, skipPostHeaders: true })
  const common = metadata?.common ?? {}
  if (common.title || common.artist || common.album) return metadata
  return parse(file, full)
}
