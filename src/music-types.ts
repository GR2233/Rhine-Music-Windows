/** JSON contract shared by the local music service and the visual interface. */
export interface MusicTrack {
  onlineVolume?: { gain?: number; peak?: number };
  id: string;
  albumId: string;
  title: string;
  artist: string;
  trackNumber?: number;
  discNumber?: number;
  duration: number;
  format: string;
  codec?: string;
  bitsPerSample?: number;
  sampleRate?: number;
  bitrate?: number;
  numberOfChannels?: number;
  lossless?: boolean;
  browserPlayable: boolean;
  audioUrl: string;
  /** Local FFmpeg PCM route; original source remains read-only. */
  decodedAudioUrl?: string;
  localDecodable?: boolean;
  relativePath?: string;
}

export interface MusicProducer {
  name: string;
  role: string;
  source: "local" | "MusicBrainz" | "QQ Music" | "manual";
  trackId?: string;
  trackTitle?: string;
  url?: string;
}

export interface MusicIntroductionSource {
  name: string;
  url: string;
  author?: string;
  publishedAt?: string;
  kind?: "official" | "editorial" | "reference";
  license?: string;
}

export interface MusicAlbum {
  /** 懒加载摘要模式下专辑的曲目数。 */
  trackCount?: number;
  /** 该专辑来自哪个音乐根目录。 */
  root?: string;
  id: string;
  title: string;
  artist: string;
  year?: number;
  discCount?: number;
  description?: string;
  descriptionSource?: MusicIntroductionSource & {
    checkedAt?: string;
    references?: MusicIntroductionSource[];
    method?: "external-ai";
    importedAt?: string;
    batchId?: string;
  };
  localNote?: string;
  introduction?: {
    status: "unqueried" | "matched" | "not-found" | "uncertain" | "error";
    checkedAt?: string;
    error?: string;
    candidateUrl?: string;
    method?: "external-ai";
  };
  genreId: string;
  rawGenres: string[];
  folder: string;
  coverUrl?: string;
  tracks: MusicTrack[];
  producers: MusicProducer[];
  creditsLookup?: {
    status: "unqueried" | "matched" | "partial" | "not-found" | "uncertain" | "error";
    source: "QQ Music";
    checkedAt?: string;
    matchedTracks?: number;
    totalTracks?: number;
    error?: string;
    retryAt?: string;
  };
  offline: boolean;
  online?: {
    status: "unqueried" | "matched" | "uncertain" | "not-found" | "error";
    releaseId?: string;
    releaseGroupId?: string;
    checkedAt?: string;
    sourceUrl?: string;
    error?: string;
    descriptionStatus?: "available" | "not-found" | "error";
    descriptionError?: string;
  };
}

export interface MusicGenre {
  id: string;
  name: string;
  aliases?: string[];
  albumCount?: number;
}

export interface GenreRules {
  version: 1;
  genres: MusicGenre[];
  albumOverrides: Record<string, string>;
}

export interface LibraryRoot {
  path: string;
  status: "online" | "offline" | "unscanned";
  error?: string;
}


/** 一次扫描里每个根目录的体检结果：为什么有目录/文件没被收进来。 */
export interface MusicScanDiagnostics {
  path: string;
  status: "online" | "offline";
  aborted?: boolean;
  albums: number;
  tracks: number;
  folders?: number;
  error?: string;
  code?: string;
  skipped?: { path: string; reason: "hidden" | "excluded" | "symlink" | "no-audio"; files?: number }[];
  skippedTotal?: number;
  unreadable?: { path: string; code?: string; message?: string }[];
  unreadableTotal?: number;
  unknownExtensions?: { ext: string; count: number }[];
  durationMs?: number;
}

export interface MusicLibrary {
  version: 1;
  /** 服务端曲库修订号：只用来判断是否需要重新应用，不参与展示。 */
  revision?: number;
  sessionId?: string;
  albums: MusicAlbum[];
  genres: MusicGenre[];
  roots: LibraryRoot[];
  /** 自动拆分规则：把某个根目录下的子目录拆成独立专辑架。 */
  shelves?: { root: string; path: string }[];
  scan: {
    running: boolean;
    startedAt?: string;
    finishedAt?: string;
    error?: string;
    diagnostics?: MusicScanDiagnostics[];
    /** 已发出终止请求，正在收尾。 */
    stopping?: boolean;
    /** 用户主动终止的扫描：已扫到的曲目保留，可以继续。 */
    stopped?: boolean;
    progress?: { phase: "walk" | "read"; done: number; total: number; folders?: number };
  };
  polish?: {
    running: boolean;
    stage?: "metadata" | "online" | "done";
    checked?: number;
    updated?: number;
    onlineCompleted?: number;
    stopping?: boolean;
    stopped?: boolean;
    error?: string;
  };
  onlineEnabled: boolean;
  /** 扫描使用的解析线程数（1 / 2 / 4）。 */
  scanWorkers?: number;
  watchLibrary?: boolean;
  autoScanOnStart?: boolean;
  enrich?: {
    running: boolean;
    completed: number;
    total: number;
    error?: string;
  };
  introductions?: {
    running: boolean;
    completed: number;
    total: number;
    updated: number;
    notFound: number;
    failed: number;
    currentAlbum?: string;
    error?: string;
  };
  credits?: {
    running: boolean;
    completed: number;
    total: number;
    updated: number;
    notFound: number;
    failed: number;
    currentAlbum?: string;
    trackCompleted?: number;
    trackTotal?: number;
    error?: string;
  };
}
