import { parentPort } from 'node:worker_threads'
import { readMetadata } from './metadata-parser.mjs'

// 解析标签是纯 JS、吃满一个核；放到 worker 里才能多核并行。
parentPort.on('message', async ({ id, file, skipCovers }) => {
  try {
    const metadata = await readMetadata(file, { duration: true, skipCovers })
    parentPort.postMessage({ id, ok: true, metadata })
  } catch (error) {
    parentPort.postMessage({ id, ok: false, error: error?.message ?? String(error) })
  }
})
