import { fetchDirect, directEnvironment } from './online-network.mjs'
/**
 * QQ 音乐 sidecar：用 @yakult-green-tea/qq-music-api 在本地起一个 API 服务，
 * 由它负责扫码登录、会话续期和取播放地址（含会员/试听降级）。
 * 我们只负责把它拉起来，并把请求转发过去。
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0))
    })
  })
}

async function waitForReady(port, isRunning, timeoutMs = 30000) {
  const started = Date.now()
  while (isRunning() && Date.now() - started < timeoutMs) {
    try {
      const response = await fetchDirect(`http://127.0.0.1:${port}/login/status`, { signal: AbortSignal.timeout(2000) })
      await response.body?.cancel()
      if (response.ok && isRunning()) return true
    } catch { /* 还没起来 */ }
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  return false
}

async function findEntry() {
  const candidates = []
  if (process.env.QQ_API_ENTRY) candidates.push(process.env.QQ_API_ENTRY)
  const here = path.dirname(fileURLToPath(import.meta.url))
  candidates.push(
    path.join(here, '..', 'qq-api', 'node_modules', '@yakult-green-tea', 'qq-music-api', 'dist', 'src', 'app.js'),
    path.join(here, 'qq-api', 'node_modules', '@yakult-green-tea', 'qq-music-api', 'dist', 'src', 'app.js'),
  )
  for (const candidate of candidates) {
    try {
      await fs.access(candidate)
      return candidate
    } catch { /* 继续找 */ }
  }
  return null
}

async function secretFor(dataDir) {
  const file = path.join(dataDir, 'qq-session-key')
  try {
    return (await fs.readFile(file, 'utf8')).trim()
  } catch {
    const secret = randomBytes(32).toString('base64')
    await fs.mkdir(dataDir, { recursive: true })
    await fs.writeFile(file, secret, { mode: 0o600 })
    return secret
  }
}

let runningChild = null

/** 退出登录时连同 sidecar 一起停掉，避免它继续持有旧账号会话。 */
export function stopQQSidecar() {
  const child = runningChild
  runningChild = null
  if (child) {
    try { child.kill() } catch { /* 已经退出 */ }
  }
}

export async function startQQSidecar({ dataDir, onExit }) {
  const entry = await findEntry()
  if (!entry) throw new Error('没有找到 QQ 音乐 API 组件（qq-api）')
  const port = await freePort()
  const secret = await secretFor(dataDir)
  const stateDir = path.join(dataDir, 'qq-auth')
  await fs.mkdir(stateDir, { recursive: true })
  const child = spawn(process.execPath, [entry], {
    env: {
      ...directEnvironment(process.env),
      PORT: String(port),
      QQ_AUTH_STATE_PATH: path.join(stateDir, 'qq-device.json'),
      QQ_AUTH_SESSION_PATH: path.join(stateDir, 'qq-session.enc'),
      QQ_SESSION_SECRET: secret,
      QQ_DISABLE_UPDATE_CHECK: 'true',
      LOG_LEVEL: 'warn',
    },
    stdio: 'ignore',
    windowsHide: true,
  })
  child.unref()
  runningChild = child
  const stop = () => { try { child.kill() } catch { /* 已经退出 */ } }
  const release = () => {
    process.removeListener('exit', stop)
    if (runningChild === child) runningChild = null
  }
  let running = true
  const exited = (code, signal) => {
    if (!running) return
    running = false
    release()
    try { onExit?.(code, signal) } catch { /* 回调不应影响 sidecar */ }
  }
  child.once('error', () => exited(null, null))
  child.once('exit', exited)
  process.once('exit', stop)
  const ready = await waitForReady(port, () => running && runningChild === child)
  if (!ready || !running) {
    stop()
    throw new Error('QQ 音乐 API 组件启动失败')
  }
  return port
}
