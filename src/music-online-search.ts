import type { MusicAlbum, MusicTrack } from "./music-types";

export type Platform = "qq" | "netease";
export const qualityOptions: Record<Platform, Record<string, string>> = {
  qq: { best: "自动 · 最佳可用", flac: "无损 SQ", "320": "高品质 HQ", "128": "标准 128K", m4a: "流畅 M4A" },
  netease: { best: "自动 · 最佳可用", lossless: "无损 SQ", exhigh: "极高 320K", higher: "较高 192K", standard: "标准 128K" },
};
function savedQuality(mode: Platform): string {
  try {
    const choice = localStorage.getItem("rhine.quality." + mode);
    if (choice && Object.hasOwn(qualityOptions[mode], choice)) return choice;
  } catch { /* use automatic quality */ }
  return "best";
}
export const onlineQuality = { qq: savedQuality("qq"), netease: savedQuality("netease") };
export type Destination = { id: string; name: string; lane: string };
export interface OnlineTrack extends MusicTrack {
  platformId: string;
  releaseTitle: string;
  coverUrl: string;
  _common: { album: string };
}
type Raw = Record<string, unknown>;
const names = (artists: unknown) => Array.isArray(artists)
  ? artists.map(item => item?.name).filter(Boolean).join(" / ") : "";

// Use identical track IDs for playlist entries, independent searches and lyrics.
export function onlineAlbum(mode: Platform, raw: Raw, lane: string): MusicAlbum | null {
  const qq = mode === "qq";
  const key = String(qq ? raw?.mid ?? raw?.songmid ?? "" : raw?.id ?? "");
  if (!(qq ? /^[a-zA-Z0-9]{1,64}$/ : /^\d+$/).test(key)) return null;
  const album = ((qq ? raw.album : raw.al ?? raw.album) ?? {}) as Raw;
  const releaseTitle = String(album.name ?? raw.albumname ?? "");
  const albumMid = String(album.mid ?? raw.albummid ?? "");
  const cover = String(album.picUrl ?? "");
  const coverUrl = qq
    ? albumMid ? "/api/online/qq/cover?albumMid=" + encodeURIComponent(albumMid) : ""
    : cover ? "/api/online/netease/cover?src=" + encodeURIComponent(cover) : "";
  const id = `${lane}-song-${key}`;
  const title = String(raw.name || raw.title || raw.songname || releaseTitle || key);
  const artist = names(qq ? raw.singer : raw.ar ?? raw.artists) || (qq ? "QQ 音乐" : "网易云音乐");
  const volume = qq ? raw.volume as MusicTrack["onlineVolume"] : undefined;
  const track: OnlineTrack = {
    onlineVolume: volume ? { gain: volume.gain, peak: volume.peak } : undefined,
    id: (qq ? "qq-" : "ne-") + key, albumId: id, title, artist, coverUrl, releaseTitle,
    platformId: String(raw.id ?? raw.songid ?? ""), _common: { album: releaseTitle },
    trackNumber: 1, discNumber: 1, format: "ONLINE", lossless: false, browserPlayable: true,
    duration: Math.round(qq ? Number(raw.interval ?? 0) : Number(raw.dt ?? raw.duration ?? 0) / 1000),
    get audioUrl() { return `/api/online/${mode}/stream?${qq ? "mid" : "id"}=${key}&quality=${onlineQuality[mode]}`; },
    relativePath: "",
  };
  return { id, title, artist, genreId: lane, coverUrl, tracks: [track], rawGenres: [],
    folder: "", offline: false, producers: [], description: "", discCount: 1 };
}

export function searchCatalog(mode: Platform, owner: string, lists: Destination[], albums: MusicAlbum[]) {
  const entries = new Map<string, { track: OnlineTrack; lanes: Set<string>; text: string }>();
  function remember(track: OnlineTrack, lane: string) {
    const current = entries.get(track.id);
    if (current) current.lanes.add(lane);
    else entries.set(track.id, {
      track, lanes: new Set([lane]),
      text: [track.title, track.artist, track.releaseTitle].join(" ").normalize("NFKC").toLowerCase(),
    });
  }
  for (const album of albums) for (const track of album.tracks) remember(track as OnlineTrack, album.genreId);
  function matches(query: string) {
    const words = query.normalize("NFKC").toLowerCase().split(/\s+/);
    const hits: OnlineTrack[] = [];
    for (const item of entries.values()) {
      if (words.every(word => item.text.includes(word))) hits.push(item.track);
    }
    return hits;
  }
  return { mode, owner, lists, entries, remember, matches };
}
