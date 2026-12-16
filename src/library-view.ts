import type { MusicAlbum, MusicGenre, MusicLibrary, MusicTrack } from "./music-types";

const albumsByList = new WeakMap<MusicAlbum[], Map<string, MusicAlbum>>();
const tracksByList = new WeakMap<MusicAlbum[], Map<string, MusicTrack>>();

export function albumIndex(albums: MusicAlbum[]) {
  let index = albumsByList.get(albums);
  if (!index) {
    index = new Map();
    for (const album of albums) {
      if (!index.has(album.id)) index.set(album.id, album);
    }
    albumsByList.set(albums, index);
  }
  return index;
}

export function invalidateTracks(albums: MusicAlbum[]) {
  tracksByList.delete(albums);
  coreHashes.delete(albums);
}

export function findTrack(albums: MusicAlbum[], id: string) {
  let tracks = tracksByList.get(albums);
  if (!tracks) {
    tracks = new Map();
    for (const album of albums) {
      for (const track of album.tracks) tracks.set(track.id, track);
    }
    tracksByList.set(albums, tracks);
  }
  const track = tracks.get(id);
  if (!track) return;
  const album = albumIndex(albums).get(track.albumId);
  if (album) return { track, album };
}

// Preserve unchanged album objects. Fall back to a full read if a client
// lost a referenced album, e.g. while switching between local and online.
export async function readLibrary(
  request: <T>(url: string) => Promise<T>,
  base?: MusicLibrary,
  endpoint = "/api/library",
): Promise<MusicLibrary> {
  const since = base?.sessionId && base.revision !== undefined
    ? "?since=" + encodeURIComponent(base.sessionId + "/" + base.revision) : "";
  const next = await request<MusicLibrary & { albumOrder?: string[] }>(endpoint + since);
  if (!next.albumOrder || !base) return next;
  const previous = albumIndex(base.albums);
  const changes = albumIndex(next.albums);
  const albums: MusicAlbum[] = [];
  for (const id of next.albumOrder) {
    const album = changes.get(id) ?? previous.get(id);
    if (!album) return request<MusicLibrary>(endpoint);
    albums.push(album);
  }
  delete next.albumOrder;
  next.albums = albums;
  return next;
}

export function sameShelf(before: MusicAlbum[], after: MusicAlbum[], oldGenres: MusicGenre[], genres: MusicGenre[]) {
  return before.length === after.length && oldGenres.length === genres.length &&
    oldGenres.every((genre, i) => genre.id === genres[i].id && genre.name === genres[i].name) &&
    before.every((album, i) => {
      const next = after[i];
      return album === next || (album.id === next.id && album.title === next.title &&
        album.artist === next.artist && album.genreId === next.genreId && album.coverUrl === next.coverUrl);
    });
}

const coreHashes = new WeakMap<MusicAlbum[], number>();

/** 只覆盖「改一张专辑的信息会变」的字段：用来判断这次变化是不是纯资料更新。 */
export function libraryCoreHash(lib: MusicLibrary): number {
  const cached = coreHashes.get(lib.albums);
  if (cached !== undefined) return cached;
  let hash = 2166136261;
  const mix = (value: string | number | undefined) => {
    const text = value === undefined || value === null ? "" : String(value);
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
  };
  for (const album of lib.albums) {
    mix(album.id);
    mix(album.title);
    mix(album.artist);
    mix(album.year);
    mix(album.discCount);
    mix(album.genreId);
    mix(album.coverUrl);
    mix(album.trackCount);
    mix(Number(album.offline));
    for (const track of album.tracks) {
      mix(track.id);
      mix(track.title);
      mix(track.artist);
      mix(track.trackNumber);
      mix(track.discNumber);
      mix(track.duration);
      mix(track.format);
    }
  }
  const value = hash >>> 0;
  coreHashes.set(lib.albums, value);
  return value;
}
