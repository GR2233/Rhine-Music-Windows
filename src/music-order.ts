import type { MusicAlbum } from "./music-types";

export type MusicSortMode = "genre" | "artist" | "album";

const collator = new Intl.Collator("zh-CN-u-co-pinyin", {
  usage: "sort",
  sensitivity: "base",
  numeric: true,
});
const normalize = (value: string) =>
  value.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("zh-CN");
const stableCompare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

/** Formatting differences share a column without rewriting artist metadata. */
export const musicArtistKey = (album: MusicAlbum) => normalize(album.artist);

/** Return a new view order, retaining each album and its original metadata. */
export function orderMusicAlbums(albums: readonly MusicAlbum[], mode: MusicSortMode = "genre") {
  const ordered = [...albums];
  if (mode === "genre") {
    // 流派模式下服务端返回的是扫描顺序，新加的专辑会排到最后。
    // 这里按歌手（拼音）再按专辑名排一遍，保证每列都是稳定、可预期的顺序。
    return ordered.sort((a, b) => {
      const artistA = musicArtistKey(a), artistB = musicArtistKey(b);
      return collator.compare(artistA, artistB)
        || stableCompare(artistA, artistB)
        || collator.compare(normalize(a.title), normalize(b.title))
        || stableCompare(a.id, b.id);
    });
  }
  return ordered.sort((a, b) => {
    if (mode === "artist") {
      const artistA = musicArtistKey(a), artistB = musicArtistKey(b);
      // Keep distinct artist keys contiguous even when locale collation treats
      // their spellings as equivalent; album IDs resolve equivalent titles.
      const artist = collator.compare(artistA, artistB) || stableCompare(artistA, artistB);
      if (artist) return artist;
    }
    return collator.compare(normalize(a.title), normalize(b.title)) || stableCompare(a.id, b.id);
  });
}
