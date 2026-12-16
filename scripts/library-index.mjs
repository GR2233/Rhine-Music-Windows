// Only references and cumulative track counts are retained. A page never
// materializes rows outside its requested range, even for a single huge album.
class TrackPages {
  constructor(albums) {
    this.albums = albums
    this.ends = []
    this.total = 0
    for (const album of albums) {
      this.total += album.tracks?.length ?? 0
      this.ends.push(this.total)
    }
  }

  page(offset, limit, maximum, project) {
    const start = Math.max(0, Math.trunc(Number(offset)) || 0)
    const take = Math.max(1, Math.min(maximum, Math.trunc(Number(limit)) || maximum))
    let low = 0
    let high = this.ends.length
    while (low < high) {
      const mid = Math.floor((low + high) / 2)
      if (this.ends[mid] <= start) low = mid + 1
      else high = mid
    }
    const tracks = []
    for (let i = low; i < this.albums.length && tracks.length < take; i++) {
      const album = this.albums[i]
      const first = Math.max(0, start - (this.ends[i - 1] ?? 0))
      for (let j = first; j < (album.tracks?.length ?? 0) && tracks.length < take; j++) {
        tracks.push(project(album.tracks[j], album))
      }
    }
    return { total: this.total, offset: start, tracks }
  }
}

export class LibraryIndex extends TrackPages {
  constructor(index, roots) {
    const allowed = new Set(roots)
    super(index.albums.filter(album => allowed.has(album._root)))
    this.index = index
    this.roots = [...roots]
    this.byAlbum = new Map()
    for (const album of this.albums) this.byAlbum.set(album.id, album)
  }

  matches(index, roots) {
    return this.index === index && this.roots.length === roots.length &&
      this.roots.every((root, position) => root === roots[position])
  }

  // The common startup and cover paths need no per-track map.
  lookup(id) {
    if (!this.byTrack) {
      this.byTrack = new Map()
      for (const album of this.albums) {
        for (const track of album.tracks ?? []) {
          // The track already carries the album ID. Avoid retaining a second
          // wrapper per track (hundreds of thousands on large libraries).
          if (this.byTrack.has(track.id)) continue
          this.byTrack.set(track.id,track)
          if (this.byAlbum.get(track.albumId) !== album) {
            this.legacyOwners ??= new Map()
            this.legacyOwners.set(track.id,album)
          }
        }
      }
    }
    const track = this.byTrack.get(id)
    if (track) return {track,album:this.legacyOwners?.get(id) ?? this.byAlbum.get(track.albumId)}
  }

  column(id, rules, revision, resolveGenre) {
    if (this.rules !== rules || this.revision !== revision) {
      const grouped = new Map()
      for (const album of this.albums) {
        const genre = resolveGenre(album, rules)
        if (!grouped.has(genre)) grouped.set(genre, [])
        grouped.get(genre).push(album)
      }
      this.columns = new Map()
      for (const [genre, albums] of grouped) this.columns.set(genre, new TrackPages(albums))
      this.rules = rules
      this.revision = revision
    }
    return this.columns.get(id) ?? new TrackPages([])
  }
}
