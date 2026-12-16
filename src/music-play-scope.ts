import type { MusicAlbum, MusicTrack } from "./music-types";

const STORAGE_KEY = "rhine.playScope";

export type PlayScopeSource = "local" | "qq" | "netease";

/** 本地与在线音源各自保存播放范围，互不覆盖。 */
function currentSource(): PlayScopeSource {
  if (typeof document === "undefined") return "local";
  const source = document.documentElement.dataset.rhineSource;
  return source === "qq" || source === "netease" ? source : "local";
}

function storageKey(source: PlayScopeSource): string {
  return `${STORAGE_KEY}.${source}`;
}

/** Selected category ids; an empty array means "the whole library". */
export function readPlayScope(source: PlayScopeSource = currentSource()): string[] {
  try {
    const raw = localStorage.getItem(storageKey(source)) ??
      (source === "local" ? localStorage.getItem(STORAGE_KEY) : null);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
  } catch {
    return [];
  }
}

export function writePlayScope(ids: readonly string[], source: PlayScopeSource = currentSource()): void {
  try {
    localStorage.setItem(storageKey(source), JSON.stringify([...new Set(ids)]));
  } catch {
    // preferences are a convenience only
  }
}

export function albumInScope(album: MusicAlbum, scope: readonly string[]): boolean {
  return scope.length === 0 || scope.includes(album.genreId);
}

/** All playable tracks in shelf order, limited to the selected categories. */
export function scopedTracks(albums: readonly MusicAlbum[], scope: readonly string[] = readPlayScope()): MusicTrack[] {
  return albums.filter((album) => albumInScope(album, scope)).flatMap((album) => album.tracks ?? []);
}

/** Online playlists may contain different cards for the same platform song.
 * Keep the chosen occurrence before MusicPlayer deduplicates by song ID. */
export function queueForSelectedTrack(base: MusicTrack[], track: MusicTrack): MusicTrack[] {
  const first = base.findIndex(item => item.id === track.id);
  if (first < 0) return [track, ...base];
  if (base[first].albumId === track.albumId || !track.audioUrl.startsWith("/api/online/")) return base;
  if (base.some(item => item.id === track.id && item.albumId === track.albumId))
    return base.filter(item => item.id !== track.id || item.albumId === track.albumId);
  // The selected playlist is outside the active scope, but the song is in it.
  const queue = base.slice();
  queue[first] = track;
  return queue;
}
