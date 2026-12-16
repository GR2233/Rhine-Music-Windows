import { watch } from 'node:fs'
import path from 'node:path'

const key = p => process.platform === 'win32' ? p.toLowerCase() : p

// Walk from trusted roots only. Watch notifications are hints, never paths to
// open directly (the regular enumerator still excludes links and hidden dirs).
export function changedScope(root, changes, artworkDirs) {
  const direct = new Set(), recursive = new Set(), route = new Set()
  for (const file of changes) {
    const rel = path.relative(root,file)
    if (!rel || path.isAbsolute(rel) || rel.split(path.sep).includes('..')) return null
    recursive.add(key(file))
    let parent = path.dirname(file)
    direct.add(key(parent))
    if (parent !== root && artworkDirs.includes(path.basename(parent).toLowerCase())) {
      direct.add(key(path.dirname(parent)))
    }
    while (parent !== root) {
      route.add(key(parent))
      const next = path.dirname(parent)
      if (next === parent) return null
      parent = next
    }
  }
  const includes = folder => {
    if (direct.has(key(folder))) return true
    while (folder !== root) {
      if (recursive.has(key(folder))) return true
      const parent = path.dirname(folder)
      if (folder === parent) break
      folder = parent
    }
    return false
  }
  return {
    includes,
    descend: (folder, child) => route.has(key(child)) || includes(child) ||
      (includes(folder) && artworkDirs.includes(path.basename(child).toLowerCase())),
  }
}

export class LibraryWatch {
  constructor(store) {
    this.store = store
    this.pending = new Map()
    this.handles = []
    this.start()
  }
  close() {
    clearTimeout(this.timer)
    clearInterval(this.fallback)
    for (const handle of this.handles) handle.close()
    this.handles = []
    this.active = false
    this.version = (this.version ?? 0)+1
  }
  start() {
    this.close()
    this.pending.clear()
    this.trusted = false
    const {config,dataDir,migrationError} = this.store
    if (!config.watchLibrary || migrationError) return
    this.active = true
    this.failed = false
    for (const root of config.roots) {
      const relative = path.relative(root,dataDir)
      // Avoid a feedback loop if the user indexes the drive containing the DB.
      if (!relative || (!path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..')) {
        this.failed = true
        continue
      }
      try {
        const handle = watch(root,{recursive:true,persistent:false},(_,name)=>this.note(root,name))
        handle.on('error',()=>{ this.failed = true; this.trusted = false })
        this.handles.push(handle)
      } catch { this.failed = true }
    }
    this.fallback = setInterval(()=>{
      if (this.failed) this.start()
      this.trusted = false
      this.version++
      this.schedule()
    }, 6*3600000)
    this.fallback.unref()
  }
  note(root,name) {
    if (!this.active) return
    if (!name || !this.store.config.roots.includes(root)) { this.trusted = false; this.version++ }
    else {
      if (!this.pending.has(root)) this.pending.set(root,new Set())
      const files = this.pending.get(root)
      if (files.size >= 4096) { this.trusted = false; this.version++ }
      else files.add(path.resolve(root,name))
    }
    this.schedule()
  }
  schedule() {
    clearTimeout(this.timer)
    this.timer = setTimeout(async ()=>{
      if (!this.active) return
      if (this.store.scanPromise || this.store.configUpdateCount || this.store.introductionImportRunning ||
          this.store.interruptedScan || this.store.scanStatus.stopped) {
        if (!this.store.interruptedScan && !this.store.scanStatus.stopped) this.schedule()
        return
      }
      try { await this.store.scan({ stateOnly:true, mode:'quick' }) }
      catch { this.trusted = false }
    },1500)
    this.timer.unref()
  }
  take(quick) {
    clearTimeout(this.timer)
    const changes = quick && this.trusted && this.active && !this.failed ? this.pending : null
    this.pending = new Map()
    this.trusted = false
    return changes
  }
}
