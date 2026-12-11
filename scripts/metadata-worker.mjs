import { parentPort } from 'node:worker_threads'
import { parseFile } from 'music-metadata'

// 解析标签是纯 JS、吃满一个核；放到 worker 里才能多核并行。
parentPort.on('message', async ({ id, file, skipCovers }) => {
  try {
    // 机械盘上每多一次随机读都直接变成延迟：跳过尾部 ID3v1/APE 标签、
    // 不解析章节，标签头读完就返回。只有头部完全没有标题/歌手时才补读一次，
    // 保证老文件仍然能读出信息。
    const metadata = await parseFile(file, { duration: true, skipCovers, skipPostHeaders: true, includeChapters: false })
    const common = metadata.common ?? {}
    if (!common.title && !common.artist && !common.album) {
      const fallback = await parseFile(file, { duration: true, skipCovers, includeChapters: false })
      parentPort.postMessage({ id, ok: true, metadata: fallback })
      return
    }
    parentPort.postMessage({ id, ok: true, metadata })
  } catch (error) {
    parentPort.postMessage({ id, ok: false, error: error?.message ?? String(error) })
  }
})
