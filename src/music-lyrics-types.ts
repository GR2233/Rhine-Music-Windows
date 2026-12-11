/** Read-only local lyrics service. All timestamps are seconds on the audio clock. */
export interface MusicLyricWord {
  time: number;
  end: number;
  text: string;
}

export interface MusicLyricLine {
  time: number | null;
  text: string;
  /** 该行结束时间（TTML 提供，LRC 没有） */
  end?: number;
  /** 逐字时间轴（TTML 提供） */
  words?: MusicLyricWord[];
  /** 中文翻译（网易云 tlyric / TTML） */
  translation?: string;
  /** 罗马音（TTML） */
  roman?: string;
}

export interface MusicLyricsResult {
  trackId: string;
  status: "synced" | "plain" | "instrumental" | "not-found" | "error";
  lines: MusicLyricLine[];
  source?: {
    name: string;
    kind: "sidecar" | "embedded" | "online";
    url?: string;
  };
  message?: string;
}
