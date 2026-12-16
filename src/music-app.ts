import { onlineAlbum, searchCatalog, onlineQuality, qualityOptions, type OnlineTrack } from "./music-online-search";
import "@kitlangton/rolling-number/styles.css";
import "./style.css";
import "./quality-settings.css";
import "./document-decryption.css";
import "./decryption.css";
import "./music.css";
import "./music-navigation-motion.css";
import "./music-navigation-ruler.css";
import "./music-transport-title.css";
import "./music-theme.css";
import "./music-theme-switch.css";
import "./music-overview.css";
import "./music-scene-overlays.css";
import "./music-transition-control.css";
import "./music-settings-theme.css";
import "./music-introduction-exchange.css";
import "./music-panel-layout.css";
import "./music-lyrics-fonts.css";
import "./music-nav-search.css";
import "./music-seek.css";
import { introductionExchangeMarkup, introductionSourcesMarkup, mountIntroductionExchange } from "./music-introduction-exchange";
import { version as appVersion } from "../package.json";
import { generatedCoverDataUrl, prepareGeneratedCoverFonts } from "./generated-album-cover";
import { MusicOverviewUI } from "./music-overview-ui";
import { overviewArtists } from "./music-overview-artists";
import { normalizeMusicArrayMode, type MusicArrayMode } from "./music-array-layout";
import { DocumentDecryption } from "./document-decryption";
import { albumIndex, findTrack, invalidateTracks, libraryCoreHash, readLibrary, sameShelf } from "./library-view";
import { installDesktopBridge } from "./desktop-bridge";
import { installPerfHud } from "./perf-hud";
import { LibraryDrawer } from "./library-drawer";
import { LyricStage } from "./music-lyric-stage";
import {
  addTrackToPlaylist,
  addTracksPickerElement,
  addTracksToPlaylist,
  createPlaylist,
  deletePlaylist,
  loadPlaylists,
  playlistDetailMarkup,
  playlistListMarkup,
  playlistPickerElement,
  playlistConfirm,
  playlistPrompt,
  removeTrackFromPlaylist,
  renamePlaylist,
  type Playlist,
  type PlaylistRow,
} from "./music-playlists";
import { ContentTransition, SurfaceTransition } from "./ui-transitions";
import { qualityMarkup, syncQualityUI } from "./quality-settings";
import { ArchiveScene } from "./scene";
import {
  records,
  archiveColumns,
  columnFiles,
  fileLocation,
  setMusicAlbums,
  orderMusicAlbums,
  type MusicSortMode,
} from "./data";
import { fileAtCell, nearestOccurrence, wrap, type ArchiveNavigation } from "./archive-loop";
import {
  normalizeQuality,
  qualityPresets,
  resolvePreset,
  type QualityPreset,
  type RenderQuality,
} from "./render-quality";
import { MusicPlayer, type MusicPlayerState } from "./music-player";
import { normalizeSongTransition, type SongTransitionMode } from "./music-song-transition";
import { ModelViewer } from "./model-viewer";
import { TerminalAudio } from "./audio";
import type {
  MusicAlbum,
  MusicTrack,
  MusicGenre,
  MusicLibrary,
  GenreRules,
} from "./music-types";
import { demoAlbums, demoGenres } from "./demo-library";
import { MusicLyricsPane, prefetchLyrics } from "./music-lyrics";
import { MusicDetailViewTransition } from "./music-detail-view-transition";
import {
  getLyricsPreferences, updateLyricsPreferences,
  subscribeLyricsPreferences, lyricsFontFamily, sanitizeLyricsCustomFont,
  DEFAULT_LYRICS_PREFERENCES, LYRICS_FONT_OPTIONS, LYRICS_FONT_SIZE_MIN, LYRICS_FONT_SIZE_MAX,
  type LyricsFont,
} from "./music-lyrics-preferences";
import { setupMusicCssMotion } from "./music-css-motion";
import { escapeHtml as esc } from "./html";
import { queueForSelectedTrack, readPlayScope, scopedTracks, writePlayScope } from "./music-play-scope";
import { albumTitleMarkup, setupMusicTitleLayout } from "./music-title";
import { setupMusicTextMotion } from "./music-text-motion";
import { setupTransportTitle } from "./music-transport-title";
import { setupMusicRuler } from "./music-ruler";
import { MusicPresentation, type AlbumSelection } from "./music-presentation";
import { MusicTrackFocus } from "./music-track-focus";
import { musicArtistKey } from "./music-order";
import "./music-queue.css";
import { MusicBoot } from "./music-boot";
import { viewportLayout } from "./viewport-layout";
import { DEFAULT_LIGHTING_PRESET } from "./music-row-lighting";
import { getMusicMotionSpeed, normalizeMusicMotionSpeed, setMusicMotionSpeed } from "./music-motion-settings";
import { mountMusicWheelNavigation } from "./music-wheel-navigation";

// Bundled covers are available without reading or modifying a local library.
const pageParams = new URLSearchParams(location.search);
const demoRequested = pageParams.get("demo") === "1";
const preferencesKey = "rhine-music-preferences";

type Theme = "day" | "night";
type Panel = "library" | "search" | "settings" | null;
type SettingsPage = "appearance" | "playback" | "lyrics" | "library" | "content" | "shortcuts" | "about";
let settingsPage: SettingsPage = "appearance";
const settingsPageTransition = new ContentTransition(360);
let settingsScroll: Record<SettingsPage, number> = { appearance: 0, playback: 0, lyrics: 0, library: 0, content: 0, shortcuts: 0, about: 0 };
let libraryMainScroll = 0;
const $ = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;
const svg = (path: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const icons = {
  play: svg('<path d="m9 5 11 7-11 7Z" fill="currentColor" stroke="none"/>'),
  lyricStage: svg('<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M7.5 10.5h9M7.5 14h5.5"/>'),
  pause: svg('<path d="M7 5h3v14H7zM14 5h3v14h-3z" fill="currentColor" stroke="none"/>'),
  stop: svg('<rect x="6" y="6" width="12" height="12" rx="1"/>'),
  search: svg(
    '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  ),
  settings: svg(
    '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.5" fill="var(--surface)"/><circle cx="15" cy="17" r="2.5" fill="var(--surface)"/>',
  ),
  folder: svg('<path d="M3 7V5h6l2 2h10v13H3Z"/>'),
};
const read = <T>(key: string, fallback: T): T => {
  try {
    return JSON.parse(localStorage.getItem(key) || "null") ?? fallback;
  } catch {
    return fallback;
  }
};
// 切换游戏 / 显卡复位会让 WebGL 上下文丢失，此时整块画布会变成空白。
// 先让浏览器尝试恢复；两秒内没恢复就重载页面，避免一直白屏。
document.addEventListener("webglcontextlost", (event) => {
  event.preventDefault();
  const target = event.target as HTMLCanvasElement | null;
  let restored = false;
  target?.addEventListener("webglcontextrestored", () => { restored = true; }, { once: true });
  window.setTimeout(() => {
    if (!restored) location.reload();
  }, 2000);
}, true);

const save = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
};

const preferences = {
  ...{
    theme: "day" as Theme,
    sortMode: "genre" as MusicSortMode,
    arrayMode: "filled" as MusicArrayMode,
    rememberColumnPosition: true,
    artistGridAllRatios: false,
    audioBackend: "browser" as "browser" | "coreaudio",
    outputDeviceId: "default",
    gainMode: "off" as "off" | "track" | "album",
    gainProtect: true,
    gainWait: false,
    gainPreamp: 0,
    quality: "high" as QualityPreset,
    uiFontSize: 100,
    reduced: false,
    volume: 0.65,
    // Leave unset until legacy preferences have been read; a default here
    // would otherwise take precedence over the user's old fade-off choice.
    songTransition: undefined as SongTransitionMode | undefined,
    showSongTransitionControl: true,
    miniPlayerEnabled: true,
    bgm: true,
    bgmVolume: 0.18,
    sound: true,
    soundVolume: 0.22,
    renderQuality: undefined as RenderQuality | undefined,
    motionSpeed: 1,
    lastAlbumId: "",
    lastOnlineAlbums: {} as Record<string, string>,
    lyricSource: "local" as "local" | "online",
    lyricProviders: ["amll-ttml", "netease", "lrclib"] as string[],
    polishShelfKeys: undefined as string[] | undefined,
    polishRecheckComplete: false,
    genreOrder: { local: [] as string[], qq: [] as string[], netease: [] as string[] },
    polishIncludeIntroduction: false,
  },
  ...read<
    Partial<{
      theme: Theme;
      sortMode: MusicSortMode;
      arrayMode: MusicArrayMode;
      rememberColumnPosition: boolean;
      artistGridAllRatios: boolean;
      audioBackend: "browser" | "coreaudio";
      outputDeviceId: string;
      gainMode: "off" | "track" | "album";
      gainProtect: boolean;
      gainWait: boolean;
      gainPreamp: number;
      quality: QualityPreset;
      uiFontSize: number;
      reduced: boolean;
      volume: number;
      songTransition: SongTransitionMode;
      showSongTransitionControl: boolean;
      miniPlayerEnabled: boolean;
      songFade: boolean;
      bgm: boolean;
      bgmVolume: number;
      sound: boolean;
      soundVolume: number;
      renderQuality: RenderQuality;
      motionSpeed: number;
      fpsLimit: 60 | 120 | 144;
      lastAlbumId: string;
      lastOnlineAlbums: Record<string, string>;
      lyricSource: "local" | "online";
      lyricProviders: string[];
      polishShelfKeys: string[];
      polishRecheckComplete: boolean;
      genreOrder: { local: string[]; qq: string[]; netease: string[] };
      polishIncludeIntroduction: boolean;
    }>
  >(preferencesKey, {}),
};
// Retired tuning preferences cannot override the approved release appearance.
for (const key of ["developerMode", "motionDebug", "lighting"]) delete (preferences as Record<string, unknown>)[key];
preferences.songTransition = normalizeSongTransition(preferences.songTransition, preferences.songFade);
preferences.showSongTransitionControl = preferences.showSongTransitionControl !== false;
preferences.miniPlayerEnabled = preferences.miniPlayerEnabled !== false;
delete preferences.songFade;
const uiFontSizes = [90, 100, 110, 120, 130];
function applyUiFontSize(value: number) {
  preferences.uiFontSize = uiFontSizes.includes(value) ? value : 100;
  document.documentElement.style.setProperty("--ui-font-scale", String(preferences.uiFontSize / 100));
}
applyUiFontSize(preferences.uiFontSize);
let renderQuality = normalizeQuality(
  preferences.renderQuality || qualityPresets[preferences.quality],
);
if (!["day", "night"].includes(preferences.theme)) {
  preferences.theme = "day";
  save(preferencesKey, preferences);
}
preferences.quality = resolvePreset(preferences.quality);
const savedGenreOrder = preferences.genreOrder ?? { local: [], qq: [], netease: [] };
preferences.genreOrder = {
  local: Array.isArray(savedGenreOrder.local) ? savedGenreOrder.local : [],
  qq: Array.isArray(savedGenreOrder.qq) ? savedGenreOrder.qq : [],
  netease: Array.isArray(savedGenreOrder.netease) ? savedGenreOrder.netease : [],
};
if (![60, 120, 144].includes(preferences.fpsLimit as number)) preferences.fpsLimit = 60;
let targetFps: 60 | 120 | 144 = (preferences.fpsLimit as 60 | 120 | 144 | undefined) ?? 60;
if (!["genre", "artist", "album"].includes(preferences.sortMode))
  preferences.sortMode = "genre";
preferences.arrayMode = normalizeMusicArrayMode(preferences.arrayMode);
preferences.rememberColumnPosition = preferences.rememberColumnPosition !== false;
preferences.artistGridAllRatios = preferences.artistGridAllRatios === true;
preferences.audioBackend = preferences.audioBackend === "coreaudio" ? "coreaudio" : "browser";
if (typeof preferences.outputDeviceId !== "string") preferences.outputDeviceId = "default";
preferences.motionSpeed = normalizeMusicMotionSpeed(preferences.motionSpeed);
setMusicMotionSpeed(preferences.motionSpeed);
const stopCssMotion = setupMusicCssMotion(document.documentElement);
const sortLabels: Record<MusicSortMode, { name: string; column: string; code: string }> = {
  genre: { name: "按流派", column: "流派", code: "GENRE" },
  artist: { name: "按歌手名字", column: "歌手", code: "ARTIST" },
  album: { name: "按专辑名字", column: "分组", code: "ALBUMS" },
};
const sortLabel = sortLabels[preferences.sortMode];
type SourceMode = "local" | "qq" | "netease";
interface QQPlaylist { id: string; name: string; cover: string; songCount: number; creator: string }
interface OnlineAccount { id: string; nickname?: string; avatar?: string; vip?: boolean }
interface QQSession { loggedIn: boolean; profile: { uin: string; nickname?: string; avatar?: string } | null; accounts?: OnlineAccount[]; activeId?: string }
interface NeteasePlaylist { id: number; name: string; coverImgUrl?: string; userId: number; creator?: { userId?: number }; subscribed?: boolean; specialType?: number; trackCount?: number }
interface NeteaseSession { loggedIn: boolean; profile: { uid: string; nickname?: string; avatar?: string } | null; accounts?: OnlineAccount[]; activeId?: string }
let sourceMode: SourceMode = "local";
// 启动恢复音源与用户手动切换可能并发；只允许最后发起的切换落地。
let sourceEpoch = 0;
let sourceRestored = false;
let sourceRestoreAttempts = 0;
const SOURCE_MODE_KEY = "rhine.sourceMode";
function savedSourceMode(): SourceMode {
  try {
    const saved = localStorage.getItem(SOURCE_MODE_KEY);
    return saved === "qq" || saved === "netease" ? saved : "local";
  } catch {
    return "local";
  }
}
function rememberSourceMode(mode: SourceMode): void {
  try { localStorage.setItem(SOURCE_MODE_KEY, mode); } catch { /* 存不了就算了 */ }
}
function sourceLabel(mode: SourceMode): string {
  return mode === "qq" ? "QQ 音乐" : mode === "netease" ? "网易云音乐" : "本地音乐";
}
/** 启动时恢复上次的音源；在线侧车晚启动时自动重试。 */
function maybeRestoreSource(): void {
  if (sourceRestored) return;
  const saved = savedSourceMode();
  if (saved === "local" || sourceMode !== "local") return;
  sourceRestored = true;
  sourceRestoreAttempts += 1;
  void applySource(saved).then(() => {
    if (sourceMode === saved || sourceRestoreAttempts >= 3) {
      if (sourceMode !== saved) notify(`上次使用的 ${sourceLabel(saved)} 没有恢复成功，可在左上角音源菜单重试。`);
      return;
    }
    sourceRestored = false;
    window.setTimeout(() => maybeRestoreSource(), 1500);
  });
}
let localAlbums: MusicAlbum[] | null = null;
let qqAlbums: MusicAlbum[] | null = null;
let qqGenres: MusicGenre[] | null = null;
let neAlbums: MusicAlbum[] | null = null;
let neGenres: MusicGenre[] | null = null;
let localGenres: MusicGenre[] | null = null;
let qqSession: QQSession = { loggedIn: false, profile: null };
let neSession: NeteaseSession = { loggedIn: false, profile: null };
type OnlineMode = "qq" | "netease";
const loginTasks: Partial<Record<OnlineMode, AbortController>> = {};
const loginContent = { qq: "", netease: "" };
const sessionVersion = { qq: 0, netease: 0 };
const sessionHint = { qq: "正在检查登录状态…", netease: "正在检查登录状态…" };

let libraryReceived = false,
  scanSubmitting = false;

let library: MusicLibrary = {
  version: 1,
  albums: [],
  genres: [],
  roots: [],
  scan: { running: false },
  onlineEnabled: false,
};
let albums: MusicAlbum[] = [],
  genres: MusicGenre[] = [],
  demo = false,
  selected = 0;
let mode: "archive" | "detail" = "archive",
  activeTab: "tracks" | "about" = "tracks",
  panel: Panel = null;
let detailView: "info" | "lyrics" = "info";
let lyricsPane: MusicLyricsPane | undefined;
let lyricStage: LyricStage | undefined;
let lyricStageTrackId = "";
const detailViewScroll = { info: 0, lyrics: 0 };
let scene: ArchiveScene | undefined,
  ready = false,
  apiAvailable = true,
  refreshing = false;
let introductionExchange: ReturnType<typeof mountIntroductionExchange> | undefined;
let introductionsStarting = false,
  libraryStateVersion = 0,
  introductionRequestError = "";
let creditsStarting = false,
  creditsRequestError = "",
  creditsRequestAlbumId: string | undefined;
let viewer: ModelViewer | undefined;
let boot: MusicBoot | undefined;
let overview = false;
let overviewRevealPending = false;
let overviewCameraExitPending = false;
const effects = new TerminalAudio();
effects.configure({
  sound: preferences.sound,
  music: false,
  soundVolume: preferences.soundVolume,
  musicVolume: 0,
});
document.addEventListener("pointerdown", () => { void effects.unlock(); }, {
  once: true,
});
document.addEventListener("keydown", () => { void effects.unlock(); }, {
  once: true,
});
let toastTimer: ReturnType<typeof setTimeout>,
  pollTimer: ReturnType<typeof setTimeout> | undefined;
let columnMemory = new Map<string, string>();
let playerState: MusicPlayerState;
let windowsOutput = false;
let outputBusy = false;
let audioOutputsChecked = false;
let outputStatus = "正在检查本机音频输出…";
const player = new MusicPlayer({
  volume: preferences.volume,
  songTransitionMode: preferences.songTransition,
  bgmEnabled: preferences.bgm,
  bgmVolume: preferences.bgmVolume,
});
function syncReplayGain() {
  if (!["track", "album"].includes(preferences.gainMode)) preferences.gainMode = "off";
  preferences.gainPreamp = Math.max(-12, Math.min(12, Number(preferences.gainPreamp) || 0));
  player.setReplayGain({ mode: preferences.gainMode, preferGain: preferences.gainWait === true, protect: preferences.gainProtect !== false, preamp: preferences.gainPreamp });
}
syncReplayGain();
installDesktopBridge(player);
installPerfHud();
const libraryDrawer = new LibraryDrawer(player);
libraryDrawer.syncTheme(preferences.theme);
const themeNames: Record<Theme, string> = {
  day: "晨雾",
  night: "月影",
};
const songTransitionNames: Record<SongTransitionMode, string> = {
  "fade-out": "淡出但不淡入",
  "fade-in-out": "淡入淡出",
  gapless: "无缝播放",
};
const songTransitionIcons: Record<SongTransitionMode, string> = {
  "fade-out": svg('<path d="M3 6h3c6 0 6 12 12 12h3"/>'),
  "fade-in-out": svg('<path d="M3 6h3c6 0 6 12 12 12h3M3 18h3c6 0 6-12 12-12h3"/>'),
  gapless: svg('<path d="M3 12h18M12 8v8"/>'),
};
const stage = $("#stage");


stage.className = "music-app";
stage.dataset.mode = "archive";
stage.dataset.theme = preferences.theme;
tellHostTheme(preferences.theme);
stage.dataset.transitionControl = String(preferences.showSongTransitionControl);
let locateFogTexture: string | undefined;
let locateFogTimer = 0;
function fogNoiseHash(x: number, y: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function fogNoise(x: number, y: number): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const tx = x - xi, ty = y - yi;
  const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
  const a = fogNoiseHash(xi, yi), b = fogNoiseHash(xi + 1, yi);
  const c = fogNoiseHash(xi, yi + 1), d = fogNoiseHash(xi + 1, yi + 1);
  return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
}
function fogFbm(x: number, y: number): number {
  let value = 0, amplitude = 0.55, frequency = 1;
  for (let octave = 0; octave < 4; octave += 1) {
    value += fogNoise(x * frequency, y * frequency) * amplitude;
    frequency *= 2.07;
    amplitude *= 0.48;
  }
  return value;
}
function locateFogTextureUrl(): string {
  if (locateFogTexture) return locateFogTexture;
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size; canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) return "";
  const image = context.createImageData(size, size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const value = fogFbm(x / 30, y / 30) + fogFbm(x / 11 + 7, y / 11 + 3) * 0.35;
      const alpha = Math.max(0, Math.min(1, (value - 0.34) / 0.62));
      const at = (y * size + x) * 4;
      image.data[at] = 190;
      image.data[at + 1] = 210;
      image.data[at + 2] = 228;
      image.data[at + 3] = Math.round(alpha * alpha * 145);
    }
  }
  context.putImageData(image, 0, 0);
  locateFogTexture = canvas.toDataURL("image/png");
  return locateFogTexture;
}
function prepareLocateFog(): void {
  const texture = locateFogTextureUrl();
  if (!texture) return;
  document.querySelectorAll<HTMLElement>(".locate-fog-layer").forEach((layer) => {
    layer.style.backgroundImage = `url("${texture}")`;
  });
}
window.addEventListener("rhine-locate-warp", (event) => {
  const phase = (event as CustomEvent<{ phase?: string }>).detail?.phase;
  if (phase === "start") {
    window.clearTimeout(locateFogTimer);
    prepareLocateFog();
    stage.dataset.locateWarp = "true";
    // 先挂载透明雾层，让它参与一次样式计算；否则 420ms 后从 display:none
    // 直接切到 opacity:1 时过渡不会启动，看起来就是整片货架突然消失。
    stage.dataset.locateFog = "pre";
    // 先让镜头拉远一小段再起雾。之前雾在第一帧就盖住货架，看起来只剩
    // 换位后的推近，远距离定位的“先拉远”完全看不见。
    locateFogTimer = window.setTimeout(() => {
      if (stage.dataset.locateWarp !== "true") return;
      stage.dataset.locateFog = "out";
    }, 420);
  } else if (phase === "reveal") {
    // 换位已经在全雾后完成；让镜头先在新位置推近一点，再开雾。
    window.clearTimeout(locateFogTimer);
    locateFogTimer = window.setTimeout(() => {
      if (stage.dataset.locateFog !== "out") return;
      delete stage.dataset.locateWarp;
      stage.dataset.locateFog = "in";
    }, 140);
  } else {
    window.clearTimeout(locateFogTimer);
    delete stage.dataset.locateWarp;
    delete stage.dataset.locateFog;
  }
});
stage.innerHTML = `
  <div id="three-scene" class="three-scene"></div>
  <div class="music-vignette" aria-hidden="true"></div>
  <div class="locate-fog" id="locate-fog" aria-hidden="true">
    <div class="locate-fog-layer locate-fog-base"></div>
    <div class="locate-fog-layer locate-fog-sides"></div>
  </div>
  <header class="music-header">
    <div class="music-identity"><a class="music-brand" href="/" aria-label="RHINE LAB · 切换音源" aria-haspopup="dialog"><strong>RHINE LAB</strong><span>MUSIC ARCHIVE <i>／</i> 私人音乐终端</span></a>
      <button type="button" id="source-switch" class="music-source-switch" aria-haspopup="dialog" aria-expanded="false" title="切换音源">
        ${svg('<path d="M3 8h17l-4-4M21 16H4l4 4"/>')}
        <span>切换音源<small data-source-badge>${sourceLabel(sourceMode)}</small></span>
        ${svg('<path d="m6 9 6 6 6-6"/>')}
      </button>
    </div>
    <nav class="music-topnav" aria-label="音乐终端导航">
      <button data-action="search" aria-label="音乐库">${icons.folder}<span>音乐库</span></button>
      <button type="button" id="online-sync" hidden aria-label="同步当前音源" title="同步当前音源的账号和歌单">${svg('<path d="M20 11a8 8 0 0 0-14-5L3 9m0-6v6h6M4 13a8 8 0 0 0 14 5l3-3m0 6v-6h-6"/>')}</button>
      <button data-action="sync-library" id="sync-library" aria-label="同步音乐库" title="重新扫描音乐文件夹，把新增、删除和改动过的歌曲同步进来"><span id="sync-library-text">同步</span></button>
      <button data-action="open-library" aria-label="全部歌曲">${svg('<path d="M4 6h16M4 12h16M4 18h10"/>')}<span>全部歌曲</span></button>
      <div class="root-switch" id="root-switch-wrap" hidden>
        <button type="button" class="root-switch-button" id="root-switch-button" aria-haspopup="listbox" aria-expanded="false"><span id="root-switch-label">全部文件夹</span><svg class="root-switch-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5"/></svg></button>
        <div class="root-switch-menu" id="root-switch-menu" hidden>
          <div class="root-switch-scroll" id="root-switch-scroll" role="listbox" aria-label="显示的文件夹"></div>
          <button type="button" class="root-switch-manage" data-shelf-manage>管理拆分…</button>
        </div>
      </div>
      <div class="nav-search-wrap"><label class="nav-search" for="nav-search">${icons.search}<input id="nav-search" type="search" placeholder="搜索" aria-label="搜索音乐库" autocomplete="off" spellcheck="false" /></label><div class="nav-search-panel" id="nav-search-panel" role="listbox" aria-label="搜索结果" hidden></div></div>
      <div class="theme-switch" aria-label="主题">${(["day", "night"] as Theme[]).map((t) => `<button data-theme="${t}" aria-label="${themeNames[t]}主题" aria-pressed="${preferences.theme === t}"><i class="theme-dot ${t}"></i><span>${themeNames[t]}</span></button>`).join("")}</div>
      <button data-action="settings" class="icon-button" aria-label="设置">${icons.settings}</button>
      <div class="minimal-transport" role="group" aria-label="音乐播放">
        <button type="button" data-action="locate-playing" id="transport-track" class="transport-track" aria-label="定位当前歌曲" aria-hidden="true" disabled><span id="transport-track-label"></span></button>
        <button type="button" data-action="lyric-stage" id="lyric-stage-toggle" class="icon-button" aria-label="全屏歌词" title="全屏歌词（L）" hidden>${icons.lyricStage}</button>
        <button type="button" data-action="song-transition" id="song-transition-toggle" data-transition="${preferences.songTransition}" aria-label="歌曲衔接" ${preferences.showSongTransitionControl ? "" : "hidden"}>${Object.entries(songTransitionIcons).map(([transition, icon]) => `<span class="song-transition-glyph" data-transition="${transition}" aria-hidden="true">${icon}</span>`).join("")}</button>
        <button data-action="play-pause" id="play-pause" aria-label="播放" aria-pressed="false"><span class="transport-glyph transport-play" aria-hidden="true">${icons.play}</span><span class="transport-glyph transport-pause" aria-hidden="true">${icons.pause}</span></button><button data-action="stop" id="stop-playback" aria-label="停止">${icons.stop}</button>
      </div>
    </nav>
  </header>
  <div id="library-status" class="library-status"><i></i><span>正在读取本地音乐索引</span></div>
  <div id="rhine-seek" class="rhine-seek" hidden>
    <div class="rhine-seek-now-playing">
      <button type="button" class="rhine-seek-cover" id="seek-cover-button" aria-label="打开全屏歌词" title="打开全屏歌词"><img id="seek-cover" alt="" /></button>
      <button type="button" class="rhine-seek-meta" id="seek-locate" aria-label="定位当前歌曲" title="定位当前歌曲">
        <b id="seek-title">—</b>
        <small id="seek-artist"></small>
      </button>
    </div>
    <div class="rhine-seek-controls">
      <button type="button" class="rhine-seek-icon" id="seek-prev" aria-label="上一首" title="上一首">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5v14M20 5l-9 7 9 7z"/></svg>
      </button>
      <button type="button" class="rhine-seek-icon rhine-seek-toggle" id="seek-playpause" aria-label="播放或暂停" aria-pressed="false" title="播放或暂停">
        <svg viewBox="0 0 24 24" aria-hidden="true" class="seek-glyph-play"><path d="M8 5v14l11-7z"/></svg>
        <svg viewBox="0 0 24 24" aria-hidden="true" class="seek-glyph-pause"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>
      </button>
      <button type="button" class="rhine-seek-icon" id="seek-next" aria-label="下一首" title="下一首">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 5v14M4 5l9 7-9 7z"/></svg>
      </button>
    </div>
    <div class="rhine-seek-progress">
      <span class="rhine-seek-now">0:00</span>
      <div class="rhine-seek-track" role="slider" tabindex="0" aria-label="播放进度" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0">
        <div class="rhine-seek-fill"></div>
        <div class="rhine-seek-knob"></div>
      </div>
      <span class="rhine-seek-total">0:00</span>
    </div>
    <div class="rhine-seek-extras">
      <span class="rhine-volume" id="seek-volume-wrap">
        <button type="button" class="rhine-seek-icon" id="seek-volume" aria-label="音量" title="音量">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h3l4-3v12l-4-3H4z"/><path d="M15 9a4 4 0 0 1 0 6"/><path d="M17.5 6.5a8 8 0 0 1 0 11" class="volume-wave"/></svg>
        </button>
        <span id="seek-volume-value" class="rhine-volume-value">70%</span>
        <input type="range" id="seek-volume-range" min="0" max="100" step="1" value="70" aria-label="音量大小">
      </span>
      <div id="seek-quality" class="rhine-seek-quality" hidden>
        <button type="button" id="quality-select" aria-label="选择在线播放音质" aria-haspopup="menu" aria-controls="quality-menu" aria-expanded="false" title="选择音质">
          <span id="quality-label"></span>${svg('<path d="m6 9 6 6 6-6"/>')}
        </button>
        <div id="quality-menu" role="menu" aria-label="在线播放音质" hidden></div>
      </div>
      <button type="button" class="rhine-seek-btn" id="seek-shuffle" aria-pressed="false" aria-label="随机播放">顺序</button>
      <button type="button" class="rhine-seek-btn" id="seek-repeat" aria-pressed="false" aria-label="循环模式">循环关</button>
      <button type="button" class="rhine-seek-btn" id="seek-scope" aria-label="播放范围" aria-expanded="false">全部</button>
      <button type="button" class="rhine-seek-btn" id="seek-queue" aria-label="播放队列" aria-expanded="false" title="播放队列">队列</button>
      <div class="rhine-scope-pop" id="seek-scope-pop" hidden></div>
    </div>
  </div>
  </div>
  <button type="button" class="music-view-toggle" disabled data-action="overview" aria-pressed="false" aria-label="切换缩略图模式">${svg('<rect x="4" y="4" width="6" height="6"/><rect x="14" y="4" width="6" height="6"/><rect x="4" y="14" width="6" height="6"/><rect x="14" y="14" width="6" height="6"/>')}<span>缩略图模式</span><kbd>V</kbd></button>
  <section class="music-overview" id="music-overview" aria-label="音乐库缩略图总览" hidden>
    <div class="overview-columns" id="overview-columns"></div>
    <div class="overview-artist-panel" id="overview-artists" role="group" aria-label="全部歌手" hidden inert aria-hidden="true"></div>
    <div class="overview-navigation">
      <div class="overview-heading"><small>COLLECTION / OVERVIEW</small><h2>${sortLabel.name}浏览收藏</h2><p>点击列名切换到该列 · 点击箭头返回近景</p></div>
      <button type="button" class="overview-return" data-action="overview-return" aria-label="返回标准视图">${svg('<path d="M15 5l-7 7 7 7"/>')}<span>返回近景</span><kbd>V</kbd></button>
      <nav class="overview-controls" aria-label="总览列导航"><button data-action="genre-prev" aria-label="总览上一列">←</button><span>← → 切换${sortLabel.column}</span><button data-action="genre-next" aria-label="总览下一列">→</button></nav>
    </div>
  </section>
  <section id="music-browse" class="music-browse" aria-label="专辑浏览">
    <div class="music-browse-veil" aria-hidden="true"></div>
    <div class="album-callout"><p class="music-eyebrow">MUSIC ARCHIVE <span>／</span> <span id="selection-genre"></span></p>
      <div class="selection-rule"><span id="selection-code">ALBUM <span id="selection-code-number">001</span></span><span id="selection-format"></span></div>
      <h1 id="selection-title"></h1><p id="selection-artist" class="selection-artist"></p>
      <div class="selection-meta" id="selection-meta"></div>
      <button class="open-album" data-action="open">打开专辑 <span>↗</span></button>
    </div>
    <div class="music-navigation">
      <div class="music-counter"><span class="music-eyebrow">ALBUM / SELECT</span><div><b id="selection-number">01</b><span>/ <i id="selection-total">00</i></span></div></div>
      <div class="album-stepper"><button data-action="prev" aria-label="上一个专辑">↑</button><div id="album-ticks"></div><button data-action="next" aria-label="下一个专辑">↓</button></div>
      <div class="genre-stepper"><button data-action="genre-prev" aria-label="上一个${sortLabel.column}">←</button><div><small id="genre-position">${sortLabel.code} <span id="genre-index">01</span> / <span id="genre-total">00</span></small><button data-action="genres" id="genre-name"></button></div><button data-action="genre-next" aria-label="下一个${sortLabel.column}">→</button></div>
    </div>
    <div class="music-keyhint">← → ${sortLabel.column} <span>／</span> ↑ ↓ 或滚轮切专辑 <span>／</span> ENTER 打开专辑</div>
  </section>
  <section id="music-detail" class="music-detail" aria-label="专辑详情" hidden>
    <button class="music-back" data-action="back">← 返回专辑架 <kbd>ESC</kbd></button>
    <div class="card-caption"><span id="detail-card-id"></span><small>拖动卡片翻面 · 查看曲目</small></div>
    <button class="lyrics-exit" type="button" data-detail-view="info" aria-label="返回专辑资料">← 专辑资料</button>
    <article id="album-detail-content" tabindex="-1"></article>
  </section>
  <div id="music-empty" class="music-empty" hidden><small>YOUR PRIVATE COLLECTION</small><h1>让音乐进入这座档案馆。</h1><p>选择本地音乐文件夹，专辑封面会出现在每一张卡片上。</p><button data-action="library">设置音乐文件夹 ↗</button><button data-action="demo" class="subtle">先查看演示封面</button></div>
  <div class="music-bottomline"><span><span id="collection-label">LOCAL COLLECTION</span> <i>·</i> <span id="library-count">0 ALBUMS</span></span><span id="runtime-info">${themeNames[preferences.theme]} / V${appVersion}</span></div>
  <div id="music-panel-root"></div><div id="music-toast" role="status" aria-live="polite"></div>
  <div id="music-loading"><span class="loading-orbit"></span><strong>OPENING THE ARCHIVE</strong><small>正在载入三维专辑架</small></div>
`;
document.documentElement.dataset.rhineSource = sourceMode;

const navSearch = $("#nav-search") as HTMLInputElement;
const navSearchPanel = $("#nav-search-panel") as HTMLElement;
let catalog: ReturnType<typeof searchCatalog> | undefined;
const externalAlbums = new WeakMap<MusicTrack, MusicAlbum>();
const searchTracks = new Map<string, OnlineTrack>();
const pendingSaves = new Set<string>();
let searchRequest: AbortController | undefined;
const resultIcons = {
  next: svg('<path d="M4 5l11 7-11 7zM19 5v14"/>'),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7v.5" stroke-width="2"/>'),
  save: svg('<path d="M12 21 4 13C-2 6 7 0 12 7c5-7 14-1 8 6Z"/>'),
};

function resultRow(track: OnlineTrack) {
  searchTracks.set(track.id, track);
  const saved = catalog?.entries.get(track.id)?.lanes;
  const favorite = saved && [...saved].some(lane => lane.endsWith("-fav"));
  const button = (op: keyof typeof resultIcons, label: string) =>
    `<button type="button" data-result-op="${op}" title="${label}" aria-label="${label} · ${esc(track.title)}">${resultIcons[op]}</button>`;
  return `<div class="catalog-hit${favorite ? " liked" : ""}" data-result-id="${esc(track.id)}">
    <button type="button" class="nav-search-row" data-result-op="play" title="播放 · ${esc(track.title)}">
      <span class="nav-search-cover">${track.coverUrl ? `<img loading="lazy" alt="" src="${esc(track.coverUrl)}">` : "♪"}</span>
      <span class="nav-search-copy"><strong>${esc(track.title)}</strong><small>${esc([track.artist, track.releaseTitle].filter(Boolean).join(" · "))}</small></span>
    </button>
    ${button("next","下一首播放")}${button("info","歌曲详情")}${button("save",favorite ? "已喜欢 · 收藏到其他歌单" : "收藏到歌单")}
  </div>`;
}

function placeSearchPanel() {
  if (!catalog || navSearchPanel.hidden) return;
  const anchor = navSearch.getBoundingClientRect();
  const top = anchor.bottom + 14;
  const left = Math.max(12, Math.min(innerWidth - 12, anchor.right + 10) - navSearchPanel.offsetWidth);
  navSearchPanel.style.left = left + "px";
  navSearchPanel.style.top = top + "px";
  navSearchPanel.style.maxHeight = Math.min(480, innerHeight - top - 18) + "px";
}
window.addEventListener("resize", placeSearchPanel);

async function renderOnlineSearch(query: string, source: NonNullable<typeof catalog>) {
  searchRequest?.abort();
  const task = searchRequest = new AbortController();
  searchTracks.clear();
  const personal = source.matches(query);
  const heading = (text: string) => `<h4>${esc(text)}</h4>`;
  const empty = (text: string) => `<p class="nav-search-empty" role="status">${esc(text)}</p>`;
  const more = personal.length > 5 ? `<details><summary>其余 ${personal.length - 5} 首歌单歌曲</summary></details>` : "";
  navSearchPanel.innerHTML = (personal.length ? heading("我的歌单") + personal.slice(0, 5).map(resultRow).join("") + more : "")
    + heading(sourceLabel(source.mode) + " · 在线曲库") + '<div class="catalog-remote">' + empty("搜索中…") + '</div>';
  navSearchPanel.hidden = false;
  if (typeof navSearchPanel.showPopover === "function" && !navSearchPanel.matches(":popover-open")) navSearchPanel.showPopover();
  navSearchPanel.scrollTop = 0;
  placeSearchPanel();
  const remote = navSearchPanel.querySelector<HTMLElement>(".catalog-remote")!;
  const matched = new Set(personal.map(track => track.id));
  navSearchPanel.querySelector("details")?.addEventListener("toggle", event => {
    const details = event.target as HTMLDetailsElement;
    if (task.signal.aborted || !details.open) return;
    details.insertAdjacentHTML("beforeend", personal.slice(5).map(resultRow).join(""));
  }, { once: true });
  try {
    const rows = await request<Record<string, unknown>[]>(`/api/online/${source.mode}/search?q=${encodeURIComponent(query)}&limit=20`,
      undefined, AbortSignal.any([task.signal, AbortSignal.timeout(18000)]));
    if (task.signal.aborted || source !== catalog) return;
    const hits: string[] = [];
    for (const raw of rows) {
      const album = onlineAlbum(source.mode, raw, "search-" + source.mode);
      const track = album?.tracks[0] as OnlineTrack | undefined;
      if (!album || !track || matched.has(track.id) || searchTracks.has(track.id)) continue;
      album.title = track.releaseTitle || track.title;
      externalAlbums.set(track, album);
      hits.push(resultRow(track));
    }
    remote.innerHTML = hits.join("") || empty(personal.length ? "没有更多匹配歌曲" : "未找到匹配歌曲");
  } catch {
    if (!task.signal.aborted) remote.innerHTML = '<button class="catalog-retry" type="button" data-result-op="retry">在线搜索暂不可用 · 重试</button>';
  }
}

let infoRequest: AbortController | undefined;
let returnToHits: (() => void) | undefined;

function showTrackInfo(track: OnlineTrack, button: HTMLElement, mode: OnlineMode) {
  const scroll = navSearchPanel.scrollTop;
  const task = infoRequest = new AbortController();
  const view = document.createElement("section");
  view.className = "track-preview";
  view.setAttribute("aria-label", "歌曲详情");
  view.innerHTML = `<div class="preview-tools">
    <button type="button" data-result-op="back">‹ 返回搜索结果</button>
    <span>${sourceLabel(mode)}</span>
    <button type="button" data-result-op="close" aria-label="关闭详情">×</button></div>
    <div class="preview-summary">
      <div class="preview-cover">${track.coverUrl ? `<img src="${esc(track.coverUrl)}" alt="">` : "♪"}</div>
      <div><h3>${esc(track.title)}</h3><p>${esc(track.artist)}</p>
      <p>${esc(track.releaseTitle || "未知专辑")}${track.duration > 0 ? " · " + time(track.duration) : ""}</p></div>
    </div>
    <div class="preview-lyrics" tabindex="0" aria-label="歌词">正在加载歌词…</div>`;
  navSearchPanel.classList.add("show-preview");
  navSearchPanel.append(view);
  navSearchPanel.scrollTop = 0;
  view.querySelector("button")?.focus({ preventScroll: true });
  returnToHits = () => {
    task.abort();
    view.remove();
    navSearchPanel.classList.remove("show-preview");
    returnToHits = undefined;
    navSearchPanel.scrollTop = scroll;
    button.focus({ preventScroll: true });
  };
  const lyrics = view.querySelector<HTMLElement>(".preview-lyrics")!;
  type Lines = { status: string; lines: { text: string; translation?: string }[] };
  void request<Lines>(`/api/lyrics/${encodeURIComponent(track.id)}?mode=${mode}`, undefined,
    AbortSignal.any([task.signal, AbortSignal.timeout(20000)])).then(result => {
    if (task.signal.aborted) return;
    if (result.status === "error") throw new Error();
    lyrics.innerHTML = result.lines.filter(line => line.text.trim()).map(line =>
      `<p>${esc(line.text)}${line.translation ? `<span>${esc(line.translation)}</span>` : ""}</p>`
    ).join("") || "暂无歌词";
  }).catch(() => {
    if (!task.signal.aborted) lyrics.textContent = "歌词加载失败，请稍后重新查看";
  });
}

async function handleSearchAction(button: HTMLElement) {
  const source = catalog;
  if (!source) return;
  const op = button.dataset.resultOp;
  if (op === "back") { returnToHits?.(); return; }
  if (op === "close") { closeNavSearch(); return; }
  if (op === "retry") { renderNavSearch(); return; }
  const row = button.closest<HTMLElement>("[data-result-id]");
  const track = searchTracks.get(row?.dataset.resultId ?? "");
  if (!track || !row) return;
  if (op === "info") { showTrackInfo(track, button, source.mode); return; }
  if (op === "save") {
    const existing = navSearchPanel.querySelector(".catalog-lists");
    const toggle = existing?.parentElement === row;
    existing?.remove();
    if (toggle) return;
    const lanes = source.entries.get(track.id)?.lanes;
    const lists = source.lists.map((list, index) => {
      const saved = lanes?.has(list.lane);
      return `<button type="button" data-result-op="commit" data-index="${index}" ${saved ? "disabled" : ""}>${esc(list.name)}${saved ? " · 已收藏" : ""}</button>`;
    });
    row.insertAdjacentHTML("beforeend", `<div class="catalog-lists"><h4>收藏到${sourceLabel(source.mode)}歌单</h4>${lists.join("") || "暂无可用歌单"}</div>`);
    row.querySelector(".catalog-lists")?.scrollIntoView({ block: "nearest" });
    return;
  }
  if (op === "commit") {
    const list = source.lists[Number(button.dataset.index)];
    if (!list || source.entries.get(track.id)?.lanes.has(list.lane)) return;
    if (!/^[1-9]\d*$/.test(track.platformId)) { notify("缺少平台歌曲编号，暂时无法收藏"); return; }
    const key = [source.owner, list.id, track.id].join(":");
    if (pendingSaves.has(key)) return;
    pendingSaves.add(key);
    button.textContent = "正在添加…";
    try {
      const result = await request<{ saved: boolean }>(`/api/online/${source.mode}/playlist/add`, {
        owner: source.owner, playlistId: list.id, songId: track.platformId, mid: track.id.slice(3),
      }, AbortSignal.timeout(45000));
      if (!result.saved) throw new Error("请检查平台歌单");
      source.remember(track, list.lane);
      if (catalog !== source) return;
      if (list.lane.endsWith("-fav")) {
        row.classList.add("liked");
        const save = row.querySelector<HTMLButtonElement>('[data-result-op="save"]');
        if (save) {
          save.title = "已喜欢 · 收藏到其他歌单";
          save.setAttribute("aria-label", save.title + " · " + track.title);
        }
      }
      button.closest(".catalog-lists")?.remove();
      notify(`已收藏到「${list.name}」`);
      await insertSavedTrack(track, list.lane, list.name).catch(() => notify("收藏成功，请点击同步刷新货架"));
    } catch (error) {
      button.textContent = list.name;
      notify((error as Error).message);
    } finally { pendingSaves.delete(key); }
    return;
  }
  if (op === "next") {
    if (player.state.currentTrack?.id === track.id) { notify("正在播放这首歌"); return; }
    player.playNext(track);
    notify("下一首播放：" + track.title);
    return;
  }
  if (op === "play") {
    preserveShelfFor = track.id;
    pendingFollowAlbumId = null;
    const queue = [...player.state.queue];
    if (!queue.some(item => item.id === track.id)) queue.splice(player.state.currentIndex + 1, 0, track);
    closeNavSearch();
    navSearch.blur();
    await player.play(track.id, queue);
  }
}

let navSearchTimer: number | undefined;
const closeNavSearch = () => {
  window.clearTimeout(navSearchTimer);
  searchRequest?.abort();
  searchTracks.clear();
  infoRequest?.abort();
  returnToHits = undefined;
  navSearchPanel.classList.remove("show-preview");
  if (typeof navSearchPanel.hidePopover === "function" && navSearchPanel.matches(":popover-open")) navSearchPanel.hidePopover();
  navSearchPanel.style.removeProperty("left");
  navSearchPanel.style.removeProperty("top");
  navSearchPanel.style.removeProperty("max-height");
  navSearchPanel.hidden = true;
  navSearchPanel.replaceChildren();
};
/**
 * Prefix search over the whole library: song titles first, then performers.
 * Only leading matches count, so "ar" no longer returns every "star".
 */
const navSearchHits = (query: string) => {
  const needle = query.toLocaleLowerCase();
  type Hit = { album: MusicAlbum; track?: MusicTrack };
  const byTitle: Hit[] = [];
  const byArtist: Hit[] = [];
  const byAlbum: Hit[] = [];
  for (const album of albums) {
    for (const track of album.tracks ?? []) {
      const title = (track.title ?? "").toLocaleLowerCase();
      if (title.startsWith(needle)) {
        byTitle.push({ album, track });
        continue;
      }
      const artist = (track.artist ?? "").toLocaleLowerCase();
      if (artist.startsWith(needle)) byArtist.push({ album, track });
    }
    // Album names come last, and only when the album itself did not already
    // surface through one of its songs.
    if ((album.title ?? "").toLocaleLowerCase().startsWith(needle)) byAlbum.push({ album });
  }
  return [...byTitle, ...byArtist, ...byAlbum];
};
const renderNavSearch = () => {
  const query = navSearch.value.trim();
  if (!query) {
    closeNavSearch();
    return;
  }
  if (catalog) {
    void renderOnlineSearch(query, catalog);
    return;
  }
  const rows = navSearchHits(query)
    .slice(0, 9)
    .map(({ album, track }) => {
      const label = track ? track.title : album.title;
      const subtitle = track
        ? `${track.artist} · ${album.title}`
        : `${album.artist} · ${genreName(album.genreId)}`;
      const trackAttribute = track ? ` data-search-track="${esc(track.id)}"` : "";
      return `<button type="button" role="option" class="nav-search-row" data-album="${esc(album.id)}"${trackAttribute}><span class="nav-search-cover">${cover(album)}</span><span class="nav-search-copy"><strong>${esc(
        label,
      )}</strong><small>${esc(subtitle)}</small></span><em>${track ? "歌曲" : "专辑"}</em></button>`;
    });
  navSearchPanel.innerHTML = rows.length
    ? rows.join("")
    : '<p class="nav-search-empty">没有找到匹配的歌曲或专辑</p>';
  navSearchPanel.hidden = false;
};
navSearch.addEventListener("input", (event) => {
  closeNavSearch();
  if (!(event as InputEvent).isComposing)
    navSearchTimer = window.setTimeout(renderNavSearch, catalog ? 300 : 120);
});
navSearch.addEventListener("compositionend", () => {
  window.clearTimeout(navSearchTimer);
  navSearchTimer = window.setTimeout(renderNavSearch, catalog ? 300 : 120);
});
navSearch.addEventListener("focus", () => {
  if (navSearch.value.trim() && navSearchPanel.hidden) renderNavSearch();
});
navSearch.addEventListener("keydown", (event) => {
  event.stopPropagation();
  if (event.isComposing) return;
  if (event.key === "Escape") {
    navSearch.value = "";
    closeNavSearch();
    navSearch.blur();
  } else if (event.key === "Enter") {
    event.preventDefault();
    if (navSearchPanel.hidden) {
      window.clearTimeout(navSearchTimer);
      renderNavSearch();
      if (catalog) return;
    }
    if (catalog) {
      navSearchPanel.querySelector<HTMLButtonElement>('[data-result-op="play"]')?.click();
      return;
    }
    // Local search only locates an album.
    const first = navSearchPanel.querySelector<HTMLElement>("[data-album]");
    if (first) first.click();
  }
});
navSearchPanel.addEventListener("wheel", event => event.stopPropagation(), { passive: true });
navSearchPanel.addEventListener("keydown", event => {
  event.stopPropagation();
  if (event.key === "Escape") {
    if (returnToHits) returnToHits();
    else closeNavSearch();
  }
});
navSearchPanel.addEventListener("click", (event) => {
  const action = (event.target as HTMLElement).closest<HTMLElement>("[data-result-op]");
  if (action) { void handleSearchAction(action); return; }
  const row = (event.target as HTMLElement).closest<HTMLElement>("[data-album]");
  if (!row) return;
  revealAlbum(row.dataset.album!, row.dataset.searchTrack);
  closeNavSearch();
  navSearch.blur();
});
document.addEventListener(
  "pointerdown",
  (event) => {
    const target = event.target as Node;
    if (!navSearchPanel.contains(target) && target !== navSearch) closeNavSearch();
  },
  true,
);
const titleMotion = setupMusicTitleLayout(stage);
const textMotion = setupMusicTextMotion(stage);
const tickMotion = setupMusicRuler($("#album-ticks"));
let rulerItemSource: readonly number[] | null = null;
let rulerItems: { index: number; id: string; title: string }[] = [];
function rulerItemsFor(files: readonly number[]) {
  if (files !== rulerItemSource) {
    rulerItemSource = files;
    rulerItems = files.map((index) => ({
      index,
      id: records[index].id,
      title: records[index].title,
    }));
  }
  return rulerItems;
}
let selectionInitialized = false;
const selectionMotionEnabled = () =>
  ready &&
  !boot?.active &&
  mode === "archive" &&
  !$("#music-browse").hidden &&
  !preferences.reduced;
function syncSelectionMotion() {
  // Build static reels during the hidden camera movement, before the text fades in.
  const enabled = selectionMotionEnabled() ||
    (mode === "archive" && !!albums.length && !preferences.reduced);
  textMotion.setEnabled(enabled);
  if (!enabled) titleMotion.finish();
  else {
    const album = currentAlbum();
    if (album) titleMotion.update(album.title, true);
  }
}

function notify(message: string) {
  $("#music-toast").textContent = message;
  $("#music-toast").classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(
    () => $("#music-toast").classList.remove("visible"),
    5500,
  );
}
function syncSongTransitionControl() {
  const state = player.state;
  const mode = state.songTransitionMode;
  const next = mode === "gapless" ? "fade-in-out" : "gapless";
  const button = $<HTMLButtonElement>("#song-transition-toggle");
  const description = `歌曲衔接：${songTransitionNames[mode]}；点击切换为${songTransitionNames[next]}`;
  const statusLabel = state.transitionWarning ? `${description}\n${state.transitionWarning}` : description;
  button.hidden = !preferences.showSongTransitionControl;
  button.dataset.transition = mode;
  button.setAttribute("aria-pressed", String(mode !== "gapless"));
  button.setAttribute("aria-label", statusLabel);
  button.title = statusLabel;
  stage.dataset.transitionControl = String(preferences.showSongTransitionControl);
  const select = document.querySelector<HTMLSelectElement>("#song-fade-setting");
  if (select) select.value = mode;
  const visibility = document.querySelector<HTMLInputElement>("#show-song-transition-control");
  if (visibility) visibility.checked = preferences.showSongTransitionControl;
}
function applySongTransition(value: unknown, announce = false) {
  const mode = normalizeSongTransition(value);
  preferences.songTransition = mode;
  player.setSongTransitionMode(mode);
  savePrefs();
  syncSongTransitionControl();
  if (announce) notify(player.state.transitionWarning || `已切换为${songTransitionNames[mode]}`);
}
function toggleSongTransition() {
  if (!preferences.showSongTransitionControl) return;
  applySongTransition(player.state.songTransitionMode === "gapless" ? "fade-in-out" : "gapless", true);
}
function time(value: number) {
  const n = Math.max(0, Math.floor(value || 0));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;
}
function genreName(id: string) {
  return genres.find((g) => g.id === id)?.name || "未分类";
}
function currentAlbum() {
  return albumIndex(albums).get(records[selected]?.id);
}
/** 全部歌曲抽屉可以播放当前专辑架之外的歌，封面和媒体信息要回退到全库查找。 */
function albumForTrack(track?: MusicTrack | null): MusicAlbum | undefined {
  if (track && externalAlbums.has(track)) return externalAlbums.get(track);
  const id = track?.albumId;
  if (!id) return undefined;
  return albumIndex(fullAlbums ?? library.albums).get(id) ?? albumIndex(albums).get(id);
}
function formatList(a: MusicAlbum) {
  return (
    [
      ...new Set(
        a.tracks.map((t) => (t.codec ? `${t.format} / ${t.codec}` : t.format)),
      ),
    ].join(" · ") || (demo ? "封面演示" : "未提供")
  );
}
function albumDuration(a: MusicAlbum) {
  return a.tracks.reduce((sum, t) => sum + t.duration, 0);
}
function valueRange(
  values: (number | undefined)[],
  format: (n: number) => string,
) {
  const n = [
    ...new Set(values.filter((v): v is number => !!v && Number.isFinite(v))),
  ].sort((a, b) => a - b);
  return n.length
    ? n.length === 1
      ? format(n[0])
      : `${format(n[0])}–${format(n[n.length - 1])}`
    : "未提供";
}
function cover(a: MusicAlbum, className = "") {
  return a.coverUrl
    ? `<img class="${className}" data-album-cover="${esc(a.id)}" src="${esc(a.coverUrl)}" alt="${esc(a.title)}专辑封面" loading="lazy">`
    : `<img class="${className}" src="${generatedCoverDataUrl(a)}" alt="${esc(a.title)}排印封面" loading="lazy">`;
}
document.addEventListener("error", (event) => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || !image.dataset.albumCover) return;
  const album = albumIndex(albums).get(image.dataset.albumCover ?? "");
  delete image.dataset.albumCover; // A failed fallback must not retry recursively.
  if (album) { image.src = generatedCoverDataUrl(album); image.alt = `${album.title}排印封面`; }
}, true);
const documentDecryption = new DocumentDecryption(
  "h1, .detail-artist, .album-facts span, .track-name strong, .album-about p",
  0.35,
);
// Match the detail surface's entrance; the underline uses this cadence too.
const tabTransition = new ContentTransition(360);
const detailTransition = new SurfaceTransition(
  $("#music-detail"),
  $("#album-detail-content"),
  360,
  240,
  "right",
);
const detailViewTransition = new MusicDetailViewTransition({
  current: () => detailView,
  targets: () => [$("#album-detail-content"), $(".music-back"), $(".card-caption"), $(".music-topnav"),
    $(".music-bottomline"), $("#library-status"), $(".lyrics-exit")],
  commit: commitDetailView,
  state: phase => {
    if (phase === "idle") delete stage.dataset.detailViewTransition;
    else stage.dataset.detailViewTransition = phase;
  },
  settled: () => {
    lyricsPane?.setVisible(mode === "detail" && detailView === "lyrics");
    if (mode !== "detail" || panel || $("#music-detail").hidden) return;
    const target = detailView === "lyrics" ? document.querySelector<HTMLElement>(".lyrics-viewport")
      : document.querySelector<HTMLElement>('.detail-view-switch [data-detail-view="info"]');
    target?.focus({ preventScroll: true });
  },
});
const browseTransition = new SurfaceTransition(
  $("#music-browse"),
  undefined,
  // Keep the existing reveal timing, but fade each overlay in its own layer.
  // Fading the parent traps its text below the night vignette until opacity=1.
  720,
  140,
  "up",
  "cubic-bezier(0.45, 0, 0.25, 1)",
  [$(".music-browse-veil"), $(".album-callout"), $(".music-navigation"), $(".music-keyhint")],
);
const overviewUI = new MusicOverviewUI($("#music-overview"), $("#overview-columns"), () => {
  const target = overview ? $(".overview-return") : $('[data-action="overview"]');
  target.focus({ preventScroll: true });
}, $("#overview-artists"));
let detailIdentity = "",
  pendingDetailFocus = false;
const trackFocus = new MusicTrackFocus();
let pendingTrackReveal: { albumId: string; trackId: string } | undefined;
function cancelTrackReveal() {
  pendingTrackReveal = undefined;
  trackFocus.cancel();
}
// The pane is interactive while its entrance is finishing. Cancel a queued
// reveal too, so a click/scroll in that interval is never pulled back later.
for (const event of ["wheel", "pointerdown", "touchstart", "keydown"] as const) {
  $("#album-detail-content").addEventListener(event, () => {
    if (pendingTrackReveal) cancelTrackReveal();
  }, { passive: true });
}
let libraryRebuilding = false;
type LibraryIntent = AlbumSelection & { openAfter: boolean } |
  { mode: "archive" | "detail" };
let libraryIntent: LibraryIntent | undefined;
const presentation = new MusicPresentation({
  presentationReady: () => scene?.musicPresentationReady ?? false,
  presentationProgress: () => scene?.musicPresentationProgress ?? 0,
  archiveReady: () => !!scene?.musicArchiveReady && scene.musicOverviewProgress < .02,
  archiveInteractive: () => scene?.musicArchiveInteractive ?? false,
  enterCamera: () => {
    scene?.setMode("detail");
    effects.setScene("detail");
    effects.play("open");
  },
  returnCamera: () => {
    scene?.setMode("archive");
    effects.setScene("archive");
    effects.play("back");
  },
  select: ({ index, navigation }) => commitSelection(index, navigation),
  switchDetail: ({ index, navigation }) => commitSelection(index, navigation, true),
  mode: (next) => {
    if (next === "detail" && overview) setOverview(false, false);
    mode = next;
    stage.dataset.mode = next;
    if (next !== "detail") { detailViewTransition.cancel(); lyricsPane?.setVisible(false); }
    if (next === "archive") stage.dataset.dayReading = "pending";
    syncSelectionMotion();
  },
  prepareMenu: () => {
    activeTab = "tracks";
    stage.dataset.dayReading = "pending";
    detailTransition.hide(true);
    renderDetail();
    const content = $("#album-detail-content");
    content.style.removeProperty("opacity");
    content.style.removeProperty("transform");
    $("#music-detail").inert = true;
    $("#music-detail").setAttribute("aria-hidden", "true");
  },
  showMenu: () => {
    const detail = $("#music-detail"), content = $("#album-detail-content");
    stage.dataset.dayReading = "ready";
    const enterDelay = stage.dataset.theme === "day" && stage.dataset.layout !== "portrait" ? 70 : 0;
    detailTransition.show(preferences.reduced, enterDelay, () => {
      syncDetailAlignment();
      detail.inert = !!panel;
      detail.setAttribute("aria-hidden", "false");
      content.inert = false;
      content.scrollTop = 0;
      documentDecryption.reset(content, preferences.reduced || detailView === "lyrics");
      lyricsPane?.setVisible(detailView === "lyrics");
      pendingDetailFocus = detailView !== "lyrics";
      if (detailView === "lyrics") content.querySelector<HTMLElement>(".lyrics-viewport")?.focus({ preventScroll: true });
    });
  },
  hideMenu: (done) => {
    detailViewTransition.cancel();
    lyricsPane?.setVisible(false);
    trackFocus.cancel();
    pendingDetailFocus = false;
    tabTransition.cancel();
    $("#music-detail").inert = true;
    $("#music-detail").setAttribute("aria-hidden", "true");
    detailTransition.hide(preferences.reduced, () => {
      stage.dataset.dayReading = "pending";
      done();
    });
  },
  hideBrowse: (done) => {
    $("#music-browse").inert = true;
    $("#music-browse").setAttribute("aria-hidden", "true");
    browseTransition.hide(preferences.reduced, done);
  },
  showBrowse: showBrowseSurface,
});
boot = new MusicBoot(stage, {
  reduced: () => preferences.reduced,
  onStart: () => {
    setOverview(false, false);
    cancelTrackReveal();
    presentation.reset();
    syncAlbumNavigation();
    detailTransition.hide(true);
    browseTransition.hide(true);
    scene?.setMode("hidden");
    syncSelectionMotion();
  },
  onComplete: (reason) => {
    const now = performance.now() / 1000;
    if (reason === "skip") scene?.showMusicArchiveImmediately(now);
    else scene?.finishMusicIntro(now);
    effects.setScene("archive");
    showBrowseSurface();
  },
});
function showBrowseSurface() {
  syncAlbumNavigation();
  if (!albums.length || boot?.active) return;
  if (overview) { $("#music-browse").inert = true; return; }
  browseTransition.show(preferences.reduced);
  $("#music-browse").inert = !!panel;
  $("#music-browse").setAttribute("aria-hidden", "false");
  syncSelectionMotion();

}
function setOverview(active: boolean, reveal = true) {
  if (active && (!ready || !albums.length || boot?.active || panel || mode !== "archive")) return;
  overview = active;
  overviewRevealPending = !active && reveal;
  stage.dataset.overview = String(active);
  const toggle = $<HTMLButtonElement>('[data-action="overview"]');
  toggle.setAttribute("aria-pressed", String(active));
  for (const item of stage.querySelectorAll<HTMLElement>(".music-topnav > :not(.minimal-transport)")) item.inert = active;
  toggle.inert = active || !!panel;
  overviewUI.setActive(active, preferences.reduced);
  // Let names finish before the return camera accelerates toward the header.
  // Both stages use the existing shared speed; reduced motion stays immediate.
  overviewCameraExitPending = !active && !preferences.reduced && overviewUI.hasLabels;
  if (!overviewCameraExitPending) scene?.setMusicOverview(active);
  $("#music-overview").inert = !active || !!panel;
  $("#music-browse").inert = active || !!panel;
  $("#music-browse").setAttribute("aria-hidden", String(active));
  if (active) {
    browseTransition.hide(preferences.reduced);
    // Focus the return control after its visible entrance, never a hidden toggle.
  }
}
function updateOverview(dt: number) {
  if (!scene) return;
  if (overviewCameraExitPending && !overviewUI.hasLabels) {
    overviewCameraExitPending = false;
    scene.setMusicOverview(false);
  }
  if (!overview && $("#music-overview").hidden) return;
  overviewUI.update(scene.getOverviewColumns(), stage.clientWidth, stage.clientHeight,
    scene.musicOverviewProgress, preferences.reduced, sortLabel.column, dt, preferences.artistGridAllRatios);
}
function savePrefs() {
  save(preferencesKey, preferences);
}
function setTheme(theme: Theme) {
  requestAnimationFrame(() => syncShelfDialogTheme());
  if (theme !== "day" && theme !== "night") theme = "day";
  if (theme === preferences.theme) return;
  preferences.theme = theme;
  stage.dataset.theme = theme;
  $("#runtime-info").textContent = `${themeNames[theme]} / V${appVersion}`;
  scene?.setTheme(theme, !preferences.reduced);
  viewer?.setTheme(theme);
  libraryDrawer.syncTheme(theme);
  document
    .querySelectorAll<HTMLButtonElement>("button[data-theme]")
    .forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.theme === theme)),
    );
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", theme === "night" ? "#0a1220" : "#e8e5e1");
  savePrefs();
  tellHostTheme(theme);
}
function tellHostTheme(theme: string) {
  try {
    (window as unknown as { chrome?: { webview?: { postMessage: (value: string) => void } } })
      .chrome?.webview?.postMessage(`theme:${theme}`);
  } catch {
    /* 浏览器里没有外壳 */
  }
}
function syncDetailAlignment() {
  const content = $("#album-detail-content");
  // Hidden details have no layout. Preserve the last measurement until their
  // synchronous reveal; stable gutters keep it valid across short/long tabs.
  if (!content.getClientRects().length) return;
  const width = `${Math.max(0, content.offsetWidth - content.clientWidth)}px`;
  if (content.style.getPropertyValue("--music-detail-scrollbar-width") !== width)
    content.style.setProperty("--music-detail-scrollbar-width", width);
}
function fit() {
  // Use the same stage dimensions and aspect boundary as the scene framing.
  stage.dataset.layout = viewportLayout(stage.clientWidth, stage.clientHeight, false).kind;
  scene?.resize();
  viewer?.resize();
  if (mode === "detail") {
    syncDetailAlignment();
    syncTabIndicator(false);
    documentDecryption.refresh();
  }
}
document.addEventListener("click", (event) => {
  const trigger = (event.target as HTMLElement).closest<HTMLElement>(".music-brand, #source-switch");
  if (!trigger) return;
  sourceTrigger = trigger;
  event.preventDefault();
  openSourcePicker();
}, true);
window.addEventListener("resize", fit);

async function request<T>(url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(
    url,
    body === undefined
      ? { signal }
      : {
          signal,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  const data = await response.json().catch(() => null);
  if (!response.ok || !data)
    throw new Error(data?.error || `本地服务请求失败 (${response.status})`);
  return data as T;
}
interface MusicLibraryState {
  sessionId?: string;
  revision: number;
  counts: { albums: number; tracks: number; genres: number };
  scan: MusicLibrary["scan"];
  polish?: MusicLibrary["polish"];
  metadata?: unknown;
  enrich?: unknown;
  introductions?: unknown;
  credits?: unknown;
  onlineEnabled?: boolean;
}

let libraryRevision = -1;
let librarySession: string | undefined;

let loadFailures = 0;

async function loadLibrary(force = false) {
  // The forced first snapshot establishes the music model before scene.load().
  // Hold ordinary polling until preparation finishes so data and 3D columns
  // cannot diverge while applyLibrary() intentionally skips an unready scene.
  if (frameDisposed || ((!ready || document.hidden) && !force)) return;
  if (demoRequested) {
    if (!libraryReceived || force) {
      demo = true;
      apiAvailable = true;
      await receiveLibrary({ version: 1, albums: [], genres: [], roots: [], scan: { running: false }, onlineEnabled: false }, true);
    }
    return;
  }
  // Keep the selected cards and cover atlas stable for the opening shot.
  if (boot?.active) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => void loadLibrary(force), 1000);
    return;
  }
  if (refreshing) return;
  refreshing = true;
  const stateVersion = libraryStateVersion;
  try {
    // 先取轻量状态：几百字节，包含进度、任务状态和修订号。
    const state = await request<MusicLibraryState>("/api/library/state");
    if (frameDisposed || ((!ready || document.hidden) && !force)) return;
    apiAvailable = true;
    loadFailures = 0;
    const restarted = librarySession !== undefined && state.sessionId !== librarySession;
    const needsFull = !libraryReceived || force || state.revision !== libraryRevision || restarted;
    if (needsFull) {
      const lazy = lazyLibraryWanted(Number(state.counts?.tracks ?? 0));
      const base = !force && lazy === lazyLibraryActive && sourceMode === "local" && library.albums === fullAlbums
        ? library : undefined;
      const next = await readLibrary(request, base, lazy ? "/api/library/summary" : "/api/library");
      if (frameDisposed || ((!ready || document.hidden) && !force)) return;
      if (stateVersion !== libraryStateVersion || boot?.active) {
        pollTimer = setTimeout(() => void loadLibrary(), 800);
        return;
      }
      lazyLibraryActive = lazy;
      liteIndexLoaded = false;
      hydratedAlbumIds.clear();
      if (sourceMode !== "local") {
        // 在线音源模式下只更新本地快照，货架保持在线内容。
        localAlbums = next.albums;
        localGenres = next.genres;
      } else {
        await receiveLibrary(next, force || restarted);
      }
      libraryRevision = next.revision ?? state.revision;
      librarySession = next.sessionId ?? state.sessionId;
      if (!boot?.active) maybeRestoreSource();
    } else {
      // 曲库没变：只把状态字段并进来，重画状态区，不动货架。
      library.scan = state.scan;
      if (state.polish) library.polish = state.polish;
      const patched = library as unknown as Record<string, unknown>;
      if (state.metadata) patched.metadata = state.metadata;
      if (state.enrich) patched.enrich = state.enrich;
      if (state.introductions) patched.introductions = state.introductions;
      if (state.credits) patched.credits = state.credits;
      updateStatus();
      updateScanStatus();
      updateIntroductionStatus();
      updateCreditsStatus();
    }
  } catch (error) {
    if (frameDisposed || ((!ready || document.hidden) && !force)) return;
    apiAvailable = false;
    updateStatus();
    updateIntroductionStatus();
    updateCreditsStatus();
    loadFailures += 1;
    // 刚启动时本地服务可能还没监听，自动重试几次，别停在「服务尚未连接」。
    if (loadFailures <= 8) {
      clearTimeout(pollTimer);
      pollTimer = setTimeout(() => void loadLibrary(force), Math.min(4000, 600 * loadFailures));
    } else if (force) {
      notify(`${(error as Error).message}。本地音乐服务没有响应。`);
    }
  } finally {
    refreshing = false;
  }
  clearTimeout(pollTimer);
  if (frameDisposed || !ready || document.hidden) return;
  const busy = library.scan.running ||
    (library as unknown as { enrich?: { running?: boolean } }).enrich?.running ||
    (library as unknown as { introductions?: { running?: boolean } }).introductions?.running ||
    (library as unknown as { credits?: { running?: boolean } }).credits?.running;
  // 状态请求只有几百字节，可以勤一点；空闲时也没必要每 12 秒轮一次。
  pollTimer = setTimeout(() => void loadLibrary(), busy ? 1200 : 8000);
}
let lastMetadataUpdated = 0;

// ---- 大曲库懒加载：先取专辑摘要，再分页取轻量曲目，单专辑详情按需水合 ----
const LAZY_TRACK_THRESHOLD = 150_000;
let lazyLibraryActive = false;
const hydratedAlbumIds = new Set<string>();

function lazyLibraryWanted(trackCount: number): boolean {
  try {
    if (localStorage.getItem("rhine.lazyLibrary") === "1") return true;
    if (localStorage.getItem("rhine.lazyLibrary") === "0") return false;
  } catch { /* 隐私模式忽略 */ }
  return trackCount > LAZY_TRACK_THRESHOLD;
}

function liteTrackFromServer(raw: {
  id: string; albumId: string; title: string; artist: string;
  trackNumber?: number; discNumber?: number; duration: number; format: string;
  browserPlayable?: boolean; audioUrl?: string;
}): MusicTrack {
  return {
    id: raw.id,
    albumId: raw.albumId,
    title: raw.title,
    artist: raw.artist,
    trackNumber: raw.trackNumber,
    discNumber: raw.discNumber,
    duration: raw.duration,
    format: raw.format,
    browserPlayable: raw.browserPlayable ?? true,
    audioUrl: raw.audioUrl ?? `/api/audio/${encodeURIComponent(raw.id)}`,
    relativePath: "",
    localDecodable: true,
  } as unknown as MusicTrack;
}

/** 分页拉轻量曲目并挂回各自专辑，保持旧的 album.tracks 结构可用。 */
async function attachLiteTracks(target: MusicLibrary): Promise<void> {
  const byAlbum = new Map<string, MusicTrack[]>();
  const originalAlbums = target.albums;
  let offset = 0;
  for (;;) {
    const page = await request<{ total: number; offset: number; sessionId?: string; revision?: number; tracks: Record<string, unknown>[] }>(`/api/library/track-index?offset=${offset}&limit=20000`);
    if (target !== library || originalAlbums !== library.albums || sourceMode !== "local") return;
    if (page.sessionId !== target.sessionId || (page.revision !== undefined && page.revision !== target.revision)) {
      await loadLibrary(true);
      return;
    }
    for (const raw of page.tracks ?? []) {
      const track = liteTrackFromServer(raw as unknown as Parameters<typeof liteTrackFromServer>[0]);
      const list = byAlbum.get(track.albumId);
      if (list) list.push(track);
      else byAlbum.set(track.albumId, [track]);
    }
    offset += page.tracks?.length ?? 0;
    if (!page.tracks?.length || offset >= page.total) break;
  }
  for (const album of target.albums) {
    if (attachKeepsHydrated(album)) continue;
    const tracks = byAlbum.get(album.id);
    // Server pages preserve the canonical album order, including disc numbers.
    album.tracks = tracks ?? [];
    album.trackCount = album.tracks.length;
  }
  invalidateTracks(target.albums);
  liteIndexLoaded = true;
  (window as unknown as { __rhineLazyLibrary?: boolean }).__rhineLazyLibrary = true;
}

let liteIndexLoaded = false;
let liteIndexLoading: Promise<void> | null = null;

/** 只在搜索、播放范围、歌单等需要全库曲目的功能被使用时才拉轻量索引。 */
async function ensureLiteIndex(): Promise<void> {
  if (!lazyLibraryActive || liteIndexLoaded) return;
  liteIndexLoading ??= attachLiteTracks(library).finally(() => { liteIndexLoading = null; });
  try { await liteIndexLoading; } catch { notify("曲目索引加载失败，请重试。"); }
}

/** 已从单专辑接口水合过的专辑，保留完整字段，不被轻量索引覆盖。 */
function attachKeepsHydrated(album: MusicAlbum): boolean {
  return hydratedAlbumIds.has(album.id) && (album.tracks?.length ?? 0) > 0;
}

/** 打开专辑详情时把轻量曲目升级成完整字段（码率、制作信息等）。 */
function hydrateAlbumDetail(albumId: string): void {
  if (sourceMode !== "local" || !lazyLibraryActive || !albumId || hydratedAlbumIds.has(albumId)) return;
  const originalAlbums = library.albums;
  hydratedAlbumIds.add(albumId);
  void request<MusicAlbum>(`/api/album/${encodeURIComponent(albumId)}`).then((detail) => {
    if (originalAlbums !== library.albums) return;
    const album = albumIndex(originalAlbums).get(detail.id);
    if (!album) return;
    album.tracks = (detail.tracks ?? []).map((track) => ({ ...track, albumId: album.id, relativePath: track.relativePath ?? "" }));
    album.trackCount = album.tracks.length;
    invalidateTracks(library.albums);
    album.producers = detail.producers ?? album.producers;
    album.creditsLookup = detail.creditsLookup ?? album.creditsLookup;
    album.description = detail.description ?? album.description;
    album.introduction = detail.introduction ?? album.introduction;
    if (currentAlbum()?.id === album.id) renderDetail();
  }).catch(() => { if (originalAlbums === library.albums) hydratedAlbumIds.delete(albumId); });
}

// ---- 音乐文件夹 / 自动拆分：只切换“当前显示哪个专辑架”，不触发扫描 ----
const ACTIVE_SHELF_KEY = "rhine.activeShelf";
let activeShelfKey = (() => {
  try { return localStorage.getItem(ACTIVE_SHELF_KEY) ?? localStorage.getItem("rhine.activeRoot") ?? ""; } catch { return ""; }
})();
let fullAlbums: MusicAlbum[] | null = null;
let fullGenres: MusicGenre[] | null = null;
let shelvesCache: ShelfEntry[] = [];

type ShelfEntry = { key: string; root: string; path: string; label: string };

function rootNameOf(value: string): string {
  const parts = value.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? value;
}

function rootLabelOf(value: string, all: string[]): string {
  const base = rootNameOf(value);
  const duplicate = all.filter((item) => rootNameOf(item) === base).length > 1;
  if (!duplicate) return base;
  const parts = value.split(/[\\/]/).filter(Boolean);
  return parts.slice(-2).join("／");
}

function normalizePath(value: string): string {
  return String(value ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** 根目录本身没拆分就是一个架；拆分了就只列出被拆出的子目录。 */
function shelfEntries(roots: string[], rules: { root: string; path: string }[]): ShelfEntry[] {
  const list: ShelfEntry[] = [];
  for (const root of roots) {
    const rels = (rules ?? []).filter((rule) => rule.root === root && rule.path).map((rule) => rule.path).sort();
    if (!rels.length) {
      list.push({ key: root + "|", root, path: "", label: rootNameOf(root) });
    } else {
      for (const rel of rels) list.push({ key: root + "|" + rel, root, path: rel, label: rootNameOf(rel) });
    }
  }
  const counts = new Map<string, number>();
  for (const shelf of list) counts.set(shelf.label, (counts.get(shelf.label) ?? 0) + 1);
  for (const shelf of list) {
    if ((counts.get(shelf.label) ?? 0) <= 1) continue;
    const parts = (shelf.path || shelf.root).split(/[\\/]/).filter(Boolean);
    if (parts.length > 1) shelf.label = parts.slice(-2).join("／");
  }
  return list;
}

/** 有多层拆分时，专辑归到匹配得最深的那个架。 */
function albumShelf(album: MusicAlbum, shelves: ShelfEntry[]): ShelfEntry | null {
  const folder = normalizePath(album.folder ?? "");
  let best: ShelfEntry | null = null;
  for (const shelf of shelves) {
    if (album.root !== shelf.root) continue;
    const base = normalizePath(shelf.root);
    if (!shelf.path) {
      if (folder === base || folder.startsWith(base + "/")) best = best ?? shelf;
      continue;
    }
    const full = base + "/" + shelf.path.toLowerCase();
    if (folder === full || folder.startsWith(full + "/")) {
      if (!best || shelf.path.length > best.path.length) best = shelf;
    }
  }
  return best;
}

function resetActiveShelf(): void {
  activeShelfKey = "";
  try { localStorage.removeItem(ACTIVE_SHELF_KEY); localStorage.removeItem("rhine.activeRoot"); } catch { /* 忽略 */ }
}

/** 只改变当前视图里的专辑集合，索引和扫描结果都不动。 */
function applyShelfFilter(target: MusicLibrary): void {
  if (!fullAlbums || !fullGenres) return;
  const roots = target.roots?.map((entry) => entry.path) ?? [];
  shelvesCache = shelfEntries(roots, target.shelves ?? []);
  if (activeShelfKey && !shelvesCache.some((shelf) => shelf.key === activeShelfKey)) resetActiveShelf();
  const albums = activeShelfKey
    ? fullAlbums.filter((album) => albumShelf(album, shelvesCache)?.key === activeShelfKey)
    : fullAlbums;
  const present = new Set(albums.map((album) => album.genreId));
  target.albums = albums;
  target.genres = fullGenres.filter((genre) => present.has(genre.id));
  invalidateTracks(target.albums);
}

function renderRootSwitch(): void {
  const wrap = document.getElementById("root-switch-wrap");
  const label = document.getElementById("root-switch-label");
  const menu = document.getElementById("root-switch-menu");
  const scroll = document.getElementById("root-switch-scroll");
  if (!wrap || !label || !menu || !scroll) return;
  const hasRules = (library.shelves?.length ?? 0) > 0;
  if (shelvesCache.length < 2 && !hasRules) { wrap.hidden = true; return; }
  wrap.hidden = false;
  const current = shelvesCache.find((shelf) => shelf.key === activeShelfKey);
  label.textContent = current ? current.label : "全部文件夹";
  const items = [{ key: "", label: "全部文件夹" }, ...shelvesCache.map((shelf) => ({ key: shelf.key, label: shelf.label }))];
  scroll.innerHTML = items.map((item) => {
    const active = item.key === (current ? current.key : "");
    return `<button type="button" role="option" aria-selected="${active}" class="root-switch-item${active ? " is-active" : ""}" data-shelf-key="${esc(item.key)}">${esc(item.label)}</button>`;
  }).join("");
  scroll.dataset.selected = current ? current.key : "";
}

(function initRootSwitchMenu() {
  const wrap = document.getElementById("root-switch-wrap");
  const button = document.getElementById("root-switch-button");
  const menu = document.getElementById("root-switch-menu");
  const scroll = document.getElementById("root-switch-scroll");
  if (!wrap || !button || !menu || !scroll) return;
  const close = () => { menu.hidden = true; button.setAttribute("aria-expanded", "false"); };
  const toggle = () => {
    const open = menu.hidden;
    if (open) renderRootSwitch();
    menu.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
  };
  button.addEventListener("click", (event) => { event.stopPropagation(); toggle(); });
  scroll.addEventListener("click", (event) => {
    const item = (event.target as HTMLElement).closest<HTMLElement>("[data-shelf-key]");
    if (!item) return;
    close();
    switchActiveRoot(item.dataset.shelfKey ?? "");
  });
  menu.querySelector<HTMLElement>("[data-shelf-manage]")?.addEventListener("click", () => {
    close();
    void openShelfDialog();
  });
  document.addEventListener("click", (event) => {
    if (menu.hidden) return;
    if (!wrap.contains(event.target as Node)) close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !menu.hidden) close();
  });
})();

function switchActiveRoot(key: string): void {
  if (key === "__manage__") {
    renderRootSwitch();
    void openShelfDialog();
    return;
  }
  activeShelfKey = key;
  try {
    if (key) localStorage.setItem(ACTIVE_SHELF_KEY, key);
    else localStorage.removeItem(ACTIVE_SHELF_KEY);
    localStorage.removeItem("rhine.activeRoot");
  } catch { /* 忽略 */ }
  if (!fullAlbums || !fullGenres) return;
  applyShelfFilter(library);
  if (lazyLibraryActive) {
    liteIndexLoaded = false;
    for (const album of library.albums) album.tracks = [];
  }
  hydratedAlbumIds.clear();
  renderRootSwitch();
  void applyLibrary();
}

// ---- 自动拆分面板 ----
let shelfDialog: HTMLElement | null = null;
let shelfDialogRoot = "";
let shelfDialogPath = "";
let shelfDialogRules: { root: string; path: string }[] = [];
let shelfDialogBusy = false;
let shelfThemeObserver: MutationObserver | null = null;

function shelfRuleIndex(root: string, path: string): number {
  return shelfDialogRules.findIndex((rule) => rule.root === root && rule.path === path);
}

function shelfDialogCrumbs(): string {
  const roots = (library.roots ?? []).map((entry) => entry.path);
  const segments = shelfDialogPath.split("/").filter(Boolean);
  const parts = [`<button type="button" data-shelf-crumb="">${esc(rootLabelOf(shelfDialogRoot, roots))}</button>`];
  let current = "";
  for (const segment of segments) {
    current = current ? current + "/" + segment : segment;
    parts.push(`<span>／</span><button type="button" data-shelf-crumb="${esc(current)}">${esc(segment)}</button>`);
  }
  return parts.join("");
}

async function renderShelfDialog(): Promise<void> {
  if (!shelfDialog) return;
  const roots = (library.roots ?? []).map((entry) => entry.path);
  const rootSelect = shelfDialog.querySelector<HTMLSelectElement>("#shelf-root");
  const crumbs = shelfDialog.querySelector<HTMLElement>("#shelf-crumbs");
  const list = shelfDialog.querySelector<HTMLElement>("#shelf-list");
  const chips = shelfDialog.querySelector<HTMLElement>("#shelf-chips");
  const hint = shelfDialog.querySelector<HTMLElement>("#shelf-hint");
  if (!rootSelect || !crumbs || !list || !chips || !hint) return;
  if (!roots.length) {
    rootSelect.innerHTML = "";
    hint.textContent = "先在设置里添加音乐文件夹，然后再拆分。";
    list.innerHTML = "";
    crumbs.innerHTML = "";
    chips.innerHTML = "";
    return;
  }
  if (!roots.includes(shelfDialogRoot)) shelfDialogRoot = roots[0];
  rootSelect.innerHTML = roots.map((root) =>
    `<option value="${esc(root)}">${esc(rootLabelOf(root, roots))}</option>`).join("");
  rootSelect.value = shelfDialogRoot;
  crumbs.innerHTML = shelfDialogCrumbs();
  const activeRules = shelfDialogRules.filter((rule) => rule.root === shelfDialogRoot);
  chips.innerHTML = activeRules.length
    ? activeRules.map((rule) => `<button type="button" class="shelf-chip" data-shelf-remove="${esc(rule.path)}" title="移除这个拆分">${esc(rootNameOf(rule.path))}<span>×</span></button>`).join("")
    : `<span class="shelf-empty">还没有拆分，这个根目录会作为一个整体显示。</span>`;
  hint.textContent = shelfDialogBusy ? "正在读取…" : "";
  list.innerHTML = `<div class="shelf-loading">正在读取目录…</div>`;
  try {
    const response = await fetch(`/api/folders?root=${encodeURIComponent(shelfDialogRoot)}&path=${encodeURIComponent(shelfDialogPath)}`, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error || "读取失败");
    if (shelfDialogPath !== data.path) shelfDialogPath = data.path;
    hint.textContent = `${data.total} 张专辑在这层目录下`;
    if (!data.entries.length) {
      list.innerHTML = `<div class="shelf-empty">这里没有子文件夹。</div>`;
      return;
    }
    list.innerHTML = data.entries.map((entry: { name: string; path: string; albumCount: number }) => {
      const checked = shelfRuleIndex(shelfDialogRoot, entry.path) >= 0 ? " checked" : "";
      return `<div class="shelf-row">
        <label class="shelf-check"><input type="checkbox" data-shelf-toggle="${esc(entry.path)}"${checked}><span>${esc(entry.name)}</span></label>
        <small>${entry.albumCount} 张</small>
        <button type="button" class="shelf-enter" data-shelf-enter="${esc(entry.path)}">进入</button>
      </div>`;
    }).join("");
  } catch (error) {
    hint.textContent = "";
    list.innerHTML = `<div class="shelf-empty">${esc(error instanceof Error ? error.message : "读取失败")}</div>`;
  }
}

function syncShelfDialogTheme(): void {
  if (!shelfDialog) return;
  const stageEl = document.getElementById("stage");
  const theme = stageEl?.dataset.theme ?? "night";
  shelfDialog.dataset.theme = theme;
}

async function openShelfDialog(): Promise<void> {
  if (!shelfDialog) {
    shelfDialog = document.createElement("div");
    shelfDialog.className = "shelf-dialog";
    shelfDialog.hidden = true;
    shelfDialog.innerHTML = `
      <div class="shelf-dialog-panel" role="dialog" aria-modal="true" aria-label="自动拆分文件夹">
        <header class="shelf-dialog-head">
          <div><strong>自动拆分文件夹</strong><small>把大文件夹下的子目录拆成独立专辑架，随时切换。</small></div>
          <button type="button" class="shelf-close" aria-label="关闭">×</button>
        </header>
        <label class="shelf-root-pick"><span>根目录</span><select id="shelf-root"></select></label>
        <div class="shelf-crumbs" id="shelf-crumbs"></div>
        <div class="shelf-chips" id="shelf-chips"></div>
        <div class="shelf-hint" id="shelf-hint"></div>
        <div class="shelf-list" id="shelf-list"></div>
        <footer class="shelf-dialog-actions">
          <button type="button" class="text-button" data-shelf-split-all>按这一层全部拆分</button>
          <button type="button" class="text-button" data-shelf-clear-root>清除此根拆分</button>
          <span class="shelf-spacer"></span>
          <button type="button" class="text-button" data-shelf-cancel>取消</button>
          <button type="button" class="text-button" data-shelf-apply>完成</button>
        </footer>
      </div>`;
    document.body.appendChild(shelfDialog);
    shelfDialog.addEventListener("click", (event) => {
      const target = event.target as HTMLElement;
      if (target === shelfDialog || target.closest(".shelf-close")) { closeShelfDialog(); return; }
      const crumb = target.closest<HTMLElement>("[data-shelf-crumb]");
      if (crumb) { shelfDialogPath = crumb.dataset.shelfCrumb ?? ""; void renderShelfDialog(); return; }
      const enter = target.closest<HTMLElement>("[data-shelf-enter]");
      if (enter) { shelfDialogPath = enter.dataset.shelfEnter ?? ""; void renderShelfDialog(); return; }
      const remove = target.closest<HTMLElement>("[data-shelf-remove]");
      if (remove) {
        const path = remove.dataset.shelfRemove ?? "";
        shelfDialogRules = shelfDialogRules.filter((rule) => !(rule.root === shelfDialogRoot && rule.path === path));
        void renderShelfDialog();
        return;
      }
      if (target.closest("[data-shelf-split-all]")) {
        for (const row of shelfDialog?.querySelectorAll<HTMLElement>("[data-shelf-toggle]") ?? []) {
          const path = row.dataset.shelfToggle ?? "";
          if (path && shelfRuleIndex(shelfDialogRoot, path) < 0) shelfDialogRules.push({ root: shelfDialogRoot, path });
        }
        void renderShelfDialog();
        return;
      }
      if (target.closest("[data-shelf-clear-root]")) {
        shelfDialogRules = shelfDialogRules.filter((rule) => rule.root !== shelfDialogRoot);
        void renderShelfDialog();
        return;
      }
      if (target.closest("[data-shelf-cancel]")) { closeShelfDialog(); return; }
      if (target.closest("[data-shelf-apply]")) { void saveShelfDialog(); return; }
    });
    shelfDialog.addEventListener("change", (event) => {
      const target = event.target as HTMLInputElement | HTMLSelectElement;
      if (target.id === "shelf-root") {
        shelfDialogRoot = target.value;
        shelfDialogPath = "";
        void renderShelfDialog();
        return;
      }
      const toggle = target.dataset?.shelfToggle;
      if (toggle) {
        const path = toggle;
        if ((target as HTMLInputElement).checked) { if (shelfRuleIndex(shelfDialogRoot, path) < 0) shelfDialogRules.push({ root: shelfDialogRoot, path }); }
        else shelfDialogRules = shelfDialogRules.filter((rule) => !(rule.root === shelfDialogRoot && rule.path === path));
      }
    });
  }
  shelfDialog.hidden = false;
  syncShelfDialogTheme();
  if (!shelfThemeObserver) {
    const stageEl = document.getElementById("stage");
    if (stageEl) {
      shelfThemeObserver = new MutationObserver(() => syncShelfDialogTheme());
      shelfThemeObserver.observe(stageEl, { attributes: true, attributeFilter: ["data-theme"] });
    }
  }
  shelfDialogBusy = true;
  shelfDialogRules = (library.shelves ?? []).map((rule) => ({ ...rule }));
  const roots = (library.roots ?? []).map((entry) => entry.path);
  shelfDialogRoot = shelvesCache.find((shelf) => shelf.key === activeShelfKey)?.root ?? roots[0] ?? "";
  shelfDialogPath = shelvesCache.find((shelf) => shelf.key === activeShelfKey)?.path ?? "";
  await renderShelfDialog();
  shelfDialogBusy = false;
}

function closeShelfDialog(): void {
  if (shelfDialog) shelfDialog.hidden = true;
}

async function saveShelfDialog(): Promise<void> {
  try {
    const response = await fetch("/api/config", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shelves: shelfDialogRules }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error || "保存失败");
    (library as unknown as { shelves?: { root: string; path: string }[] }).shelves = data.shelves ?? [];
    closeShelfDialog();
    notify("拆分已更新");
    await loadLibrary();
  } catch (error) {
    notify(error instanceof Error ? error.message : "保存失败");
  }
}

async function receiveLibrary(next: MusicLibrary, force = false) {
  const autoMeta = (next as unknown as { metadata?: { running?: boolean; updated?: number } }).metadata;
  if (autoMeta && !autoMeta.running && typeof autoMeta.updated === 'number' && autoMeta.updated > lastMetadataUpdated) {
    lastMetadataUpdated = autoMeta.updated;
    notify("已自动核对并补全 " + autoMeta.updated + " 首新歌的信息");
    window.setTimeout(() => void loadLibrary(), 1200);
  }

  const previousScan = library.scan;
  const scanCompleted = libraryReceived && !next.scan.running && !next.scan.error &&
    !!next.scan.finishedAt && next.scan.finishedAt !== previousScan.finishedAt;
  const scanFailed = libraryReceived && previousScan.running && !next.scan.running && !!next.scan.error;
  const previousIntroductionRun = library.introductions;
  const previousCreditsRun = library.credits;
  // 曲库可能几十万首：只比较 revision 与轻量核心哈希，不再整库 JSON 字符串化。
  const changed = !libraryReceived || next.sessionId !== library.sessionId || next.revision !== library.revision ||
    next.albums.length !== library.albums.length;
  libraryReceived = true;
  const metadataOnly = changed && !force && !demo && !lazyLibraryActive &&
    JSON.stringify(next.genres) === JSON.stringify(library.genres) &&
    libraryCoreHash(next) === libraryCoreHash(library);
  const previousCurrentCredits = JSON.stringify([currentAlbum()?.producers, currentAlbum()?.creditsLookup]);
  const previousCurrentIntroduction = introductionContentKey(currentAlbum());
  // 服务端快照只带展示必需字段：这里补回客户端内部使用的派生字段。
  const previousAlbums = albumIndex(library.albums);
  for (const album of next.albums) {
    if (previousAlbums.get(album.id) === album) continue;
    for (const track of album.tracks) {
      if (track.albumId !== album.id) track.albumId = album.id;
      if (!track.audioUrl) track.audioUrl = `/api/audio/${track.id}`;
      if (!track.relativePath) track.relativePath = "";
    }
  }
  fullAlbums = next.albums;
  fullGenres = next.genres;
  localAlbums = fullAlbums;
  localGenres = fullGenres;
  applyShelfFilter(next);
  library = next;
  renderRootSwitch();
  if (library.introductions?.running) introductionRequestError = "";
  if (library.credits?.running) creditsRequestError = "";
  if (metadataOnly) {
    // Importing reading material must not reset the column, scene, tracks or scroll.
    const byId = albumIndex(next.albums);
    albums = albums.map((album) => byId.get(album.id) || album);
    for (const record of records) {
      const album = byId.get(record.id);
      if (album) record.album = album;
    }
    if (mode === "detail") {
      if (previousCurrentIntroduction !== introductionContentKey(currentAlbum())) renderCurrentIntroduction();
      if (previousCurrentCredits !== JSON.stringify([currentAlbum()?.producers, currentAlbum()?.creditsLookup])) renderCurrentCredits();
    }
  } else if (changed || force) await applyLibrary();
  // 分类列表变化后重画播放范围按钮：页面初次绘制时库可能还没加载，
  // 之前只在启动和改范围时画过，标签会一直空着。
  paintScope();
  updateStatus();
  updateScanStatus();
  updateIntroductionStatus();
  updateCreditsStatus();
  if (previousCreditsRun?.running && library.credits && !library.credits.running)
    notify(creditsRunSummary(library.credits));
  if (
    previousIntroductionRun?.running &&
    library.introductions &&
    !library.introductions.running
  ) {
    const result = library.introductions;
    notify(
      result.error ||
        `专辑介绍查询完成：更新 ${result.updated} 张，未找到可靠资料 ${result.notFound} 张，查询失败 ${result.failed} 张。`,
    );
  }
  if (scanFailed) notify(`音乐库扫描失败：${next.scan.error}`);
  if (scanCompleted) notify(library.scan.stopped ? "扫描已暂停，已扫到的曲目已保留。" : "音乐库扫描完成，专辑架已更新。");
}
function albumWithoutCredits(album: MusicAlbum) {
  const { producers: _producers, creditsLookup: _lookup, ...detail } = album;
  return detail;
}
function albumWithoutSupplementalMetadata(album: MusicAlbum) {
  const { description: _description, descriptionSource: _source, introduction: _introduction, ...detail } = albumWithoutCredits(album);
  return detail;
}
function introductionContentKey(album?: MusicAlbum) {
  return JSON.stringify([album?.description, album?.descriptionSource, album?.introduction]);
}
function renderCurrentIntroduction() {
  const album = currentAlbum();
  const section = document.querySelector<HTMLElement>("#album-tab-content .album-about");
  if (!album || !section || activeTab !== "about") return;
  const article = $("#album-detail-content");
  const scroll = article.scrollTop;
  const hadFocus = section.contains(document.activeElement);
  const fragment = document.createElement("template");
  fragment.innerHTML = albumAbout(album);
  section.replaceWith(fragment.content.firstElementChild!);
  article.scrollTop = scroll;
  if (hadFocus) document.querySelector<HTMLButtonElement>('#album-tab-content [data-action="introduction-ai"]')?.focus({ preventScroll: true });
}
/** 把 QQ 音乐的歌单映射成货架专辑：一个歌单一列，每首歌一张卡片。 */
async function loadQQAlbums(strict = false) {
  qqSession = await request<QQSession>("/api/online/qq/session");
  if (!qqSession.loggedIn) throw new Error("请先在设置 → 在线账号里登录 QQ 音乐");
  const ownUin = String(qqSession.profile?.uin ?? "");
  const raw = await request<{ data?: { playlist?: Record<string, unknown>[] }; playlist?: Record<string, unknown>[] }>("/api/online/qq/playlists");
  if (strict && !Array.isArray(raw.data?.playlist ?? raw.playlist)) throw new Error("无法读取 QQ 音乐歌单");
  const list = (raw.data?.playlist ?? raw.playlist ?? []) as Record<string, unknown>[];
  // 只保留自己建的歌单（收藏别人歌单的 uin 不是自己）
  const mine = list.filter((item) => String(item.uin ?? "") === ownUin);
  const favorites = mine.find((item) => Number(item.dirId) === 201);

  const addSongs = (songs: Record<string, unknown>[], lane: string) => {
    for (const song of songs) {
      const album = onlineAlbum("qq", song, lane);
      if (album) albums.push(album);
    }
  };
  const albums: MusicAlbum[] = [];
  const genres: MusicGenre[] = [];

  const readSongs = async (playlistId: string): Promise<Record<string, unknown>[]> => {
    const rawDetail = await request<Record<string, unknown>>(`/api/online/qq/playlist/${playlistId}`);
    const response = (rawDetail.response ?? rawDetail.data ?? rawDetail) as Record<string, unknown>;
    const cdlist = (response.cdlist ?? []) as Record<string, unknown>[];
    const body = (cdlist[0] ?? {}) as Record<string, unknown>;
    if (strict && !Array.isArray(body.songlist)) throw new Error("部分歌单读取失败，保留原有歌曲");
    return (body.songlist ?? []) as Record<string, unknown>[];
  };

  // 收藏（我喜欢）一列
  if (favorites) {
    const favoriteId = String(favorites.tid ?? "");
    const songs = favoriteId ? await readSongs(favoriteId).catch(error => { if (strict) throw error; return []; }) : [];
    if (songs.length) {
      addSongs(songs, "qq-fav");
      genres.push({ id: "qq-fav", name: "收藏" } as MusicGenre);
    }
  }

  // 其余自建歌单，一人一列：并发拉取，避免一个一个等
  const others = mine.filter((item) => Number(item.dirId) !== 201 && String(item.tid ?? ""));
  const limit = 4;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, others.length) }, async () => {
    for (;;) {
      const position = cursor++;
      if (position >= others.length) return;
      const item = others[position];
      const id = String(item.tid ?? "");
      const songs = await readSongs(id).catch(error => { if (strict) throw error; return []; });
      if (!songs.length) continue;
      const name = String(item.dirName ?? "歌单");
      addSongs(songs, `qq-pl-${id}`);
      genres.push({ id: `qq-pl-${id}`, name } as MusicGenre);
    }
  });
  await Promise.all(workers);

  const lists = mine.map(item => ({
    id: String(item.tid), name: String(item.dirName || "歌单"),
    lane: item === favorites ? "qq-fav" : `qq-pl-${item.tid}`,
  })).filter(item => /^[1-9]\d*$/.test(item.id));
  return { albums, genres, catalog: searchCatalog("qq", ownUin, lists, albums) };
}

/** 把网易云歌单映射成货架专辑：一个歌单一列，每首歌一张卡片，和 QQ 模式保持一致。 */
async function loadNeteaseAlbums(strict = false) {
  neSession = await request<NeteaseSession>("/api/online/netease/session");
  if (!neSession.loggedIn) throw new Error("请先在设置 → 在线账号里登录网易云音乐");
  const ownUid = String(neSession.profile?.uid ?? "");
  const raw = await request<{ playlist?: NeteasePlaylist[] }>("/api/online/netease/playlists");
  if (strict && !Array.isArray(raw.playlist)) throw new Error("无法读取网易云歌单");
  const list = raw.playlist ?? [];
  // 与 QQ 模式一致：只读取自己创建的歌单，收藏来的歌单不进入货架。
  const mine = list.filter((item) =>
    String(item.creator?.userId ?? item.userId ?? "") === ownUid || Number(item.specialType) === 5
  );
  const favorites = mine.find((item) => Number(item.specialType) === 5);

  const addSongs = (songs: Record<string, unknown>[], lane: string) => {
    for (const song of songs) {
      const album = onlineAlbum("netease", song, lane);
      if (album) albums.push(album);
    }
  };
  const albums: MusicAlbum[] = [];
  const genres: MusicGenre[] = [];

  const readSongs = async (playlistId: string): Promise<Record<string, unknown>[]> => {
    const rawDetail = await request<{ playlist?: { tracks?: Record<string, unknown>[] }; songs?: Record<string, unknown>[] }>(`/api/online/netease/playlist/${playlistId}`);
    return rawDetail.playlist?.tracks ?? rawDetail.songs ?? [];
  };

  if (favorites) {
    const songs = await readSongs(String(favorites.id)).catch(error => { if (strict) throw error; return []; });
    if (songs.length) {
      addSongs(songs, "ne-fav");
      genres.push({ id: "ne-fav", name: "我喜欢的音乐" } as MusicGenre);
    }
  }

  const others = mine.filter((item) => Number(item.specialType) !== 5 && item.id);
  const limit = 4;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, others.length) }, async () => {
    for (;;) {
      const position = cursor++;
      if (position >= others.length) return;
      const item = others[position];
      const id = String(item.id);
      const songs = await readSongs(id).catch(error => { if (strict) throw error; return []; });
      if (!songs.length) continue;
      const lane = `ne-pl-${id}`;
      addSongs(songs, lane);
      genres.push({ id: lane, name: item.name || "歌单" } as MusicGenre);
    }
  });
  await Promise.all(workers);

  const lists = mine.map(item => ({
    id: String(item.id), name: String(item.name || "歌单"),
    lane: item === favorites ? "ne-fav" : `ne-pl-${item.id}`,
  })).filter(item => /^[1-9]\d*$/.test(item.id));
  return { albums, genres, catalog: searchCatalog("netease", ownUid, lists, albums) };
}

let onlineRevision = 0;
let refreshingCatalog = false;
let lastOnlineRefresh = 0;

async function updateOnlineShelf(mode: OnlineMode, nextAlbums: MusicAlbum[], nextGenres: MusicGenre[]) {
  if (mode === "qq") { qqAlbums = nextAlbums; qqGenres = nextGenres; }
  else { neAlbums = nextAlbums; neGenres = nextGenres; }
  library.albums = nextAlbums;
  library.genres = nextGenres;
  await applyLibrary();
  paintScope();
  // Do not replace the current playing queue or manually scheduled songs.
  if (!player.state.currentTrack && !player.state.queue.length) applyPlayScopeToQueue();
}

async function insertSavedTrack(track: OnlineTrack, lane: string, name: string) {
  if (!catalog) return;
  const key = track.id.slice(3);
  const id = `${lane}-song-${key}`;
  if (library.albums.some(album => album.id === id)) return;
  const card: MusicAlbum = {
    id, title: track.title, artist: track.artist, genreId: lane, coverUrl: track.coverUrl,
    tracks: [{ ...track, albumId: id, get audioUrl() { return track.audioUrl; } }], folder: "", offline: false, rawGenres: [],
    producers: [], description: "", discCount: 1,
  };
  const nextAlbums = [...library.albums];
  const first = nextAlbums.findIndex(album => album.genreId === lane);
  nextAlbums.splice(first < 0 ? nextAlbums.length : first, 0, card);
  const nextGenres = [...library.genres];
  if (!nextGenres.some(group => group.id === lane)) {
    if (lane.endsWith("-fav")) nextGenres.unshift({ id: lane, name: lane === "qq-fav" ? "收藏" : "我喜欢的音乐" });
    else nextGenres.push({ id: lane, name });
  }
  onlineRevision++;
  await updateOnlineShelf(catalog.mode, nextAlbums, nextGenres);
}

async function refreshCatalog(quiet = false) {
  const source = catalog;
  if (!source || refreshingCatalog) return;
  if (pendingSaves.size || libraryRebuilding || (!navSearchPanel.hidden && quiet)) {
    if (!quiet) notify("正在更新歌单，请稍后再同步");
    return;
  }
  refreshingCatalog = true;
  const epoch = sourceEpoch;
  const revision = onlineRevision;
  if (!quiet) closeNavSearch();
  const sync = $<HTMLButtonElement>("#online-sync");
  sync.disabled = true;
  lastOnlineRefresh = Date.now();
  try {
    const next = source.mode === "qq" ? await loadQQAlbums(true) : await loadNeteaseAlbums(true);
    if (epoch !== sourceEpoch || source !== catalog) return;
    if (revision !== onlineRevision || pendingSaves.size || !navSearchPanel.hidden) {
      if (!quiet) notify("歌单或搜索状态已改变，请再次同步");
      return;
    }
    if (next.catalog.owner !== source.owner) throw new Error("账号已变更，请重新切换音源");
    if (quiet && (panel || sourcePicker || mode !== "archive" || overview)) return;
    // Concurrent playlist reads can finish in a different order each time.
    const order = new Map(next.catalog.lists.map((item, i) => [item.lane, item.lane.endsWith("-fav") ? -1 : i]));
    next.genres.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    next.albums.sort((a, b) => (order.get(a.genreId) ?? 0) - (order.get(b.genreId) ?? 0));
    catalog = next.catalog;
    await updateOnlineShelf(source.mode, next.albums, next.genres);
    if (!quiet) notify(`${sourceLabel(source.mode)}已同步 · ${next.catalog.entries.size} 首歌曲`);
  } catch (error) {
    if (!quiet && epoch === sourceEpoch) notify("同步失败 · " + (error as Error).message);
  } finally {
    refreshingCatalog = false;
    sync.disabled = false;
  }
}
$("#online-sync").addEventListener("click", () => void refreshCatalog());
window.addEventListener("focus", () => {
  if (catalog && mode === "archive" && !overview && !panel && !sourcePicker && Date.now() - lastOnlineRefresh > 60000) void refreshCatalog(true);
});

/** 切换音源并重建货架。 */
async function applySource(next: SourceMode, force = false): Promise<void> {
  closeSourcePicker();
  if (!force && next === sourceMode && catalog) return refreshCatalog();
  closeNavSearch();
  const epoch = ++sourceEpoch;
  if (next === "qq" || next === "netease") {
    try {
      // Keep the lightweight local shelf intact. Online catalogs contain
      // only their own tracks and must never request the full local library.
      localAlbums ??= library.albums;
      localGenres ??= library.genres;
      const online = next === "qq" ? await loadQQAlbums() : await loadNeteaseAlbums();
      if (epoch !== sourceEpoch) return;
      if (next === "qq") {
        qqAlbums = online.albums;
        qqGenres = online.genres;
      } else {
        neAlbums = online.albums;
        neGenres = online.genres;
      }
      library.albums = online.albums;
      library.genres = online.genres;
      lastOnlineRefresh = Date.now();
      catalog = online.catalog;
      sourceMode = next;
      rememberSourceMode(next);
      document.documentElement.dataset.rhineSource = next;
      renderSourceBadge();
      await applyLibrary(true);
      if (epoch !== sourceEpoch) return;
      playScope = readPlayScope();
      paintScope();
      applyPlayScopeToQueue();
      notify(`已切到 ${sourceLabel(next)} · ${online.genres.length} 个歌单`);
    } catch (error) {
      if (epoch !== sourceEpoch) return;
      notify((error as Error).message);
      openPanel("settings");
    }
    return;
  }
  // 本地快照可能还没拿到（比如启动时直接进了 QQ 模式），先补一次再切。
  if (!localAlbums?.length) {
    try {
      const next = await request<MusicLibrary>(lazyLibraryActive ? "/api/library/summary" : "/api/library");
      if (epoch !== sourceEpoch) return;
      localAlbums = next.albums;
      localGenres = next.genres;
    } catch { /* 服务不可用时下面会提示 */ }
  }
  if (!localAlbums?.length) {
    notify("本地曲库还没准备好，稍后再试一次");
    return;
  }
  fullAlbums = localAlbums;
  fullGenres = localGenres ?? library.genres;
  applyShelfFilter(library);
  library.revision = libraryRevision;
  library.sessionId = librarySession;
  catalog = undefined;
  sourceMode = "local";
  hydratedAlbumIds.clear();
  rememberSourceMode("local");
  document.documentElement.dataset.rhineSource = "local";
  renderSourceBadge();
  await applyLibrary(true);
  playScope = readPlayScope();
  paintScope();
  applyPlayScopeToQueue();
}

function renderSourceBadge(): void {
  searchGenre = "";
  searchMode = readSearchMode();
  closeNavSearch();
  navSearch.value = "";
  navSearch.placeholder = catalog ? "搜索歌曲、歌手、专辑" : "搜索";
  navSearch.setAttribute("aria-label", catalog ? "搜索" + sourceLabel(catalog.mode) : "搜索音乐库");
  navSearchPanel.setAttribute("role", catalog ? "region" : "listbox");
  navSearchPanel.classList.toggle("online-results", !!catalog);
  navSearchPanel.popover = catalog ? "manual" : null;
  $("#online-sync").hidden = !catalog;
  paintOnlineQuality(playerState?.currentTrack);
  document.documentElement.dataset.rhineSource = sourceMode;
  const badge = document.querySelector<HTMLElement>("[data-source-badge]");
  if (badge) {
    badge.textContent = sourceLabel(sourceMode);
  }
  const brand = document.querySelector<HTMLElement>(".music-brand");
  if (brand) brand.dataset.source = sourceMode;
}

let sourceTrigger: HTMLElement | null = null;
let sourcePicker: HTMLElement | null = null;
let pickerIndex = 0;

const PICKER_ITEMS = [
  { value: "local", label: "本地音乐", hint: "本地曲库" },
  { value: "qq", label: "QQ 音乐", hint: "歌单 · 收藏 · 在线播放" },
  { value: "netease", label: "网易云音乐", hint: "歌单 · 收藏 · 在线播放" },
] as Array<{ value: string; label: string; hint: string; disabled?: boolean }>;

function openSourcePicker(): void {
  if (sourcePicker) { closeSourcePicker(); return; }
  const current = PICKER_ITEMS.findIndex((item) => item.value === sourceMode);
  pickerIndex = current >= 0 ? current : 0;
  document.documentElement.classList.add("source-picking");
  sourcePicker = document.createElement("div");
  sourcePicker.className = "source-picker";
  sourcePicker.innerHTML = `
    <div class="source-picker-card" role="dialog" aria-modal="true" aria-label="选择音源">
      <p class="source-picker-kicker">SELECT SOURCE</p>
      <h2>选择音源</h2>
      <div class="source-picker-list">
        ${PICKER_ITEMS.map((item, index) => `
          <button type="button" data-pick="${item.value}" data-index="${index}"
            class="${index === pickerIndex ? "is-active" : ""}${item.disabled ? " is-disabled" : ""}"
            ${item.disabled ? "disabled" : ""}>
            <span>${item.label}</span>
            <small>${item.value === sourceMode && catalog ? "当前音源 · 点击同步歌单" : item.hint}</small>
          </button>`).join("")}
      </div>
      <p class="source-picker-hint">↑ ↓ 选择 · Enter 进入 · Esc 取消</p>
    </div>`;
  document.body.append(sourcePicker);
  $("#source-switch").setAttribute("aria-expanded", "true");
  // 主题与配色：面板挂在 body 上拿不到 .music-app 的变量，这里显式带过去。
  const app = document.querySelector<HTMLElement>(".music-app");
  if (app) {
    const styles = getComputedStyle(app);
    sourcePicker.dataset.theme = app.dataset.theme ?? "day";
    sourcePicker.style.setProperty("--pick-ink", styles.getPropertyValue("--ink").trim() || "#232722");
    sourcePicker.style.setProperty("--pick-accent", styles.getPropertyValue("--accent").trim() || "#b4763f");
  }
  sourcePicker.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>("[data-pick]");
    if (!button || button.hasAttribute("disabled")) return;
    choosePickerItem(button.dataset.pick as SourceMode);
  });
  document.addEventListener("pointerdown", outsidePicker, true);
  document.addEventListener("keydown", pickerKeys, true);
  renderPickerActive();
}

function outsidePicker(event: PointerEvent): void {
  if (!sourcePicker) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest(".source-picker-card")) return;
  closeSourcePicker();
}

function renderPickerActive(): void {
  if (!sourcePicker) return;
  sourcePicker.querySelectorAll<HTMLElement>("[data-pick]").forEach((button) => {
    const active = Number(button.dataset.index) === pickerIndex;
    button.classList.toggle("is-active", active);
    button.tabIndex = active ? 0 : -1;
    if (active) button.focus({ preventScroll: true });
  });
}

function pickerKeys(event: KeyboardEvent): void {
  if (!sourcePicker) return;
  // 弹窗内的方向键、空格和 Esc 不应同时操作背后的专辑架。
  event.stopPropagation();
  if (event.key === "Escape") { event.preventDefault(); closeSourcePicker(); return; }
  if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Tab") {
    event.preventDefault();
    const step = event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey) ? -1 : 1;
    let next = pickerIndex;
    for (let guard = 0; guard < PICKER_ITEMS.length; guard += 1) {
      next = (next + step + PICKER_ITEMS.length) % PICKER_ITEMS.length;
      if (!PICKER_ITEMS[next].disabled) break;
    }
    pickerIndex = next;
    renderPickerActive();
    return;
  }
  if (event.key === "Enter" || event.code === "Space") {
    event.preventDefault();
    const item = PICKER_ITEMS[pickerIndex];
    if (item && !item.disabled) choosePickerItem(item.value as SourceMode);
  }
}

function choosePickerItem(next: SourceMode): void {
  closeSourcePicker();
  if (next !== "local" && sourceMode !== next) notify(`正在加载 ${sourceLabel(next)}…`);
  document.documentElement.classList.add("source-entering");
  window.setTimeout(() => document.documentElement.classList.remove("source-entering"), 1100);
  void applySource(next);
}

function closeSourcePicker(immediate = false): void {
  const picker = sourcePicker;
  sourcePicker = null;
  document.documentElement.classList.remove("source-picking");
  document.documentElement.classList.remove("source-entering");
  document.removeEventListener("keydown", pickerKeys, true);
  document.removeEventListener("pointerdown", outsidePicker, true);
  if (!picker) return;
  $("#source-switch").setAttribute("aria-expanded", "false");
  sourceTrigger?.focus({ preventScroll: true });
  sourceTrigger = null;
  if (immediate) { picker.remove(); return; }
  picker.classList.add("is-closing");
  window.setTimeout(() => picker.remove(), 360);
}

/** 登录面板：二维码 + 轮询。QQ 与网易云共用一套。 */
async function refreshOnlineSession(mode: "qq" | "netease"): Promise<void> {
  const version = ++sessionVersion[mode];
  let raw: Record<string, unknown> | null = null;
  // 本地服务或 QQ sidecar 重启期间可能短暂连不上。不要把这种传输失败
  // 当成“退出登录”，否则设置面板会显示未登录、扫码按钮也像是失效。
  for (let attempt = 0; attempt < 3 && !raw; attempt++) {
    try {
      raw = await request<Record<string, unknown>>(`/api/online/${mode}/session`, undefined, AbortSignal.timeout(25000));
      if (version !== sessionVersion[mode]) return;
    } catch {
      if (attempt < 2) await new Promise((resolve) => window.setTimeout(resolve, 600));
    }
  }
  if (version !== sessionVersion[mode]) return;
  if (typeof raw?.loggedIn !== "boolean") {
    sessionHint[mode] = "暂时无法验证登录状态，请稍后重试";
    return;
  }
  sessionHint[mode] = "";
  try {
    const profile = (raw.profile ?? {}) as Record<string, unknown>;
    const accounts = (Array.isArray(raw.accounts) ? raw.accounts : [])
      .map((item) => (item ?? {}) as Record<string, unknown>)
      .map((item) => ({
        id: String(item.id ?? ""),
        nickname: String(item.nickname ?? ""),
        avatar: String(item.avatar ?? ""),
        vip: Boolean(item.vip),
      }))
      .filter((item) => item.id);
    const activeId = String(raw.activeId ?? "");
    if (mode === "qq") {
      qqSession = {
        loggedIn: Boolean(raw.loggedIn),
        profile: raw.loggedIn
          ? { uin: String(profile.uin ?? profile.musicid ?? ""), nickname: String(profile.nickname ?? profile.nick ?? "") }
          : null,
        accounts,
        activeId,
      };
    } else {
      neSession = {
        loggedIn: Boolean(raw.loggedIn),
        profile: raw.loggedIn
          ? { uid: String(profile.uid ?? profile.userId ?? ""), nickname: String(profile.nickname ?? "") }
          : null,
        accounts,
        activeId,
      };
    }
  } catch {
    // 保留上一次成功读取的会话；服务恢复后下一次刷新会重新校准。
  }
}

function onlineAccountName(mode: "qq" | "netease"): string {
  if (mode === "qq") return qqSession.profile?.nickname || qqSession.profile?.uin || "QQ 音乐";
  return neSession.profile?.nickname || neSession.profile?.uid || "网易云音乐";
}

function showLogin(mode: OnlineMode, hint: string, image = "") {
  const html = hint ? `${image ? `<img src="${esc(image)}" alt="登录二维码" />` : ""}<p class="qq-login-hint" role="status">${esc(hint)}</p>` : "";
  loginContent[mode] = html;
  const box = document.getElementById(`${mode}-login-box`);
  if (box) box.innerHTML = html;
}

function cancelLogin(mode: OnlineMode) {
  loginTasks[mode]?.abort();
  delete loginTasks[mode];
  showLogin(mode, "");
}

async function startOnlineLogin(mode: OnlineMode): Promise<void> {
  cancelLogin(mode);
  const task = loginTasks[mode] = new AbortController();
  const { signal } = task;
  const url = `/api/online/${mode}/session/qr`;
  const deadline = () => AbortSignal.any([signal, AbortSignal.timeout(35000)]);
  showLogin(mode, "正在生成二维码…");
  try {
    const created = await request<{ key: string; image: string }>(url, {}, deadline());
    if (signal.aborted) return;
    if (!created.key || !created.image) throw new Error("未获取到二维码");
    showLogin(mode, `用手机 ${mode === "qq" ? "QQ" : "网易云音乐 App"} 扫码登录`, created.image);
    let failures = 0;
    const expires = Date.now() + 180000;
    // Wait for each check to finish before issuing the next one.
    while (Date.now() < expires) {
      await new Promise(resolve => window.setTimeout(resolve, 2000));
      if (signal.aborted) return;
      let status: { code: number; message?: string };
      try {
        status = await request(`${url}?key=${encodeURIComponent(created.key)}`, undefined, deadline());
        failures = 0;
      } catch (error) {
        if (signal.aborted) return;
        if (++failures >= 3) throw error;
        continue;
      }
      if (signal.aborted) return;
      if (status.code === 200) {
        showLogin(mode, "正在读取账号…");
        await refreshOnlineSession(mode);
        if (signal.aborted) return;
        showLogin(mode, "");
        if (sourceMode === mode) {
          if (mode === "qq") qqAlbums = null; else neAlbums = null;
          await applySource(mode, true);
        }
        if (signal.aborted) return;
        renderSettingsPanel();
        notify(`${mode === "qq" ? "QQ 音乐" : "网易云音乐"}已授权`);
        return;
      }
      if (status.code === 800 || status.code === 803) break;
      if (status.code === 802) showLogin(mode, "已扫码，请在手机上确认", created.image);
      else if (status.code !== 801) throw new Error(status.message || `扫码失败（${status.code}）`);
    }
    showLogin(mode, "二维码已失效，请重新生成");
  } catch (error) {
    if (!signal.aborted) showLogin(mode, `登录未完成，点击上方按钮重试（${(error as Error).message}）`);
  } finally {
    if (loginTasks[mode] === task) delete loginTasks[mode];
  }
}

async function switchOnlineAccount(mode: "qq" | "netease", id: string): Promise<void> {
  if (!id) return;
  cancelLogin(mode);
  try {
    const result = await request<{ loggedIn?: boolean; message?: string }>(`/api/online/${mode}/account/switch`, { id });
    if (result?.loggedIn === false) throw new Error(result.message || "这个账号的登录状态已失效，请重新扫码");
    await refreshOnlineSession(mode);
    if (sourceMode === mode) {
      // 强制重载当前音源，否则 applySource 会因音源未变而直接返回。
      if (mode === "qq") qqAlbums = null; else neAlbums = null;
      await applySource(mode, true);
    }
    renderSettingsPanel();
    notify(`已切换到 ${onlineAccountName(mode)}`);
  } catch (error) {
    notify((error as Error).message);
    renderSettingsPanel();
  }
}

async function logoutOnlineAccount(mode: "qq" | "netease"): Promise<void> {
  try {
    cancelLogin(mode);
    sessionVersion[mode]++;
    await request(`/api/online/${mode}/logout`, {});
    if (mode === "qq") qqSession = { loggedIn: false, profile: null, accounts: [] };
    else neSession = { loggedIn: false, profile: null, accounts: [] };
    sessionHint[mode] = "";
    if (mode === "qq") { qqAlbums = null; qqGenres = null; } else { neAlbums = null; neGenres = null; }
    if (sourceMode === mode) {
      player.stop();
      await applySource("local");
    }
    renderSettingsPanel();
    notify(`已退出 ${mode === "qq" ? "QQ 音乐" : "网易云音乐"}，并清除本机保存的账号信息`);
  } catch (error) {
    notify((error as Error).message);
  }
}

function renderOnlineStatus(mode: "qq" | "netease"): void {
  const status = document.querySelector<HTMLElement>(`#${mode}-login-status`);
  if (!status) return;
  const account = status.closest<HTMLElement>(".qq-account");
  if (!account) return;
  // 异步读到账号列表后整体替换，按钮文字和切换账号下拉才会一起更新。
  account.innerHTML = onlineAccountMarkup(mode);
}

function insertOnlineSettings(): void {
  const host = document.getElementById("library-settings-content");
  if (!host) return;
  host.insertAdjacentHTML("beforeend", onlineSettingsMarkup());
  for (const mode of ["qq", "netease"] as const) {
    void refreshOnlineSession(mode).then(() => renderOnlineStatus(mode));
  }
}

function onlineAccountMarkup(mode: "qq" | "netease"): string {
  const label = mode === "qq" ? "QQ 音乐" : "网易云音乐";
  const session = mode === "qq" ? qqSession : neSession;
  const accounts = session.accounts ?? [];
  const activeId = session.activeId
    || (mode === "qq" ? qqSession.profile?.uin : neSession.profile?.uid)
    || "";
  const picker = accounts.length > 1
    ? `<label class="online-account-picker"><span>切换账号</span><select id="${mode}-account-select" data-online-switch="${mode}">${accounts.map((account) => `<option value="${esc(account.id)}"${account.id === activeId ? " selected" : ""}>${esc(account.nickname || account.id)}</option>`).join("")}</select></label>`
    : "";
  return `<div class="online-account-row"><span id="${mode}-login-status">${session.loggedIn ? `已登录：${esc(onlineAccountName(mode))}${sessionHint[mode] ? "（上次状态）" : ""}` : sessionHint[mode] || (accounts.length ? "已保存账号（未登录）" : "未登录")}</span>${picker}</div><div class="panel-actions"><button class="primary-button" data-action="online-login" data-mode="${mode}">${session.loggedIn ? "添加账号" : `扫码登录 ${label}`}</button><button class="text-button" data-action="online-logout" data-mode="${mode}">退出登录</button></div><small class="online-account-note">${session.loggedIn || accounts.length ? "账号信息只保存在本机；点「退出登录」会清除该平台保存在本机的全部账号信息。" : ""}</small>`;
}

function onlineSettingsMarkup(): string {
  const section = (mode: "qq" | "netease", label: string, hint: string): string =>
    `<section class="panel-section" data-settings-group="library" id="${mode}-settings"><h3>${label}</h3><p>${hint}</p><div class="qq-account">${onlineAccountMarkup(mode)}</div><div id="${mode}-login-box" class="qq-login-box">${loginContent[mode]}</div></section>`;
  return `${section("qq", "QQ 音乐", "登录后可以读取你的歌单，并在本播放器里播放。")}${section("netease", "网易云音乐", "登录后可以读取你的歌单，并在本播放器里播放。")}`;
}

function orderedGenres(groups: MusicGenre[]): MusicGenre[] {
  const saved = preferences.genreOrder?.[sourceMode] ?? [];
  const rank = new Map(saved.map((id, index) => [id, index]));
  return groups
    .map((genre, index) => ({ genre, index }))
    .sort((a, b) => {
      const ar = rank.get(a.genre.id) ?? Number.MAX_SAFE_INTEGER;
      const br = rank.get(b.genre.id) ?? Number.MAX_SAFE_INTEGER;
      return ar - br || a.index - b.index;
    })
    .map((entry) => entry.genre);
}
async function applyLibrary(restoreSource = false) {
  const hadAlbums = albums.length > 0;
  const previousId = currentAlbum()?.id;
  const previousAlbum = currentAlbum();
  const previousDetail = mode === "detail" ? JSON.stringify(previousAlbum) : undefined;
  const previousAlbums = albums;
  const previousGenres = genres;
  if (library.albums.length || catalog) demo = false;
  albums = orderMusicAlbums(demo ? demoAlbums : library.albums, preferences.sortMode);
  overviewUI.setArtists(overviewArtists(albums));
  if (playerState?.currentTrack) {
    paintNowPlaying();
    syncMediaSession(playerState);
  }
  if (!albums.length && overview) setOverview(false, false);
  genres = orderedGenres(demo ? demoGenres : library.genres);
  setMusicAlbums(albums, genres, preferences.sortMode);
  // 首次加载时回到上次退出所在的专辑；之后的库刷新仍以当前专辑为准。
  const remembered = catalog
    ? preferences.lastOnlineAlbums?.[albumMemoryKey()] || preferences.lastAlbumId
    : preferences.lastAlbumId;
  const targetId = restoreSource || !hadAlbums ? remembered : previousId;
  selected = Math.max(0, records.findIndex(r => r.id === targetId));
  columnMemory = new Map(
    archiveColumns.map((name, lane) => [
      name,
      (catalog && columnFiles(lane).some(index => records[index]?.id === columnMemory.get(name)) ? columnMemory.get(name)! : records[columnFiles(lane)[0]]?.id),
    ]),
  );
  if (records[selected]) {
    columnMemory.set(archiveColumns[fileLocation(selected).lane], records[selected].id);
  }
  if (scene && ready && !sameShelf(previousAlbums, albums, previousGenres, genres)) {
    const reopen = presentation.openingOrDetail;
    cancelTrackReveal();
    libraryRebuilding = true;
    libraryIntent = undefined;
    presentation.reset();
    detailTransition.hide(true);
    browseTransition.hide(true);
    try { await scene.refreshLibrary(selected); }
    finally { libraryRebuilding = false; }
    const intent = libraryIntent as LibraryIntent | undefined;
    libraryIntent = undefined;
    scene.setMode("archive");
    if (intent && "index" in intent)
      select(intent.index, intent.navigation, intent.openAfter, intent.route);
    else if ((intent ? intent.mode === "detail" : reopen) && albums.length)
      presentation.open();
    else showBrowseSurface();
  }
  if (!albums.length) {
    cancelTrackReveal();
    presentation.reset();
  }
  stage.dataset.mode = mode;
  $("#music-empty").hidden = albums.length > 0;
  // Ordinary index refreshes must not reveal a page while its peer is exiting.
  if (!ready || !hadAlbums || !albums.length) {
    if (albums.length && mode === "archive") browseTransition.show(true);
    else browseTransition.hide(true);
    // Detail is revealed exclusively by the camera completion gate.
    if (presentation.phase !== "detail") detailTransition.hide(true);
    $("#music-browse").inert = !albums.length || mode !== "archive" || !!panel;
    $("#music-detail").inert = !albums.length || mode !== "detail" || !!panel;
    $("#music-browse").setAttribute(
      "aria-hidden",
      String(!albums.length || mode !== "archive"),
    );
    $("#music-detail").setAttribute(
      "aria-hidden",
      String(!albums.length || mode !== "detail"),
    );
  }
  updateSelection();
  if (mode === "detail" && previousDetail !== JSON.stringify(currentAlbum())) {
    const album = currentAlbum();
    if (previousAlbum && album && previousAlbum.id === album.id &&
        JSON.stringify(albumWithoutCredits(previousAlbum)) === JSON.stringify(albumWithoutCredits(album)))
      renderCurrentCredits();
    else renderDetail();
  }
  updateStatus();
}
const trackTotals = new WeakMap<MusicAlbum[], number>();
function trackTotal(items: MusicAlbum[]): number {
  let tracks = trackTotals.get(items);
  if (tracks === undefined) {
    tracks = items.reduce((sum, album) => sum + (album.trackCount ?? album.tracks.length), 0);
    trackTotals.set(items, tracks);
  }
  return tracks;
}
function visibleGenreCount(): number {
  const ids = new Set(library.albums.map(a => a.genreId));
  return library.genres.filter(g => ids.has(g.id)).length;
}
function updateStatus() {
  const n = library.albums.length;
  const tracks = trackTotal(library.albums);
  $<HTMLButtonElement>('[data-action="overview"]').hidden = !albums.length;
  const label = demoRequested ? `V${appVersion} · 内置演示封面` : !apiAvailable
    ? "本地音乐服务尚未连接"
    : library.scan.running
      ? "正在扫描音乐库…"
      : library.enrich?.running
        ? `补充在线资料 ${library.enrich.completed}/${library.enrich.total}`
        : library.introductions?.running
          ? `查询专辑介绍 ${library.introductions.completed}/${library.introductions.total}`
          : library.credits?.running
            ? `查询制作信息 ${library.credits.completed}/${library.credits.total}`
            : demo
            ? "演示专辑 · 加入音乐后显示真实封面"
            : "";
  $("#library-status span").textContent = label;
  $("#library-status").hidden = !label;
  $("#library-status").classList.toggle(
    "working",
    !!library.scan.running ||
      !!library.enrich?.running ||
      !!library.introductions?.running ||
      !!library.credits?.running,
  );
  const collectionLabel = $("#collection-label");
  if (collectionLabel) {
    collectionLabel.textContent = sourceMode === "qq"
      ? "QQ MUSIC"
      : sourceMode === "netease"
      ? "NETEASE CLOUD"
      : "LOCAL COLLECTION";
  }
  $("#library-count").textContent = demo
    ? "DEMONSTRATION"
    : `${n} ALBUMS / ${tracks} TRACKS`;
}
let selectionSettleTimer = 0;
function updateSelection(navigation?: ArchiveNavigation) {
  window.clearTimeout(selectionSettleTimer);
  selectionSettleTimer = 0;
  syncAlbumNavigation();
  const a = currentAlbum();
  overviewUI.setSelectedAlbum(a?.id ?? "");
  if (!a) {
    selectionInitialized = false;
    textMotion.finish();
    titleMotion.finish();
    return;
  }
  const location = fileLocation(selected),
    files = columnFiles(location.lane),
    idx = Math.max(0, location.row - 12);
  const animated = selectionInitialized && selectionMotionEnabled();
  selectionInitialized = true;
  textMotion.update(
    {
      number: idx + 1,
      total: files.length,
      genresTotal: archiveColumns.length,
      code: selected + 1,
      genreIndex: location.lane + 1,
      genre: archiveColumns[location.lane],
      genreName: archiveColumns[location.lane],
      format: demo
        ? "DEMO"
        : [...new Set(a.tracks.map((t) => t.format))].join(" / "),
      artist: a.artist,
      meta: [
        a.year ? String(a.year) : "年份未提供",
        demo ? "演示封面" : `${a.tracks.length} 首曲目`,
        a.tracks.length ? time(albumDuration(a)) : "",
      ]
        .filter(Boolean)
        .join("  /  "),
    },
    animated,
    navigation,
  );
  titleMotion.update(a.title, animated);
  $("#selection-title").title = a.title;
  tickMotion.update(
    rulerItemsFor(files),
    selected,
    preferences.reduced,
    navigation,
    preferences.arrayMode === "filled",
  );
  $("#detail-card-id").textContent =
    `ALBUM / ${String(selected + 1).padStart(3, "0")}`;
  // Hidden archive content can prepare its static reels before the reveal.
  if (!animated) syncSelectionMotion();
}
function albumMemoryKey() {
  return catalog ? `${catalog.mode}:${catalog.owner}` : "local";
}
function rememberAlbum(albumId: string) {
  if (!albumId) return;
  if (catalog) {
    const key = albumMemoryKey();
    if (preferences.lastOnlineAlbums?.[key] === albumId) return;
    preferences.lastOnlineAlbums = { ...preferences.lastOnlineAlbums, [key]: albumId };
  } else {
    if (preferences.lastAlbumId === albumId) return;
    preferences.lastAlbumId = albumId;
  }
  save(preferencesKey, preferences);
}
function commitSelection(index: number, navigation?: ArchiveNavigation, keepDetail = false) {
  selected = wrap(index, records.length);
  rememberAlbum(records[selected]?.id ?? "");
  if (preferences.rememberColumnPosition) columnMemory.set(
    archiveColumns[fileLocation(selected).lane],
    records[selected].id,
  );
  if (keepDetail) scene?.switchMusicAlbum(selected, navigation);
  else scene?.select(selected, navigation);
  updateSelection(navigation);
  effects.play(
    navigation && "axis" in navigation && navigation.axis === "lane"
      ? "column"
      : "tick",
  );
}
function select(index: number, navigation?: ArchiveNavigation, openAfter = presentation.openingOrDetail, route?: AlbumSelection["route"]) {
  if (!records.length || !ready || boot?.active || index < 0) return;
  if (route !== "archive") cancelTrackReveal();
  const pending = libraryRebuilding && libraryIntent && "index" in libraryIntent
    ? libraryIntent : presentation.pendingSelection;
  const previous = pending?.navigation;
  if (pending && navigation && !("cell" in navigation)) {
    // Coalesced key presses still reach the matching physical loop cell.
    if (previous && "axis" in previous && previous.axis === navigation.axis) {
      navigation = { ...navigation, direction: previous.direction + navigation.direction };
    } else if (navigation.axis === "lane" && navigation.row !== undefined) {
      if (previous && "cell" in previous) {
        navigation = { ...previous, cell: {
          lane: previous.cell.lane + navigation.direction, row: navigation.row,
        } };
      } else {
        // A pending search or row change may target a different logical column.
        // Compute its relative occurrence before adding the new arrow direction;
        // this offset is invariant across physical loop periods.
        const committedLane = fileLocation(selected).lane;
        const pendingLane = nearestOccurrence(fileLocation(pending.index).lane,
          committedLane, archiveColumns.length);
        navigation = { ...navigation, direction: pendingLane - committedLane + navigation.direction };
      }
    } else if (!preferences.rememberColumnPosition && navigation.axis === "row" && previous) {
      if ("cell" in previous) {
        navigation = { ...previous, cell: {
          lane: previous.cell.lane, row: previous.cell.row + navigation.direction,
        } };
      } else if (previous.axis === "lane" && previous.row !== undefined) {
        // A vertical key inside a queued column change must keep that column's
        // accumulated displacement as well as the requested neighboring album.
        navigation = { ...previous, row: previous.row + navigation.direction };
      } else navigation = undefined;
    } else navigation = undefined;
  }
  if (libraryRebuilding) {
    libraryIntent = { index: wrap(index, records.length), navigation, openAfter, route };
    syncAlbumNavigation();
    return;
  }
  presentation.select({ index: wrap(index, records.length), navigation, route }, openAfter);
  syncAlbumNavigation();
}
/** Playback can reuse its open album; other targets take the archive route. */
function revealAlbum(albumId: string, trackId?: string, options: { reuseOpenAlbum?: boolean } = {}) {
  closePanel(() => {
    cancelTrackReveal();
    if (!ready || boot?.active) return;
    const index = records.findIndex((record) => record.id === albumId);
    const album = albums.find((item) => item.id === albumId);
    if (index < 0 || !album || (trackId && !album.tracks.some((track) => track.id === trackId))) {
      notify("这张专辑或歌曲已不在当前音乐库中，请刷新音乐库后重试。");
      return;
    }
    if (options.reuseOpenAlbum && trackId && !libraryRebuilding &&
      currentAlbum()?.id === albumId && presentation.openingOrDetail &&
      !presentation.pendingSelection &&
      ["detail", "opening", "switching"].includes(presentation.phase)) {
      // Preserve the camera and current scroll position. If the album is still
      // entering, the usual detail gate below will wait before revealing it.
      setTab("tracks");
      pendingTrackReveal = { albumId, trackId };
      return;
    }
    if (trackId) pendingTrackReveal = { albumId, trackId };
    if (overview) setOverview(false, false);
    select(index, undefined, true, "archive");
  });
}
function navigationSelection() {
  if (libraryRebuilding && libraryIntent && "index" in libraryIntent) return libraryIntent.index;
  return presentation.pendingSelection?.index ?? selected;
}
/** Pending detail/return requests already define the next input boundary. */
function syncAlbumNavigation() {
  const cursor = navigationSelection();
  const files = records.length ? columnFiles(fileLocation(cursor).lane) : [];
  const ordinal = files.indexOf(cursor);
  const bounded = preferences.arrayMode === "realistic";
  const detailNavigation = stage.querySelector<HTMLElement>(".detail-album-navigation");
  if (detailNavigation) {
    // 这两个按钮实际切换的是"本列里相邻的专辑"，不限于同一位歌手。
    // 之前额外要求"库里还有同一歌手的其它专辑"，导致单张专辑的歌手整组被隐藏，
    // 而按钮其实点得动，于是看起来时有时无。
    detailNavigation.hidden = files.length < 2;
  }
  for (const button of stage.querySelectorAll<HTMLButtonElement>('[data-action="prev"], [data-action="next"]')) {
    button.disabled = files.length < 2 || (bounded && (button.dataset.action === "prev"
      ? ordinal <= 0 : ordinal >= files.length - 1));
  }
}
function stepAlbum(offset: number) {
  if (!records.length) return;
  const cursor = navigationSelection();
  const files = columnFiles(fileLocation(cursor).lane);
  if (files.length < 2) return;
  const step = Math.trunc(offset) || Math.sign(offset) || 1;
  const ordinal = files.indexOf(cursor);
  const target = preferences.arrayMode === "realistic"
    ? Math.max(0, Math.min(files.length - 1, ordinal + step))
    : wrap(ordinal + step, files.length);
  const delta = preferences.arrayMode === "realistic" ? target - ordinal : step;
  // A boundary input must not restart a detail handoff or cancel track focus.
  if (!delta) return;
  // 一帧可能合并多步滚轮输入。唱片架和标尺必须与选中专辑移动相同的格数。
  select(files[target], { axis: "row", direction: delta });
}
/** Column arrows and overview entry obey one browsing-position preference. */
function resolveColumnSelection(lane: number): { index: number; row?: number } {
  const files = columnFiles(lane);
  if (!files.length) return { index: -1 };
  if (preferences.rememberColumnPosition) {
    const remembered = columnMemory.get(archiveColumns[lane]);
    const index = files.find((index) => records[index]?.id === remembered);
    return { index: index ?? files[0] };
  }
  // The rendered rail can still be between targets after rapid input. Sample
  // its actual depth, then preserve that physical occurrence in filled arrays.
  const depth = Math.round(scene?.musicBrowseRowForColumn(lane) ??
    scene?.musicBrowseRow ?? fileLocation(navigationSelection()).row);
  const row = preferences.arrayMode === "realistic"
    ? Math.max(12, Math.min(11 + files.length, depth)) : depth;
  return { index: fileAtCell({ lane, row }), row };
}
/** Focus a projected column without opening details or leaving overview. */
function selectOverviewColumn(lane: number) {
  if (!Number.isInteger(lane) || lane < 0 || lane >= archiveColumns.length || !records.length) return false;
  // Repeated label clicks, and the arrow clicked during travel, keep the same
  // pending album and physical occurrence instead of starting another move.
  if (fileLocation(navigationSelection()).lane === lane) return true;
  const target = resolveColumnSelection(lane);
  if (target.index < 0) return false;
  const navigation = target.row === undefined ? undefined : {
    cell: scene?.musicColumnCell(lane, target.row) ?? { lane, row: target.row },
    guided: true,
  };
  select(target.index, navigation, false);
  return true;
}
/** The compact overview lists artists even when the scene uses another order. */
function selectOverviewArtist(key: string) {
  if (!overviewUI.isArtistGrid) return;
  const artist = overviewUI.artist(key);
  if (!artist) return;
  const current = navigationSelection();
  if (!artist.albumIds.includes(records[current]?.id)) {
    const index = records.findIndex(record => artist.albumIds.includes(record.id));
    if (index < 0) return;
    if (preferences.sortMode === "artist") selectOverviewColumn(fileLocation(index).lane);
    else select(index, undefined, false);
  }
  setOverview(false);
}
/**
 * 滑动/切换的最小间隔：比这更快的连按会被合并成一次，
 * 免得画面快到渲染追不上，出现整段卡顿。
 */
const NAV_STEP_MIN_MS = 150;
let navStepAt = 0;
let navStepTimer: ReturnType<typeof setTimeout> | undefined;
function throttledNavStep(run: () => void) {
  const now = performance.now();
  const wait = NAV_STEP_MIN_MS - (now - navStepAt);
  if (wait <= 0) {
    navStepAt = now;
    run();
    return;
  }
  // 已经排队了就合并，保证一帧一步，不堆叠
  if (navStepTimer !== undefined) return;
  navStepTimer = setTimeout(() => {
    navStepTimer = undefined;
    navStepAt = performance.now();
    run();
  }, wait);
}

function stepGenre(direction: number) {
  overviewUI.collapse();
  if (!records.length || archiveColumns.length < 2) return;
  const lane = wrap(
    fileLocation(navigationSelection()).lane + direction,
    archiveColumns.length,
  );
  const target = resolveColumnSelection(lane);
  select(target.index, {
    axis: "lane",
    direction,
    row: target.row,
  });
}
function setMode(next: "archive" | "detail") {
  if (boot?.active) return;
  if (next === "archive") cancelTrackReveal();
  if (libraryRebuilding) { libraryIntent = { mode: next }; syncAlbumNavigation(); return; }
  if (next === "detail") {
    if (overview) setOverview(false, false);
    if (currentAlbum()) presentation.open();
  } else presentation.back();
  syncAlbumNavigation();
}
function syncTabIndicator(animate = true) {
  const button = document.querySelector<HTMLElement>(`#tab-${activeTab}`);
  const indicator = document.querySelector<HTMLElement>(".music-tab-indicator");
  if (!button || !indicator) return;
  indicator.style.transition = animate && !preferences.reduced ? "" : "none";
  indicator.style.transform = `translateX(${button.offsetLeft}px) scaleX(${button.offsetWidth})`;
}
function setTab(tab: "tracks" | "about") {
  if (activeTab === tab) return;
  cancelTrackReveal();
  activeTab = tab;
  document.querySelectorAll<HTMLElement>("[data-tab]").forEach((button) => {
    const active = button.dataset.tab === tab;
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
  });
  const a = currentAlbum();
  if (!a) return;
  const content = $("#album-tab-content");
  content.innerHTML =
    tab === "tracks" ? trackList(a, a.discCount || 1) : albumAbout(a);
  content.setAttribute("aria-labelledby", `tab-${tab}`);
  syncTabIndicator();
  // Tab changes are ordinary reading: clear any unfinished opening redaction
  // instead of rebuilding line covers as the panel's content changes.
  documentDecryption.reset($("#album-detail-content"), true);
  tabTransition.reveal(content, preferences.reduced);
  updatePlayingRows();
  effects.play("ui-tick");
}
function queueTrackNext(trackId: string) {
  if (!trackId) return;
  const found = lookupTrack(trackId);
  if (!found) return;
  player.playNext(found.track);
  notify(`下一首播放：${found.track.title}`);
}

/** 全屏歌词舞台：PV 风格的逐字歌词。 */
function openLyricStage() {
  const track = playerState?.currentTrack;
  if (!track) {
    notify("先播放一首歌，再打开全屏歌词。");
    return;
  }
  if (!lyricStage) {
    lyricStage = new LyricStage({
      getState: () => player.state,
      audio: () => player.audioElement,
      seek: (seconds) => player.seek(seconds),
      close: () => closeLyricStage(),
      toggle: () => void player.toggle(),
      next: () => void player.next(),
      previous: () => void player.previous(),
      setShuffle: (value: boolean) => player.setShuffle(value),
      cycleRepeat: () => {
        const order = ["off", "all", "one"] as const;
        const current = player.state.repeatMode;
        player.setRepeatMode(order[(order.indexOf(current) + 1) % order.length]);
      },
      play: (trackId: string) => void player.play(trackId, player.state.queue),
    });
  }
  const album = albumForTrack(track);
  void lyricStage.open({
    trackId: track.id,
    title: track.title,
    artist: track.artist || album?.artist || "",
    album: album?.title ?? "",
    coverUrl: album?.coverUrl ?? "",
  });
}

function closeLyricStage() {
  lyricStage?.close();
  if (ready && !frameDisposed && !frameSuspended && !frameHandle) {
    frameLast = 0;
    frameAccumulator = 0;
    frameHandle = requestAnimationFrame(frame);
  }
}

function toggleLyricStage() {
  if (lyricStage?.active) closeLyricStage();
  else openLyricStage();
}

function setDetailView(next: "info" | "lyrics", animate = true) {
  if (next === detailViewTransition.target) {
    if (!animate && stage.dataset.detailViewTransition) detailViewTransition.finish();
    return;
  }
  const article = $("#album-detail-content");
  if (!article.querySelector("#album-info-panel") || !article.querySelector("#album-lyrics-panel")) return;
  cancelTrackReveal();
  pendingDetailFocus = false;
  tabTransition.cancel();
  lyricsPane?.setVisible(false);
  // A single owner fades the old geometry before changing the view and its chrome.
  detailViewTransition.change(next, !animate || preferences.reduced || mode !== "detail" || $("#music-detail").hidden);
}
function commitDetailView(next: "info" | "lyrics") {
  const article = $("#album-detail-content");
  const info = article.querySelector<HTMLElement>("#album-info-panel");
  const lyrics = article.querySelector<HTMLElement>("#album-lyrics-panel");
  if (!info || !lyrics || next === detailView) return;
  detailViewScroll[detailView] = article.scrollTop;
  detailView = next;
  stage.dataset.detailView = next;
  article.querySelectorAll<HTMLElement>("[data-detail-view]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.detailView === next)));
  info.hidden = next !== "info";
  lyrics.hidden = next !== "lyrics";
  lyricsPane?.setVisible(mode === "detail" && next === "lyrics");
  article.scrollTop = detailViewScroll[next];
  documentDecryption.reset(article, true);
  syncDetailAlignment(); syncTabIndicator(false);
}
function renderDetail(instant = false) {
  const detailAlbum = currentAlbum();
  if (detailAlbum?.id) hydrateAlbumDetail(detailAlbum.id);
  const a = currentAlbum();
  if (!a) return;
  detailViewTransition.cancel();
  trackFocus.cancel();
  const discs =
    a.discCount || Math.max(1, ...a.tracks.map((t) => t.discNumber || 1));
  const bits =
    a.tracks.length && a.tracks.every((t) => t.lossless === false)
      ? "有损编码"
      : valueRange(
          a.tracks.map((t) => t.bitsPerSample),
          (n) => `${n} bit`,
        );
  const rate = valueRange(
    a.tracks.map((t) => t.sampleRate),
    (n) => `${Number((n / 1000).toFixed(1))} kHz`,
  );
  const bitrate = valueRange(
    a.tracks.map((t) => t.bitrate),
    (n) => `${Math.round(n / 1000)} kbps`,
  );
  const fields = [
    ["RELEASE / 发行年份", a.year || "未提供"],
    ["ARTIST / 歌手", a.artist],
    ["GENRE / 流派", genreName(a.genreId)],
    ["VOLUMES / 内含 CD", demo ? "—" : `${discs} CD · ${a.tracks.length} 首`],
    ["FORMAT / 文件格式", formatList(a)],
    ["RESOLUTION / 位深与采样率", `${bits} / ${rate}`],
    ["BITRATE / 码率", bitrate],
    ["DURATION / 总时长", time(albumDuration(a))],
  ];
  const article = $("#album-detail-content"),
    sameAlbum = detailIdentity === a.id,
    scroll = sameAlbum ? article.scrollTop : 0;
  lyricsPane?.dispose();
  if (!sameAlbum) { detailViewScroll.info = 0; detailViewScroll.lyrics = 0; }
  detailIdentity = a.id;
  const showAbout = sourceMode === "local";
  const folder = showAbout && !demo ? a.folder : "";
  if (!showAbout) activeTab = "tracks";
  article.innerHTML = `<div class="detail-overline"><span>ALBUM ${String(selected + 1).padStart(3, "0")}</span><div class="detail-view-switch" role="group" aria-label="详情内容"><button type="button" data-detail-view="info" aria-pressed="${detailView === "info"}">专辑资料</button><button type="button" data-detail-view="lyrics" aria-pressed="${detailView === "lyrics"}">歌词</button><button type="button" data-action="edit-album" title="编辑专辑信息">编辑</button></div></div>
    <h1 title="${esc(a.title)}">${albumTitleMarkup(a.title)}</h1><p class="detail-artist">${esc(a.artist)}${a.offline ? '<span class="offline-badge">目录离线</span>' : ""}</p>
    <div id="album-info-panel" ${detailView === "info" ? "" : "hidden"}>
    <div class="album-facts">${fields.map(([name, value]) => `<div><small>${name}</small><span>${esc(String(value))}</span></div>`).join("")}</div>
    ${folder ? `<div class="album-location">
      ${icons.folder}<span class="album-location-label">本地路径</span>
      <span class="album-location-path" dir="auto">${esc(folder)}</span>
      <button type="button" data-action="copy-folder" aria-label="复制本地路径" title="复制文件夹路径">${svg('<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V3H3v12h2"/>')}复制</button>
    </div>` : ""}
    <div class="music-tabs" role="tablist" aria-label="专辑信息"><button role="tab" id="tab-tracks" data-tab="tracks" tabindex="${activeTab === "tracks" ? 0 : -1}" aria-selected="${activeTab === "tracks"}" aria-controls="album-tab-content"><span>01</span> 歌单</button>${showAbout ? `<button role="tab" id="tab-about" data-tab="about" tabindex="${activeTab === "about" ? 0 : -1}" aria-selected="${activeTab === "about"}" aria-controls="album-tab-content"><span>02</span> 专辑介绍</button>` : ""}<i class="music-tab-indicator" aria-hidden="true"></i></div>
    <div id="album-tab-content" role="tabpanel" aria-labelledby="tab-${activeTab}">${activeTab === "tracks" || !showAbout ? trackList(a, discs) : albumAbout(a)}</div>
    <nav class="detail-album-navigation" aria-label="切换专辑"><button type="button" data-action="prev" aria-label="上一张专辑">↑ 上一张</button><button type="button" data-action="next" aria-label="下一张专辑">下一张 ↓</button></nav></div>
    <section id="album-lyrics-panel" aria-label="本专辑歌词" ${detailView === "lyrics" ? "" : "hidden"}></section>`;
  lyricsPane = new MusicLyricsPane($("#album-lyrics-panel"), {
    album: a, state: () => player.state, reduced: () => preferences.reduced,
    play: playLyricsTrack, toggle: () => { void player.toggle(); }, seek: seconds => player.seek(seconds),
  });
  stage.dataset.detailView = detailView;
  lyricsPane.setVisible(mode === "detail" && detailView === "lyrics" && $("#music-detail").dataset.transition === "open");
  article.scrollTop = scroll;
  syncAlbumNavigation();
  syncTabIndicator(false);
  documentDecryption.reset(
    article,
    instant || preferences.reduced || detailView === "lyrics" || scene?.decryptionFrame.phase === "clear",
  );
  updatePlayingRows();
}
function trackList(a: MusicAlbum, discs: number) {
  if (!a.tracks.length)
    return `<div class="empty-tracks"><strong>${demo ? "这是一张封面演示卡片" : "这个专辑还没有可播放曲目"}</strong><p>${demo ? "用于检查封面原始比例与卡片材质。扫描本地音乐库后，这里会显示真实曲目。" : "请检查音乐文件是否完整，并重新扫描音乐库。"}</p><button data-action="library">打开音乐库设置 ↗</button></div>`;
  let disc = -1;
  return `<div class="track-list" aria-label="专辑歌曲列表">${a.tracks
    .map((t, index) => {
      const discNo = t.discNumber || 1;
      const head =
        discs > 1 && discNo !== disc
          ? `<div class="disc-heading">DISC ${String(discNo).padStart(2, "0")}</div>`
          : "";
      disc = discNo;
      return `${head}<button class="track-row" data-track="${esc(t.id)}" ${a.offline ? "disabled" : ""} aria-label="播放 ${esc(t.title)}"><span class="track-number">${String(t.trackNumber || index + 1).padStart(2, "0")}</span><span class="track-name"><strong>${esc(t.title)}</strong><small>${esc(t.artist)}</small></span><span class="track-format">${esc(t.format)}${!t.browserPlayable ? '<i title="需要兼容的播放内核"> ↗</i>' : ""}</span><span class="track-duration">${time(t.duration)}</span><span class="track-next" role="button" tabindex="0" data-track-next="${esc(t.id)}" title="下一首播放" aria-label="下一首播放 ${esc(t.title)}">下一首</span><span class="track-playlist" role="button" tabindex="0" data-track-playlist="${esc(t.id)}" title="加入歌单" aria-label="把 ${esc(t.title)} 加入歌单">＋歌单</span></button>`;
    })
    .join("")}</div>`;
}
function albumAbout(a: MusicAlbum) {
  const sources = a.descriptionSource?.references?.length
    ? a.descriptionSource.references : a.descriptionSource ? [a.descriptionSource] : [];
  const imported = a.descriptionSource?.method === "external-ai";
  return `<section class="album-about"><small>ABOUT THIS ALBUM</small>
    ${a.description ? `${imported ? '<p class="introduction-origin">本地导入 · 资料来源见下方</p>' : ""}<p>${esc(a.description)}</p>${sources.length ? `<ul class="introduction-sources" aria-label="介绍资料来源">${introductionSourcesMarkup(sources)}</ul>` : ""}` : `<h3>专辑介绍待补充</h3><p>可以让自己的 AI 优先寻找平台编辑导语和署名乐评，保留原文出处，再导入本机；也可尝试公开百科查询。无法核实的资料保留空白。</p>`}
    ${!demo ? `<div class="introduction-actions"><button data-action="introduction-ai" class="text-button">${imported ? "用自己的 AI 更新介绍" : "用自己的 AI 补充介绍"} ↗</button>${!imported ? `<button data-action="introduction-album" class="text-button" ${introductionsStarting || library.introductions?.running ? "disabled" : ""}>${a.description ? "更新" : "查询"}百科介绍 ↗</button>` : ""}</div><p class="introduction-feedback" data-introduction-feedback="${esc(a.id)}" role="status">${esc(introductionAlbumStatus(a))}</p>` : ""}
    <div class="source-note"><span>本地目录</span><code>${esc(a.folder)}</code></div><div class="genre-tags">${a.rawGenres.map((g) => `<span>${esc(g)}</span>`).join("")}</div></section>${producerBlock(a)}`;
}
function introductionAlbumStatus(a: MusicAlbum) {
  if (a.description && a.descriptionSource?.method === "external-ai")
    return "导入的介绍已保存在本机，可离线阅读；百科查询不会覆盖。";
  const lookup = a.introduction;
  if (lookup?.status === "error")
    return `介绍查询失败：${lookup.error || "资料来源暂时无法访问，请稍后重试。"}${a.description ? " 已有介绍仍然保留。" : ""}`;
  if (lookup?.status === "uncertain")
    return `找到可能的同名专辑，尚无法可靠确认，暂未采用介绍。${a.description ? " 已保留原有介绍。" : ""}`;
  if (lookup?.status === "not-found")
    return a.description
      ? "本次未找到可靠更新，已保留原有介绍。"
      : "未找到可核实的专辑介绍，可以稍后重试。";
  if (a.description) return "介绍已保存在本机，可离线阅读。";
  return "尚未查询专辑介绍。";
}
function updateIntroductionStatus() {
  introductionExchange?.refresh();
  const job = library.introductions;
  const running = introductionsStarting || !!job?.running;
  const button = document.querySelector<HTMLButtonElement>(
    "#introduction-refresh",
  );
  if (button) {
    button.disabled = running || !apiAvailable || !library.albums.length;
    button.textContent = running
      ? "正在查询专辑介绍…"
      : "查询 / 更新专辑介绍";
  }
  for (const control of document.querySelectorAll<HTMLButtonElement>(
    '[data-action="introduction-album"]',
  ))
    control.disabled = running || !apiAvailable;
  for (const feedback of document.querySelectorAll<HTMLElement>(
    "[data-introduction-feedback]",
  )) {
    const album = albums.find(
      (a) => a.id === feedback.dataset.introductionFeedback,
    );
    if (album)
      feedback.textContent = running
        ? "正在查询专辑介绍，已有资料仍可阅读。"
        : introductionAlbumStatus(album);
  }
  const progress = document.querySelector<HTMLProgressElement>(
    "#introduction-progress",
  );
  if (progress) {
    progress.hidden = !running;
    progress.max = Math.max(1, job?.total || 0);
    progress.value = job?.completed || 0;
    if (introductionsStarting && !job?.running)
      progress.removeAttribute("value");
  }
  const missing = library.albums.filter((album) => !album.description?.trim());
  const coverage = document.querySelector<HTMLElement>(
    "#introduction-coverage",
  );
  if (coverage)
    coverage.textContent = `已有介绍 ${library.albums.length - missing.length} / ${library.albums.length} 张 · 尚缺 ${missing.length} 张`;
  const status = document.querySelector<HTMLElement>("#introduction-status");
  if (status)
    status.textContent = !apiAvailable
      ? "本地音乐服务尚未连接，连接后可查询介绍。"
      : introductionRequestError
        ? `无法开始查询：${introductionRequestError}`
        : !library.albums.length
          ? "扫描本地音乐文件夹后，即可查询专辑介绍。"
          : introductionsStarting
            ? "正在提交专辑介绍查询…"
            : job?.running
              ? `已处理 ${job.completed} / ${job.total} 张 · 更新 ${job.updated} 张${job.currentAlbum ? `\n正在查询：${job.currentAlbum}` : ""}`
              : job?.error
                ? `查询未完成：${job.error}`
                : job && job.total > 0
                  ? `上次查询：处理 ${job.completed} / ${job.total} 张 · 更新 ${job.updated} 张 · 未找到可靠资料 ${job.notFound} 张 · 查询失败 ${job.failed} 张`
                  : "查询会核对专辑、歌手与年份；无法确认的结果不会覆盖已有介绍。";
  const details = document.querySelector<HTMLDetailsElement>(
    "#introduction-missing",
  );
  if (details) {
    details.hidden = !missing.length;
    const shown = missing.slice(0, 40);
    details.querySelector("summary")!.textContent =
      missing.length > shown.length
        ? `查看尚缺介绍的 ${missing.length} 张专辑（仅列出前 ${shown.length} 张）`
        : `查看尚缺介绍的 ${missing.length} 张专辑`;
    details.querySelector("ul")!.innerHTML = shown
      .map(
        (album) =>
          `<li><strong>${esc(album.title)}</strong><span>${esc(album.artist)} · ${esc(introductionAlbumStatus(album))}</span></li>`,
      )
      .join("");
  }
}
function producerBlock(a: MusicAlbum) {
  const retry = a.creditsLookup && a.creditsLookup.status !== "unqueried";
  const disabled = creditsStarting || library.credits?.running || !apiAvailable || creditsCoolingDown(a);
  const groups = groupProducers(a);
  const people = new Set(groups.map((group) => group.person.name.normalize("NFKC").toLocaleLowerCase())).size;
  const tracks = new Set(groups.flatMap((group) => [...group.tracks.keys()])).size;
  return `<section class="producer-section" data-credits-album="${esc(a.id)}"><div class="producer-heading"><div><small>ALBUM CREDITS</small><h3>制作人员</h3></div>${!demo ? `<button data-action="${retry ? "credits-retry" : "credits-album"}" ${disabled ? "disabled" : ""}>${retry ? "重新查询 ↻" : "查询制作信息 ↗"}</button>` : ""}</div>${groups.length ? `<p class="producer-overview">${people} 位参与人员${tracks ? ` · 涉及 ${tracks} 首曲目` : ""}<span>职责按下方曲目记录</span></p><ul class="producer-list">${groups.map((group) => {
    const entries = [...group.tracks.values()];
    const urls = [...new Set(group.entries.map((entry) => entry.url).filter(Boolean))];
    const source = producerSource({ ...group.person, url: urls.length === 1 ? urls[0] : undefined }, a);
    const trackMarkup = entries.length > 1
      ? `<details class="producer-tracks" data-credit-group="${esc(group.key)}"><summary>参与 ${entries.length} 首曲目<span aria-hidden="true">＋</span></summary><ul>${entries.map((track) => `<li><strong>${esc(track.title)}</strong><span>${[...track.roles].map(esc).join(" · ")}</span><small class="producer-source">来源：${[...new Map(track.entries.map((entry) => [entry.url || entry.source, entry])).values()].map((entry) => producerSource(entry, a)).join(" · ")}</small></li>`).join("")}</ul></details>`
      : entries.length === 1 ? `<p class="producer-track-note">参与曲目 · ${esc(entries[0].title)}${group.unscoped.size ? `<span>${[...entries[0].roles].map(esc).join(" · ")}</span>` : ""}</p>` : "";
    return `<li class="producer-person"><strong class="producer-name">${esc(group.person.name)}</strong><div class="producer-roles">${[...group.roles].map(esc).join(" · ")}</div><small class="producer-source">来源：${source}</small>${trackMarkup}${group.unscoped.size ? `<p class="producer-track-note">未细分曲目的署名 · ${[...group.unscoped].map(esc).join(" · ")}</p>` : ""}</li>`;
  }).join("")}</ul>` : "<p>暂无制作资料。可查询 QQ 音乐的曲目参与人员，并保存在本机。</p>"}${!demo ? `<p class="credits-feedback" data-credits-feedback="${esc(a.id)}" role="status" aria-live="polite">${esc(creditsAlbumStatus(a))}</p>` : ""}</section>`;
}
function groupProducers(album: MusicAlbum) {
  type Person = MusicAlbum["producers"][number];
  const groups = new Map<string, {
    key: string;
    person: Person;
    entries: Person[];
    roles: Set<string>;
    unscoped: Set<string>;
    tracks: Map<string, { title: string; roles: Set<string>; entries: Person[] }>;
  }>();
  for (const person of album.producers) {
    const key = JSON.stringify([person.name.trim().normalize("NFKC").toLocaleLowerCase(), person.source]);
    let group = groups.get(key);
    if (!group) {
      group = { key, person, entries: [], roles: new Set(), unscoped: new Set(), tracks: new Map() };
      groups.set(key, group);
    }
    group.entries.push(person);
    group.roles.add(person.role);
    const exactTrack = person.trackId ? album.tracks.find((track) => track.id === person.trackId) : undefined;
    const titleMatches = !exactTrack && person.trackTitle ? album.tracks.filter((track) => track.title === person.trackTitle) : [];
    const trackId = exactTrack?.id || (titleMatches.length === 1 ? titleMatches[0].id : undefined);
    const title = exactTrack?.title || person.trackTitle;
    if (title) {
      const trackKey = trackId || `title:${title}`;
      let track = group.tracks.get(trackKey);
      if (!track) {
        track = { title, roles: new Set(), entries: [] };
        group.tracks.set(trackKey, track);
      }
      track.roles.add(person.role);
      track.entries.push(person);
    } else group.unscoped.add(person.role);
  }
  return [...groups.values()];
}
function producerSource(producer: MusicAlbum["producers"][number], album: MusicAlbum) {
  const name = producer.source === "QQ Music" ? "QQ 音乐"
    : producer.source === "local" ? "本地标签"
    : producer.source === "manual" ? "手动补充" : producer.source;
  const candidate = producer.url || (producer.source === "MusicBrainz" ? album.online?.sourceUrl : undefined);
  if (candidate) {
    try {
      const url = new URL(candidate);
      if (url.protocol === "https:" || url.protocol === "http:")
        return `<a href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">${esc(name)} ↗</a>`;
    } catch { /* A missing or malformed source URL still keeps its source label. */ }
  }
  return esc(name);
}
function creditsCoolingDown(album: MusicAlbum) {
  return !!album.creditsLookup?.retryAt && Date.parse(album.creditsLookup.retryAt) > Date.now();
}
function creditsAlbumStatus(album: MusicAlbum) {
  if (!apiAvailable) return "本地音乐服务尚未连接，已有制作信息仍可阅读。";
  if (creditsRequestError && creditsRequestAlbumId === album.id)
    return `无法开始查询：${creditsRequestError}。已有制作信息仍然保留。`;
  if (creditsStarting || library.credits?.running)
    return "正在查询制作信息，已有资料仍可阅读，完成后自动更新。";
  const lookup = album.creditsLookup;
  const kept = album.producers.length ? " 已有制作信息仍然保留。" : "";
  const cooldown = creditsCoolingDown(album)
    ? ` 可在 ${new Date(lookup!.retryAt!).toLocaleString("zh-CN")} 后重新查询。` : "";
  if (lookup?.status === "partial")
    return `已取得 ${lookup.matchedTracks || 0} / ${lookup.totalTracks || album.tracks.length} 首曲目的参与人员，尚未覆盖整张专辑。${lookup.error ? ` ${lookup.error}` : ""}${cooldown}`;
  if (lookup?.status === "matched")
    return `制作信息已保存在本机，可离线阅读。${lookup.totalTracks ? ` 已核对 ${lookup.matchedTracks || 0} / ${lookup.totalTracks} 首曲目。` : ""}${cooldown}`;
  if (lookup?.status === "uncertain")
    return `尚无法可靠确认对应曲目，未采用存疑的参与人员。${kept}${cooldown}`;
  if (lookup?.status === "not-found")
    return `本次未找到可核实的制作信息。${kept}${cooldown}`;
  if (lookup?.status === "error")
    return `制作信息查询失败：${lookup.error || "资料来源暂时无法访问，请稍后重试。"}${kept}${cooldown}`;
  return "在线制作信息尚未查询。按曲目核对参与人员，本地标签和已有资料会保留。";
}
function creditsRunSummary(job: NonNullable<MusicLibrary["credits"]>) {
  return job.error ? `制作信息查询未完成：${job.error}`
    : job.total > 0
      ? `制作信息查询完成：更新 ${job.updated} 张，未找到可靠资料 ${job.notFound} 张，查询失败 ${job.failed} 张；曲目覆盖情况见各专辑。`
      : "当前没有需要查询的制作信息，已有缓存和查询冷却期会保留。";
}
function renderCurrentCredits() {
  const album = currentAlbum();
  const section = document.querySelector<HTMLElement>("#album-tab-content .producer-section");
  if (!album || !section || section.dataset.creditsAlbum !== album.id) return;
  const article = $("#album-detail-content");
  const scroll = article.scrollTop;
  const hadFocus = section.contains(document.activeElement);
  const openGroups = new Set([...section.querySelectorAll<HTMLDetailsElement>("details[open]")].map((details) => details.dataset.creditGroup));
  const focusedGroup = (document.activeElement as HTMLElement | null)?.closest<HTMLDetailsElement>("details[data-credit-group]")?.dataset.creditGroup;
  section.outerHTML = producerBlock(album);
  for (const details of document.querySelectorAll<HTMLDetailsElement>("#album-tab-content .producer-tracks")) {
    details.open = openGroups.has(details.dataset.creditGroup);
    if (hadFocus && focusedGroup === details.dataset.creditGroup)
      details.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
  }
  article.scrollTop = scroll;
  if (hadFocus && !focusedGroup)
    document.querySelector<HTMLButtonElement>("#album-tab-content .producer-section button")?.focus({ preventScroll: true });
}
function updateCreditsStatus() {
  const job = library.credits;
  const running = creditsStarting || !!job?.running;
  for (const control of document.querySelectorAll<HTMLButtonElement>(
    '[data-action="credits-album"], [data-action="credits-retry"]',
  )) {
    const album = currentAlbum();
    control.disabled = running || !apiAvailable || !album || creditsCoolingDown(album);
  }
  for (const feedback of document.querySelectorAll<HTMLElement>("[data-credits-feedback]")) {
    const album = albums.find((a) => a.id === feedback.dataset.creditsFeedback);
    if (album) feedback.textContent = creditsAlbumStatus(album);
  }
  const button = document.querySelector<HTMLButtonElement>("#credits-refresh");
  if (button) {
    button.disabled = running || !apiAvailable || !library.albums.length || demo;
    button.textContent = running ? "正在查询制作信息…" : "查询缺失的制作信息";
  }
  const progress = document.querySelector<HTMLProgressElement>("#credits-progress");
  if (progress) {
    progress.hidden = !running;
    progress.max = Math.max(1, job?.total || 0);
    progress.value = job?.completed || 0;
    if (creditsStarting && !job?.running) progress.removeAttribute("value");
  }
  const coverage = document.querySelector<HTMLElement>("#credits-coverage");
  if (coverage) {
    const withCredits = library.albums.filter((album) => (album.producers ?? []).length > 0).length;
    const partial = library.albums.filter((album) => album.creditsLookup?.status === "partial").length;
    coverage.textContent = `已有制作信息 ${withCredits} / ${library.albums.length} 张${partial ? ` · 其中 ${partial} 张在线资料仅覆盖部分曲目` : ""}`;
  }
  const status = document.querySelector<HTMLElement>("#credits-status");
  if (status)
    status.textContent = !apiAvailable ? "本地音乐服务尚未连接，连接后可查询制作信息。"
      : creditsRequestError ? `无法开始查询：${creditsRequestError}`
      : !library.albums.length ? "扫描本地音乐文件夹后，即可查询制作信息。"
      : creditsStarting ? "正在提交制作信息查询…"
      : job?.running
        ? `已处理 ${job.completed} / ${job.total} 张 · 更新 ${job.updated} 张${job.currentAlbum ? `\n正在查询：${job.currentAlbum}` : ""}${job.trackTotal ? ` · 曲目 ${job.trackCompleted || 0} / ${job.trackTotal}` : ""}`
        : job ? creditsRunSummary(job)
          : "按需补充并缓存在本机；已有缓存不重复查询。重新核对单张专辑时，请使用详情中的重新查询。";
}
function updatePlayingRows() {
  document
    .querySelectorAll<HTMLButtonElement>("[data-track]")
    .forEach((row) => {
      const active = row.dataset.track === playerState?.currentTrack?.id;
      row.classList.toggle("playing", active);
      row.setAttribute("aria-current", String(active));
    });
}
let lastPlayerError = "";
let lastTransitionWarning = "";
const transportTitleMotion = setupTransportTitle(
  $<HTMLButtonElement>("#transport-track"),
  $("#transport-track-label"),
);
transportTitleMotion.setReduced(preferences.reduced);
// A compact seek bar: the shelf transport had no way to scrub a song.
const seekBar = $("#rhine-seek") as HTMLElement;
const seekTrack = seekBar.querySelector(".rhine-seek-track") as HTMLElement;
const seekFill = seekBar.querySelector(".rhine-seek-fill") as HTMLElement;
const seekKnob = seekBar.querySelector(".rhine-seek-knob") as HTMLElement;
const seekNow = seekBar.querySelector(".rhine-seek-now") as HTMLElement;
const seekTotal = seekBar.querySelector(".rhine-seek-total") as HTMLElement;
let seekDragging = false;
const clockText = (value: number) => {
  const total = Math.max(0, Math.round(Number.isFinite(value) ? value : 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};
const seekCover = $("#seek-cover") as HTMLImageElement;
const seekTitle = $("#seek-title") as HTMLElement;
const seekArtist = $("#seek-artist") as HTMLElement;
const seekQuality = $("#seek-quality") as HTMLElement;
const qualityLabel = $("#quality-label");
const qualitySelect = $<HTMLButtonElement>("#quality-select");
const qualityMenu = $("#quality-menu");
function closeQualityMenu(focus = false) {
  qualityMenu.hidden = true;
  qualitySelect.setAttribute("aria-expanded", "false");
  if (focus) qualitySelect.focus({ preventScroll: true });
}
function openQualityMenu() {
  qualityMenu.hidden = false;
  qualitySelect.setAttribute("aria-expanded", "true");
  const rect = qualitySelect.getBoundingClientRect();
  const left = Math.max(10, Math.min(rect.left - 12, innerWidth - qualityMenu.offsetWidth - 10));
  qualityMenu.style.left = (left - rect.left) + "px";
  qualityMenu.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
}
qualitySelect.addEventListener("click", () => qualityMenu.hidden ? openQualityMenu() : closeQualityMenu());
seekQuality.addEventListener("keydown", event => {
  event.stopPropagation();
  if (event.key === "Escape") { closeQualityMenu(true); return; }
  if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  if (qualityMenu.hidden) { openQualityMenu(); return; }
  const rows = [...qualityMenu.querySelectorAll("button")];
  const index = rows.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 :
    (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
  rows[next]?.focus();
});
function dismissQualityMenu(event: Event) {
  if (!qualityMenu.hidden && !seekQuality.contains(event.target as Node)) closeQualityMenu();
}
document.addEventListener("pointerdown", dismissQualityMenu, true);
document.addEventListener("focusin", dismissQualityMenu);
window.addEventListener("resize", () => closeQualityMenu());
window.addEventListener("blur", () => closeQualityMenu());
const onlineQualityByKey = new Map<string, string>();
const onlineQualityPending = new Set<string>();
function rememberQuality(key: string, quality: string) {
  onlineQualityByKey.set(key, quality);
  if (onlineQualityByKey.size > 512) onlineQualityByKey.delete(onlineQualityByKey.keys().next().value!);
}
function onlineQualityRef(track?: MusicTrack | null, choice?: string) {
  if (!track || !catalog || !track.audioUrl.startsWith(`/api/online/${catalog.mode}/stream?`)) return null;
  const mode = catalog.mode;
  const value = choice ?? onlineQuality[mode];
  const key = [mode, catalog.owner, track.id, value].join(":");
  const url = `/api/online/${mode}/url?${mode === "qq" ? "mid" : "id"}=${encodeURIComponent(track.id.slice(3))}&quality=${value}`;
  return { key, url, mode };
}
function requestOnlineQuality(ref: { key: string; url: string }): void {
  if (onlineQualityByKey.has(ref.key) || onlineQualityPending.has(ref.key)) return;
  onlineQualityPending.add(ref.key);
  void request<{quality: string}>(ref.url).then(data => {
    if (data.quality) rememberQuality(ref.key, data.quality);
    if (onlineQualityRef(playerState?.currentTrack)?.key === ref.key)
      qualityLabel.textContent = data.quality || "音质";
  }).catch(() => {
    if (onlineQualityRef(playerState?.currentTrack)?.key === ref.key) qualityLabel.textContent = "音质";
  }).finally(() => onlineQualityPending.delete(ref.key));
}
function paintOnlineQuality(track?: MusicTrack | null): void {
  const ref = onlineQualityRef(track);
  if (!ref || qualitySelect.dataset.mode !== ref.mode) closeQualityMenu();
  seekQuality.hidden = !ref;
  if (!ref) return;
  if (qualitySelect.dataset.mode !== ref.mode) {
    qualitySelect.dataset.mode = ref.mode;
    const order = ref.mode === "qq" ? ["best", "flac", "320", "128", "m4a"] : Object.keys(qualityOptions.netease);
    qualityMenu.innerHTML = order.map(value =>
      `<button type="button" role="menuitemradio" tabindex="-1" value="${value}">${esc(qualityOptions[ref.mode][value])}${svg('<path d="m5 12 4 4L19 6"/>')}</button>`
    ).join("");
  }
  for (const button of qualityMenu.querySelectorAll("button"))
    button.setAttribute("aria-checked", String(button.value === onlineQuality[ref.mode]));
  const known = onlineQualityByKey.get(ref.key);
  qualityLabel.textContent = known ?? "音质…";
  if (!known) requestOnlineQuality(ref);
}
qualityMenu.addEventListener("click", async event => {
  const button = (event.target as Element).closest("button");
  if (!button || qualitySelect.disabled) return;
  closeQualityMenu(true);
  if (button.getAttribute("aria-checked") === "true") return;
  const track = player.state.currentTrack;
  const choice = button.value;
  const ref = onlineQualityRef(track, choice);
  const source = catalog;
  if (!ref || !track || !Object.hasOwn(qualityOptions[ref.mode], choice)) return;
  qualitySelect.disabled = true;
  qualityLabel.textContent = "切换中";
  try {
    const data = await request<{quality: string; playUrl: string}>(ref.url, undefined, AbortSignal.timeout(25000));
    if (catalog !== source || player.state.currentTrack?.id !== track.id) return;
    if (!data.playUrl || !data.quality) throw new Error();
    onlineQuality[ref.mode] = choice;
    try { localStorage.setItem("rhine.quality." + ref.mode, choice); } catch { /* session only */ }
    rememberQuality(ref.key, data.quality);
    await player.reloadOnlineTrack(track.id);
    const expected: Record<string, string> = {
      flac: "SQ", lossless: "SQ", "320": "HQ", exhigh: "HQ",
      higher: "较高", standard: "标准", "128": "标准", m4a: "标准",
    };
    if (player.state.currentTrack?.id === track.id && !player.state.error &&
        expected[choice] && expected[choice] !== data.quality)
      notify(`平台当前提供的音质为 ${data.quality}`);
  } catch {
    notify("音质切换失败，请稍后重试");
  } finally {
    qualitySelect.disabled = false;
    paintOnlineQuality(player.state.currentTrack);
  }
});
function prefetchOnlineNext(): void {
  if (!playerState?.playing || sourceMode === "local") return;
  const ref = onlineQualityRef(player.upcomingTrack());
  if (ref) requestOnlineQuality(ref);
}
$("#seek-cover-button")?.addEventListener("click", () => openLyricStage());
$("#seek-locate")?.addEventListener("click", () => {
  const track = playerState?.currentTrack;
  if (track && externalAlbums.has(track)) openLyricStage();
  else if (track) revealAlbum(track.albumId, track.id, { reuseOpenAlbum: true });
});

const paintNowPlaying = () => {
  const track = playerState?.currentTrack;
  if (!track) {
    seekTitle.textContent = "—";
    seekArtist.textContent = "";
    seekCover.removeAttribute("src");
    paintOnlineQuality(null);
    return;
  }
  const album = albumForTrack(track);
  seekTitle.textContent = track.title || "—";
  seekArtist.textContent = [track.artist, album?.title].filter(Boolean).join(" · ");
  if (album?.coverUrl) {
    if (seekCover.getAttribute("src") !== album.coverUrl) seekCover.src = album.coverUrl;
  } else seekCover.removeAttribute("src");
  paintOnlineQuality(track);
  prefetchOnlineNext();
};

const paintSeek = (position: number, duration: number) => {
  const ratio = duration > 0 ? Math.min(1, Math.max(0, position / duration)) : 0;
  seekFill.style.width = `${ratio * 100}%`;
  seekKnob.style.left = `${ratio * 100}%`;
  seekNow.textContent = clockText(position);
  seekTotal.textContent = clockText(duration);
  seekTrack.setAttribute("aria-valuemax", String(Math.round(duration || 0)));
  seekTrack.setAttribute("aria-valuenow", String(Math.round(position || 0)));
};
const seekPositionFrom = (event: PointerEvent) => {
  const rect = seekTrack.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / Math.max(1, rect.width)));
  const duration = playerState?.duration ?? 0;
  paintSeek(ratio * duration, duration);
  return ratio * duration;
};
seekTrack.addEventListener("pointerdown", (event) => {
  seekDragging = true;
  seekTrack.setPointerCapture(event.pointerId);
  seekPositionFrom(event);
});
seekTrack.addEventListener("pointermove", (event) => {
  if (seekDragging) seekPositionFrom(event);
});
seekTrack.addEventListener("pointerup", (event) => {
  if (!seekDragging) return;
  seekDragging = false;
  const target = seekPositionFrom(event);
  player.seek(target);
});
seekTrack.addEventListener("pointercancel", () => {
  seekDragging = false;
});
seekTrack.addEventListener("keydown", (event) => {
  const duration = playerState?.duration ?? 0;
  if (!duration || !playerState) return;
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    player.seek(Math.max(0, playerState.currentTime - 5));
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    player.seek(Math.min(duration, playerState.currentTime + 5));
  }
});

// Shuffle toggle and the category scope that limits what the player queues.
const shuffleButton = $("#seek-shuffle") as HTMLButtonElement;
const scopeButton = $("#seek-scope") as HTMLButtonElement;
const scopePop = $("#seek-scope-pop") as HTMLElement;
let playScope = readPlayScope();
const repeatButton = $("#seek-repeat") as HTMLButtonElement;
const REPEAT_LABELS: Record<string, string> = { off: "循环关", all: "列表循环", one: "单曲循环" };
const paintRepeat = () => {
  const mode = playerState?.repeatMode ?? "off";
  repeatButton.textContent = REPEAT_LABELS[mode] ?? "循环关";
  repeatButton.setAttribute("aria-pressed", String(mode !== "off"));
  repeatButton.title = mode === "off" ? "不循环（点击改为列表循环）" : mode === "all" ? "列表循环（点击改为单曲循环）" : "单曲循环（点击关闭循环）";
};
const paintShuffle = () => {
  const shuffled = Boolean(playerState?.shuffle);
  shuffleButton.textContent = shuffled ? "随机" : "顺序";
  shuffleButton.setAttribute("aria-pressed", String(shuffled));
  shuffleButton.title = shuffled ? "随机播放（点击改为顺序播放）" : "顺序播放（点击改为随机播放）";
};
const paintScope = () => {
  if (!playScope.length) {
    scopeButton.textContent = "全部";
    scopeButton.title = "在所有分类中播放";
    return;
  }
  // 库还没加载完时先占位，等 loadLibrary 结束后会重新画。
  if (!library.genres.length) {
    scopeButton.textContent = "全部";
    return;
  }
  const names = library.genres.filter((genre) => playScope.includes(genre.id)).map((genre) => genre.name);
  if (!names.length) {
    // 存下来的分类 id 已经不存在（改过文件夹名或重建过分类）→ 回到"全部"，
    // 否则按钮会变成一个没有文字的空白胶囊。
    playScope = [];
    writePlayScope(playScope);
    scopeButton.textContent = "全部";
    scopeButton.title = "在所有分类中播放";
    return;
  }
  scopeButton.textContent = names.length <= 2 ? names.join("·") : `${names.length} 个分类`;
  scopeButton.title = `只在以下分类中播放：${names.join("、")}`;
};
const paintScopeToggle = () => {
  const toggle = scopePop.querySelector<HTMLButtonElement>("#seek-scope-toggle");
  if (!toggle) return;
  const inputs = [...scopePop.querySelectorAll<HTMLInputElement>(".rhine-scope-option input")];
  const all = inputs.length > 0 && inputs.every((input) => input.checked);
  toggle.textContent = all ? "全不选" : "全选";
  toggle.disabled = inputs.length === 0;
};
const buildScopePop = () => {
  const counts = new Map<string, number>();
  for (const album of library.albums) counts.set(album.genreId, (counts.get(album.genreId) ?? 0) + 1);
  const rows = library.genres
    .filter((genre) => counts.get(genre.id))
    .map(
      (genre) =>
        `<label class="rhine-scope-option"><input type="checkbox" value="${esc(genre.id)}"${playScope.includes(genre.id) ? " checked" : ""}><span>${esc(genre.name)}</span><em>${counts.get(genre.id)} 张</em></label>`,
    )
    .join("");
  scopePop.innerHTML = `<div class="rhine-scope-head"><div class="rhine-scope-title">播放范围（不选 = 全部）</div><button type="button" class="rhine-scope-toggle" id="seek-scope-toggle">全选</button></div>${rows}`;
  paintScopeToggle();
};
repeatButton.addEventListener("click", () => {
  const order = ["off", "all", "one"] as const;
  const current = player.state.repeatMode;
  player.setRepeatMode(order[(order.indexOf(current) + 1) % order.length]);
  paintRepeat();
});
shuffleButton.addEventListener("click", () => {
  player.setShuffle(!playerState?.shuffle);
  paintShuffle();
  if (queueOpen) renderQueue();
});
const prevButton = $("#seek-prev") as HTMLButtonElement;
const nextButton = $("#seek-next") as HTMLButtonElement;
prevButton.addEventListener("click", () => void player.previous());
nextButton.addEventListener("click", () => void player.next());

const playPauseButton = $("#seek-playpause") as HTMLButtonElement;
playPauseButton.addEventListener("click", () => void player.toggle());

const volumeWrap = $("#seek-volume-wrap") as HTMLElement;
const volumeButton = $("#seek-volume") as HTMLButtonElement;
const volumeRange = $("#seek-volume-range") as HTMLInputElement;
let lastVolume = 0.7;
let volumeSaveTimer: number | undefined;
const paintVolume = () => {
  const volume = playerState?.volume ?? 0.7;
  if (volume > 0.001) lastVolume = volume;
  volumeRange.value = String(Math.round(volume * 100));
  volumeWrap.classList.toggle("is-muted", volume <= 0.001);
  const value = volume <= 0.001 ? "0%" : `${Math.round(volume * 100)}%`;
  const valueLabel = document.querySelector<HTMLElement>("#seek-volume-value");
  if (valueLabel) valueLabel.textContent = value;
  volumeButton.title = volume <= 0.001 ? "取消静音" : `音量 ${value}`;
};
volumeRange.addEventListener("input", () => player.setVolume(Number(volumeRange.value) / 100));
volumeButton.addEventListener("click", () =>
  player.setVolume((playerState?.volume ?? 0) > 0.001 ? 0 : lastVolume),
);

// Fade the bar away when the pointer rests, and bring it back on any movement.
let seekIdleTimer: number | undefined;
const scheduleSeekIdle = () => {
  // 底栏常驻：不再因为鼠标停下而淡出
  window.clearTimeout(seekIdleTimer);
  seekBar.classList.remove("is-idle");
};
const wakeSeekBar = () => {
  seekBar.classList.remove("is-idle");
  scheduleSeekIdle();
};
// Only a pointer that comes near the bar wakes it; moving the mouse elsewhere
// must leave it hidden.
const seekHotZone = (event: PointerEvent) => {
  if (seekBar.hidden) return false;
  const rect = seekBar.getBoundingClientRect();
  const padding = 60;
  return (
    event.clientX >= rect.left - padding &&
    event.clientX <= rect.right + padding &&
    event.clientY >= rect.top - padding &&
    event.clientY <= rect.bottom + padding
  );
};
document.addEventListener(
  "pointermove",
  (event) => {
    if (seekHotZone(event)) wakeSeekBar();
  },
  { passive: true },
);
seekBar.addEventListener("pointerenter", wakeSeekBar);
seekBar.addEventListener("pointerleave", scheduleSeekIdle);
seekBar.addEventListener("focusin", wakeSeekBar);
scheduleSeekIdle();
scopeButton.addEventListener("click", () => {
  const open = scopePop.hidden;
  if (open) buildScopePop();
  scopePop.hidden = !open;
  scopeButton.setAttribute("aria-expanded", String(open));
});
scopePop.addEventListener("change", () => {
  playScope = [...scopePop.querySelectorAll<HTMLInputElement>("input:checked")].map((input) => input.value);
  writePlayScope(playScope);
  paintScope();
  paintScopeToggle();
  applyPlayScopeToQueue();
});
scopePop.addEventListener("click", (event) => {
  if (!(event.target as HTMLElement).closest("#seek-scope-toggle")) return;
  const inputs = [...scopePop.querySelectorAll<HTMLInputElement>(".rhine-scope-option input")];
  if (!inputs.length) return;
  const selectAll = !inputs.every((input) => input.checked);
  inputs.forEach((input) => { input.checked = selectAll; });
  playScope = selectAll ? inputs.map((input) => input.value) : [];
  writePlayScope(playScope);
  paintScope();
  paintScopeToggle();
  applyPlayScopeToQueue();
});
document.addEventListener("pointerdown", (event) => {
  if (scopePop.hidden) return;
  const target = event.target as Node;
  if (!scopePop.contains(target) && target !== scopeButton) {
    scopePop.hidden = true;
    scopeButton.setAttribute("aria-expanded", "false");
  }
});
// ---------------------------------------------------------------- 播放队列
const queuePanel = document.createElement("aside");
queuePanel.id = "queue-panel";
queuePanel.className = "queue-panel";
queuePanel.hidden = true;
// 挂到 .music-app 里，才能继承 --ink / --line / --surface 的主题变量
stage.append(queuePanel);
const queueButton = $("#seek-queue") as HTMLButtonElement;
document.querySelector<HTMLElement>(`[data-action="split-folders"]`)?.addEventListener("click", () => void openShelfDialog());
const rootSwitchSelect = document.getElementById("root-switch") as HTMLSelectElement | null;

let queueOpen = false;
let queueRowHeight = 50;
let queuePaintFrame = 0;

function lookupTrack(trackId: string) {
  return trackId ? findTrack(library.albums, trackId) : undefined;
}

const QUEUE_EMPTY = '<li class="queue-empty">队列为空，先播一首歌</li>';

function ensureQueueShell() {
  if (queuePanel.dataset.ready === "1") return;
  queuePanel.dataset.ready = "1";
  queuePanel.innerHTML = `<header class="queue-head"><div><small>PLAY QUEUE</small><h3>播放队列</h3></div>
      <span class="queue-count"></span>
      <button type="button" class="queue-close" aria-label="关闭队列">×</button></header>
    <div class="queue-list"><div class="queue-body"><ol class="queue-rows"></ol></div></div>`;
  queuePanel.addEventListener("scroll", () => {
    if (queuePaintFrame) return;
    queuePaintFrame = requestAnimationFrame(() => {
      queuePaintFrame = 0;
      paintQueueWindow();
    });
  }, true);
  queuePanel.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest(".queue-close")) { setQueueOpen(false); return; }
    const remove = target.closest<HTMLElement>("[data-queue-remove]");
    if (remove) {
      const id = remove.dataset.queueRemove;
      if (!id || !playerState || id === playerState.currentTrack?.id) return;
      player.setQueue(playerState.queue.filter((item) => item.id !== id));
      return;
    }
    const row = target.closest<HTMLElement>(".queue-row");
    if (row?.dataset.queueId && playerState) void player.play(row.dataset.queueId, playerState.queue);
  });
}

/** 只渲染可视区附近的行；其余用 padding 占位，滚动时增量重画。 */
function paintQueueWindow() {
  const state = playerState;
  if (!state) return;
  const list = queuePanel.querySelector<HTMLElement>(".queue-list");
  const body = queuePanel.querySelector<HTMLElement>(".queue-body");
  const rowsHost = queuePanel.querySelector<HTMLElement>(".queue-rows");
  if (!list || !body || !rowsHost) return;
  const total = state.queue.length;
  if (!total) {
    body.style.height = "0px";
    rowsHost.style.top = "0px";
    rowsHost.innerHTML = QUEUE_EMPTY;
    return;
  }
  const currentId = state.currentTrack?.id ?? "";
  const rowH = queueRowHeight || 50;
  const viewport = list.clientHeight || 600;
  const visible = Math.max(10, Math.ceil(viewport / rowH) + 6);
  let start = Math.floor(list.scrollTop / rowH) - 2;
  start = Math.max(0, Math.min(start, Math.max(0, total - visible)));
  const end = Math.min(total, start + visible);
  const rows: string[] = [];
  for (let position = start; position < end; position += 1) {
    const queued = state.queue[position];

    const active = queued.id === currentId;
    rows.push(`<li class="queue-row${active ? " is-active" : ""}" data-queue-id="${esc(queued.id)}">
      <span class="queue-index">${String(position + 1).padStart(2, "0")}</span>
      <span class="queue-name"><strong>${esc(queued.title)}</strong><small>${esc(queued.artist)}</small></span>
      <span class="queue-time">${time(queued.duration || 0)}</span>
      <button type="button" class="queue-remove" data-queue-remove="${esc(queued.id)}" aria-label="从队列移除">×</button>
    </li>`);
  }
  // 总高度固定，窗口绝对定位：滚动时只换窗口内容，不改变滚动几何。
  body.style.height = `${total * rowH}px`;
  rowsHost.style.top = `${start * rowH}px`;
  rowsHost.innerHTML = rows.join("");
  const probe = rowsHost.querySelector<HTMLElement>(".queue-row");
  if (probe) {
    const measured = probe.offsetHeight || rowH;
    if (Math.abs(measured - queueRowHeight) > 1) queueRowHeight = measured;
  }
}

function renderQueue() {
  const state = playerState;
  if (!state) return;
  ensureQueueShell();
  const count = queuePanel.querySelector<HTMLElement>(".queue-count");
  if (count) count.textContent = `${state.queue.length} 首${state.shuffle ? " · 随机" : ""}`;
  paintQueueWindow();
}

function setQueueOpen(open: boolean) {
  queueOpen = open;
  queuePanel.hidden = !open;
  queueButton.setAttribute("aria-expanded", String(open));
  if (!open) return;
  renderQueue();
  const state = playerState;
  const list = queuePanel.querySelector<HTMLElement>(".queue-list");
  if (!state || !list) return;
  // 当前歌曲滚到视口里，省得每次自己找
  const activeIndex = state.queue.findIndex((item) => item.id === state.currentTrack?.id);
  if (activeIndex >= 0) {
    const viewport = list.clientHeight || 600;
    list.scrollTop = Math.max(0, activeIndex * queueRowHeight - viewport / 3);
    paintQueueWindow();
  }
}
queueButton.addEventListener("click", (event) => {
  event.stopPropagation();
  setQueueOpen(!queueOpen);
});
document.addEventListener("pointerdown", (event) => {
  if (!queueOpen) return;
  const target = event.target as Node;
  if (!queuePanel.contains(target) && target !== queueButton) setQueueOpen(false);
});

// ---------------------------------------------------------------- Windows 媒体控制
if ("mediaSession" in navigator) {
  const session = navigator.mediaSession;
  const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
    ["play", () => { if (!playerState?.playing) void player.toggle(); }],
    ["pause", () => { if (playerState?.playing) void player.toggle(); }],
    ["previoustrack", () => void player.previous()],
    ["nexttrack", () => void player.next()],
    ["seekto", (details) => { if (typeof details.seekTime === "number") player.seek(details.seekTime); }],
    ["seekbackward", (details) => {
      const delta = details.seekOffset ?? 10;
      if (playerState) player.seek(Math.max(0, playerState.currentTime - delta));
    }],
    ["seekforward", (details) => {
      const delta = details.seekOffset ?? 10;
      if (playerState) player.seek(Math.min(playerState.duration, playerState.currentTime + delta));
    }],
  ];
  for (const [action, handler] of handlers) {
    try { session.setActionHandler(action, handler); } catch { /* 浏览器不支持的动作 */ }
  }
}

/** 把封面转成 PNG 交给外壳：GDI+ 无法解码 WebP，网页端解码则没有限制。 */
let lastMiniCoverUrl = "";

function syncMiniPreference() {
  const bridge = (window as unknown as { chrome?: { webview?: { postMessage(value: string): void } } }).chrome?.webview;
  if (!bridge) return;
  bridge.postMessage(preferences.miniPlayerEnabled ? "mini:on" : "mini:off");
  lastMiniCoverUrl = "";
  if (preferences.miniPlayerEnabled) {
    publishDesktopState(true);
    publishMiniCover(albumForTrack(player.state.currentTrack)?.coverUrl ?? "");
  }
}

function publishMiniCover(url: string) {
  if (!preferences.miniPlayerEnabled) return;
  const bridge = (window as unknown as { chrome?: { webview?: { postMessage: (value: string) => void } } }).chrome?.webview;
  if (!bridge) return;
  if (url === lastMiniCoverUrl) return;
  lastMiniCoverUrl = url;
  bridge.postMessage("cover:");
  if (!url) return;
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.onload = () => {
    if (lastMiniCoverUrl !== url) return;
    try {
      const size = 256;
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext("2d");
      if (!context) { bridge.postMessage("cover:"); return; }
      const side = Math.min(image.naturalWidth, image.naturalHeight);
      context.drawImage(
        image,
        (image.naturalWidth - side) / 2,
        (image.naturalHeight - side) / 2,
        side, side,
        0, 0, size, size,
      );
      bridge.postMessage("cover:" + canvas.toDataURL("image/png"));
    } catch {
      bridge.postMessage("cover:");
    }
  };
  image.onerror = () => { if (lastMiniCoverUrl === url) bridge.postMessage("cover:"); };
  image.src = url;
}

let mediaTrack: MusicTrack | null = null;
let mediaAlbum: MusicAlbum | undefined;
function syncMediaSession(state: MusicPlayerState) {
  if (!("mediaSession" in navigator)) return;
  const track = state.currentTrack;
  const album = albumForTrack(track);
  if (track !== mediaTrack || album !== mediaAlbum) {
    mediaTrack = track;
    mediaAlbum = album;
    navigator.mediaSession.metadata = track
      ? new MediaMetadata({
          title: track.title,
          artist: track.artist || album?.artist || "",
          album: album?.title || "",
          artwork: album?.coverUrl ? [{ src: album.coverUrl, sizes: "512x512", type: "image/jpeg" }] : [],
        })
      : null;
    publishMiniCover(album?.coverUrl ?? "");
  }
  navigator.mediaSession.playbackState = !track ? "none" : state.playing ? "playing" : "paused";
  if (track && state.duration > 0 && Number.isFinite(state.currentTime)) {
    try {
      navigator.mediaSession.setPositionState({
        duration: state.duration,
        position: Math.min(state.currentTime, state.duration),
        playbackRate: 1,
      });
    } catch { /* 位置状态不是所有平台都支持 */ }
  }
}

paintShuffle();
paintScope();

/** 播放范围变化后重建队列：当前歌曲若不在新范围里，放在队首播完，
 *  否则 setQueue 会直接停掉播放；之后点下一首就只在新范围里挑。 */
function applyPlayScopeToQueue() {
  if (sourceMode === "local" && lazyLibraryActive && !liteIndexLoaded) {
    void ensureLiteIndex().then(() => { if (liteIndexLoaded) applyPlayScopeToQueue(); });
    return;
  }
  const queue = scopedTracks(library.albums, playScope);
  if (!queue.length) return;
  const current = playerState?.currentTrack;
  if (current && !queue.some((track) => track.id === current.id)) {
    player.setQueue([current, ...queue]);
    return;
  }
  player.setQueue(queue);
}


// Small debug hook used by the local verification scripts.
(window as unknown as Record<string, unknown>).__rhineScope = {
  genres: () => library.genres.map((genre) => [genre.id, genre.name]),
  count: () => scopedTracks(library.albums, readPlayScope()).length,
  current: () => readPlayScope(),
  set: (ids: string[]) => {
    writePlayScope(ids);
    playScope = [...ids];
    paintScope();
    applyPlayScopeToQueue();
    return scopedTracks(library.albums, playScope).length;
  },
};
// 播放跟随：真正开始播放时把货架切到当前专辑，但用户刚手动浏览过就先让路。
const FOLLOW_GRACE_MS = 6000;
let lastManualBrowseAt = 0;
let followedAlbumId = "";
let preserveShelfFor = "";
let pendingFollowAlbumId: string | null = null;
function markManualBrowse() {
  lastManualBrowseAt = performance.now();
}
window.addEventListener("wheel", markManualBrowse, { passive: true });
window.addEventListener("keydown", (event) => {
  if (/^(Arrow|Page|Home|End|Enter)/.test(event.key)) markManualBrowse();
}, true);
window.addEventListener("pointerdown", (event) => {
  const target = event.target as HTMLElement | null;
  if (target && target.closest("#archive, #album-columns, .album-column, .column-pager, .genre-filters, #album-results")) {
    markManualBrowse();
  }
}, true);
function followPlaybackAlbum(albumId: string) {
  if (!ready || boot?.active) return;
  const visible = currentAlbum();
  if (visible?.id === albumId) return;
  // A refreshed queue or another playlist can reference a different card
  // for the song already on screen. Automatic follow must not move it.
  if (catalog && visible?.tracks.some(track => track.id === playerState.currentTrack?.id)) return;
  if (presentation.pendingSelection && records[presentation.pendingSelection.index]?.id === albumId) return;
  const index = records.findIndex((record) => record.id === albumId);
  if (index < 0) return;
  if (presentation.openingOrDetail) {
    // 详情 / 歌词界面：不把用户拽出当前界面，但货架照常切过去。
    selected = wrap(index, records.length);
    rememberAlbum(records[selected].id);
    if (preferences.rememberColumnPosition) {
      columnMemory.set(archiveColumns[fileLocation(selected).lane], records[selected].id);
    }
    scene?.switchMusicAlbum(selected);
    if (detailView === "info") {
      // 专辑详情：文字直接换成新专辑（不做文字动画），3D 切换由货架单独完成。
      renderDetail(true);
    }
    // 歌词界面不动右侧：歌词自己会跟到下一首。
    // 隐藏的卡片编号与艺术家网格同步更新，避免退出详情后编号对不上。
    const cardId = $("#detail-card-id");
    if (cardId) cardId.textContent = `ALBUM / ${String(selected + 1).padStart(3, "0")}`;
    overviewUI.setSelectedAlbum(records[selected].id);
    syncAlbumNavigation();
    return;
  }
  // 只切货架与右侧资料，不主动打开专辑详情。
  select(index, undefined, false);
}

player.subscribe((state) => {
  const previous = playerState;
  const trackChanged = previous?.currentTrack !== state.currentTrack;
  const queueChanged = previous?.queue !== state.queue || previous?.shuffle !== state.shuffle;
  playerState = state;
  if (!previous || previous.songTransitionMode !== state.songTransitionMode || previous.transitionWarning !== state.transitionWarning)
    syncSongTransitionControl();
  const statusChanged = !previous || trackChanged || previous.playing !== state.playing || previous.transport !== state.transport;
  const transport = $(".minimal-transport");
  if (previous?.backend !== state.backend) transport.dataset.backend = state.backend;
  if (statusChanged) transport.dataset.transport = state.transport;
  transport.dataset.position = String(state.currentTime);
  if (previous?.duration !== state.duration) transport.dataset.duration = String(state.duration);
  const titleVisible = !!state.currentTrack &&
    (state.transport === "playing" || state.transport === "paused" || state.transport === "loading");
  if (statusChanged) transportTitleMotion.update(state.currentTrack?.title ?? "", titleVisible);
  const stageToggle = document.querySelector<HTMLElement>("#lyric-stage-toggle");
  if (stageToggle && statusChanged) stageToggle.hidden = !state.currentTrack;
  const seekVisible = Boolean(state.currentTrack) && state.duration > 0;
  // Keep the bar up while its scope popup is open, otherwise the popup would
  // vanish mid-selection as soon as playback stopped.
  seekBar.hidden = !seekVisible && scopePop.hidden;
  if (seekVisible && !seekDragging) paintSeek(state.currentTime, state.duration);
  if (statusChanged) playPauseButton.setAttribute("aria-pressed", String(state.playing));
  if (statusChanged) playPauseButton.setAttribute("aria-label", state.playing ? "暂停" : "播放");
  // Volume survives a restart: the player is created from these preferences.
  if (state.volume > 0.001 && Math.abs(state.volume - preferences.volume) > 0.001) {
    preferences.volume = state.volume;
    window.clearTimeout(volumeSaveTimer);
    volumeSaveTimer = window.setTimeout(() => save(preferencesKey, preferences), 250);
  }
  if (previous?.volume !== state.volume) paintVolume();
  if (previous?.shuffle !== state.shuffle) paintShuffle();
  if (previous?.repeatMode !== state.repeatMode) paintRepeat();
  if (trackChanged || queueChanged || previous?.playing !== state.playing) paintNowPlaying();
  else if (previous?.repeatMode !== state.repeatMode) prefetchOnlineNext();
  if (statusChanged) {
  $("#play-pause").setAttribute("aria-pressed", String(state.playing));
  $("#play-pause").setAttribute(
    "aria-label",
    state.playing ? "暂停" : "播放",
  );
  $("#play-pause").title = state.currentTrack
    ? `${state.playing ? "暂停" : "播放"}：${state.currentTrack.title}`
    : "播放当前专辑";
  }
  if (state.error && state.error !== lastPlayerError) notify(state.error);
  lastPlayerError = state.error || "";
  if (state.transitionWarning && state.transitionWarning !== lastTransitionWarning && !state.error)
    notify(state.transitionWarning);
  lastTransitionWarning = state.transitionWarning || "";
  if (trackChanged) updatePlayingRows();
  if (!previous || previous.backend !== state.backend || previous.outputDevices !== state.outputDevices ||
      previous.nativeAvailable !== state.nativeAvailable || previous.outputDeviceId !== state.outputDeviceId ||
      previous.outputError !== state.outputError || previous.transitionWarning !== state.transitionWarning)
    syncAudioOutputUI();
  if (lyricStage?.active && state.currentTrack && state.currentTrack.id !== lyricStageTrackId) {
    lyricStageTrackId = state.currentTrack.id;
    openLyricStage();
  }
  lyricsPane?.updatePlayback(state);
  syncMediaSession(state);
  if (queueOpen && (queueChanged || trackChanged)) renderQueue();

  // 只在"真正开始播放"时跟随：暂停、切歌过程中的中间态都不动货架。
  if (state.playing && state.currentTrack?.id !== preserveShelfFor) preserveShelfFor = "";
  const playingAlbumId = state.playing && state.currentTrack && !preserveShelfFor ? state.currentTrack.albumId : "";
  if (preserveShelfFor) followedAlbumId = "";
  if (playingAlbumId && playingAlbumId !== followedAlbumId) {
    followedAlbumId = playingAlbumId;
    pendingFollowAlbumId = playingAlbumId;
  }
  if (!state.playing) pendingFollowAlbumId = null;
  if (pendingFollowAlbumId) {
    if (performance.now() - lastManualBrowseAt < FOLLOW_GRACE_MS) {
      // 用户正在浏览，等宽限期过去后在下一帧状态更新时再跟。
    } else {
      const target = pendingFollowAlbumId;
      pendingFollowAlbumId = null;
      followPlaybackAlbum(target);
    }
  }
});

function audioOutputMarkup() {
  return `<section class="panel-section" data-settings-group="playback"><h3>音频输出</h3><label class="settings-row"><span>输出方式<small>选择歌曲使用的输出方式</small></span><select id="audio-backend" aria-label="音频输出方式"><option value="browser">浏览器输出</option><option value="coreaudio">原生输出</option></select></label><label class="settings-row" id="audio-device-row"><span>输出设备<small>仅改变本播放器的歌曲输出</small></span><select id="audio-device" aria-label="音频输出设备"></select></label><p id="audio-output-status" role="status"></p><button class="text-button" data-action="refresh-output">刷新输出设备 ↻</button><p>浏览器输出沿用系统设置。原生输出可单独指定设备，部分格式需要 FFmpeg 解码。</p></section>`;
}
function syncAudioOutputUI() {
  const backend = document.querySelector<HTMLSelectElement>("#audio-backend");
  if (!backend || !playerState) return;
  backend.options[1].text = windowsOutput ? "WASAPI 共享" : audioOutputsChecked ? "Mac 原生 CoreAudio" : "原生输出";
  if (windowsOutput && !backend.options[2]) backend.add(new Option("WASAPI 独占", "exclusive"));
  if (backend.options[2]) backend.options[2].disabled = !playerState.nativeAvailable;
  const exclusive = windowsOutput && playerState.backend === "coreaudio" && playerState.outputDeviceId.startsWith("exclusive:");
  backend.value = exclusive ? "exclusive" : playerState.backend;
  backend.disabled = outputBusy || !apiAvailable || demoRequested;
  backend.options[1].disabled = !playerState.nativeAvailable;
  const device = $<HTMLSelectElement>("#audio-device");
  const items = playerState.outputDevices;
  const selected = playerState.outputDeviceId.replace(/^exclusive:/, "");
  const missing = selected !== "default" && !items.some(item => item.id === selected);
  const key = JSON.stringify([items, missing ? selected : null]);
  if (device.dataset.devices !== key) {
    device.innerHTML = items.map((item) => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join("");
    // A disconnected pinned device must not masquerade as system default.
    // Otherwise choosing "default" again does not even fire a change event.
    if (missing) {
      const unavailable = new Option("已选设备暂不可用", selected);
      unavailable.disabled = true;
      device.add(unavailable);
    }
    device.dataset.devices = key;
  }
  device.value = selected;
  device.title = device.selectedOptions[0]?.text ?? "";
  device.disabled = outputBusy || playerState.backend !== "coreaudio";
  $("#audio-device-row").hidden = playerState.backend !== "coreaudio";
  $("#audio-output-status").textContent = demoRequested ? "演示模式只展示封面；请通过音乐播放器启动器使用音频输出。" :
    !apiAvailable ? "请通过音乐播放器启动器连接本机音频服务。" : outputBusy ? "正在连接音频输出…" :
    playerState.outputError || playerState.transitionWarning || (exclusive ? "独占播放期间，其他应用可能无法使用此设备。" : outputStatus);
  $<HTMLButtonElement>('[data-action="refresh-output"]').disabled = outputBusy || !apiAvailable || demoRequested;
}
async function refreshAudioOutputs(restore = false) {
  if (demoRequested || !apiAvailable) { syncAudioOutputUI(); return; }
  outputBusy = true; syncAudioOutputUI();
  try {
    const capabilities = await player.refreshOutputs();
    audioOutputsChecked = true;
    windowsOutput = capabilities.nativeDriver === "wasapi";
    outputStatus = windowsOutput ? (capabilities.nativeAvailable ? "WASAPI 已就绪。共享模式可与其他应用同时播放。" : "原生输出暂不可用。") :
      capabilities.decoderAvailable ? capabilities.nativeAvailable ?
      "本机解码与 CoreAudio 已就绪。" : "本机解码已就绪；原生输出暂不可用。" :
      "未检测到 FFmpeg，当前仅可播放浏览器支持的格式。";
    if (restore && preferences.audioBackend === "coreaudio")
      await player.setBackend("coreaudio", preferences.outputDeviceId, capabilities);
  } catch (error) { outputStatus = (error as Error).message; }
  finally { outputBusy = false; syncAudioOutputUI(); }
}
async function changeAudioOutput(backend: "browser" | "coreaudio", deviceId: string) {
  if (outputBusy) return;
  outputBusy = true; syncAudioOutputUI();
  try {
    if (backend !== playerState.backend) await player.setBackend(backend, deviceId);
    else await player.setOutputDevice(deviceId);
    preferences.audioBackend = player.state.backend;
    preferences.outputDeviceId = player.state.outputDeviceId;
    savePrefs();
    outputStatus = player.state.backend === "coreaudio" ? (windowsOutput ? "歌曲通过 WASAPI 共享模式输出。" : "歌曲通过 Mac 原生设备输出。") : "歌曲通过浏览器输出。";
  } catch (error) { outputStatus = (error as Error).message; notify(outputStatus); }
  finally { outputBusy = false; syncAudioOutputUI(); }
}

let panelFocus: HTMLElement | null = null;
let panelTransition: SurfaceTransition | undefined,
  panelClosing = false,
  pendingPanelAfter: (() => void) | undefined;
function closePanel(after?: () => void) {
  if (!panel) {
    after?.();
    return;
  }
  pendingPanelAfter = after;
  if (panelClosing) return;
  panelClosing = true;
  panelTransition?.hide(preferences.reduced, () => {
    panel = null;
    panelClosing = false;
    panelTransition?.dispose();
    panelTransition = undefined;
    settingsPageTransition.cancel();
    introductionExchange = undefined;
    $("#music-panel-root").innerHTML = "";
    for (const node of [
      $("#music-browse"),
      $("#music-detail"),
      $(".music-header"),
      $("#three-scene"),
    ])
      node.inert = false;
    $("#music-browse").inert = presentation.phase !== "archive";
    if (overview) $("#music-browse").inert = true;
    $("#music-overview").inert = !overview;
    $<HTMLButtonElement>('[data-action="overview"]').inert = overview;
    $("#music-detail").inert = presentation.phase !== "detail";
    panelFocus?.focus({ preventScroll: true });
    const next = pendingPanelAfter;
    pendingPanelAfter = undefined;
    next?.();
  });
}
function openPanel(next: Panel) {
  if (!next) return closePanel();
  const requestedPage = next === "library" ? "library" : settingsPage;
  // The legacy library action is now a route into settings, not a second dialog.
  if (next === "library") next = "settings";
  if (panel === "settings" && next === "settings" && !panelClosing) {
    selectSettingsPage(requestedPage);
    return;
  }
  cancelTrackReveal();
  panelTransition?.dispose();
  settingsPageTransition.cancel();
  pendingPanelAfter = undefined;
  panelClosing = false;
  if (!panel) panelFocus = document.activeElement as HTMLElement;
  panel = next;
  introductionExchange = undefined;
  $("#music-overview").inert = true;
  $<HTMLButtonElement>('[data-action="overview"]').inert = true;
  const titles = {
    search: ["MUSIC LIBRARY", "音乐库"],
    settings: ["SETTINGS", "设置"],
  };
  const settingsTabs = next === "settings" ? `<nav class="settings-nav" role="tablist" aria-label="设置分类">${([
    ["appearance", "外观", "主题 · 动效 · 画质"],
    ["playback", "播放", "迷你播放器 · 音量 · 输出"],
    ["lyrics", "歌词", "来源 · 字体 · 高亮"],
    ["library", "音乐库", "目录 · 排列 · 归类"],
    ["content", "内容资料", "专辑介绍 · 制作信息"],
    ["shortcuts", "快捷操作", "键盘与媒体键"],
    ["about", "关于", "版本与许可"],
  ] as [SettingsPage, string, string][]).map(([id, label, hint]) =>
    `<button type="button" id="settings-tab-${id}" role="tab" data-settings-tab="${id}" aria-controls="settings-page-${id}" aria-selected="false" tabindex="-1"><b>${label}</b><small>${hint}</small></button>`).join("")}</nav>` : "";
  $("#music-panel-root").innerHTML =
    `<div class="music-panel-scrim" data-action="dismiss-panel"><section class="music-panel ${next === "settings" ? "music-settings-panel" : next === "search" ? "music-search-panel" : ""}" role="dialog" aria-modal="true" aria-labelledby="music-panel-title"><div class="panel-heading"><div><small>${titles[next][0]}</small><h2 id="music-panel-title">${titles[next][1]}</h2></div><button data-action="close-panel" aria-label="关闭">×</button></div>${next === "settings" ? `<div class="settings-shell">${settingsTabs}<div id="panel-body" class="settings-pages"></div></div>` : `<div id="panel-body"></div>`}</section></div>`;
  for (const node of [
    $("#music-browse"),
    $("#music-detail"),
    $(".music-header"),
    $("#three-scene"),
  ])
    node.inert = true;
  const scrim = $(".music-panel-scrim");
  scrim.hidden = true;
  panelTransition = new SurfaceTransition(scrim, $(".music-panel"));
  panelTransition.show(preferences.reduced);
  effects.play("page-open");
  if (next === "search") renderSearchPanel();
  if (next === "settings") {
    settingsPage = requestedPage;
    renderSettingsPanel();
  }
  (
    document.querySelector<HTMLElement>("#album-search") ||
    $("#music-panel-root button")
  )?.focus({ preventScroll: true });
}
function introductionSectionMarkup() {
  return `<section class="panel-section" data-settings-group="content" id="introduction-settings"><h3>专辑介绍</h3><p>为专辑补充编辑导语与乐评，保留来源和署名。资料保存在本机。</p><p id="introduction-coverage"></p><details id="introduction-ai-details" class="settings-disclosure"><summary>使用自己的 AI <small>导出任务 · 整理资料 · 导入结果</small></summary>${introductionExchangeMarkup()}</details><details class="introduction-encyclopedia"><summary>公开资料查询</summary><p>先查 QQ 音乐专辑简介，查不到再查维基百科（维基需要代理，未开代理时只有 QQ 音乐可用）。来源与链接会一并保存，已导入的介绍会保留。</p><button class="text-button" id="introduction-refresh" data-action="introductions-library">查询 / 更新专辑介绍</button><progress id="introduction-progress" aria-label="专辑介绍查询进度" max="1" value="0" hidden></progress><p id="introduction-status" class="scan-status" role="status" aria-live="polite"></p></details><details id="introduction-missing" hidden><summary></summary><ul></ul></details></section>`;
}
function polishShelves(): ShelfEntry[] {
  const roots = (library.roots ?? []).map((entry) => entry.path);
  return shelvesCache.length ? shelvesCache : shelfEntries(roots, library.shelves ?? []);
}
function polishOptionsMarkup(): string {
  const shelves = polishShelves();
  const albums = fullAlbums ?? library.albums;
  if (!shelves.length) return `<p class="settings-note">扫描音乐文件夹后可选择补全范围。</p>`;
  const storedShelves = Array.isArray(preferences.polishShelfKeys)
    ? preferences.polishShelfKeys.filter((key) => shelves.some((shelf) => shelf.key === key))
    : shelves.map((shelf) => shelf.key);
  const shelfCounts = new Map<string, number>();
  for (const album of albums) {
    const shelf = albumShelf(album, shelves);
    if (shelf) shelfCounts.set(shelf.key, (shelfCounts.get(shelf.key) ?? 0) + 1);
  }
  const shelfRows = shelves.map((shelf) => `<label class="polish-choice"><input type="checkbox" data-polish-shelf value="${esc(shelf.key)}" ${storedShelves.includes(shelf.key) ? "checked" : ""}><span>${esc(shelf.label)}</span><small>${shelfCounts.get(shelf.key) ?? 0} 张</small></label>`).join("");
  return `<details class="settings-disclosure polish-options"><summary id="polish-options-summary"><span>补全范围与选项</span><small>${storedShelves.length}/${shelves.length} 个文件夹</small><span class="polish-toggle" aria-hidden="true">展开</span></summary><div class="polish-options-body"><fieldset class="polish-scope"><legend>文件夹 <small>补全哪些专辑架</small></legend><div class="polish-scope-actions"><button type="button" class="text-button" data-action="polish-shelf-all">全选</button><button type="button" class="text-button" data-action="polish-shelf-none">全不选</button></div><div class="polish-choices">${shelfRows}</div></fieldset><label class="settings-row"><span>重新核对资料完善的项目<small>默认跳过已有完整在线资料的专辑</small></span><input type="checkbox" id="polish-recheck" ${preferences.polishRecheckComplete ? "checked" : ""}></label><label class="settings-row"><span>同时补全专辑介绍<small>开启后会额外查询介绍，速度更慢</small></span><input type="checkbox" id="polish-introduction" ${preferences.polishIncludeIntroduction ? "checked" : ""}></label></div></details>`;
}
function polishSettingsMarkup() {
  return `<section class="panel-section" data-settings-group="library" id="polish-settings"><h3>在线补全资料</h3><p>核对每首歌的歌手、专辑与年份，并补充在线流派与制作信息。</p>${polishOptionsMarkup()}<div class="panel-actions polish-actions"><button type="button" data-action="polish-library">开始补全资料</button><button type="button" data-action="polish-stop" id="polish-stop" hidden>终止补全</button></div><progress id="polish-progress" class="scan-progress" max="1" value="0" hidden></progress><p id="polish-status" class="scan-status" role="status" aria-live="polite"></p></section>`;
}
let genreOrderOpen = false;
let genreOrderTouched = false;
function genreOrderMarkup() {
  if (preferences.sortMode !== "genre") return "";
  const counts = new Map<string, number>();
  for (const album of library.albums) counts.set(album.genreId, (counts.get(album.genreId) ?? 0) + 1);
  const visible = genres.filter((genre) => counts.has(genre.id));
  const rows = visible
    .map((genre, index, list) => `<div class="genre-order-row" data-genre-id="${esc(genre.id)}"><span class="genre-order-grip" aria-hidden="true">⠿</span><span>${esc(genre.name)}</span><small>${counts.get(genre.id) ?? 0} 张</small><button type="button" data-action="genre-order-up" data-genre="${esc(genre.id)}" ${index === 0 ? "disabled" : ""} aria-label="上移 ${esc(genre.name)}">↑</button><button type="button" data-action="genre-order-down" data-genre="${esc(genre.id)}" ${index === list.length - 1 ? "disabled" : ""} aria-label="下移 ${esc(genre.name)}">↓</button></div>`)
    .join("");
  return `<details class="settings-disclosure genre-order-settings" ${genreOrderOpen ? "open" : ""}><summary><span>流派列顺序</span><small>${visible.length} 列</small></summary><div class="genre-order-list"><p class="settings-note">按住任意一行拖动，或使用 ↑ / ↓。</p>${rows || '<p class="settings-note">当前没有可调整的流派列。</p>'}</div></details>`;
}
function moveGenreOrder(id: string, direction: -1 | 1): void {
  const order = genres.map((genre) => genre.id);
  const index = order.indexOf(id);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= order.length) return;
  [order[index], order[target]] = [order[target], order[index]];
  preferences.genreOrder[sourceMode] = order;
  savePrefs();
  const page = document.getElementById("settings-page-library");
  const scroll = page?.scrollTop ?? 0;
  void applyLibrary().then(() => {
    renderSettingsPanel();
    const nextPage = document.getElementById("settings-page-library");
    if (nextPage) nextPage.scrollTop = scroll;
    libraryMainScroll = scroll;
    settingsScroll.library = scroll;
  });
}
type GenreDrag = {
  row: HTMLElement;
  pointerId: number;
  startX: number;
  startY: number;
  timer: number;
  active: boolean;
  changed: boolean;
};
let genreDrag: GenreDrag | undefined;
const genreRows = () => [...document.querySelectorAll<HTMLElement>(".genre-order-row[data-genre-id]")];
function refreshGenreOrderButtons(): void {
  const rows = genreRows();
  rows.forEach((row, index) => {
    const up = row.querySelector<HTMLButtonElement>('[data-action="genre-order-up"]');
    const down = row.querySelector<HTMLButtonElement>('[data-action="genre-order-down"]');
    if (up) up.disabled = index === 0;
    if (down) down.disabled = index === rows.length - 1;
  });
}
function commitGenreDrag(): void {
  const ids = genreRows().map((row) => row.dataset.genreId).filter((id): id is string => !!id);
  if (!ids.length) return;
  preferences.genreOrder[sourceMode] = ids;
  savePrefs();
  refreshGenreOrderButtons();
  void applyLibrary();
}
document.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  const target = event.target as HTMLElement;
  if (target.closest("button")) return;
  const row = target.closest<HTMLElement>(".genre-order-row[data-genre-id]");
  if (!row || !row.closest(".genre-order-settings")) return;
  if (genreDrag) window.clearTimeout(genreDrag.timer);
  const state: GenreDrag = {
    row, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
    timer: 0, active: false, changed: false,
  };
  state.timer = window.setTimeout(() => {
    if (genreDrag !== state) return;
    state.active = true;
    state.row.classList.add("is-dragging");
    try { state.row.setPointerCapture(state.pointerId); } catch { /* 不支持捕获时仍可拖动 */ }
  }, 260);
  genreDrag = state;
});
document.addEventListener("pointermove", (event) => {
  const state = genreDrag;
  if (!state) return;
  if (!state.active) {
    if (Math.hypot(event.clientX - state.startX, event.clientY - state.startY) > 7) {
      window.clearTimeout(state.timer);
      genreDrag = undefined;
    }
    return;
  }
  event.preventDefault();
  const rows = genreRows();
  const under = rows.find((row) => {
    const rect = row.getBoundingClientRect();
    return event.clientY >= rect.top && event.clientY <= rect.bottom;
  });
  if (under && under !== state.row) {
    const rect = under.getBoundingClientRect();
    const before = event.clientY < rect.top + rect.height / 2;
    under.parentElement?.insertBefore(state.row, before ? under : under.nextSibling);
    state.changed = true;
    refreshGenreOrderButtons();
  }
  const page = state.row.closest<HTMLElement>("#settings-page-library");
  if (page) {
    const rect = page.getBoundingClientRect();
    if (event.clientY < rect.top + 54) page.scrollTop -= 12;
    else if (event.clientY > rect.bottom - 54) page.scrollTop += 12;
  }
});
function endGenreDrag(event: PointerEvent): void {
  const state = genreDrag;
  if (!state) return;
  window.clearTimeout(state.timer);
  if (state.active) {
    state.row.classList.remove("is-dragging");
    try { state.row.releasePointerCapture(event.pointerId); } catch { /* 捕获已释放 */ }
    if (state.changed) commitGenreDrag();
  }
  genreDrag = undefined;
}
document.addEventListener("pointerup", endGenreDrag);
document.addEventListener("pointercancel", endGenreDrag);
function libraryArrangementMarkup() {
  return `<section class="panel-section" data-settings-group="library"><h3>排列与浏览</h3><label class="settings-row"><span>排列方式<small>切换后自动刷新页面</small></span><select id="music-sort" aria-label="音乐库排列方式">${(["genre", "artist", "album"] as MusicSortMode[]).map((value) => `<option value="${value}" ${preferences.sortMode === value ? "selected" : ""}>${sortLabels[value].name}</option>`).join("")}</select></label><p>按歌手排列时，同一歌手的专辑在同一列；按专辑名排列时，每 12 张一列。</p><label class="settings-row"><span>专辑列显示</span><select id="music-array-mode" aria-label="专辑列显示方式"><option value="filled" ${preferences.arrayMode === "filled" ? "selected" : ""}>填充画面</option><option value="realistic" ${preferences.arrayMode === "realistic" ? "selected" : ""}>真实专辑列</option></select></label><p>填充画面：重复排列封面，铺满视野。真实专辑列：每张专辑只出现一次，各列独立居中，浏览到首尾时停止。</p><label class="settings-row"><span>保留每列浏览位置<small>开启后返回上次浏览的位置；关闭后选择该列当前位置附近的专辑</small></span><input type="checkbox" id="remember-column-position" ${preferences.rememberColumnPosition ? "checked" : ""}></label></section>`;
}
function creditsSettingsMarkup() {
  return `<section class="panel-section" data-settings-group="content" id="credits-settings"><h3>制作信息</h3><p>从 QQ 音乐补充每首歌的演唱、作词、作曲、编曲与制作人，并保留来源链接；本地标签与已有资料不会被覆盖。</p><p id="credits-coverage"></p><button class="text-button" id="credits-refresh" data-action="credits-library">查询缺失的制作信息</button><progress id="credits-progress" aria-label="制作信息查询进度" max="1" value="0" hidden></progress><p id="credits-status" class="scan-status" role="status" aria-live="polite"></p></section>`;
}
function renderLibraryPanel() {
  $("#library-settings-content").innerHTML =
    `<section class="panel-section" data-settings-group="library"><h3>文件夹与扫描</h3><label class="field-label" for="music-roots">音乐文件夹<span>每行一个目录</span></label><textarea id="music-roots" rows="3" placeholder="/Users/你的用户名/Music">${esc(library.roots.map((r) => r.path).join("\n"))}</textarea><div class="panel-actions"><button class="primary-button" data-action="scan">保存并扫描</button><button class="text-button" data-action="rescan">检查音乐库</button><button class="text-button" data-action="rebuild-library">完整重建…</button><button class="text-button" data-action="split-folders">自动拆分…</button><button class="text-button" data-action="stop-scan" id="scan-stop" hidden>暂停扫描</button><button class="primary-button" data-action="resume-scan" id="scan-resume" hidden>继续扫描</button></div><label class="settings-row"><span>扫描性能<small>解析线程数，越多越快、占用 CPU 越高</small></span><select id="scan-workers" aria-label="扫描性能">${([[1, "省电（1 线程）"], [2, "均衡（2 线程）"], [4, "全力（4 线程）"]] as const)
      .map(([value, label]) => `<option value="${value}" ${(library.scanWorkers ?? 2) === value ? "selected" : ""}>${label}</option>`)
      .join("")}</select></label><label class="settings-row"><span>运行时自动同步<small>合并文件夹变化后同步，首次同步会核对文件属性。磁盘无法监听时定期检查。</small></span><input type="checkbox" id="watch-library" ${library.watchLibrary ? "checked" : ""}></label><label class="settings-row"><span>启动时自动扫描<small>索引过期或上次扫描中断时检查曲库</small></span><input type="checkbox" id="auto-scan-start" ${library.autoScanOnStart ? "checked" : ""}></label><div id="scan-status" class="scan-status" role="status"></div><progress id="scan-progress" class="scan-progress" max="1" value="0" hidden></progress><div id="scan-diagnostics" class="scan-diagnostics"></div><div class="library-metrics"><div><b id="library-album-count">${library.albums.length}</b><span>专辑</span></div><div><b id="library-track-count">${trackTotal(library.albums)}</b><span>曲目</span></div><div><b id="library-genre-count">${visibleGenreCount()}</b><span>流派</span></div></div><div class="library-display-note"><h4>文件与封面说明</h4><p>一级文件夹决定流派列。根目录和一级文件夹里的歌每首各占一张卡片，根目录的歌曲单独成列。卡片名优先使用内嵌专辑名，其次是歌名、文件名。从二级目录起，每个文件夹直属的歌曲组成一张同名专辑。</p><p>单曲优先使用内嵌封面，其次是同名图片。文件夹专辑优先使用 cover、folder、front 等封面图，再查找内嵌封面、封面子目录和其他合适图片。缺图时显示文字封面。</p>${!library.albums.length ? '<button data-action="demo" class="text-button">查看演示封面</button>' : ""}</div></section>${polishSettingsMarkup()}${libraryArrangementMarkup()}${genreOrderMarkup()}${introductionSectionMarkup()}${creditsSettingsMarkup()}<section class="panel-section" data-settings-group="library"><h3>分类与资料来源</h3><p>默认按目录分列，支持手动调整专辑分类。歌曲标签和在线资料不会改变分列。</p><button data-action="edit-genres" class="text-button">编辑流派归并规则</button><details id="musicbrainz-settings" class="settings-disclosure"><summary>MusicBrainz 资料补全</summary><p>使用专辑名和歌手名查询流派与制作人员，结果保存在本机；优先保留已有缓存和手动分类，音乐文件不会上传。</p><button data-action="enrich-library" class="text-button">补充缺失的在线资料</button><div id="online-config"><p>正在读取资料库设置…</p></div></details></section>`;
  introductionExchange = mountIntroductionExchange($("#introduction-ai"), {
    request,
    context: () => ({
      connected: apiAvailable && !demo, albumCount: library.albums.length,
      selected: demo ? undefined : currentAlbum(),
      revisionKey: `${library.albums.length}:${libraryCoreHash(library)}:${library.revision}`,
    }),
    applied: async (next) => {
      libraryStateVersion++;
      apiAvailable = true;
      await receiveLibrary(next);
    },
    notify,
  });
  renderMusicBrainzSettings();
  updateScanStatus();
  updateIntroductionStatus();
  updateCreditsStatus();
}
function renderMusicBrainzSettings() {
  const configSection = document.querySelector<HTMLElement>("#online-config");
  if (!configSection) return;
  void (async () => {
    try {
      const config = await request<{
        musicBrainzContact?: string;
        musicBrainzConfigured?: boolean;
        onlineEnabled?: boolean;
      }>("/api/config");
      if (!configSection.isConnected) return;
      configSection.innerHTML = `<h4>资料库连接</h4><label class="field-label" for="metadata-contact">MusicBrainz 联系邮箱或项目网址</label><input id="metadata-contact" type="text" value="${esc(config.musicBrainzContact || "")}" placeholder="你的联系邮箱或公开项目网址"><p>用于向 MusicBrainz 标识资料查询请求，不会注册或订阅。</p><label class="settings-row"><span>扫描后自动补充新专辑资料<small>已有缓存不重复查询；断网仍可浏览与播放</small></span><input type="checkbox" id="online-enabled" ${config.onlineEnabled ? "checked" : ""}></label><button class="text-button" data-action="save-online">保存资料库设置</button><p>${config.musicBrainzConfigured ? "资料库请求标识已配置。" : "尚未配置；本地曲库和播放已可使用。"}</p>`;
    } catch (error) {
      if (configSection.isConnected)
        configSection.innerHTML = `<p>${esc((error as Error).message)}</p>`;
    }
  })();
}
function updateScanStatus() {
  // The shelf's 同步 button mirrors the scan state.
  const syncButton = document.querySelector<HTMLButtonElement>("#sync-library");
  const syncLabel = document.querySelector<HTMLElement>("#sync-library-text");
  if (syncButton && syncLabel) {
    // 扫描进行中时，这个按钮就是「终止」。
    syncButton.disabled = !!library.scan.stopping;
    syncLabel.textContent = library.scan.stopping ? "正在暂停…" : library.scan.running ? "暂停" : "同步";
    syncButton.title = library.scan.stopping
      ? "正在停止扫描并收尾"
      : library.scan.running
        ? "暂停当前扫描，已扫到的曲目会保留"
        : "重新扫描音乐文件夹，把新增、删除和改动过的歌曲同步进来";
  }
  if (!document.getElementById("scan-status")) return;
  const stopButton = document.querySelector<HTMLButtonElement>("#scan-stop");
  if (stopButton) {
    stopButton.hidden = !library.scan.running;
    stopButton.disabled = !!library.scan.stopping;
    stopButton.textContent = library.scan.stopping ? "正在暂停…" : "暂停扫描";
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-action=scan], [data-action=rescan], [data-action=rebuild-library]")) {
    button.disabled = !!library.scan.running || !!library.scan.stopping;
  }
  const resumeButton = document.querySelector<HTMLButtonElement>("#scan-resume");
  if (resumeButton) resumeButton.hidden = !(library.scan.stopped && !library.scan.running);
  for (const [id, count] of [["library-album-count", library.albums.length], ["library-track-count", trackTotal(library.albums)], ["library-genre-count", visibleGenreCount()]] as const) {
    const metric = document.getElementById(id);
    if (metric) metric.textContent = String(count);
  }
  const el = document.querySelector("#scan-status");
  if (el)
    el.textContent = library.scan.stopping
      ? "正在暂停扫描…"
      : library.scan.running
      ? (() => {
          const progress = library.scan.progress;
          if (progress?.phase === "walk" && progress.folders) return `正在扫描目录 · 已找到 ${progress.folders} 个文件夹`;
          if (!progress || !progress.total) return "正在扫描目录…";
          return `正在扫描 · 已读 ${progress.done} / ${progress.total} 首`;
        })()
      : library.scan.stopped
        ? `扫描已暂停 · 曲库中已有 ${trackTotal(library.albums)} 首，点「继续扫描」接着补剩下的`
      : library.scan.error ||
        library.roots
          .filter((r) => r.status === "offline")
          .map((r) => `${r.path} 暂时离线，原索引已保留${r.error ? `：${r.error}` : "。"}`)
          .join("\n") ||
        (library.scan.finishedAt
          ? `上次扫描 ${new Date(library.scan.finishedAt).toLocaleString("zh-CN")}`
          : "尚未扫描音乐目录。");
  const scanBar = document.querySelector<HTMLProgressElement>("#scan-progress");
  if (scanBar) {
    const progress = library.scan.progress;
    if (library.scan.running && progress && progress.total) {
      scanBar.hidden = false;
      scanBar.max = progress.total;
      scanBar.value = Math.min(progress.done, progress.total);
    } else {
      scanBar.hidden = true;
    }
  }
  renderScanDiagnostics();
  renderPolishStatus();
}

const SKIP_REASONS: Record<string, string> = {
  hidden: "隐藏目录（名字以 . 开头）",
  excluded: "在排除名单里（excludedDirs 配置）",
  symlink: "快捷方式 / 软链接，不会跟进",
  "no-audio": "目录里有文件，但没有识别到音频",
};

function renderScanDiagnostics() {
  const box = document.querySelector("#scan-diagnostics");
  if (!box) return;
  const scan = library.scan;
  const rows = scan?.diagnostics ?? [];
  if (!rows.length && !scan?.error) {
    box.innerHTML = "";
    return;
  }
  const wasOpen = !!box.querySelector<HTMLDetailsElement>("details")?.open;
  const number = (value: number) => value.toLocaleString("zh-CN");
  const durationText = (ms: number) => {
    if (!Number.isFinite(ms) || ms < 0) return "";
    const seconds = Math.max(0, Math.round(ms / 1000));
    if (seconds < 60) return `${seconds} 秒`;
    const minutes = Math.floor(seconds / 60);
    const rest = seconds % 60;
    return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`;
  };
  const albums = rows.reduce((n, row) => n + row.albums, 0);
  const tracks = rows.reduce((n, row) => n + (row.tracks ?? 0), 0);
  const folders = rows.reduce((n, row) => n + (row.folders ?? 0), 0);
  const skippedTotal = rows.reduce((n, row) => n + (row.skippedTotal ?? row.skipped?.length ?? 0), 0);
  const unreadableTotal = rows.reduce((n, row) => n + (row.unreadableTotal ?? row.unreadable?.length ?? 0), 0);
  const offline = rows.filter((row) => row.status === "offline").length;
  const startedAt = scan?.startedAt ? Date.parse(scan.startedAt) : 0;
  const finishedAt = scan?.finishedAt ? Date.parse(scan.finishedAt) : 0;
  const durationMs = startedAt && finishedAt ? Math.max(0, finishedAt - startedAt) : 0;
  const state = scan?.stopping
    ? { label: "正在停止", tone: "busy" }
    : scan?.running
      ? { label: "扫描中", tone: "busy" }
      : scan?.error || offline
        ? { label: "有异常", tone: "bad" }
        : skippedTotal || unreadableTotal
          ? { label: "有提示", tone: "warn" }
          : { label: "正常", tone: "ok" };
  const summary = `${number(albums)} 专辑 · ${number(tracks)} 曲目`;
  const overview = `<div class="scan-diag-overview"><span><b>${number(folders)}</b> 扫描目录</span><span><b>${number(skippedTotal)}</b> 跳过</span><span><b>${number(unreadableTotal)}</b> 读取失败</span>${durationMs ? `<span>耗时 <b>${esc(durationText(durationMs))}</b></span>` : ""}</div>`;

  const rootBlocks = rows.map((row) => {
    const skipped = row.skipped ?? [];
    const unreadable = row.unreadable ?? [];
    const skippedCount = row.skippedTotal ?? skipped.length;
    const unreadableCount = row.unreadableTotal ?? unreadable.length;
    const rootState = row.aborted
      ? { label: "已终止", tone: "warn" }
      : row.status === "offline"
        ? { label: "离线", tone: "bad" }
        : skippedCount || unreadableCount
          ? { label: "有提示", tone: "warn" }
          : { label: "正常", tone: "ok" };
    const meta = [
      row.folders !== undefined ? `${number(row.folders)} 个目录` : "",
      `${number(row.albums)} 张专辑`,
      `${number(row.tracks)} 首`,
      row.durationMs ? `${esc(durationText(row.durationMs))}` : "",
    ].filter(Boolean).join(" · ");
    const lines: string[] = [
      `<article class="scan-diag-rootcard"><div class="scan-diag-root-head"><span class="scan-diag-root-name" title="${esc(row.path)}">${esc(row.path)}</span><span class="scan-diag-pill ${rootState.tone}">${rootState.label}</span></div><p class="scan-diag-root-meta">${meta}</p>`,
    ];
    if (row.status === "offline") {
      lines.push(`<p class="scan-diag-bad">读取失败：${esc(row.error || "未知错误")}${row.code ? `（${esc(row.code)}）` : ""}</p>`);
    } else if (row.aborted) {
      lines.push(`<p class="scan-diag-more">扫描已暂停，保留上次结果。</p>`);
    }
    const shownSkipped = skipped.slice(0, 8);
    if (shownSkipped.length)
      lines.push(`<div class="scan-diag-group"><h4>跳过的目录 <small>${number(skippedCount)} 个${skippedCount > shownSkipped.length ? ` · 显示前 ${shownSkipped.length} 个` : ""}</small></h4><ul class="scan-diag-list">${shownSkipped.map((item) => `<li><span class="scan-diag-why">${esc(SKIP_REASONS[item.reason] ?? item.reason)}</span><span class="scan-diag-path">${esc(item.path)}${item.files ? `<small>（${item.files} 个文件）</small>` : ""}</span></li>`).join("")}</ul></div>`);
    const shownBad = unreadable.slice(0, 6);
    if (shownBad.length)
      lines.push(`<div class="scan-diag-group"><h4>读取失败的目录 <small>${number(unreadableCount)} 个</small></h4><ul class="scan-diag-list scan-diag-bad">${shownBad.map((item) => `<li><span class="scan-diag-path">${esc(item.path)}</span> — ${esc(item.message || item.code || "无法读取")}</li>`).join("")}</ul></div>`);
    const exts = row.unknownExtensions ?? [];
    if (exts.length)
      lines.push(`<p class="scan-diag-ext">未识别的扩展名：${exts.map((item) => `<span>${esc(item.ext)} ×${item.count}</span>`).join("、")}</p>`);
    if (row.status === "online" && !row.aborted && !skipped.length && !unreadable.length && !exts.length)
      lines.push(`<p class="scan-diag-ok">未发现跳过或读取失败的目录</p>`);
    lines.push(`</article>`);
    return lines.join("");
  }).join("");

  const empty = !rows.length && scan?.error
    ? `<div class="scan-diag-rootcard"><p class="scan-diag-bad">${esc(scan.error)}</p></div>`
    : "";
  box.innerHTML = `<details class="settings-disclosure scan-diag"${wasOpen ? " open" : ""}><summary><span class="scan-diag-name">扫描诊断</span><span class="scan-diag-state ${state.tone}">${state.label}</span><small>${esc(summary)}</small></summary>${overview}${empty}${rootBlocks}<details class="scan-diag-help"><summary>支持格式与排查</summary><p>支持 .mp3 .flac .wav .ape .wv .wma .m4a .mp4 .aac .ogg .opus .aiff .aif .alac .dsf .dff。</p><p>常见原因：扩展名不在支持列表、目录是快捷方式，或者文件名没有真正的扩展名。</p></details></details>`;
}
function renderSearchPanel() {
  $("#panel-body").innerHTML =
    `<div class="genre-filters search-mode" role="group" aria-label="列表显示方式">${([
      ["song", "单曲"],
      ["album", "专辑"],
      ["playlist", "歌单"],
    ] as const)
      .filter(([mode]) => !catalog || mode !== "playlist")
      .map(([mode, label]) => `<button type="button" data-search-mode="${mode}" class="${searchMode === mode ? "active" : ""}">${label}</button>`)
      .join("")}</div>${
      searchMode === "playlist"
        ? ""
        : `<input class="album-search" id="album-search" type="search" placeholder="${searchMode === "song" ? "搜歌名…" : "搜专辑名…"}" aria-label="搜索专辑与歌曲"><div class="genre-filters"><button data-filter="" class="active">全部</button>${genres
            .filter((g) => albums.some((a) => a.genreId === g.id))
            .map((g) => `<button data-filter="${esc(g.id)}">${esc(g.name)}</button>`)
            .join("")}</div>`
    }<div id="album-results"></div>`;
  renderSearchResults(false);
}
let searchGenre = "";
/** 单曲 / 专辑 / 歌单三种浏览方式，互不影响货架。 */
type SearchMode = "song" | "album" | "playlist";
function readSearchMode(): SearchMode {
  try {
    const saved = localStorage.getItem(catalog ? "rhine.onlineSearchMode" : "rhine.searchMode");
    if (catalog && saved === "playlist") return "song";
    return saved === "album" || saved === "playlist" ? saved : "song";
  } catch {
    return "song";
  }
}
let searchMode: SearchMode = readSearchMode();

let playlistCache: Playlist[] = [];
let playlistLoaded = false;
let activePlaylistId = "";

async function ensurePlaylists(force = false): Promise<void> {
  if (playlistLoaded && !force) return;
  try {
    playlistCache = await loadPlaylists();
    playlistLoaded = true;
  } catch (error) {
    notify((error as Error).message);
  }
}

function refreshPlaylistsPanel(): void {
  if (searchMode === "playlist") renderSearchResults(false);
}

function playlistRowsFor(playlist: Playlist): PlaylistRow[] {
  const rows: PlaylistRow[] = [];
  for (const id of playlist.trackIds) {
    const found = lookupTrack(id);
    if (!found) continue;
    rows.push({ id, title: found.track.title, artist: found.track.artist || found.album.artist, duration: found.track.duration });
  }
  return rows;
}

function openAddTracksDialog(playlistId: string): void {
  const playlist = playlistCache.find((item) => item.id === playlistId);
  if (!playlist) return;
  const tracks = library.albums.flatMap((album) => album.tracks.map((track) => ({
    id: track.id,
    title: track.title,
    artist: track.artist || album.artist,
    album: album.title,
    duration: track.duration,
  })));
  showPlaylistOverlay(
    addTracksPickerElement(playlist, tracks, {
      add: (ids) => {
        void addTracksToPlaylist(playlist.id, ids)
          .then((updated) => {
            playlistCache = playlistCache.map((item) => (item.id === updated.id ? updated : item));
            closePlaylistOverlay();
            notify(`已加入 ${ids.length} 首到《${updated.name}》`);
            renderSearchResults(false);
          })
          .catch((error) => notify((error as Error).message));
      },
      close: closePlaylistOverlay,
    }),
  );
}

function playPlaylistTrack(trackId: string): void {
  const playlist = playlistCache.find((item) => item.id === activePlaylistId);
  if (!playlist) return;
  const tracks = playlist.trackIds
    .map((id) => lookupTrack(id)?.track)
    .filter((track): track is MusicTrack => !!track);
  if (tracks.length) void player.play(trackId, tracks);
}

function locatePlaylistTrack(trackId: string): void {
  const found = lookupTrack(trackId);
  if (!found) return;
  const sameAlbum = mode === "detail" && currentAlbum()?.id === found.album.id;
  // 已经在这张专辑的详情里：只定位曲目，不要退出再重进
  revealAlbum(found.album.id, trackId, sameAlbum ? { reuseOpenAlbum: true } : {});
}

function playPlaylist(id: string): void {
  const playlist = playlistCache.find((item) => item.id === id);
  if (!playlist) return;
  const tracks = playlist.trackIds.map((trackId) => lookupTrack(trackId)?.track).filter((track): track is MusicTrack => !!track);
  if (!tracks.length) {
    notify("这个歌单还没有歌。");
    return;
  }
  void player.play(tracks[0].id, tracks);
}

function closePlaylistOverlay(): void {
  document.querySelector("#playlist-overlay")?.remove();
}

function showPlaylistOverlay(element: HTMLElement): void {
  closePlaylistOverlay();
  element.id = "playlist-overlay";
  // 弹层挂在 body 上，取不到 .music-app 的主题变量，这里手动复制一份
  const styles = getComputedStyle(stage);
  for (const name of ["--surface", "--ink", "--line", "--muted", "--accent", "--veil"]) {
    const value = styles.getPropertyValue(name).trim();
    if (value) element.style.setProperty(name, value);
  }
  document.body.append(element);
  const close = () => closePlaylistOverlay();
  element.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  });
  element.querySelectorAll("[data-picker-close], [data-prompt-close]").forEach((button) => {
    button.addEventListener("click", close);
  });
}

function openPlaylistPicker(trackId: string): void {
  const found = lookupTrack(trackId);
  if (!found) return;
  void ensurePlaylists().then(() => {
    showPlaylistOverlay(
      playlistPickerElement(trackId, found.track.title, playlistCache, {
        pick: async (playlistId) => {
          try {
            const updated = await addTrackToPlaylist(playlistId, trackId);
            playlistCache = playlistCache.map((item) => (item.id === updated.id ? updated : item));
            notify(`已加入《${updated.name}》`);
            closePlaylistOverlay();
            refreshPlaylistsPanel();
          } catch (error) {
            notify((error as Error).message);
          }
        },
        create: async (name) => {
          try {
            const created = await createPlaylist(name);
            const updated = await addTrackToPlaylist(created.id, trackId);
            playlistCache = [...playlistCache, updated];
            notify(`已新建《${updated.name}》并加入`);
            closePlaylistOverlay();
            refreshPlaylistsPanel();
          } catch (error) {
            notify((error as Error).message);
          }
        },
        close: closePlaylistOverlay,
      }),
    );
  });
}

async function promptPlaylistName(title: string, value: string, submit: (name: string) => Promise<void>): Promise<void> {
  showPlaylistOverlay(
    playlistPrompt(title, value, {
      submit: (name) => {
        void submit(name).catch((error) => notify((error as Error).message));
      },
      close: closePlaylistOverlay,
    }),
  );
}
/** Shared by the library panel searches: leading match, case-insensitive. */
const startsWithQuery = (value: string | undefined, needle: string) =>
  (value ?? "").toLocaleLowerCase().startsWith(needle);

type LibraryHit = { album: MusicAlbum; track: MusicTrack };

/** 专辑模式：只按专辑名开头匹配。 */
function albumSearchHits(query: string, genreId = ""): MusicAlbum[] {
  const needle = query.trim().toLocaleLowerCase();
  const hits: MusicAlbum[] = [];
  for (const album of albums) {
    if (genreId && album.genreId !== genreId) continue;
    if (needle && !startsWithQuery(album.title, needle)) continue;
    hits.push(album);
  }
  return hits;
}

/** 歌名模式：只按歌名开头匹配。 */
function songSearchHits(query: string, genreId = ""): LibraryHit[] {
  const needle = query.trim().toLocaleLowerCase();
  const hits: LibraryHit[] = [];
  for (const album of albums) {
    if (genreId && album.genreId !== genreId) continue;
    for (const track of album.tracks ?? []) {
      if (needle && !startsWithQuery(track.title, needle)) continue;
      hits.push({ album, track });
    }
  }
  return hits;
}

/** 单次最多渲染这么多行：9 万首一次建 DOM 会卡死浏览器。 */
const SEARCH_RENDER_LIMIT = 300;

function searchLimitNote(total: number, shown: number): string {
  if (total <= shown) return "";
  return `<div class="no-results search-limit">共 ${total} 条结果，仅显示前 ${shown} 条，输入关键词可以缩小范围。</div>`;
}

function renderSearchResults(animate = true, quiet = false) {
  const query = ($<HTMLInputElement>("#album-search")?.value || "")
    .trim()
    .toLocaleLowerCase();
  let html = "";
  if (searchMode === "playlist") {
    if (sourceMode === "local" && lazyLibraryActive && !liteIndexLoaded && (playlistCache.length > 0 || activePlaylistId)) {
      void ensureLiteIndex().then(() => { if (liteIndexLoaded && searchMode === "playlist") renderSearchResults(false, quiet); });
      commitSearchResults('<div class="no-results">正在加载曲目索引…</div>', animate, quiet);
      return;
    }
    if (activePlaylistId) {
      const playlist = playlistCache.find((item) => item.id === activePlaylistId);
      html = playlist
        ? playlistDetailMarkup(playlist, playlistRowsFor(playlist))
        : '<div class="no-results">歌单不存在。</div>';
    } else {
      html = playlistListMarkup(playlistCache);
    }
  } else if (searchMode === "song") {
    if (sourceMode === "local" && lazyLibraryActive && !liteIndexLoaded) {
      void ensureLiteIndex().then(() => { if (liteIndexLoaded && searchMode === "song") renderSearchResults(false, quiet); });
      commitSearchResults('<div class="no-results">正在加载曲目索引…</div>', animate, quiet);
      return;
    }
    const hits = songSearchHits(query, searchGenre);
    const shown = hits.slice(0, SEARCH_RENDER_LIMIT);
    const rows = shown.map(
      ({ album, track }, index) =>
        `<div class="album-result song-result${catalog ? "" : " playlist-addable"}" style="--i:${Math.min(index, 11)}" data-album="${esc(album.id)}" data-search-track="${esc(track.id)}" role="button" tabindex="0" aria-label="定位歌曲 ${esc(track.title)}"><span class="result-index">#${index + 1}</span><span class="result-cover">${cover(album)}</span><span class="result-copy"><strong>${esc(track.title)}</strong><small>${esc(track.artist)} · ${esc(genreName(album.genreId))}</small></span><em>歌曲</em>${catalog ? "" : `<button type="button" class="library-add-track" data-add-to-playlist="${esc(track.id)}" title="加入歌单" aria-label="把 ${esc(track.title)} 加入歌单">＋</button>`}<i>↗</i></div>`,
    );
    html = rows.length
      ? rows.join("") + searchLimitNote(hits.length, shown.length)
      : '<div class="no-results">没有找到歌曲。</div>';
  } else {
    const hits = albumSearchHits(query, searchGenre);
    const shown = hits.slice(0, SEARCH_RENDER_LIMIT);
    const rows = shown.map(
      (album, index) =>
        `<button class="album-result" style="--i:${Math.min(index, 11)}" data-album="${esc(album.id)}"><span class="result-index">#${index + 1}</span><span class="result-cover">${cover(album)}</span><span class="result-copy"><strong>${esc(album.title)}</strong><small>${esc(album.artist)} · ${esc(genreName(album.genreId))}</small></span><em>专辑</em><i>↗</i></button>`,
    );
    html = rows.length
      ? rows.join("") + searchLimitNote(hits.length, shown.length)
      : '<div class="no-results">没有找到专辑或歌曲。</div>';
  }
  commitSearchResults(html, animate, quiet);
}

let searchResultsToken = 0;

/**
 * Swaps the result list, animating the card height so a longer or shorter list
 * never snaps the panel in one frame.
 *
 * quiet is used while typing: the rows change on every keystroke, so the
 * entrance animation and the crossfade would only flicker, but the height still
 * needs to glide.
 */
function commitSearchResults(html: string, animate: boolean, quiet: boolean) {
  const host = $("#album-results");
  if (!host) return;
  const card = host.closest<HTMLElement>(".music-panel");
  // 搜索面板高度固定，内部列表自己滚动，不再做卡片高度动画
  const fixedHeight = !!card?.classList.contains("music-search-panel");
  const reduced =
    preferences.reduced ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const token = ++searchResultsToken;

  const paint = () => {
    host.innerHTML = html;
    // A shorter list must start reading from its first row.
    if (card) card.scrollTop = 0;
  };

  const resetCard = () => {
    if (!card) return;
    card.style.transition = "none";
    card.style.height = "";
    card.style.overflow = "";
  };

  if (fixedHeight) {
    resetCard();
    host.classList.remove("is-quiet");
    if (!animate || reduced) {
      host.classList.remove("is-leaving");
      paint();
      return;
    }
    if (quiet) {
      paint();
      return;
    }
    // 高度固定，只做淡出 → 换内容 → 逐行淡入
    host.classList.add("is-leaving");
    window.setTimeout(() => {
      if (token !== searchResultsToken) return;
      paint();
      host.classList.remove("is-leaving");
    }, 90);
    return;
  }

  if (!animate || reduced) {
    resetCard();
    host.classList.remove("is-leaving", "is-quiet");
    paint();
    return;
  }

  const from = card ? card.getBoundingClientRect().height : 0;
  if (card) {
    card.style.transition = "none";
    card.style.height = from + "px";
    card.style.overflow = "hidden";
  }
  if (!quiet) {
    host.classList.remove("is-quiet");
    host.classList.add("is-leaving");
  } else {
    host.classList.add("is-quiet");
  }

  const settle = (to: number, duration: number) => {
    card!.style.transition = `height ${duration}ms cubic-bezier(0.22, 0.61, 0.36, 1)`;
    card!.style.height = to + "px";
    const done = () => {
      if (token !== searchResultsToken) return;
      card!.style.transition = "none";
      card!.style.height = "";
      card!.style.overflow = "";
      // is-quiet stays on until the next animated swap, otherwise removing it
      // here would start the entrance animation after the list already landed.
      card!.removeEventListener("transitionend", done);
    };
    card!.addEventListener("transitionend", done);
    window.setTimeout(done, duration + 80);
  };

  const swap = () => {
    if (token !== searchResultsToken) return;
    paint();
    host.classList.remove("is-leaving");
    if (!card) return;
    card.style.transition = "none";
    card.style.height = "auto";
    const to = card.getBoundingClientRect().height;
    card.style.height = from + "px";
    void card.offsetHeight;
    settle(to, quiet ? 170 : 240);
  };

  if (quiet) {
    // No fade for typing: the swap itself is the update.
    swap();
    return;
  }
  window.setTimeout(swap, 80);
}

function renderSettingsPanel() {
  settingsScroll = { appearance: 0, playback: 0, lyrics: 0, library: 0, content: 0, shortcuts: 0, about: 0 };
  libraryMainScroll = 0;
  const pages = ["appearance", "playback", "lyrics", "library", "content", "shortcuts", "about"]
    .map((id) => `<div id="settings-page-${id}" class="settings-page" role="tabpanel" aria-labelledby="settings-tab-${id}" hidden inert></div>`)
    .join("");
  $("#panel-body").innerHTML = pages +
    `<div id="settings-source-library" hidden><div id="library-settings-content"></div><section id="genre-editor-panel" hidden inert></section></div>` +
    `<div id="settings-page-display" class="settings-page" hidden style="display:none"></div>`;
  renderLibraryPanel();
  insertOnlineSettings();
  renderDisplaySettings();
  renderLyricsSourceSettings();
  renderShortcutsSettings();
  distributeSettingsSections();
  syncLyricsSettingsUI();
  selectSettingsPage(settingsPage);
  if (!genreOrderTouched) {
    genreOrderTouched = true;
    const details = document.querySelector<HTMLDetailsElement>(".genre-order-settings");
    if (details) { details.open = false; genreOrderOpen = false; }
  }
}

/** 把各来源容器里的 section 按 data-settings-group 分到对应页面。 */
function distributeSettingsSections() {
  const fallback: Record<string, SettingsPage> = { "settings-page-display": "appearance", "library-settings-content": "library" };
  for (const source of ["settings-page-display", "library-settings-content"]) {
    const root = document.getElementById(source);
    if (!root) continue;
    for (const node of [...root.children] as HTMLElement[]) {
      if (node.id === "genre-editor-panel") continue;
      const group = (node.dataset.settingsGroup || fallback[source]) as SettingsPage;
      // 独占一整页的 <details> 默认展开，否则页面上只剩一个折叠箭头
      if (node.tagName === "DETAILS") (node as HTMLDetailsElement).open = true;
      const target = document.getElementById(`settings-page-${group}`);
      if (target) target.append(node);
    }
  }
}

function selectSettingsPage(next: SettingsPage, focus = false) {
  const current = document.querySelector<HTMLElement>(`#settings-page-${settingsPage}`);
  if (current && !current.hidden) settingsScroll[settingsPage] = current.scrollTop;
  const animate = next !== settingsPage && current && !current.hidden;
  settingsPage = next;
  for (const page of ["appearance", "playback", "lyrics", "library", "content", "shortcuts", "about"] as const) {
    const selected = page === next;
    const content = document.querySelector<HTMLElement>(`#settings-page-${page}`);
    const tab = document.querySelector<HTMLButtonElement>(`#settings-tab-${page}`);
    if (content) {
      // Like the detail 01/02 tabs, replace the visible content before its
      // reveal. Keep the hidden page mounted only to preserve drafts/scroll.
      content.hidden = !selected;
      content.inert = !selected;
      content.setAttribute("aria-hidden", String(!selected));
    }
    if (tab) { tab.setAttribute("aria-selected", String(selected)); tab.tabIndex = selected ? 0 : -1; }
  }
  const content = document.querySelector<HTMLElement>(`#settings-page-${next}`);
  if (content) content.scrollTop = settingsScroll[next];
  if (animate) settingsPageTransition.reveal($("#panel-body"), preferences.reduced);
  if (focus) document.querySelector<HTMLElement>(`#settings-tab-${next}`)?.focus({ preventScroll: true });
}
function lyricsSettingsMarkup() {

  const settings = getLyricsPreferences();
  const scale = (value: number) => `${Math.round(value * 100)}%`;
  return `<section class="panel-section" data-settings-group="lyrics" id="lyrics-settings"><h3>专辑页歌词</h3>
    <p class="settings-hint">专辑详情页里那栏歌词的字体与字号。</p>
    <label class="settings-row"><span>歌词字体</span><select id="lyrics-font" aria-label="歌词字体">${LYRICS_FONT_OPTIONS.map(option => `<option value="${option.value}" ${settings.font === option.value ? "selected" : ""}>${option.label}</option>`).join("")}</select></label>
    <div id="lyrics-custom-font-row" ${settings.font === "custom" ? "" : "hidden"}><label class="field-label" for="lyrics-custom-font">本机字体名</label><input id="lyrics-custom-font" type="text" maxlength="80" value="${esc(settings.customFont)}" placeholder="例如：思源黑体、PingFang SC"><p>输入已安装的字体名称；不可用时自动使用默认黑体。</p></div>
    <label class="settings-row" for="lyrics-font-size"><span>歌词字号</span><span class="lyrics-size-control"><input id="lyrics-font-size" type="range" aria-label="歌词字号" min="${LYRICS_FONT_SIZE_MIN}" max="${LYRICS_FONT_SIZE_MAX}" step="1" value="${settings.fontSize}"><input id="lyrics-font-size-number" type="number" aria-label="歌词字号数值" min="${LYRICS_FONT_SIZE_MIN}" max="${LYRICS_FONT_SIZE_MAX}" step="1" value="${settings.fontSize}"><small>px</small></span></label>
    <label class="settings-row"><span>高亮位置</span><select id="lyrics-highlight-anchor" aria-label="歌词高亮位置"><option value="center" ${settings.highlightAnchor === "center" ? "selected" : ""}>居中跟随</option><option value="top" ${settings.highlightAnchor === "top" ? "selected" : ""}>歌名下方第一行</option></select></label>
    <p id="lyrics-font-preview" aria-label="歌词字体预览">让每一句，留在此刻。</p>
    <button type="button" class="text-button" data-action="reset-lyrics-settings">恢复歌词默认设置</button>
  </section>
  <section class="panel-section" data-settings-group="lyrics" id="lyrics-stage-settings"><h3>全屏歌词</h3>
    <p class="settings-hint">按 L 打开的全屏歌词界面；和全屏里 ⚙ 面板是同一份设置。</p>
    <label class="settings-row"><span>显示翻译</span><input id="lyrics-show-translation" type="checkbox" ${settings.showTranslation ? "checked" : ""}></label>
    <label class="settings-row"><span>显示读音</span><input id="lyrics-show-reading" type="checkbox" ${settings.showReading ? "checked" : ""}></label>
    <label class="settings-row" for="lyrics-scale-current"><span>当前句字号</span><span class="lyrics-size-control"><input id="lyrics-scale-current" type="range" min="0.6" max="1.8" step="0.05" value="${settings.currentScale}"><small id="lyrics-scale-current-value">${scale(settings.currentScale)}</small></span></label>
    <label class="settings-row" for="lyrics-scale-translation"><span>翻译 / 读音字号</span><span class="lyrics-size-control"><input id="lyrics-scale-translation" type="range" min="0.6" max="1.8" step="0.05" value="${settings.translationScale}"><small id="lyrics-scale-translation-value">${scale(settings.translationScale)}</small></span></label>
    <label class="settings-row" for="lyrics-scale-other"><span>其他句字号</span><span class="lyrics-size-control"><input id="lyrics-scale-other" type="range" min="0.6" max="1.8" step="0.05" value="${settings.otherScale}"><small id="lyrics-scale-other-value">${scale(settings.otherScale)}</small></span></label>
  </section>`;
}

function syncLyricsSettingsUI() {
  const settings = getLyricsPreferences();
  const album = document.querySelector<HTMLElement>("#lyrics-settings");
  if (album) {
    const font = album.querySelector<HTMLSelectElement>("#lyrics-font");
    if (font) font.value = settings.font;
    const customRow = album.querySelector<HTMLElement>("#lyrics-custom-font-row");
    if (customRow) customRow.hidden = settings.font !== "custom";
    const customFont = album.querySelector<HTMLInputElement>("#lyrics-custom-font");
    if (customFont) customFont.value = settings.customFont;
    const size = album.querySelector<HTMLInputElement>("#lyrics-font-size");
    if (size) size.value = String(settings.fontSize);
    const sizeNumber = album.querySelector<HTMLInputElement>("#lyrics-font-size-number");
    if (sizeNumber) sizeNumber.value = String(settings.fontSize);
    const anchor = album.querySelector<HTMLSelectElement>("#lyrics-highlight-anchor");
    if (anchor) anchor.value = settings.highlightAnchor;
    const preview = album.querySelector<HTMLElement>("#lyrics-font-preview");
    if (preview) {
      preview.style.fontFamily = lyricsFontFamily(settings);
      preview.style.fontSize = `${settings.fontSize}px`;
    }
  }
  const stage = document.querySelector<HTMLElement>("#lyrics-stage-settings");
  if (stage) {
    const translation = stage.querySelector<HTMLInputElement>("#lyrics-show-translation");
    if (translation) translation.checked = settings.showTranslation;
    const reading = stage.querySelector<HTMLInputElement>("#lyrics-show-reading");
    if (reading) reading.checked = settings.showReading;
    const values = {
      current: settings.currentScale,
      translation: settings.translationScale,
      other: settings.otherScale,
    };
    for (const key of ["current", "translation", "other"] as const) {
      const input = stage.querySelector<HTMLInputElement>("#lyrics-scale-" + key);
      if (input) input.value = String(values[key]);
      const label = document.querySelector<HTMLElement>("#lyrics-scale-" + key + "-value");
      if (label) label.textContent = Math.round(values[key] * 100) + "%";
    }
  }
}

const stopLyricsSettings = subscribeLyricsPreferences(syncLyricsSettingsUI);
const LYRIC_PROVIDER_LABELS: Record<string, string> = {
  "amll-ttml": "AMLL TTML 词库（逐字）",
  netease: "网易云音乐",
  qqmusic: "QQ音乐",
  lrclib: "LRCLIB",
  amll: "AMLL（LRCLIB 镜像）",
};

const SHORTCUT_GROUPS: { title: string; rows: [string[], string][] }[] = [
  {
    title: "全屏歌词",
    rows: [
      [["L"], "打开 / 关闭全屏歌词"],
      [["Esc"], "退出全屏歌词"],
      [["↑", "↓"], "音量 ±5%（按住 Shift 为 ±10%）"],
      [["←", "→"], "快进 / 后退 5 秒（按住 Shift 为 30 秒）"],
      [["M"], "切换歌词动画：浮现 / 滚动 / 打字机 / 叠影"],
      [["[", "]"], "歌词同步偏移：延后 / 提前 50ms"],
    ],
  },
  {
    title: "浏览曲库",
    rows: [
      [["←", "→"], "切换流派"],
      [["↑", "↓"], "切换专辑"],
      [["Enter"], "打开当前专辑"],
      [["V"], "切换缩略图模式"],
      [["/"], "打开搜索"],
      [["Esc"], "返回上一层"],
    ],
  },
  {
    title: "播放",
    rows: [
      [["Space"], "播放 / 暂停"],
      [["媒体键"], "播放 / 暂停、上一首、下一首（由桌面外壳注册）"],
      [["双击标题栏"], "最大化 / 还原窗口"],
    ],
  },
  {
    title: "设置窗口",
    rows: [
      [["←", "→"], "在设置分类之间切换"],
      [["Tab"], "在设置项之间移动焦点"],
    ],
  },
];

function renderShortcutsSettings() {
  const page = document.getElementById("settings-page-shortcuts");
  if (!page) return;
  page.innerHTML = SHORTCUT_GROUPS.map((group) => `<section class="panel-section" data-settings-group="shortcuts">
      <h3>${group.title}</h3>
      <div class="shortcut-list">
        ${group.rows.map(([keys, label]) => `<div class="shortcut-row"><span class="shortcut-keys">${keys.map((key) => `<kbd>${key}</kbd>`).join("")}</span><span class="shortcut-label">${label}</span></div>`).join("")}
      </div>
    </section>`).join("");
}

function renderLyricsSourceSettings() {
  const order = ["amll-ttml", "netease", "lrclib", "amll"];
  const enabled = new Set(preferences.lyricProviders);
  $("#settings-page-lyrics").innerHTML = `
    <section class="panel-section" id="lyric-source-settings">
      <h3>歌词来源</h3>
      <p>本地歌词来自音频内嵌标签或同名 .lrc 文件；在线歌词按下面的顺序依次匹配，都找不到时自动回到本地。AMLL TTML 词库带逐字时间轴和翻译，但只覆盖部分歌曲。</p>
      <div class="settings-row settings-row-stack"><span>可用在线渠道</span>
        <p class="lyric-provider-list lyric-provider-static">AMLL TTML 词库（逐字时间轴）· 网易云音乐 · QQ音乐 · LRCLIB · AMLL（LRCLIB 镜像）</p>
      </div>
      <p id="lyric-source-state" class="scan-status" role="status"></p>
      <button class="text-button" data-action="refresh-lyrics">重新查询当前歌曲歌词</button>
    </section>`;
}

function renderDisplaySettings() {
  $("#settings-page-display").innerHTML =
    `<section class="panel-section" data-settings-group="appearance"><h3>外观</h3><div class="theme-cards">${(["day", "night"] as Theme[]).map((t) => `<button data-theme="${t}" aria-pressed="${preferences.theme === t}" class="${t}"><i></i><strong>${themeNames[t]}</strong><span>${t === "day" ? "暖色玻璃与清透封面" : "极简星空与透光白卡"}</span></button>`).join("")}</div></section>
    ${lyricsSettingsMarkup()}
    ${qualityMarkup(renderQuality, true)}
    <section class="panel-section" data-settings-group="appearance"><h3>显示与动画</h3><label class="settings-row"><span>所有比例使用歌手网格<small>开启后所有窗口均使用歌手网格；关闭时仅竖屏使用</small></span><input type="checkbox" id="artist-grid-all-ratios" aria-label="所有比例使用歌手网格" ${preferences.artistGridAllRatios ? "checked" : ""}></label><label class="settings-row"><span>界面字号<small>调整播放器文字大小，歌词字号单独设置</small></span><select id="ui-font-size" aria-label="界面字号">${uiFontSizes.map(size => `<option value="${size}"${size === preferences.uiFontSize ? " selected" : ""}>${size}%${size === 100 ? "（默认）" : ""}</option>`).join("")}</select></label><label class="settings-row"><span>减少动态效果<small>简化镜头、文字与页签动画</small></span><input type="checkbox" id="reduced-motion" ${preferences.reduced ? "checked" : ""}></label><label class="settings-row"><span>界面动效速度<small>同步调整专辑、镜头、文字和光带；不改变歌曲播放速度</small></span><select id="motion-speed" aria-label="界面动效速度">${[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3].map(speed => `<option value="${speed}" ${preferences.motionSpeed === speed ? "selected" : ""}>${speed}×</option>`).join("")}${![0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3].includes(preferences.motionSpeed) ? `<option value="${preferences.motionSpeed}" selected>${preferences.motionSpeed}×</option>` : ""}</select></label><label class="settings-row"><span>最大帧率<small>限制场景重绘频率，不跟随显示器刷新率</small></span><select id="fps-limit" aria-label="最大帧率">${([60, 120, 144] as const).map(fps => `<option value="${fps}" ${preferences.fpsLimit === fps ? "selected" : ""}>${fps} Hz</option>`).join("")}</select></label><button class="text-button" data-action="fullscreen">切换全屏</button><button class="text-button" data-action="replay-boot">重播开场</button></section>
    <section class="panel-section" data-settings-group="playback"><h3>播放与声音</h3>
      <label class="settings-row"><span>迷你播放器<small>在桌面右下角显示播放控件。关闭后同时隐藏侧边条，不影响播放。</small></span><input type="checkbox" id="mini-player-enabled" aria-label="迷你播放器" ${preferences.miniPlayerEnabled ? "checked" : ""}></label>
      <label class="settings-row"><span>歌曲音量</span><input type="range" id="volume" aria-label="歌曲音量" min="0" max="100" value="${Math.round(preferences.volume * 100)}"><output id="volume-value" class="settings-volume-value">${Math.round(preferences.volume * 100)}%</output></label><label class="settings-row"><span>歌曲衔接<small>选择切换歌曲时的音量过渡</small></span><select id="song-fade-setting" aria-label="歌曲衔接方式"><option value="fade-out" ${preferences.songTransition === "fade-out" ? "selected" : ""}>淡出但不淡入</option><option value="fade-in-out" ${preferences.songTransition === "fade-in-out" ? "selected" : ""}>淡入淡出</option><option value="gapless" ${preferences.songTransition === "gapless" ? "selected" : ""}>无缝播放</option></select></label><label class="settings-row"><span>右上歌曲衔接按钮<small>显示当前模式，点击切换淡入淡出与无缝播放</small></span><input type="checkbox" id="show-song-transition-control" ${preferences.showSongTransitionControl ? "checked" : ""}></label><label class="settings-row"><span>界面音效<small>玻璃卡片与终端操作</small></span><input type="checkbox" id="sound-setting" ${preferences.sound ? "checked" : ""}></label><label class="settings-row"><span>音效音量</span><input type="range" id="sound-volume" aria-label="音效音量" min="0" max="100" value="${Math.round(preferences.soundVolume * 100)}"><output id="sound-volume-value" class="settings-volume-value">${Math.round(preferences.soundVolume * 100)}%</output></label><label class="settings-row"><span>氛围音乐<small>专辑开始前淡出，停止后淡入</small></span><input type="checkbox" id="bgm-setting" ${preferences.bgm ? "checked" : ""}></label><label class="settings-row"><span>氛围音乐音量</span><input type="range" id="bgm-volume" aria-label="氛围音乐音量" min="0" max="100" value="${Math.round(preferences.bgmVolume * 100)}"><output id="bgm-volume-value" class="settings-volume-value">${Math.round(preferences.bgmVolume * 100)}%</output></label><button class="text-button" data-action="sound-preview">试听界面音效</button><p>界面音效与氛围音乐通过浏览器播放，可分别调节音量。</p></section>
    <section class="panel-section" data-settings-group="playback">
      <h3>音量均衡 · ReplayGain</h3>
      <label class="settings-row"><span>均衡模式<small>按听感响度调整歌曲音量</small></span>
        <select id="gain-mode" aria-label="均衡模式">
          <option value="off" ${preferences.gainMode === "off" ? "selected" : ""}>关闭</option>
          <option value="track" ${preferences.gainMode === "track" ? "selected" : ""}>单曲均衡</option>
          <option value="album" ${preferences.gainMode === "album" ? "selected" : ""}>专辑均衡</option>
        </select></label>
      <div id="gain-options" ${preferences.gainMode === "off" ? "hidden" : ""}>
        <label class="settings-row"><span>优先均衡<small>没有响度数据时，起播前最多等待 2 秒。关闭时最多等待 0.8 秒。</small></span>
          <input id="gain-wait" type="checkbox" ${preferences.gainWait ? "checked" : ""}></label>
        <label class="settings-row"><span>防止削波<small>按采样峰值限制增益</small></span>
          <input id="gain-protect" type="checkbox" ${preferences.gainProtect ? "checked" : ""}></label>
        <label class="settings-row"><span>前置增益</span>
          <input id="gain-preamp" type="range" min="-12" max="12" step="1" value="${preferences.gainPreamp}">
          <output id="gain-value" for="gain-preamp">${preferences.gainPreamp} dB</output></label>
      </div>
      <p>混合歌单推荐单曲均衡。专辑均衡保留本地专辑内的强弱差异，在线歌曲按单曲处理。</p>
      <p>提前准备队列中的后两首。缺少可用数据时，在线分析会额外读取音频流。若起播时仍未完成，本次保持原音量，下次使用缓存。</p>
    </section>
    ${audioOutputMarkup()}
    <section class="panel-section music-about" data-settings-group="about">
      <h3>Rhine Music Windows <span>V${appVersion}</span></h3>
      <div class="about-maintainer">
        <small>Windows 版开发与维护</small>
        <a class="about-author" href="https://github.com/SkadiGu" target="_blank" rel="noopener">SkadiGu ↗</a>
        <nav aria-label="项目链接">
          <a href="https://github.com/SkadiGu/Rhine-Music-Windows" target="_blank" rel="noopener">SkadiGu/Rhine-Music-Windows ↗</a>
          <a href="https://github.com/SkadiGu/Rhine-Music-Windows/issues" target="_blank" rel="noopener">问题反馈 ↗</a>
        </nav>
      </div>
      <h4>上游项目</h4>
      <nav aria-label="上游项目">
        <a href="https://github.com/RonaldDeng/Rhine-Music-Demo" target="_blank" rel="noopener">RonaldDeng / Rhine-Music-Demo V0.6.1 ↗</a>
        <a href="https://github.com/LBEILC/RhineLabUI" target="_blank" rel="noopener">LBEILC / RhineLabUI ↗</a>
        <a href="/?original=1&scene=archive" target="_blank" rel="noopener">打开原版档案界面 ↗</a>
      </nav>
      <h4>许可与来源</h4>
      <nav aria-label="许可与来源">
        <a href="/licenses/project-mit.txt" target="_blank" rel="noopener">代码 MIT 许可 ↗</a>
        <a href="/licenses/project-notice.md" target="_blank" rel="noopener">版权与资源说明 ↗</a>
        <a href="https://github.com/SkadiGu/Rhine-Music-Windows/blob/main/docs/LYRICS.md" target="_blank" rel="noopener">在线歌词来源与许可 ↗</a>
        <a href="/fonts/MiSans-license.pdf" target="_blank" rel="noopener">MiSans 字体许可 ↗</a>
      </nav>
    </section>`;
  updateQuality();
  syncAudioOutputUI();
  syncSongTransitionControl();
  if (!audioOutputsChecked && !outputBusy) void refreshAudioOutputs(true);
}
function updateQuality() {
  renderQuality = normalizeQuality(renderQuality);
  preferences.renderQuality = renderQuality;
  scene?.setQuality(renderQuality);
  viewer?.setQuality(renderQuality);
  syncQualityUI(renderQuality);
  const summary = document.querySelector("#quality-summary");
  if (summary)
    summary.textContent = `渲染 ${renderQuality.scale}% · 像素上限 ${renderQuality.pixelRatio}× · ${renderQuality.antialias === "off" ? "原始抗锯齿" : "SMAA"}`;
  savePrefs();
}
function showGenreEditor(show: boolean) {
  const content = $("#library-settings-content"), editor = $("#genre-editor-panel");
  const page = $("#settings-page-library");
  if (show) libraryMainScroll = page.scrollTop;
  content.hidden = show; content.inert = show;
  editor.hidden = !show; editor.inert = !show;
  page.scrollTop = show ? 0 : libraryMainScroll;
  (show ? editor.querySelector<HTMLElement>("textarea") : content.querySelector<HTMLElement>('[data-action="edit-genres"]'))?.focus({ preventScroll: true });
}
async function editGenres() {
  const body = document.querySelector("#genre-editor-panel");
  if (!body) return;
  if (body.querySelector("#genre-json")) { showGenreEditor(true); return; }
  if (body.getAttribute("aria-busy") === "true") return;
  body.setAttribute("aria-busy", "true");
  try {
    const rules = await request<GenreRules>("/api/genre-rules");
    if (!body.isConnected || panel !== "settings") return;
    body.innerHTML = `<h3>流派归并规则</h3><p class="panel-intro">目录名决定默认流派列，别名不会合并目录。可用 albumOverrides 手动指定专辑所属列，不修改音乐文件。</p><label class="field-label" for="genre-json">本地流派规则</label><textarea id="genre-json" class="json-editor" spellcheck="false">${esc(JSON.stringify(rules, null, 2))}</textarea><div class="panel-actions"><button data-action="save-genres" class="primary-button">保存并应用</button><button data-action="library-settings-back" class="text-button">返回音乐库设置</button></div><p id="genre-error" role="alert"></p>`;
    if (settingsPage === "library") showGenreEditor(true);
  } catch (error) { notify((error as Error).message); }
  finally { body.setAttribute("aria-busy", "false"); }
}
function polishSelectedShelfKeys(): string[] {
  return [...document.querySelectorAll<HTMLInputElement>("[data-polish-shelf]:checked")]
    .map((input) => input.value);
}
function polishSelectedAlbumIds(): string[] {
  const shelves = polishShelves();
  const shelfKeys = new Set(polishSelectedShelfKeys());
  const albums = fullAlbums ?? library.albums;
  if (!shelves.length) return albums.map((album) => album.id);
  return albums
    .filter((album) => {
      const shelf = albumShelf(album, shelves);
      return !!shelf && shelfKeys.has(shelf.key);
    })
    .map((album) => album.id);
}
function polishOptionsSummary(): void {
  const summary = document.querySelector<HTMLElement>("#polish-options-summary small");
  if (!summary) return;
  summary.textContent = `${polishSelectedShelfKeys().length}/${polishShelves().length} 个文件夹`;
}
function savePolishSelection(): void {
  preferences.polishShelfKeys = polishSelectedShelfKeys();
  save(preferencesKey, preferences);
  polishOptionsSummary();
}
async function stopPolish(): Promise<void> {
  if (!library.polish?.running) return;
  try {
    const next = await request<MusicLibrary>("/api/library/polish/stop", {});
    await receiveLibrary(next);
    notify("正在终止补全…");
  } catch (error) {
    notify((error as Error).message);
  }
}
async function polishLibrary() {
  if (library.polish?.running) return;
  const albumIds = polishSelectedAlbumIds();
  if (!albumIds.length) { notify("请选择需要补全的文件夹。"); return; }
  try {
    await request("/api/library/polish", {
      ...(albumIds.length === (fullAlbums ?? library.albums).length ? {} : { albumIds }),
      recheckComplete: preferences.polishRecheckComplete === true,
    });
    notify("开始补全资料：先核对标签，再补在线信息，可以继续听歌。");
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => void loadLibrary(), 800);
  } catch (error) {
    notify((error as Error).message);
  }
}

function renderPolishStatus() {
  const el = document.querySelector("#polish-status");
  const progress = document.querySelector<HTMLProgressElement>("#polish-progress");
  if (!el) return;
  const state = library.polish;
  const online = library.enrich;
  const stop = document.querySelector<HTMLButtonElement>("#polish-stop");
  if (stop) {
    stop.hidden = !state?.running;
    stop.disabled = !!state?.stopping;
    stop.textContent = state?.stopping ? "正在暂停…" : "终止补全";
  }
  if (progress) {
    const showProgress = !!state?.running || !!online?.running;
    progress.hidden = !showProgress;
    if (showProgress) {
      const total = online?.total ?? 0;
      const completed = online?.completed ?? 0;
      progress.max = Math.max(1, total);
      progress.value = Math.min(total || 1, completed);
    }
  }
  if (!state) {
    el.textContent = "";
    return;
  }
  if (state.running) {
    if (online?.running && online.total) {
      el.textContent = `正在补在线流派和制作信息 · ${online.completed}/${online.total}`;
    } else {
      const parts = [state.stage === "online" ? "正在补在线流派和制作信息" : "正在核对标签"];
      if (state.checked) parts.push(`已核对 ${state.checked} 首`);
      if (state.updated) parts.push(`修正 ${state.updated} 首`);
      el.textContent = parts.join(" · ") + "…";
    }
    return;
  }
  if (state.error) {
    el.textContent = `补全失败：${state.error}`;
    return;
  }
  if (state.stopped) {
    el.textContent = `已终止 · 核对 ${state.checked ?? 0} 首 · 补全 ${state.onlineCompleted ?? 0} 张专辑`;
    return;
  }
  const done = [`核对 ${state.checked ?? 0} 首`, `修正 ${state.updated ?? 0} 首`, `补全 ${state.onlineCompleted ?? 0} 张专辑`];
  el.textContent = `上次补全：${done.join(" · ")}`;
}

/** 扫描性能：1 / 2 / 4 个解析线程。 */
async function setAutoScanOnStart(value: boolean): Promise<void> {
  try {
    await request("/api/config", { autoScanOnStart: value });
    library.autoScanOnStart = value;
    notify(value ? "启动时会检查曲库（索引较新时跳过）" : "启动时不再自动扫描");
    renderSettingsPanel();
  } catch (error) {
    notify((error as Error).message);
  }
}

async function setScanWorkers(value: number): Promise<void> {
  if (![1, 2, 4].includes(value)) return;
  try {
    await request("/api/config", { scanWorkers: value });
    library.scanWorkers = value;
    notify(`扫描性能已设为${value === 1 ? "省电" : value === 2 ? "均衡" : "全力"}（${value} 个线程）`);
    renderSettingsPanel();
  } catch (error) {
    notify((error as Error).message);
  }
}

/** 暂停当前扫描：服务端保留已扫到的曲目，之后可以继续。 */
async function stopScan(): Promise<void> {
  try {
    notify("正在暂停扫描…");
    await request("/api/library/scan/stop", {});
    await loadLibrary(true);
  } catch (error) {
    notify((error as Error).message);
  }
}

async function scan(saveRoots = false, mode: "quick" | "check" | "rebuild" = "quick") {
  if (scanSubmitting || library.scan.running) return;
  scanSubmitting = true;
  ++libraryStateVersion;
  try {
    const roots = saveRoots
      ? $<HTMLTextAreaElement>("#music-roots")
          .value.split("\n")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    const state = await request<MusicLibraryState>("/api/library/scan?view=state", roots ? { roots, mode: "check" } : { mode });
    ++libraryStateVersion;
    notify(state.scan.running ? "正在同步音乐库，已有专辑可以继续浏览。" : "音乐库已同步。");
    library.scan = state.scan;
    updateStatus();
    updateScanStatus();
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => void loadLibrary(), 600);
  } catch (error) {
    notify((error as Error).message);
  } finally {
    scanSubmitting = false;
  }
}
async function enrich(one = false) {
  if (demo) return;
  const albumIds = one ? [currentAlbum()!.id] : polishSelectedAlbumIds();
  if (!albumIds.length) { notify("请选择需要补全的文件夹。"); return; }
  try {
    await request(
      "/api/library/enrich",
      { ...(one || albumIds.length !== (fullAlbums ?? library.albums).length ? { albumIds } : {}), recheckComplete: preferences.polishRecheckComplete === true, includeIntroduction: preferences.polishIncludeIntroduction === true },
    );
    notify("已开始补充流派和制作资料，结果将缓存在本机。");
    await loadLibrary();
  } catch (error) {
    notify((error as Error).message);
  }
}
async function queryIntroductions(one = false) {
  const album = currentAlbum();
  if (demo || !library.albums.length || (one && !album)) return;
  if (introductionsStarting || library.introductions?.running) {
    notify("专辑介绍正在查询，可在设置的「音乐库设置」中查看进度。");
    return;
  }
  introductionsStarting = true;
  introductionRequestError = "";
  updateIntroductionStatus();
  try {
    const next = await request<MusicLibrary>("/api/library/introductions", {
      ...(one ? { albumIds: [album!.id] } : {}),
      force: true,
    });
    // A GET started before this accepted job must not restore an older snapshot.
    libraryStateVersion++;
    apiAvailable = true;
    await receiveLibrary(next);
    const job = next.introductions;
    notify(
      job?.running
        ? `${one ? "这张专辑" : "音乐库"}的介绍查询已开始，可在设置的「音乐库设置」中查看进度。`
        : job?.error ||
            (job && job.total > 0
              ? `专辑介绍查询完成：更新 ${job.updated} 张，未找到可靠资料 ${job.notFound} 张，查询失败 ${job.failed} 张。`
              : "当前没有需要查询的专辑。"),
    );
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => void loadLibrary(), 800);
  } catch (error) {
    introductionRequestError = (error as Error).message;
    notify(introductionRequestError);
  } finally {
    introductionsStarting = false;
    updateIntroductionStatus();
  }
}
async function queryCredits(one = false, force = false) {
  const album = currentAlbum();
  if (demo || !library.albums.length || (one && !album)) return;
  if (creditsStarting || library.credits?.running) return;
  if (one && creditsCoolingDown(album!)) {
    notify(creditsAlbumStatus(album!));
    return;
  }
  creditsStarting = true;
  creditsRequestError = "";
  creditsRequestAlbumId = one ? album!.id : undefined;
  updateCreditsStatus();
  try {
    const next = await request<MusicLibrary>("/api/library/credits", {
      ...(one ? { albumIds: [album!.id] } : {}),
      force,
    });
    ++libraryStateVersion;
    apiAvailable = true;
    const previousRunning = library.credits?.running;
    await receiveLibrary(next);
    if (next.credits?.running)
      notify(`${one ? "这张专辑" : "音乐库"}的制作信息查询已开始，完成后自动显示；已有资料仍可阅读。`);
    else if (!previousRunning && next.credits)
      notify(creditsRunSummary(next.credits));
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => void loadLibrary(), 800);
  } catch (error) {
    creditsRequestError = (error as Error).message;
    notify(`无法开始制作信息查询：${creditsRequestError}`);
  } finally {
    creditsStarting = false;
    updateCreditsStatus();
  }
}
/** 手动播放不受播放范围限制：范围外的歌排到队首先播完，之后自动切歌回到范围内。
 *  播放范围只约束"自动切下一首"，不该拦下用户主动点的那一首。 */
function playbackQueueFor(track: MusicTrack | undefined, albumTracks: readonly MusicTrack[]): MusicTrack[] {
  if (sourceMode === "local" && lazyLibraryActive && !liteIndexLoaded) {
    void ensureLiteIndex().then(() => {
      if (liteIndexLoaded && sourceMode === "local" && playerState.currentTrack?.id === track?.id)
        applyPlayScopeToQueue();
    });
    return track && !albumTracks.includes(track) ? [track, ...albumTracks] : [...albumTracks];
  }
  const scoped = scopedTracks(library.albums, readPlayScope());
  const base: MusicTrack[] = scoped.length ? scoped : [...albumTracks];
  if (!track) return base;
  return queueForSelectedTrack(base, track);
}
/** 应用内编辑专辑信息：直接在原地把标题 / 歌手 / 年份变成输入框。 */
let albumEditOpen = false;

function openAlbumEditor() {
  if (albumEditOpen) {
    void saveAlbumEdit();
    return;
  }
  startAlbumEdit();
}

function startAlbumEdit() {
  const album = currentAlbum();
  const article = document.querySelector<HTMLElement>("#album-detail-content");
  if (!album || !article || albumEditOpen) return;

  const titleNode = article.querySelector<HTMLElement>("h1");
  const artistNode = article.querySelector<HTMLElement>(".detail-artist");
  const yearFact = [...article.querySelectorAll<HTMLElement>(".album-facts > div")]
    .find((node) => node.querySelector("small")?.textContent?.includes("发行年份"));
  const yearNode = yearFact?.querySelector<HTMLElement>("span");
  if (!titleNode || !artistNode) return;

  albumEditOpen = true;
  article.classList.add("is-editing");

  const title = document.createElement("input");
  title.className = "album-edit-input album-edit-title";
  title.value = album.title;
  title.maxLength = 120;
  title.setAttribute("aria-label", "专辑名");
  titleNode.replaceChildren(title);

  const artist = document.createElement("input");
  artist.className = "album-edit-input album-edit-artist";
  artist.value = album.artist;
  artist.maxLength = 120;
  artist.setAttribute("aria-label", "歌手");
  artistNode.replaceChildren(artist);

  let year: HTMLInputElement | undefined;
  if (yearNode) {
    year = document.createElement("input");
    year.className = "album-edit-input album-edit-year";
    year.type = "number";
    year.min = "1900";
    year.max = "2100";
    year.value = album.year ? String(album.year) : "";
    year.setAttribute("aria-label", "发行年份");
    yearNode.replaceChildren(year);
  }

  const editorButton = document.querySelector<HTMLButtonElement>('[data-action="edit-album"]');
  if (editorButton) {
    editorButton.textContent = "保存";
    editorButton.classList.add("is-active");
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "取消";
    cancel.dataset.action = "cancel-album-edit";
    cancel.className = "album-edit-cancel";
    editorButton.after(cancel);
  }

  title.focus({ preventScroll: true });
  title.setSelectionRange(title.value.length, title.value.length);
  for (const input of [title, artist, year]) {
    input?.addEventListener("keydown", (event) => {
      if (event.key === "Enter") { event.preventDefault(); void saveAlbumEdit(); }
      if (event.key === "Escape") { event.preventDefault(); cancelAlbumEdit(); }
    });
  }
}

function endAlbumEdit() {
  albumEditOpen = false;
  document.querySelector<HTMLElement>(" #album-detail-content")?.classList.remove("is-editing");
  const editorButton = document.querySelector<HTMLButtonElement>('[data-action="edit-album"]');
  if (editorButton) {
    editorButton.textContent = "编辑";
    editorButton.classList.remove("is-active");
  }
  document.querySelector("[data-action='cancel-album-edit']")?.remove();
}

function cancelAlbumEdit() {
  endAlbumEdit();
  renderDetail(true);
}

async function saveAlbumEdit() {
  const album = currentAlbum();
  const article = document.querySelector<HTMLElement>("#album-detail-content");
  if (!album || !article || !albumEditOpen) return;
  const title = article.querySelector<HTMLInputElement>(".album-edit-title")?.value.trim() ?? "";
  const artist = article.querySelector<HTMLInputElement>(".album-edit-artist")?.value.trim() ?? "";
  const year = article.querySelector<HTMLInputElement>(".album-edit-year")?.value.trim() ?? "";
  try {
    const response = await fetch("/api/library/album-meta", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ albumId: album.id, title, artist, year }),
    });
    if (!response.ok) throw new Error(`保存失败（HTTP ${response.status}）`);
    endAlbumEdit();
    notify("专辑信息已更新");
    await loadLibrary(true);
    if (mode === "detail") renderDetail(true);
  } catch (error) {
    notify((error as Error).message);
  }
}

function playAlbum(id?: string) {
  const a = currentAlbum();
  if (!a?.tracks.length || a.offline) return;
  // The queue is the whole library in shelf order: an album plays like a track
  // on a playlist instead of stopping after its last song.
  const track = (id ? a.tracks.find((item) => item.id === id) : undefined) ?? a.tracks[0];
  void player.play(track.id, playbackQueueFor(track, a.tracks));
}

function playLyricsTrack(id: string) {
  // A continuously followed lyric may belong to another album than the one
  // left open for browsing. Resume its own queue without moving that selection.
  const found = lookupTrack(id);
  if (found && !found.album.offline) {
    void player.play(id, playbackQueueFor(found.track, found.album.tracks));
  }
}

document.addEventListener("click", (e) => {
  if (boot?.active) return;
  // 歌单里的曲目行：点行 = 播放，右侧箭头 = 定位（箭头在下面的分发里处理）
  const playlistRow = (e.target as HTMLElement).closest<HTMLElement>("[data-playlist-track]");
  if (playlistRow && !(e.target as HTMLElement).closest("[data-playlist-locate], [data-playlist-remove]")) {
    e.preventDefault();
    playPlaylistTrack(playlistRow.dataset.playlistTrack ?? "");
    return;
  }
  const rowPlaylistHit = (e.target as HTMLElement).closest<HTMLElement>("[data-track-playlist]");
  if (rowPlaylistHit) {
    e.preventDefault();
    e.stopPropagation();
    openPlaylistPicker(rowPlaylistHit.dataset.trackPlaylist ?? "");
    return;
  }
  const queueNextHit = (e.target as HTMLElement).closest<HTMLElement>("[data-track-next]");
  if (queueNextHit) {
    e.preventDefault();
    e.stopPropagation();
    queueTrackNext(queueNextHit.dataset.trackNext ?? "");
    return;
  }
  const target = (e.target as HTMLElement).closest<HTMLElement>(
    "button, [data-action], [data-album]",
  );
  if (!target) return;
  if (target.dataset.detailView === "info" || target.dataset.detailView === "lyrics") {
    setDetailView(target.dataset.detailView);
    return;
  }
  if (target.dataset.overviewArtist !== undefined) {
    selectOverviewArtist(target.dataset.overviewArtist);
    return;
  }
  if (target.dataset.overviewLane !== undefined) {
    const lane = Number(target.dataset.overviewLane);
    if (selectOverviewColumn(lane)) overviewUI.expand(lane);
    return;
  }
  if (target.dataset.overviewEnterLane !== undefined) {
    const lane = Number(target.dataset.overviewEnterLane);
    if (!overviewUI.canEnter(lane)) return;
    // The name already focuses the column. The arrow only returns to near
    // view, retaining any in-flight selection and never opening album details.
    if (selectOverviewColumn(lane)) setOverview(false);
    return;
  }
  if (target.dataset.action === "dismiss-panel" && e.target !== target) return;
  if (target.dataset.action === "cancel-album-edit") {
    cancelAlbumEdit();
    return;
  }
  if (target.dataset.action === "refresh-lyrics") {
    const track = playerState?.currentTrack;
    if (!track) {
      notify("先播放一首歌再重新查询歌词。");
      return;
    }
    const status = $("#lyric-source-state");
    if (status) status.textContent = "正在重新查询歌词…";
    void fetch(`/api/lyrics/${encodeURIComponent(track.id)}?source=${preferences.lyricSource}${preferences.lyricProviders.length ? `&providers=${preferences.lyricProviders.join(",")}` : ""}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ online: true }),
    })
      .then((response) => response.json())
      .then((result) => {
        const name = result?.source?.name || "未知来源";
        const kind = result?.source?.kind === "online" ? "在线" : result?.source?.kind === "embedded" ? "内嵌" : "本地文件";
        const words = Array.isArray(result?.lines) ? result.lines.filter((line: { words?: unknown[] }) => line.words?.length).length : 0;
        if (status) status.textContent = `当前来源：${kind} · ${name}${words ? `（${words} 行逐字）` : "（无逐字时间轴）"}`;
      })
      .catch(() => {
        if (status) status.textContent = "查询失败，请检查网络。";
      });
    return;
  }
  if (target.dataset.action === "lyric-stage") {
    openLyricStage();
    return;
  }
  if (target.dataset.action === "copy-folder") {
    const path = target.closest(".album-location")?.querySelector<HTMLElement>(".album-location-path");
    if (!path?.textContent) return;
    const selectPath = () => {
      if (!path.isConnected) return;
      window.getSelection()?.selectAllChildren(path);
      notify("已选中路径，请按 Ctrl+C 复制");
    };
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(path.textContent).then(() => notify("已复制本地路径"), selectPath);
    } else selectPath();
    return;
  }
  if (target.dataset.action === "edit-album") {
    openAlbumEditor();
    return;
  }
  if (target.dataset.action === "open-library") {
    if (sourceMode !== "local") return;
    libraryDrawer.toggle();
    return;
  }
  if (target.dataset.theme) {
    setTheme(target.dataset.theme as Theme);
    return;
  }
  const playlistAdd = (e.target as HTMLElement).closest<HTMLElement>("[data-add-to-playlist]");
  if (playlistAdd) {
    e.preventDefault();
    e.stopPropagation();
    openPlaylistPicker(playlistAdd.dataset.addToPlaylist ?? "");
    return;
  }
  if (target.dataset.playlistNew !== undefined) {
    void promptPlaylistName("新建歌单", "", async (name) => {
      const created = await createPlaylist(name);
      playlistCache = [...playlistCache, created];
      closePlaylistOverlay();
      activePlaylistId = created.id;
      notify(`已新建歌单《${created.name}》`);
      renderSearchResults(false);
    });
    return;
  }
  if (target.dataset.playlistOpen) {
    activePlaylistId = target.dataset.playlistOpen;
    renderSearchResults();
    return;
  }
  if (target.dataset.playlistBack !== undefined) {
    activePlaylistId = "";
    renderSearchResults();
    return;
  }
  if (target.dataset.playlistPlay) {
    e.stopPropagation();
    playPlaylist(target.dataset.playlistPlay);
    return;
  }
  if (target.dataset.playlistRename) {
    const playlist = playlistCache.find((item) => item.id === target.dataset.playlistRename);
    if (playlist) {
      void promptPlaylistName("重命名歌单", playlist.name, async (name) => {
        const updated = await renamePlaylist(playlist.id, name);
        playlistCache = playlistCache.map((item) => (item.id === updated.id ? updated : item));
        closePlaylistOverlay();
        renderSearchResults(false);
      });
    }
    return;
  }
  if (target.dataset.playlistDelete) {
    const playlist = playlistCache.find((item) => item.id === target.dataset.playlistDelete);
    if (!playlist) return;
    showPlaylistOverlay(
      playlistConfirm(`删除《${playlist.name}》？`, {
        confirm: () => {
          void deletePlaylist(playlist.id)
            .then(() => {
              playlistCache = playlistCache.filter((item) => item.id !== playlist.id);
              activePlaylistId = "";
              closePlaylistOverlay();
              notify(`已删除歌单《${playlist.name}》`);
              renderSearchResults(false);
            })
            .catch((error) => notify((error as Error).message));
        },
        close: closePlaylistOverlay,
      }),
    );
    return;
  }
  if (target.dataset.playlistLocate) {
    e.stopPropagation();
    locatePlaylistTrack(target.dataset.playlistLocate);
    return;
  }
  if (target.dataset.playlistAdd) {
    openAddTracksDialog(target.dataset.playlistAdd);
    return;
  }
  if (target.dataset.playlistRemove) {
    e.stopPropagation();
    const trackId = target.dataset.playlistRemove;
    const playlist = playlistCache.find((item) => item.id === activePlaylistId);
    if (playlist && trackId) {
      void removeTrackFromPlaylist(playlist.id, trackId)
        .then((updated) => {
          playlistCache = playlistCache.map((item) => (item.id === updated.id ? updated : item));
          renderSearchResults(false);
        })
        .catch((error) => notify((error as Error).message));
    }
    return;
  }
  if (target.dataset.track) {
    playAlbum(target.dataset.track);
    return;
  }
  if (target.dataset.select) {
    const rulerStep = Number(target.dataset.rulerStep);
    select(Number(target.dataset.select),
      target.dataset.rulerStep !== undefined && Number.isInteger(rulerStep)
        ? { axis: "row", direction: rulerStep } : undefined);
    return;
  }
  if (target.dataset.album) {
    const sameAlbum = mode === "detail" && currentAlbum()?.id === target.dataset.album;
    // 已经在这张专辑的详情里：只定位曲目，不要退出再重进
    revealAlbum(
      target.dataset.album,
      target.dataset.searchTrack,
      sameAlbum ? { reuseOpenAlbum: true } : {},
    );
    return;
  }
  if (target.dataset.settingsTab) {
    selectSettingsPage(target.dataset.settingsTab as SettingsPage);
    return;
  }
  if (target.dataset.tab) {
    setTab(target.dataset.tab as "tracks" | "about");
    return;
  }
  if (target.dataset.searchMode) {
    const next = target.dataset.searchMode;
    searchMode = next === "album" || next === "playlist" ? next : "song";
    activePlaylistId = "";
    try {
      localStorage.setItem(catalog ? "rhine.onlineSearchMode" : "rhine.searchMode", searchMode);
    } catch {
      // preferences are a convenience only
    }
    if (searchMode === "playlist") void ensurePlaylists(true);
    // 歌单模式没有搜索框和流派筛选，整块重绘；这里补一个淡出淡入，避免硬切
    const body = $("#panel-body");
    const reducedMotion =
      preferences.reduced || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!body || reducedMotion) {
      renderSearchPanel();
      return;
    }
    body.style.transition = "opacity 110ms ease";
    body.style.opacity = "0";
    window.setTimeout(() => {
      renderSearchPanel();
      body.style.opacity = "1";
    }, 100);
    return;
  }
  if (target.dataset.filter !== undefined) {
    searchGenre = target.dataset.filter;
    document
      .querySelectorAll("[data-filter]")
      .forEach((b) =>
        b.classList.toggle(
          "active",
          (b as HTMLElement).dataset.filter === searchGenre,
        ),
      );
    renderSearchResults();
    return;
  }
  const action = target.dataset.action;
  if (["library", "search", "settings"].includes(action || "")) {
    searchGenre = "";
    openPanel(action as Panel);
    return;
  }
  switch (action) {
    case "refresh-output":
      void refreshAudioOutputs();
      break;
    case "overview-return":
      setOverview(false);
      break;
    case "overview":
      setOverview(!overview);
      break;
    case "replay-boot":
      closePanel(() => { setOverview(false, false); boot?.replay(); });
      break;
    case "locate-playing": {
      const track = playerState.currentTrack;
      if (track && externalAlbums.has(track)) openLyricStage();
      else if (track) revealAlbum(track.albumId, track.id, { reuseOpenAlbum: true });
      break;
    }
    case "close-panel":
    case "dismiss-panel":
      closePanel();
      break;
    case "open":
      setMode("detail");
      break;
    case "back":
      setMode("archive");
      break;
    case "model-viewer":
      // Temporarily unavailable for the simplified CD shell (no inner assembly).
      break;
    case "sound-preview":
      effects.play("page-open");
      break;
    case "fullscreen":
      if (desktopFullscreen("fullscreen")) break;
      void (
        document.fullscreenElement
          ? document.exitFullscreen()
          : document.documentElement.requestFullscreen()
      ).catch(() => notify("当前浏览器无法进入全屏。"));
      break;

    case "prev":
      stepAlbum(-1);
      break;
    case "next":
      stepAlbum(1);
      break;
    case "genre-prev":
      stepGenre(-1);
      break;
    case "genre-next":
      stepGenre(1);
      break;
    case "genres":
      openPanel("search");
      break;
    case "play-pause":
      playerState.currentTrack && !playerState.error ? void player.toggle() : playAlbum();
      break;
    case "song-transition":
      toggleSongTransition();
      break;
    case "stop":
      if (lyricStage?.active) closeLyricStage();
      if (queueOpen) setQueueOpen(false);
      scopePop.hidden = true;
      scopeButton.setAttribute("aria-expanded", "false");
      closeQualityMenu();
      seekDragging = false;
      followedAlbumId = preserveShelfFor = "";
      player.stop({ clearCurrent: true });
      break;
    case "scan":
      void scan(true);
      break;
    case "split-folders":
      void openShelfDialog();
      break;
    case "online-login": {
      const mode = target.dataset.mode === "netease" ? "netease" : "qq";
      void startOnlineLogin(mode);
      break;
    }
    case "online-logout": {
      const mode = target.dataset.mode === "netease" ? "netease" : "qq";
      void logoutOnlineAccount(mode);
      break;
    }
    case "stop-scan":
      void stopScan();
      break;
    case "resume-scan":
      void scan();
      break;
    case "polish-shelf-all":
    case "polish-shelf-none": {
      const checked = action === "polish-shelf-all";
      document.querySelectorAll<HTMLInputElement>("[data-polish-shelf]").forEach((input) => {
        input.checked = checked;
      });
      savePolishSelection();
      break;
    }
    case "polish-library":
      void polishLibrary();
      break;
    case "polish-stop":
      void stopPolish();
      break;
    case "rebuild-library":
      if (window.confirm("将重新读取全部音乐文件的标签和封面，大型曲库可能耗时很长。只需同步变化时请使用“检查音乐库”。确定完整重建？"))
        void scan(false, "rebuild");
      break;
    case "rescan":
      void scan(false, "check");
      break;
    case "sync-library":
      if (library.scan.running) void stopScan();
      else void scan();
      break;
    case "credits-album":
      void queryCredits(true);
      break;
    case "credits-retry":
      void queryCredits(true, true);
      break;
    case "credits-library":
      void queryCredits();
      break;
    case "enrich-library":
      void enrich();
      break;
    case "introduction-album":
      void queryIntroductions(true);
      break;
    case "introduction-ai":
      openPanel("library");
      showGenreEditor(false);
      $<HTMLDetailsElement>("#introduction-ai-details").open = true;
      introductionExchange?.focusSelected();
      break;
    case "introductions-library":
      void queryIntroductions();
      break;
    case "library-settings-back":
      showGenreEditor(false);
      break;
    case "edit-genres":
      void editGenres();
      break;
    case "genre-order-up":
      if (target.dataset.genre) moveGenreOrder(target.dataset.genre, -1);
      break;
    case "genre-order-down":
      if (target.dataset.genre) moveGenreOrder(target.dataset.genre, 1);
      break;
    case "save-online":
      void (async () => {
        try {
          await request("/api/config", {
            musicBrainzContact:
              $<HTMLInputElement>("#metadata-contact").value.trim(),
            onlineEnabled: $<HTMLInputElement>("#online-enabled").checked,
          });
          notify("资料库设置已保存。可以开始补充专辑资料。");
        } catch (error) {
          notify((error as Error).message);
        }
      })();
      break;
    case "save-genres":
      void (async () => {
        const editor = $<HTMLTextAreaElement>("#genre-json");
        try {
          const body = JSON.parse(editor.value);
          await request("/api/genre-rules", body);
          await loadLibrary(true);
          notify("分类规则已保存并应用。");
          if (editor.isConnected && panel === "settings") {
            showGenreEditor(false);
            $("#genre-editor-panel").replaceChildren();
          }
        } catch (error) {
          const errorNode = document.querySelector("#genre-error");
          if (editor.isConnected && errorNode)
            errorNode.textContent = (error as Error).message;
          else notify((error as Error).message);
        }
      })();
      break;
    case "reset-lyrics-settings":
      updateLyricsPreferences({ ...DEFAULT_LYRICS_PREFERENCES });
      break;
    case "demo":
      demo = true;
      closePanel(() => void applyLibrary());
      break;
  }
});
document.addEventListener("input", (e) => {
  const el = e.target as HTMLInputElement;
  if (el.id === "lyrics-show-translation") updateLyricsPreferences({ showTranslation: el.checked });
  if (el.id === "lyrics-show-reading") updateLyricsPreferences({ showReading: el.checked });
  if (el.id === "lyrics-scale-current") updateLyricsPreferences({ currentScale: Number(el.value) });
  if (el.id === "lyrics-scale-translation") updateLyricsPreferences({ translationScale: Number(el.value) });
  if (el.id === "lyrics-scale-other") updateLyricsPreferences({ otherScale: Number(el.value) });
  if (el.id.startsWith("lyrics-scale-") && !el.id.endsWith("-value")) {
    const label = document.querySelector<HTMLElement>(`${el.id}-value`);
    if (label) label.textContent = `${Math.round(Number(el.value) * 100)}%`;
  }
  if (el.id === "lyrics-font-size" || el.id === "lyrics-font-size-number") {
    const value = Number(el.value);
    if (el.value && Number.isFinite(value) && value >= LYRICS_FONT_SIZE_MIN && value <= LYRICS_FONT_SIZE_MAX) updateLyricsPreferences({ fontSize: value });
  }
  if (el.dataset.quality && el.type === "range") {
    renderQuality = normalizeQuality({
      ...renderQuality,
      [el.dataset.quality]: Number(el.value),
    });
    updateQuality();
  }
  if (el.id === "bgm-volume") {
    preferences.bgmVolume = Number(el.value) / 100;
    player.setBgmVolume(preferences.bgmVolume);
    const valueLabel = document.querySelector<HTMLElement>("#bgm-volume-value");
    if (valueLabel) valueLabel.textContent = `${Math.round(preferences.bgmVolume * 100)}%`;
    savePrefs();
  }
  if (el.id === "sound-volume") {
    preferences.soundVolume = Number(el.value) / 100;
    effects.configure({
      sound: preferences.sound,
      music: false,
      soundVolume: preferences.soundVolume,
      musicVolume: 0,
    });
    const valueLabel = document.querySelector<HTMLElement>("#sound-volume-value");
    if (valueLabel) valueLabel.textContent = `${Math.round(preferences.soundVolume * 100)}%`;
    savePrefs();
  }
  if (el.id === "album-search") renderSearchResults(true, true);
  if (el.id === "gain-preamp") {
    preferences.gainPreamp = Number(el.value);
    $("#gain-value").textContent = el.value + " dB";
    syncReplayGain();
    savePrefs();
  }
  if (el.id === "volume") {
    preferences.volume = Number(el.value) / 100;
    player.setVolume(preferences.volume);
    const valueLabel = document.querySelector<HTMLElement>("#volume-value");
    if (valueLabel) valueLabel.textContent = `${Math.round(preferences.volume * 100)}%`;
    savePrefs();
  }
});
document.addEventListener("toggle", (event) => {
  const target = event.target as HTMLDetailsElement;
  if (target.matches(".genre-order-settings")) {
    genreOrderOpen = target.open;
    return;
  }
  if (!target.matches(".polish-options")) return;
  const toggle = target.querySelector(".polish-toggle");
  if (toggle) toggle.textContent = target.open ? "收起" : "展开";
}, true);
document.addEventListener("change", (e) => {
  const el = e.target as HTMLInputElement;
  if (el.id === "gain-mode" || el.id === "gain-protect" || el.id === "gain-wait") {
    preferences.gainWait = $<HTMLInputElement>("#gain-wait").checked;
    preferences.gainMode = $<HTMLSelectElement>("#gain-mode").value as typeof preferences.gainMode;
    preferences.gainProtect = $<HTMLInputElement>("#gain-protect").checked;
    $("#gain-options").hidden = preferences.gainMode === "off";
    syncReplayGain();
    savePrefs();
    return;
  }
  const switchMode = el.dataset.onlineSwitch;
  if (switchMode === "qq" || switchMode === "netease") {
    void switchOnlineAccount(switchMode, el.value);
    return;
  }
  if (el.id === "ui-font-size") {
    applyUiFontSize(Number(el.value));
    savePrefs();
    window.dispatchEvent(new Event("resize"));
    return;
  }
  if (el.id === "fps-limit") {
    const value = Number(el.value);
    if (value === 60 || value === 120 || value === 144) {
      preferences.fpsLimit = value;
      targetFps = value;
      frameAccumulator = 0;
      savePrefs();
    }
    return;
  }
  if (el.dataset.polishShelf !== undefined) { savePolishSelection(); return; }
  if (el.id === "polish-recheck") {
    preferences.polishRecheckComplete = el.checked;
    savePrefs();
    return;
  }
  if (el.id === "lyrics-font") updateLyricsPreferences({ font: el.value as LyricsFont });
  if (el.id === "lyrics-font-size-number") {
    if (el.value) updateLyricsPreferences({ fontSize: Number(el.value) });
    syncLyricsSettingsUI();
  }
  if (el.id === "lyrics-custom-font") {
    const name = sanitizeLyricsCustomFont(el.value);
    if (el.value.trim() && !name) {
      el.setAttribute("aria-invalid", "true");
      notify("请输入单个本机字体名称，不包含网址或样式代码。");
    } else {
      el.removeAttribute("aria-invalid");
      updateLyricsPreferences({ customFont: name });
      el.value = name;
    }
  }
  if (el.id === "lyrics-highlight-anchor") updateLyricsPreferences({ highlightAnchor: el.value === "top" ? "top" : "center" });
  if (el.id === "audio-backend") {
    const device = $<HTMLSelectElement>("#audio-device").value || "default";
    void changeAudioOutput(el.value === "browser" ? "browser" : "coreaudio", (el.value === "exclusive" ? "exclusive:" : "") + device);
  }
  if (el.id === "audio-device") void changeAudioOutput(playerState.backend, (playerState.outputDeviceId.startsWith("exclusive:") ? "exclusive:" : "") + el.value);
  if (el.id === "music-sort" && ["genre", "artist", "album"].includes(el.value)) {
    if (preferences.sortMode === el.value) return;
    preferences.sortMode = el.value as MusicSortMode;
    savePrefs();
    location.reload();
    return;
  }
  if (el.id === "scan-workers") {
    void setScanWorkers(Number(el.value));
    return;
  }
  if (el.id === "watch-library") {
    const enabled = el.checked;
    void request("/api/config", { watchLibrary: enabled }).then(() => {
      library.watchLibrary = enabled;
      if (enabled) void scan(false, "check");
    }).catch((error) => { el.checked = !enabled; notify(error.message); });
    return;
  }
  if (el.id === "auto-scan-start") {
    void setAutoScanOnStart(el.checked);
    return;
  }
  if (el.id === "music-array-mode") {
    preferences.arrayMode = normalizeMusicArrayMode(el.value);
    scene?.setMusicArrayMode(preferences.arrayMode);
    stage.dataset.arrayMode = preferences.arrayMode;
    updateSelection();
    savePrefs();
  }
  if (el.id === "remember-column-position") {
    preferences.rememberColumnPosition = el.checked;
    // Changing this preference never navigates or changes playback. Re-enabling
    // starts with the current album while other columns retain their session memory.
    if (el.checked && records[selected]) columnMemory.set(
      archiveColumns[fileLocation(selected).lane], records[selected].id,
    );
    savePrefs();
  }
  if (el.id === "artist-grid-all-ratios") {
    preferences.artistGridAllRatios = el.checked;
    updateOverview(0);
    savePrefs();
  }
  if (el.id === "quality-preset") {
    preferences.quality = el.value as QualityPreset;
    renderQuality = normalizeQuality(qualityPresets[preferences.quality]);
    updateQuality();
  }
  if (el.dataset.quality) {
    renderQuality = normalizeQuality({
      ...renderQuality,
      [el.dataset.quality]:
        el.dataset.quality === "antialias" ? el.value : Number(el.value),
    });
    updateQuality();
  }
  if (el.id === "sound-setting") {
    preferences.sound = el.checked;
    effects.configure({
      sound: el.checked,
      music: false,
      soundVolume: preferences.soundVolume,
      musicVolume: 0,
    });
    savePrefs();
  }
  if (el.id === "song-fade-setting") {
    const mode = normalizeSongTransition(el.value);
    el.value = mode;
    applySongTransition(mode);
  }
  if (el.id === "mini-player-enabled") {
    preferences.miniPlayerEnabled = el.checked;
    savePrefs();
    syncMiniPreference();
  }
  if (el.id === "show-song-transition-control") {
    preferences.showSongTransitionControl = el.checked;
    syncSongTransitionControl();
    savePrefs();
  }
  if (el.id === "reduced-motion") {
    preferences.reduced = el.checked;
    transportTitleMotion.setReduced(el.checked);
    if (el.checked) {
      browseTransition.finish();
      detailTransition.finish();
      detailViewTransition.finish();
      overviewUI.finish();
      panelTransition?.finish();
      settingsPageTransition.cancel();
      trackFocus.cancel();
      tabTransition.cancel();
      lyricsPane?.finishMotion();
    }
    syncSelectionMotion();
    scene?.setReduced(el.checked);
    stage.classList.toggle("reduce-motion", el.checked);
    updateSelection();
    savePrefs();
  }
  if (el.id === "bgm-setting") {
    preferences.bgm = el.checked;
    player.setBgmEnabled(el.checked);
    savePrefs();
  }
});
function desktopFullscreen(command: "fullscreen" | "exit-fullscreen"): boolean {
  const bridge = (window as unknown as { chrome?: { webview?: { postMessage(message: string): void } } }).chrome?.webview;
  if (!bridge) return false;
  try { bridge.postMessage("window:" + command); return true; }
  catch { return false; }
}
document.addEventListener("keydown", (e) => {
  if (e.key === "F11" && !e.repeat && desktopFullscreen("fullscreen")) { e.preventDefault(); return; }
  if (e.key === "Escape" && document.documentElement.dataset.rhineFullscreen === "true" &&
      !panel && !lyricStage?.active && !viewer?.isOpen && desktopFullscreen("exit-fullscreen")) {
    e.preventDefault();
    return;
  }
  if (boot?.active) return;
  const nextKey = (e.target as HTMLElement | null)?.closest?.("[data-track-next]");
  if (nextKey && (e.key === "Enter" || e.code === "Space")) {
    e.preventDefault();
    e.stopPropagation();
    queueTrackNext((nextKey as HTMLElement).dataset.trackNext ?? "");
    return;
  }
  if (viewer?.isOpen) return;
  if (e.key === "Escape") {
    if (lyricStage?.active) {
      closeLyricStage();
      return;
    }
    panel ? closePanel() : mode === "detail" && detailViewTransition.target === "lyrics" ? setDetailView("info") : overview ? setOverview(false) : setMode("archive");
    return;
  }
  if (lyricStage?.active && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    e.preventDefault();
    const step = e.shiftKey ? 0.1 : 0.05;
    const current = player.state.volume ?? 0;
    const next = Math.max(0, Math.min(1, current + (e.key === "ArrowUp" ? step : -step)));
    player.setVolume(next);
    lyricStage.showHint(next <= 0.001 ? "静音" : `音量 ${Math.round(next * 100)}%`);
    return;
  }
  if (lyricStage?.active && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
    e.preventDefault();
    const step = e.shiftKey ? 30 : 5;
    const audio = player.audioElement;
    const now = audio && Number.isFinite(audio.currentTime) ? audio.currentTime : player.state.currentTime ?? 0;
    const duration = player.state.duration > 0 ? player.state.duration : now + step;
    const target = Math.max(0, Math.min(duration, now + (e.key === "ArrowRight" ? step : -step)));
    player.seek(target);
    const minutes = Math.floor(target / 60);
    const seconds = Math.round(target % 60).toString().padStart(2, "0");
    lyricStage.showHint(`${e.key === "ArrowRight" ? "快进" : "后退"} ${step} 秒 · ${minutes}:${seconds}`);
    return;
  }
  if (lyricStage?.active && (e.key === "m" || e.key === "M")) {
    e.preventDefault();
    lyricStage.cycleMode(e.shiftKey ? -1 : 1);
    return;
  }
  if (lyricStage?.active && (e.key === "[" || e.key === "]")) {
    e.preventDefault();
    lyricStage.nudgeOffset(e.key === "]" ? 0.05 : -0.05);
    return;
  }
  if ((e.key === "l" || e.key === "L") && !e.metaKey && !e.ctrlKey && !e.altKey) {
    const typing = (e.target as HTMLElement | null)?.closest?.("input, textarea, [contenteditable=true]");
    if (!typing && !panel) {
      e.preventDefault();
      toggleLyricStage();
      return;
    }
  }
  if (!panel && mode === "detail" && detailView === "lyrics") {
    const control = (e.target as HTMLElement).closest("button, a, input, select, textarea");
    if (e.code === "Space" && (!control || control.classList.contains("lyrics-verse"))) {
      e.preventDefault(); lyricsPane?.togglePlayback();
    }
    // The lyric document owns scrolling; arrows must never navigate the shelf.
    return;
  }
  if (panel) {
    const settingsTab = (e.target as HTMLElement).closest<HTMLElement>("[data-settings-tab]");
    if (settingsTab && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      const order: SettingsPage[] = ["appearance", "playback", "lyrics", "library", "content", "shortcuts", "about"];
      const index = order.indexOf(settingsPage);
      const next = e.key === "Home" ? order[0] : e.key === "End" ? order[order.length - 1] : e.key === "ArrowLeft" ? order[(index + order.length - 1) % order.length] : order[(index + 1) % order.length];
      selectSettingsPage(next, true);
      return;
    }
    if (e.key === "Tab") {
      const items = [
        ...document.querySelectorAll<HTMLElement>(
          "#music-panel-root button:not([disabled]), #music-panel-root input, #music-panel-root textarea, #music-panel-root select, #music-panel-root a, #music-panel-root summary",
        ),
      ].filter((node) => {
        if (node.matches(":disabled") || node.tabIndex < 0 ||
          node.closest("[hidden], [inert]") || !node.getClientRects().length ||
          getComputedStyle(node).visibility === "hidden") return false;
        // Closed details can retain layout boxes, but only their summary is
        // focusable. Do not trap focus on a hidden link in the About section.
        let closed = node.closest("details:not([open])");
        while (closed) {
          if (!closed.querySelector(":scope > summary")?.contains(node)) return false;
          closed = closed.parentElement?.closest("details:not([open])") ?? null;
        }
        return true;
      });
      if (!items.length) return;
      const first = items[0],
        last = items.at(-1)!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    return;
  }
  if (
    (e.target as HTMLElement).matches("[role=tab]") &&
    ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)
  ) {
    e.preventDefault();
    setTab(
      e.key === "Home"
        ? "tracks"
        : e.key === "End"
          ? "about"
          : activeTab === "tracks"
            ? "about"
            : "tracks",
    );
    $(`#tab-${activeTab}`).focus();
    return;
  }
  if (
    (e.target as HTMLElement).matches(
      "input, textarea, select, [contenteditable=true]",
    )
  )
    return;
  if (e.code === "Space") {
    // Space is always play/pause, even when a control still has focus.
    e.preventDefault();
    playerState.currentTrack ? void player.toggle() : playAlbum();
    return;
  }
  if (e.key === "/") {
    e.preventDefault();
    searchGenre = "";
    openPanel("search");
  }
  if (e.key.toLowerCase() === "v" && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    setOverview(!overview);
    return;
  }
  // Grid buttons own arrows, Home/End and native activation. Keys outside a
  // card must not navigate the hidden shelf or jump directly into details.
  if (overviewUI.isArtistGrid && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Enter", " "].includes(e.key)) {
    if (!(e.target as HTMLElement).closest("button, a")) e.preventDefault();
    return;
  }
  if (e.key === "ArrowLeft") {
    e.preventDefault();
    throttledNavStep(() => stepGenre(-1));
  }
  if (e.key === "ArrowRight") {
    e.preventDefault();
    throttledNavStep(() => stepGenre(1));
  }
  if (e.key === "ArrowUp") {
    e.preventDefault();
    throttledNavStep(() => stepAlbum(-1));
  }
  if (e.key === "ArrowDown") {
    e.preventDefault();
    throttledNavStep(() => stepAlbum(1));
  }
  if (e.key === "Enter" && !(e.target as HTMLElement).closest("button, a")) {
    e.preventDefault();
    setMode("detail");
  }
  if (e.code === "Space") {
    // Space is always play/pause: a focused button used to swallow it and
    // activate itself instead, which made the key feel random.
    e.preventDefault();
    playerState.currentTrack ? void player.toggle() : playAlbum();
  }
});

// ---- 桌面桥：托盘与迷你播放器（页面始终是播放的所有者） ----
let desktopStateTimer: number | undefined;
let desktopEvents: EventSource | undefined;
let lastDesktopState = "";
let desktopPublishAt = 0;
let lastDesktopActivity = "";

function publishDesktopState(force = false) {
  const now = Date.now();
  const state = player.state;
  const track = state.currentTrack;
  const bridge = (window as unknown as { chrome?: { webview?: { postMessage(message: string): void } } }).chrome?.webview;
  // Deliver start, pause and stop even when the mini-player is disabled or
  // progress updates are coalesced. No song metadata is needed for this.
  const activity = state.playing || state.loading
    ? (track?.audioUrl.startsWith("/api/online/") ? "online" : "local") : "idle";
  if (activity !== lastDesktopActivity) {
    lastDesktopActivity = activity;
    try { bridge?.postMessage("playback:" + activity); } catch { /* Browser only */ }
    force = true;
  }
  if (!force && now - desktopPublishAt < 400) return;
  desktopPublishAt = now;
  const album = albumForTrack(track) ?? currentAlbum();
  const payload = {
    title: track?.title ?? album?.title ?? "",
    artist: track?.artist ?? album?.artist ?? "",
    album: album?.title ?? "",
    albumId: album?.id ?? "",
    coverUrl: album?.coverUrl ?? "",
    playing: state.playing,
    position: state.currentTime,
    duration: state.duration,
    volume: state.volume,
    trackId: track?.id ?? "",
    theme: stage.dataset.theme ?? "night",
    lyricOffset: Number(localStorage.getItem("rhine.lyricOffset") ?? "0") || 0,
    lyricSource: preferences.lyricSource,
    lyricProviders: preferences.lyricProviders,
  };
  const json = JSON.stringify(payload);
  if (json === lastDesktopState) return;
  lastDesktopState = json;
  try { if (bridge) { bridge.postMessage("state:" + json); return; } } catch { /* HTTP fallback below */ }
  void fetch("/api/desktop/state", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: json,
  }).then((response) => {
    if (!response.ok && lastDesktopState === json) lastDesktopState = "";
  }).catch(() => {
    if (lastDesktopState === json) lastDesktopState = "";
  });
}

let prefetchedLyricsFor = "";
/** 快放完时先把下一首的歌词取回来，切歌就能立刻显示。 */
function prefetchUpcomingLyrics() {
  const state = player.state;
  const track = state.currentTrack;
  if (!track || !state.playing) return;
  const remaining = (state.duration || 0) - (state.currentTime || 0);
  if (remaining <= 0 || remaining > 20) return;
  const next = player.upcomingTrack();
  if (!next || next.id === track.id || prefetchedLyricsFor === next.id) return;
  prefetchedLyricsFor = next.id;
  void prefetchLyrics(next.id);
}

function startDesktopBridge() {
  try {
    const source = new EventSource("/api/desktop/events");
    desktopEvents = source;
    source.addEventListener("open", () => {
      lastDesktopState = "";
      publishDesktopState(true);
    });
    source.addEventListener("message", (event) => {
      let payload: { command?: { action?: string; value?: number } };
      try {
        payload = JSON.parse((event as MessageEvent).data);
      } catch {
        return;
      }
      const command = payload.command;
      if (!command?.action) return;
      switch (command.action) {
        case "toggle":
          player.state.currentTrack ? void player.toggle() : playAlbum();
          break;
        case "play":
          if (!player.state.playing) player.state.currentTrack ? void player.toggle() : playAlbum();
          break;
        case "pause":
          if (player.state.playing) void player.toggle();
          break;
        case "next":
          void player.next();
          break;
        case "previous":
          void player.previous();
          break;
        case "seek":
          if (typeof command.value === "number") player.seek(command.value);
          break;
        case "volume":
          if (typeof command.value === "number") {
            preferences.volume = Math.min(1, Math.max(0, command.value));
            player.setVolume(preferences.volume);
            savePrefs();
          }
          break;
        case "focus":
          window.focus();
          break;
        default:
          break;
      }
      publishDesktopState(true);
    });
    source.addEventListener("error", () => {
      // EventSource reconnects on its own; nothing to do here.
    });
    player.subscribe(() => { publishDesktopState(); prefetchUpcomingLyrics(); });
    desktopStateTimer = window.setInterval(() => publishDesktopState(), 1000);
  } catch {
    // A missing bridge must never break playback.
  }
}

// 窗口最小化时由外壳通知：WebView2 最小化后 document.hidden 仍是 false，
// 只能靠外壳调这个入口来释放渲染目标。
let hostHidden = false;
let hostOccluded = false;
// 切到其他窗口/全屏应用时只冻结画面；不释放渲染目标，切回来继续原状态。
(window as unknown as { __rhineWindowOccluded?: (hidden: boolean) => void }).__rhineWindowOccluded = (hidden: boolean) => {
  hostOccluded = hidden;
  if (hostHidden) return;
  if (hidden) {
    suspendPage();
    lyricStage?.suspend();
    stopCssMotion();
  } else {
    lyricStage?.resume();
    resumePage();
  }
};
(window as unknown as { __rhineWindowHidden?: (hidden: boolean) => void }).__rhineWindowHidden = (hidden: boolean) => {
  hostHidden = hidden;
  if (!hidden) hostOccluded = false;
  // WebView2 最小化后 document.hidden 可能仍是 false，必须由外壳这一路把
  // 三维舞台和歌词舞台的 rAF 循环真正停掉，否则后台会白算一整个核。
  if (hidden) {
    suspendPage();
    lyricStage?.suspend();
    stopCssMotion();
    if (ready && scene) scene.releaseRenderTargets();
  } else {
    if (scene) scene.restoreRenderTargets();
    lyricStage?.resume();
    resumePage();
  }
};

document.addEventListener("visibilitychange", () => {
  if (!scene) return;
  // 被其他全屏窗口遮挡时只停帧，不缩渲染目标：保留最后一帧，切回前台
  // 直接继续渲染，不会出现空白或模型消失。最小化仍由外壳释放显存。
  if (document.hidden) suspendPage();
  else resumePage();
});

// 窗口在后台时，除了主循环，其他模块也会各自 requestAnimationFrame；
// 统一在入口拦截：挂起期间只排队不调度，恢复时一次性放行。
const rafNative = window.requestAnimationFrame.bind(window);
let rafPaused = false;
// Preserve cancellation while hidden. Previously every paused frame got the
// same handle (0), so cancelled UI work accumulated until the next restore.
const cancelNativeRaf = window.cancelAnimationFrame.bind(window);
const rafQueue = new Map<number, FrameRequestCallback>();
const resumedRaf = new Map<number, number>();
let pausedHandle = 0;
window.requestAnimationFrame = ((callback: FrameRequestCallback): number => {
  if (!rafPaused) return rafNative(callback);
  rafQueue.set(--pausedHandle, callback);
  return pausedHandle;
}) as typeof window.requestAnimationFrame;
window.cancelAnimationFrame = ((handle: number) => {
  if (handle >= 0) { cancelNativeRaf(handle); return; }
  rafQueue.delete(handle);
  const native = resumedRaf.get(handle);
  if (native !== undefined) { cancelNativeRaf(native); resumedRaf.delete(handle); }
}) as typeof window.cancelAnimationFrame;

function pauseRaf(): void {
  rafPaused = true;
}

function resumeRaf(): void {
  if (!rafPaused) return;
  rafPaused = false;
  for (const [handle, callback] of rafQueue) {
    resumedRaf.set(handle, rafNative(time => {
      resumedRaf.delete(handle);
      if (rafPaused) rafQueue.set(handle, callback);
      else callback(time);
    }));
  }
  rafQueue.clear();
}

function markHostIdle(idle: boolean): void {
  document.documentElement.classList.toggle("rhine-host-idle", idle);
}

let frameHandle = 0;
let frameDisposed = false, frameSuspended = false;
let textMotionTime = 0, textMotionLastFrame: number | undefined;
let frameLast = 0;
let frameAccumulator = 0;

function frame(ms: number) {
  frameHandle = 0;
  if (frameDisposed || frameSuspended) return;
  // 全屏歌词期间冻结三维舞台：省掉每帧的 WebGL 渲染与后处理，
  // 否则叠一层歌词会让整机 GPU 忙不过来，切句就会卡一下。
  if (lyricStage?.active) {
    resetFrameTiming();
    return;
  }
  const interval = 1000 / Math.max(1, targetFps);
  if (!frameLast) frameLast = ms;
  frameAccumulator += Math.min(100, Math.max(0, ms - frameLast));
  frameLast = ms;
  const tolerance = Math.min(1.5, interval * 0.12);
  if (frameAccumulator < interval - tolerance) {
    frameHandle = requestAnimationFrame(frame);
    return;
  }
  frameAccumulator = Math.max(0, frameAccumulator - interval);
  const win = window as unknown as { __rhineRendered?: number };
  win.__rhineRendered = (win.__rhineRendered ?? 0) + 1;
  const textDt = textMotionLastFrame === undefined ? 0 : Math.min(.05, Math.max(0, ms - textMotionLastFrame) / 1000);
  textMotionLastFrame = ms;
  if (!document.hidden && scene) {
    textMotionTime += textDt * (preferences.reduced ? 1 : getMusicMotionSpeed());
    const opening = boot?.update(ms / 1000);
    if (!viewer?.isOpen && opening?.renderScene !== false) scene.update(ms / 1000, opening?.cinema);
    updateOverview(textDt * getMusicMotionSpeed());
    if (overviewRevealPending && !overview && !boot?.active &&
      scene.musicOverviewProgress < .02 && scene.musicArchiveReady) {
      overviewRevealPending = false;
      showBrowseSurface();
    }
    viewer?.update(ms / 1000);
    if (!viewer?.isOpen && !boot?.active) presentation.update();
    const phase = presentation.phase;
    if (stage.dataset.presentation !== phase) stage.dataset.presentation = phase;
    const cameraPhase = scene.musicPresentationPhase;
    if (stage.dataset.cameraPhase !== cameraPhase) stage.dataset.cameraPhase = cameraPhase;
    if (presentation.phase === "detail") {
      documentDecryption.update(
        textMotionTime,
        scene.decryptionFrame,
        preferences.reduced,
        !viewer?.isOpen,
      );
      if (pendingDetailFocus && !panel && !viewer?.isOpen) {
        $("#album-detail-content").focus({ preventScroll: true });
        pendingDetailFocus = false;
      }
      if (pendingTrackReveal && !panel && !viewer?.isOpen &&
        $("#music-detail").dataset.transition === "open" &&
        currentAlbum()?.id === pendingTrackReveal.albumId) {
        const content = $("#album-detail-content");
        const trackId = pendingTrackReveal.trackId;
        pendingTrackReveal = undefined;
        const row = Array.from(content.querySelectorAll<HTMLButtonElement>(".track-row"))
          .find((item) => item.dataset.track === trackId);
        if (row) trackFocus.reveal(content, row, preferences.reduced);
      }
    }
  } else {
    resetFrameTiming();
  }
  frameHandle = requestAnimationFrame(frame);
}
function resetFrameTiming() {
  textMotionLastFrame = undefined;
  frameLast = frameAccumulator = 0;
}
function suspendPage() {
  frameSuspended = true;
  cancelAnimationFrame(frameHandle);
  frameHandle = 0;
  clearTimeout(pollTimer);
  resetFrameTiming();
  pauseRaf();
  markHostIdle(true);
}
function resumePage() {
  if (frameDisposed || hostHidden || hostOccluded || document.hidden) return;
  frameSuspended = false;
  markHostIdle(false);
  resumeRaf();
  resetFrameTiming();
  if (ready && !frameHandle) frameHandle = requestAnimationFrame(frame);
  if (ready) void loadLibrary();
}
function disposePage() {
  if (frameDisposed) return;
  frameDisposed = true;
  suspendPage();
  rafQueue.clear();
  for (const id of resumedRaf.values()) cancelNativeRaf(id);
  resumedRaf.clear();
  clearTimeout(toastTimer);
  clearInterval(desktopStateTimer);
  desktopEvents?.close();
  stopCssMotion();
  stopLyricsSettings();
  detailViewTransition.cancel();
  lyricsPane?.dispose();
  boot?.dispose();
  overviewUI.dispose();
  player.dispose();
  effects.dispose();
  trackFocus.cancel();
  scene?.dispose();
}
window.addEventListener("pagehide", (event) => {
  if (event.persisted) suspendPage(); else disposePage();
});
window.addEventListener("pageshow", (event) => { if (event.persisted) resumePage(); });

async function start() {
  const fonts = prepareGeneratedCoverFonts();
  if (frameDisposed) return;
  // This local application owns its live index. An old archive PWA must not serve stale UI.
  if ("serviceWorker" in navigator) {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map((r) => r.unregister()));
  }
  await Promise.all([fonts, loadLibrary(true)]);
  if (frameDisposed) return;
  try {
    const audioReady = preferences.audioBackend === "coreaudio" ? refreshAudioOutputs(true) : undefined;
    fit();
    scene = new ArchiveScene($("#three-scene"));
    scene.setMusicArrayMode(preferences.arrayMode);
    stage.dataset.arrayMode = preferences.arrayMode;
    scene.enableSelectionLighting();
    scene.setLightingExperiment(DEFAULT_LIGHTING_PRESET);
    // Font preparation has already completed or reached its fallback deadline.
    let sceneRecords = records;
    await scene.load(undefined, selected);
    if (frameDisposed) return;
    $("#music-loading small").textContent = "正在准备玻璃材质与专辑封面…";
    $("#three-scene canvas").setAttribute(
      "aria-label",
      `三维专辑阵列，左右切${sortLabel.column}，上下切专辑`,
    );
    stage.classList.toggle("reduce-motion", preferences.reduced);
    scene.setTheme(preferences.theme);
    scene.setQuality(renderQuality);
    scene.setReduced(preferences.reduced);
    await scene.prepareMusicRenderer();
    if (frameDisposed) return;
    // Native device discovery overlaps scene loading. Browser mode stays lazy.
    if (audioReady) {
      $("#music-loading small").textContent = "正在连接已选择的音频设备…";
      await audioReady;
    }
    if (frameDisposed) return;
    // 在线歌单可能在模型、材质或输出设备加载期间替换货架。
    // 此时 applyLibrary 尚不能刷新场景，显示首帧前对齐最新的专辑和列布局。
    while (sceneRecords !== records) {
      sceneRecords = records;
      await scene.refreshLibrary(selected);
      if (frameDisposed) return;
    }
    ready = true;
    $<HTMLButtonElement>('[data-action="overview"]').disabled = false;
    scene.onSelect = (index, cell) => {
      if (!boot?.active && presentation.phase === "archive" && !panel) {
        select(index, cell ? { cell } : undefined);
        if (overview) setOverview(false);
      }
    };
    scene.onNavigate = (axis, direction) => {
      if (!boot?.active && presentation.phase === "archive" && !panel)
        axis === "lane" ? stepGenre(direction) : stepAlbum(direction);
    };
    mountMusicWheelNavigation(stage, {
      enabled: () => ready && !boot?.active && presentation.phase === "archive" && !panel &&
        !overviewUI.isArtistGrid &&
        columnFiles(fileLocation(navigationSelection()).lane).length > 1,
      navigate: stepAlbum,
      context: () => fileLocation(navigationSelection()).lane,
    });
    $("#music-loading").remove();
    updateSelection();
    if (albums.length && new URLSearchParams(location.search).get("scene") !== "archive") {
      boot?.start(performance.now() / 1000);
    } else {
      // 跳过开场时也要标成 done：外壳靠这个判断页面是否就绪（迷你播放器等）
      stage.dataset.musicBoot = "done";
      scene.showMusicArchiveImmediately(performance.now() / 1000);
      effects.setScene("archive");
      if (albums.length) showBrowseSurface();
      else browseTransition.hide(true);
      $("#music-browse").inert = !albums.length;
      $("#music-browse").setAttribute("aria-hidden", String(!albums.length));
    }
    syncSelectionMotion();
    stage.classList.add("theme-motion-ready");
    if (hostHidden) scene.releaseRenderTargets();
    if (!hostHidden && !hostOccluded && !document.hidden && !frameDisposed) {
      frameSuspended = false;
      resetFrameTiming();
      frameHandle = requestAnimationFrame(frame);
      // Poll only after data, geometry and renderer preparation agree. During
      // the opening loadLibrary() defers updates until its handoff completes.
      void loadLibrary();
    }
  } catch (error) {
    console.error(error);
    if (frameDisposed) return;
    $("#music-loading").innerHTML =
      `<strong>三维资源未能加载</strong><small>${esc((error as Error).message)}</small><button data-action="library">检查音乐库</button>`;
  }
}
syncMiniPreference();
startDesktopBridge();
void start();
