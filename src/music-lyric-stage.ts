/**
 * 全屏歌词舞台（PV 风格）。
 * 逐字浮现 + 跟唱高亮 + 封面取色的光场 + 低频律动，独立于详情页的歌词面板。
 */
import "./music-lyric-stage.css";
import type { MusicPlayerState } from "./music-player";
import type { MusicLyricLine, MusicLyricsResult } from "./music-lyrics-types";
import { cachedLyrics, rememberLyrics } from "./music-lyrics";
import {
  getLyricsPreferences,
  subscribeLyricsPreferences,
  updateLyricsPreferences,
  STAGE_SOURCES,
  type LyricsPreferences,
} from "./music-lyrics-preferences";

export type LyricStageInfo = {
  trackId: string;
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
};

type Options = {
  getState: () => MusicPlayerState;
  /** 直接读音频元素的 currentTime：state 只在 timeupdate（约 4Hz）时更新，会一卡一卡。 */
  audio?: () => HTMLAudioElement | undefined;
  seek: (seconds: number) => void;
  close: () => void;
  toggle?: () => void;
  next?: () => void;
  previous?: () => void;
  setShuffle?: (value: boolean) => void;
  cycleRepeat?: () => void;
  play?: (trackId: string) => void;
  /** 供队列抽屉取曲目：直接读播放器状态里的 queue。 */
};

export type LyricMode = "fade" | "scroll" | "typewriter" | "echo";

export const LYRIC_MODES: { id: LyricMode; name: string }[] = [
  { id: "fade", name: "浮现" },
  { id: "scroll", name: "滚动" },
  { id: "typewriter", name: "打字机" },
  { id: "echo", name: "叠影" },
];

const MODE_KEY = "rhine.lyricMode";

const fmt = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

export class LyricStage {
  private readonly root: HTMLElement;
  private readonly cover: HTMLImageElement;
  private readonly prevLine: HTMLElement;
  private readonly nextLine: HTMLElement;
  private readonly currentLine: HTMLElement;
  private readonly translationLine!: HTMLElement;
  private readonly readingLine!: HTMLElement;
  private readonly settingsPanel!: HTMLElement;
  private sourceOverride: string | null = null;
  private sourceStatus: 'idle' | 'searching' | 'found' | 'none' | 'error' = 'idle';
  private sourceName = '';
  /** 当前这首实际用上的来源（可能是回退后的结果） */
  private displaySourceId: string | null = null;
  /** 每行每字的起始时间（TTML 才有） */
  private readonly lineTimes = new Map<number, number[]>();
  private charTimes: number[] = [];
  private readonly headingTitle: HTMLElement;
  private readonly headingMeta: HTMLElement;
  private readonly timeLabel: HTMLElement;
  private readonly totalLabel: HTMLElement;
  private readonly progress: HTMLElement;

  private lines: MusicLyricLine[] = [];
  private headingArtist = "";
  private headingSource = "";
  private updateHeading(): void {
    this.headingMeta.textContent = [this.headingArtist, this.headingAlbum, this.headingSource].filter(Boolean).join(" · ");
  }
  private headingAlbum = "";
  private activeIndex = -2;
  private trackId = "";
  private status = "";
  private frame = 0;
  private lastFrame = 0;
  private open_ = false;
  private energy = 0;
  private analyser?: AnalyserNode;
  private audioSource?: MediaElementAudioSourceNode;
  private audioContext?: AudioContext;
  private buffer?: Uint8Array<ArrayBuffer>;
  private boundAudio?: HTMLAudioElement;
  private fetchToken = 0;
  private upgradeTimer = 0;
  private readonly upgraded = new Set<string>();
  private lastBeat = -1;
  private prepared = new Map<number, DocumentFragment>();
  private mode: LyricMode = "fade";
  private scrollBox?: HTMLElement;
  private scrollList?: HTMLElement;
  private modeBar?: HTMLElement;
  private dock?: HTMLElement;
  private queuePanel?: HTMLElement;
  private queueOpen = false;
  private dockTimer = 0;
  /** 歌词整体偏移（秒）。正值 = 歌词提前，负值 = 延后。 */
  private offset = 0;
  private offsetLabel?: HTMLElement;

  constructor(private readonly options: Options) {
    this.root = document.createElement("div");
    this.root.className = "lyric-stage";
    this.root.dataset.open = "false";
    this.root.innerHTML = `
      <div class="ls-backdrop"><img class="ls-cover" alt="" /><i class="ls-wash ls-wash-a"></i><i class="ls-wash ls-wash-b"></i><i class="ls-grain"></i></div>
      <header class="ls-head">
        <div class="ls-head-text"><small>NOW PLAYING</small><strong class="ls-title"></strong><span class="ls-meta"></span></div>
        <div class="ls-head-tools"><button type="button" class="ls-close" aria-label="退出全屏歌词（Esc）">×</button></div>
      </header>
      <main class="ls-body">
        <p class="ls-prev"></p>
        <div class="ls-current" aria-live="off"></div>
        <p class="ls-translation" aria-live="off"></p>
        <p class="ls-reading" aria-live="off"></p>
        <p class="ls-next"></p>
      </main>
      <div class="ls-scroll" hidden><div class="ls-scroll-list"></div></div>
      <footer class="ls-dock">
        <div class="ls-dock-controls">
          <div class="ls-transport">
            <button type="button" data-ls="prev" aria-label="上一首">⏮</button>
            <button type="button" data-ls="toggle" aria-label="播放 / 暂停">▶</button>
            <button type="button" data-ls="next" aria-label="下一首">⏭</button>
          </div>
          <div class="ls-switches">
            <button type="button" data-ls="shuffle" aria-pressed="false">随机</button>
            <button type="button" data-ls="repeat" aria-pressed="false">循环关</button>
            <button type="button" data-ls="queue" aria-pressed="false">队列</button>
          </div>
          <div class="ls-modes" role="group" aria-label="歌词动画"></div>
          <button type="button" class="ls-settings-button" data-ls="lyric-settings" aria-label="歌词设置" aria-expanded="false"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 7h16M4 17h16" /><circle cx="9" cy="7" r="2.2" fill="currentColor" stroke="none" /><circle cx="15" cy="17" r="2.2" fill="currentColor" stroke="none" /></svg></button>
        </div>
        <div class="ls-settings-panel" hidden>
          <div class="ls-settings-view" data-view="main">
            <header><strong>歌词设置</strong><button type="button" data-ls="close-settings" aria-label="关闭">×</button></header>
            <label class="ls-row"><span>显示翻译</span><input type="checkbox" data-ls-pref="showTranslation" /></label>
            <label class="ls-row"><span>显示读音</span><input type="checkbox" data-ls-pref="showReading" /></label>
            <div class="ls-divider"></div>
            <div class="ls-row"><span>当前句</span><input type="range" min="0.6" max="1.8" step="0.05" data-ls-size="currentScale" /><b></b></div>
            <div class="ls-row"><span>翻译 / 读音</span><input type="range" min="0.6" max="1.8" step="0.05" data-ls-size="translationScale" /><b></b></div>
            <div class="ls-row"><span>其他句</span><input type="range" min="0.6" max="1.8" step="0.05" data-ls-size="otherScale" /><b></b></div>
            <div class="ls-divider"></div>
            <button type="button" class="ls-row ls-source-row" data-ls="open-source">
              <span>歌词来源</span>
              <em class="ls-source-name">—</em>
              <i class="ls-chevron">›</i>
            </button>
            <p class="ls-source-status" aria-live="polite"></p>
          </div>
          <div class="ls-settings-view" data-view="source" hidden>
            <header>
              <button type="button" class="ls-back" data-ls="back-source" aria-label="返回">‹</button>
              <strong>歌词来源</strong>
              <button type="button" data-ls="close-settings" aria-label="关闭">×</button>
            </header>
            <div class="ls-source-list">
              <button type="button" data-ls-source="local"><span>本地歌词</span><small>内嵌 / 同名歌词文件</small></button>
              <button type="button" data-ls-source="amll-ttml"><span>AMLL TTML 词库</span><small>逐字时间轴</small></button>
              <button type="button" data-ls-source="netease"><span>网易云音乐</span><small>含翻译</small></button>
              <button type="button" data-ls-source="qqmusic"><span>QQ音乐</span><small>含翻译</small></button>
              <button type="button" data-ls-source="lrclib"><span>LRCLIB</span><small>开源歌词库</small></button>
            </div>
            <p class="ls-source-status" aria-live="polite"></p>
          </div>
        </div>
        <div class="ls-dock-row">
          <span class="ls-time">0:00</span>
          <i class="ls-track"><b class="ls-progress"></b></i>
          <span class="ls-total">0:00</span>
          </div>
      </footer>
      <aside class="ls-queue" aria-label="播放队列">
        <header><small>PLAY QUEUE</small><strong class="ls-queue-count"></strong><button type="button" data-ls="queue" aria-label="关闭队列">×</button></header>
        <div class="ls-queue-list"></div>
      </aside>`;
    document.body.append(this.root);

    this.cover = this.root.querySelector(".ls-cover") as HTMLImageElement;
    this.prevLine = this.root.querySelector(".ls-prev") as HTMLElement;
    this.nextLine = this.root.querySelector(".ls-next") as HTMLElement;
    this.currentLine = this.root.querySelector(".ls-current") as HTMLElement;
    this.translationLine = this.root.querySelector(".ls-translation") as HTMLElement;
    this.readingLine = this.root.querySelector(".ls-reading") as HTMLElement;
    this.settingsPanel = this.root.querySelector(".ls-settings-panel") as HTMLElement;
    this.headingTitle = this.root.querySelector(".ls-title") as HTMLElement;
    this.headingMeta = this.root.querySelector(".ls-meta") as HTMLElement;
    this.timeLabel = this.root.querySelector(".ls-time") as HTMLElement;
    this.totalLabel = this.root.querySelector(".ls-total") as HTMLElement;
    this.progress = this.root.querySelector(".ls-progress") as HTMLElement;
    this.dock = this.root.querySelector(".ls-dock") as HTMLElement;
    this.queuePanel = this.root.querySelector(".ls-queue") as HTMLElement;

    try {
      const saved = Number(localStorage.getItem("rhine.lyricOffset") ?? "0");
      if (Number.isFinite(saved) && Math.abs(saved) <= 5) this.offset = saved;
    } catch {
      this.offset = 0;
    }
    try {
      const savedMode = localStorage.getItem(MODE_KEY) as LyricMode | null;
      if (savedMode && LYRIC_MODES.some((item) => item.id === savedMode)) this.mode = savedMode;
    } catch {
      /* 忽略 */
    }
    this.scrollBox = this.root.querySelector(".ls-scroll") as HTMLElement;
    this.scrollList = this.root.querySelector(".ls-scroll-list") as HTMLElement;
    this.modeBar = this.root.querySelector(".ls-modes") as HTMLElement;
    this.modeBar.innerHTML = LYRIC_MODES.map(
      (item) => `<button type="button" data-lyric-mode="${item.id}" aria-pressed="false">${item.name}</button>`,
    ).join("");
    this.modeBar.addEventListener("click", (event) => {
      const button = (event.target as HTMLElement).closest<HTMLElement>("[data-lyric-mode]");
      const next = button?.dataset.lyricMode as LyricMode | undefined;
      if (next) this.setMode(next);
    });
    this.applyModeChrome();
    this.root.querySelector(".ls-close")?.addEventListener("click", () => this.options.close());
    // 鼠标进入就展开，离开 5 秒后收起（悬停回来会取消）
    this.dock?.addEventListener("pointerenter", () => this.wakeDock());
    this.dock?.addEventListener("pointerdown", () => this.wakeDock());
    this.dock?.addEventListener("focusin", () => this.wakeDock());
    this.dock?.addEventListener("pointerleave", () => this.scheduleDockSleep());
    this.dock?.addEventListener("focusout", () => this.scheduleDockSleep());
    // 队列打开时，点面板以外的地方自动收起
    this.root.addEventListener("click", (event) => {
      if (!this.queueOpen) return;
      const target = event.target as HTMLElement;
      if (target.closest(".ls-queue") || target.closest('[data-ls="queue"]')) return;
      this.toggleQueue(false);
    });
    this.dock?.addEventListener("input", (event) => {
      const target = event.target as HTMLInputElement | null;
      if (!target) return;
      const patch: Record<string, boolean | number> = {};
      if (target.dataset.lsPref) patch[target.dataset.lsPref] = target.checked;
      else if (target.dataset.lsSize) patch[target.dataset.lsSize] = Number(target.value);
      else return;
      updateLyricsPreferences(patch);
      this.syncSettingsPanel();
    });
    document.addEventListener("pointerdown", (event) => this.closeSettingsIfOutside(event), true);
    this.applyPreferences(getLyricsPreferences());
    subscribeLyricsPreferences((preferences) => this.applyPreferences(preferences));
    this.dock?.addEventListener("click", (event) => {
      const target = event.target as HTMLElement | null;
      const sourceButton = target?.closest<HTMLElement>("[data-ls-source]");
      if (sourceButton) {
        const picked = sourceButton.dataset.lsSource ?? "local";
        this.sourceOverride = picked;
        this.displaySourceId = picked;
        updateLyricsPreferences({ stageSource: picked });
        this.upgraded.clear();
        this.setSourceStatus("searching");
        this.setSettingsOpen(false);
        if (this.trackId) void this.loadLyrics(this.trackId);
        return;
      }
      if (target?.closest("[data-ls=\"open-source\"]")) {
        this.setSettingsOpen(true, "source");
        this.wakeDock();
        return;
      }
      if (target?.closest("[data-ls=\"back-source\"]")) {
        this.setSettingsOpen(true, "main");
        return;
      }
      const button = (event.target as HTMLElement).closest<HTMLElement>("[data-ls]");
      if (!button) return;
      const action = button.dataset.ls;
      if (action === "lyric-settings") {
        this.setSettingsOpen(this.settingsPanel.hidden);
        this.wakeDock();
        return;
      }
      if (action === "close-settings") {
        this.setSettingsOpen(false);
        return;
      }
      if (action === "prev") this.options.previous?.();
      else if (action === "next") this.options.next?.();
      else if (action === "toggle") this.options.toggle?.();
      else if (action === "shuffle") this.options.setShuffle?.(!this.options.getState().shuffle);
      else if (action === "repeat") this.options.cycleRepeat?.();
      else if (action === "queue") this.toggleQueue();
    });
    this.queuePanel?.addEventListener("click", (event) => {
      const target = event.target as HTMLElement;
      if (target.closest("[data-ls=\"queue\"]")) {
        this.toggleQueue(false);
        return;
      }
      const row = target.closest<HTMLElement>("[data-queue-track]");
      if (row?.dataset.queueTrack) this.options.play?.(row.dataset.queueTrack);
    });
    this.root.querySelector(".ls-track")?.addEventListener("click", (event) => {
      const mouse = event as MouseEvent;
      const rect = (mouse.currentTarget as HTMLElement).getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (mouse.clientX - rect.left) / rect.width));
      const duration = this.options.getState().duration;
      if (duration > 0) this.options.seek(ratio * duration);
    });
  }

  get active(): boolean {
    return this.open_;
  }

  /** 通知外壳：全屏歌词背景是深色，窗口边框要跟着变深，否则会有白边 */
  private notifyStage(open: boolean): void {
    const bridge = (window as unknown as { chrome?: { webview?: { postMessage: (value: string) => void } } }).chrome?.webview;
    try { bridge?.postMessage(open ? "stage:open" : "stage:close"); } catch { /* 浏览器里没有外壳 */ }
  }

  async open(info: LyricStageInfo): Promise<void> {
    this.open_ = true;
    this.notifyStage(true);
    this.root.dataset.open = "true";
    document.body.classList.add("is-lyric-stage");
    this.headingTitle.textContent = info.title;
    if (info.trackId !== this.trackId) this.headingSource = "";
    this.headingArtist = info.artist;
    this.headingAlbum = info.album;
    this.updateHeading();
    if (info.coverUrl && this.cover.src !== new URL(info.coverUrl, location.href).href) {
      this.cover.src = info.coverUrl;
      this.cover.onload = () => this.paintPalette();
    } else if (info.coverUrl) {
      this.paintPalette();
    }
    this.attachAudio();
    this.start();
    if (info.trackId !== this.trackId || !this.lines.length) {
      this.sourceOverride = null;
      this.displaySourceId = null;
      this.setSourceStatus("searching");
      this.trackId = info.trackId;
      await this.loadLyrics(info.trackId);
    }
  }

  close(): void {
    if (!this.open_) return;
    window.clearTimeout(this.dockTimer);
    this.toggleQueue(false);
    this.open_ = false;
    this.notifyStage(false);
    this.root.dataset.open = "false";
    document.body.classList.remove("is-lyric-stage");
    this.stop();
  }

  dispose(): void {
    this.stop();
    this.root.remove();
  }

  private suspended = false;

  suspend(): void {
    this.suspended = true;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  resume(): void {
    if (!this.suspended) return;
    this.suspended = false;
    if (this.open_) this.start();
  }

  private start(): void {
    if (this.frame || this.suspended) return;
    this.lastFrame = performance.now();
    const loop = (now: number) => {
      if (this.suspended) { this.frame = 0; return; }
      this.frame = requestAnimationFrame(loop);
      const delta = Math.min(0.1, (now - this.lastFrame) / 1000);
      this.lastFrame = now;
      this.frameStep(delta);
    };
    this.frame = requestAnimationFrame(loop);
  }

  private stop(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private async loadLyrics(trackId: string, background = false): Promise<void> {
    const token = ++this.fetchToken;
    if (background) {
      // 后台升级：不碰当前画面，失败了就当没发生
      try {
        const query = this.sourceQuery();
        const response = await fetch(`/api/lyrics/${encodeURIComponent(trackId)}${query}`, { cache: "no-store" });
        const result = (await response.json()) as MusicLyricsResult;
        if (token !== this.fetchToken) return;
        const lines = (result.lines ?? []).filter((line) => (line.text ?? "").trim());
        const words = lines.filter((line) => line.words?.length).length;
        if (result.status !== "synced" || !lines.length) return;
        // 只有确实更好才替换：有逐字时间，或者行数更多
        if (!words && this.lines.length >= lines.length) return;
        rememberLyrics(result);
        this.status = result.status;
        // 换了一版歌词：旧的逐行节点缓存必须清掉，否则会继续画上一首/上一版的字
        this.prepared.clear();
        if (this.currentLine) this.currentLine.replaceChildren();
        this.lines = lines;
        this.activeIndex = -2;
        this.applyResultSource(result);
        if (this.mode === "scroll") {
          this.buildScrollList();
          this.syncScroll(Math.max(0, this.indexAt(this.clock())), false);
        }
      } catch { /* 保留现有歌词 */ }
      return;
    }
    // 换歌必须清缓存：里面是上一首的字符节点
    this.prepared.clear();
    if (this.scrollList) {
      this.scrollList.innerHTML = "";
      this.scrollList.dataset.count = "";
      this.scrollList.dataset.track = "";
      this.scrollList.style.transform = "translateY(0)";
    }
    this.lines = [];
    this.activeIndex = -2;
    const manualSource = !!this.sourceOverride && this.sourceOverride !== "auto";
    const cached = manualSource ? undefined : cachedLyrics(trackId);
    if (cached) {
      const lines = (cached.lines ?? []).filter((line) => (line.text ?? "").trim());
      if (lines.length) {
        this.status = cached.status;
        this.lines = lines;
        this.applyResultSource(cached);
        if (this.mode === "scroll") {
          this.buildScrollList();
          this.syncScroll(Math.max(0, this.indexAt(this.clock())), false);
        }
        return;
      }
    }
    this.currentLine.innerHTML = `<p class="ls-notice">正在读取歌词…</p>`;
    this.prevLine.textContent = "";
    this.nextLine.textContent = "";
    try {
      const sourceQuery = this.sourceQuery();
      const response = await fetch(`/api/lyrics/${encodeURIComponent(trackId)}${sourceQuery}`, { cache: "no-store" });
      let result = (await response.json()) as MusicLyricsResult;
      if (token !== this.fetchToken) return;
      // 选了本地但本地没有歌词：按「带翻译的在线渠道」顺序再查一次
      if (this.preferredSource() === "local" && !(result.lines ?? []).some((line) => (line.text ?? "").trim())) {
        const chain = encodeURIComponent("netease,qqmusic,amll-ttml,lrclib");
        const retry = await fetch(`/api/lyrics/${encodeURIComponent(trackId)}?source=online&providers=${chain}`, { cache: "no-store" });
        if (token !== this.fetchToken) return;
        if (retry.ok) result = (await retry.json()) as MusicLyricsResult;
      }
      this.status = result.status;
      const raw = (result.lines ?? []).filter((line) => (line.text ?? "").trim()).length;
      this.setSourceStatus(raw ? "found" : result.status === "error" ? "error" : "none");
      const lines = (result.lines ?? []).filter((line) => (line.text ?? "").trim());
      if (!lines.length || result.status === "instrumental") {
        this.notice(result.status === "instrumental" ? "纯音乐，请欣赏" : "这首歌还没有歌词");
        return;
      }
      if (result.status !== "synced") {
        this.notice("只有未打轴的歌词，无法跟随播放高亮");
      }
      this.lines = lines;
      this.activeIndex = -2;
      rememberLyrics(result);
      // 当前来源没有翻译时，向带翻译的渠道补一次，按时间就近合并。
      if (this.preferences.showTranslation && !lines.some((line) => line.translation)) {
        try {
          const extra = await fetch(`/api/lyrics/${encodeURIComponent(trackId)}?source=online&providers=netease,amll-ttml,qqmusic,lrclib`, { cache: "no-store" });
          if (token === this.fetchToken && extra.ok) {
            const alt = (await extra.json()) as MusicLyricsResult;
            const translated = (alt.lines ?? []).filter((line) => line.time !== null && line.text && line.translation);
            for (const line of lines) {
              if (line.time === null) continue;
              let best: MusicLyricLine | null = null;
              let bestGap = 0.45;
              for (const item of translated) {
                const gap = Math.abs((item.time ?? 0) - line.time);
                if (gap < bestGap) { bestGap = gap; best = item; }
              }
              if (best?.translation) line.translation = best.translation;
            }
          }
        } catch { /* 翻译补全失败不影响正文 */ }
      }
      // 前奏很长时先把第一句显示出来，避免一直停在“正在读取歌词”。
      if (this.mode !== "scroll" && this.indexAt(this.clock()) < 0) this.paintLine(0);
      this.applyResultSource(result);
      // 本地歌词没有逐字时间：服务端正在后台升级在线版本，几秒后回来再看一眼
      if (result.status === 'synced' && !lines.some((line) => line.words) && !this.upgraded.has(trackId)) {
        window.clearTimeout(this.upgradeTimer);
        this.upgradeTimer = window.setTimeout(() => {
          this.upgraded.add(trackId);
          void this.loadLyrics(trackId, true);
        }, 4000);
      }
      if (this.mode === "scroll") {
        this.buildScrollList();
        this.syncScroll(Math.max(0, this.indexAt(this.clock())), false);
      }
    } catch {
      if (token === this.fetchToken) this.notice("歌词读取失败");
    }
  }

  private notice(text: string): void {
    this.lines = [];
    this.currentLine.innerHTML = `<p class="ls-notice">${text}</p>`;
  }

  private indexAt(seconds: number): number {
    if (!this.lines.length) return -1;
    let low = 0;
    let high = this.lines.length - 1;
    let found = -1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const time = this.lines[mid].time ?? 0;
      if (time <= seconds + 0.05) {
        found = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return found;
  }

  /** 预先建好某一行的字符节点（含入场延迟），切句时直接换上去。 */
  private buildLine(index: number): DocumentFragment | null {
    const line = this.lines[index];
    if (!line) return null;
    const cached = this.prepared.get(index);
    if (cached) {
      if (cached.childNodes.length) return cached;
      this.prepared.delete(index);
    }
    const text = (line.text ?? "").trim();
    const fragment = document.createDocumentFragment();
    const times: number[] = [];
    let order = 0;
    const pushChar = (word: HTMLElement, char: string, time?: number) => {
      const span = document.createElement("span");
      span.className = "ls-char";
      span.textContent = char === " " ? "\u00a0" : char;
      span.dataset.c = char;
      span.style.setProperty("--i", String(order));
      times.push(time ?? Number.NaN);
      order += 1;
      word.append(span);
    };
    if (line.words && line.words.length) {
      for (const item of line.words) {
        const chars = [...item.text];
        const step = (item.end - item.time) / Math.max(1, chars.length);
        const word = document.createElement("span");
        word.className = "ls-word";
        chars.forEach((char, offset) => pushChar(word, char, item.time + step * offset));
        fragment.append(word);
      }
    } else {
      for (const token of text.split(/(\s+)/)) {
        if (!token) continue;
        if (/^\s+$/.test(token)) {
          const space = document.createElement("span");
          space.className = "ls-space";
          space.textContent = " ";
          fragment.append(space);
          continue;
        }
        const word = document.createElement("span");
        word.className = "ls-word";
        for (const char of token) pushChar(word, char);
        fragment.append(word);
      }
    }
    this.lineTimes.set(index, times.length && times.every((value) => Number.isFinite(value)) ? times : []);
    const total = Math.max(1, order);
    fragment.childNodes.forEach((node) => {
      (node as HTMLElement).querySelectorAll<HTMLElement>(".ls-char").forEach((char) => {
        const i = Number(char.style.getPropertyValue("--i"));
        char.style.setProperty("--d", `${Math.round(Math.min(30, 600 / total) * i)}ms`);
      });
    });
    this.prepared.set(index, fragment);
    return fragment;
  }


  /**
   * 长句在 84px 字号下会换到三行，把翻译和下一句挤到同一块区域。
   * 这里按实际行数逐步缩字号，保证当前句最多两行。
   */
  private fitCurrentLine(): void {
    const el = this.currentLine;
    el.style.fontSize = "";
    const computed = getComputedStyle(el);
    const base = parseFloat(computed.fontSize) || 60;
    let size = base;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || size * 1.28;
      const rows = Math.round(el.getBoundingClientRect().height / lineHeight);
      if (rows <= 2) break;
      size *= 0.88;
      if (size < base * 0.45) break;
      el.style.fontSize = `${size.toFixed(1)}px`;
    }
  }

  private paintLine(index: number): void {
    const line = this.lines[index];
    if (!line) return;
    const prev = index > 0 ? (this.lines[index - 1].text ?? "") : "";
    const next = index + 1 < this.lines.length ? (this.lines[index + 1].text ?? "") : "";
    this.prevLine.textContent = prev;
    this.nextLine.textContent = next;
    this.prevLine.dataset.visible = String(!!prev);
    this.nextLine.dataset.visible = String(!!next);

    const prepared = this.buildLine(index);
    if (prepared) {
      this.currentLine.replaceChildren(prepared);
      this.prepared.delete(index);
    }
    // 提前把下一句也建好，切句时只交换节点
    this.buildLine(index + 1);
    for (const key of [...this.prepared.keys()]) {
      if (key < index - 1) this.prepared.delete(key);
    }
    this.fitCurrentLine();
    this.charTimes = this.lineTimes.get(index) ?? [];
    this.translationLine.textContent = line.translation || "";
    this.readingLine.textContent = line.roman || "";
    this.syncTranslationVisibility();
  }

  /** 播放时用音频元素自身的时钟（每帧都准），否则退回播放器状态。 */
  private static readonly SOURCE_IDS: ReadonlyArray<readonly [string, string]> = [
    ["网易云音乐", "netease"],
    ["QQ音乐", "qqmusic"],
    ["AMLL TTML 词库", "amll-ttml"],
    ["LRCLIB", "lrclib"],
    ["AMLL", "lrclib"],
  ];

  /** 把「这版歌词的实际来源」同步到标题和设置面板。 */
  private applyResultSource(result: MusicLyricsResult): void {
    const sourceName = result.source?.name || "";
    const kind = result.source?.kind === "online" ? "在线" : result.source?.kind === "embedded" ? "内嵌" : result.source?.kind === "sidecar" ? "本地文件" : "";
    this.headingSource = sourceName ? (kind ? `${kind} · ${sourceName}` : sourceName) : "";
    this.sourceName = this.headingSource;
    this.displaySourceId = this.displaySourceFor(result);
    this.setSourceStatus("found");
    this.updateHeading();
    this.syncSettingsPanel();
  }

  private displaySourceFor(result: MusicLyricsResult): string | null {
    const kind = result.source?.kind;
    if (kind === "embedded" || kind === "sidecar") return "local";
    const name = result.source?.name || "";
    for (const [label, id] of LyricStage.SOURCE_IDS) {
      if (name.includes(label)) return id;
    }
    return null;
  }

  /** 记住的来源优先；查不到时按「带翻译的在线渠道 → 其他」顺序回退 */
  private preferredSource(): string {
    const value = this.sourceOverride ?? this.preferences.stageSource;
    return STAGE_SOURCES.includes(value) ? value : "local";
  }

  private sourceQuery(): string {
    const onlineMode = document.documentElement.dataset.rhineSource;
    const chosen = this.preferredSource();
    if (onlineMode === "qq" || onlineMode === "netease") return `?source=online&mode=${onlineMode}`;
    if (chosen === "local") return "?source=local";
    const fallback = ["netease", "qqmusic", "amll-ttml", "lrclib"].filter((id) => id !== chosen);
    return `?source=online&providers=${encodeURIComponent([chosen, ...fallback].join(","))}`;
  }

  private setSourceStatus(status: "idle" | "searching" | "found" | "none" | "error") {
    this.sourceStatus = status;
    for (const node of this.root.querySelectorAll<HTMLElement>(".ls-source-status")) {
      node.dataset.status = status;
      node.textContent = status === "searching"
        ? "正在搜索…"
        : status === "found"
          ? ""
          : status === "none"
            ? "未找到可用歌词"
            : status === "error"
              ? "读取失败"
              : "";
    }
  }

  private preferences: LyricsPreferences = getLyricsPreferences();

  private applyPreferences(preferences: LyricsPreferences) {
    this.preferences = preferences;
    const root = this.root;
    root.style.setProperty("--ls-size-current", String(preferences.currentScale));
    root.style.setProperty("--ls-size-translation", String(preferences.translationScale));
    root.style.setProperty("--ls-size-other", String(preferences.otherScale));
    root.dataset.showTranslation = String(preferences.showTranslation);
    root.dataset.showReading = String(preferences.showReading);
    this.syncTranslationVisibility();
    this.syncSettingsPanel();
    if (this.currentLine) this.fitCurrentLine();
  }

  private syncTranslationVisibility() {
    this.translationLine.dataset.visible = String(this.preferences.showTranslation && !!this.translationLine.textContent);
    this.readingLine.dataset.visible = String(this.preferences.showReading && !!this.readingLine.textContent);
  }

  private syncSettingsPanel() {
    if (!this.settingsPanel) return;
    const prefs = this.preferences;
    const selected = this.displaySourceId ?? this.preferredSource();
    for (const button of this.settingsPanel.querySelectorAll<HTMLElement>("[data-ls-source]")) {
      button.dataset.active = String(button.dataset.lsSource === selected);
    }
    for (const button of this.settingsPanel.querySelectorAll<HTMLElement>("[data-ls-source]")) {
      button.dataset.active = String(button.dataset.lsSource === selected);
    }
    const translation = this.settingsPanel.querySelector<HTMLInputElement>('[data-ls-pref="showTranslation"]');
    const reading = this.settingsPanel.querySelector<HTMLInputElement>('[data-ls-pref="showReading"]');
    if (translation) translation.checked = prefs.showTranslation;
    if (reading) reading.checked = prefs.showReading;
    for (const input of this.settingsPanel.querySelectorAll<HTMLInputElement>("[data-ls-size]")) {
      const key = input.dataset.lsSize as "currentScale" | "translationScale" | "otherScale" | undefined;
      if (!key) continue;
      input.value = String(prefs[key]);
      const label = input.parentElement?.querySelector("b");
      if (label) label.textContent = `${Math.round(prefs[key] * 100)}%`;
    }
    const name = this.settingsPanel.querySelector<HTMLElement>(".ls-source-name");
    if (name) name.textContent = this.sourceName || "—";
  }

  private setSettingsOpen(open: boolean, view: "main" | "source" = "main") {
    if (!this.settingsPanel) return;
    this.settingsPanel.hidden = !open;
    this.root.querySelector(".ls-settings-button")?.setAttribute("aria-expanded", String(open));
    for (const node of this.settingsPanel.querySelectorAll<HTMLElement>(".ls-settings-view")) {
      node.hidden = node.dataset.view !== view;
    }
    if (open) this.syncSettingsPanel();
  }

  private closeSettingsIfOutside(event: Event) {
    if (!this.settingsPanel || this.settingsPanel.hidden) return;
    const target = event.target as Node | null;
    if (!target) return;
    if (this.settingsPanel.contains(target)) return;
    if ((target as HTMLElement).closest?.("[data-ls=\"lyric-settings\"]")) return;
    this.setSettingsOpen(false);
  }

  private clock(): number {
    const audio = this.options.audio?.();
    const base = audio && !audio.paused && Number.isFinite(audio.currentTime)
      ? audio.currentTime
      : this.options.getState().currentTime ?? 0;
    return base + this.offset;
  }

  private wakeDock(): void {
    window.clearTimeout(this.dockTimer);
    this.dock?.classList.add("is-dock-open");
  }

  private scheduleDockSleep(): void {
    window.clearTimeout(this.dockTimer);
    this.dockTimer = window.setTimeout(() => {
      if (this.dock && !this.dock.matches(":hover") && !this.dock.contains(document.activeElement)) {
        this.dock.classList.remove("is-dock-open");
      }
    }, 1500);
  }

  private toggleQueue(force?: boolean): void {
    this.queueOpen = force ?? !this.queueOpen;
    this.root.classList.toggle("is-queue-open", this.queueOpen);
    this.renderQueue();
  }

  private renderQueue(): void {
    if (!this.queuePanel) return;
    const state = this.options.getState();
    const queue = state.queue ?? [];
    const count = this.queuePanel.querySelector(".ls-queue-count");
    if (count) count.textContent = `${queue.length} 首`;
    const list = this.queuePanel.querySelector(".ls-queue-list");
    if (!list) return;
    const current = state.currentTrack?.id;
    // 9 万首的队列不能整段拼进 DOM：只渲染当前曲目附近的一段，并说明总范围。
    const total = queue.length;
    const limit = 300;
    let start = 0;
    const currentIndex = current ? queue.findIndex((track) => track.id === current) : -1;
    if (currentIndex >= limit) start = Math.min(Math.max(0, currentIndex - 40), Math.max(0, total - limit));
    const shown = queue.slice(start, start + limit);
    const rows = shown
      .map((track, offset) => {
        const index = start + offset;
        return `<button type="button" class="ls-queue-row" data-queue-track="${track.id}" aria-current="${track.id === current}">
          <span class="ls-queue-index">${String(index + 1).padStart(2, "0")}</span>
          <span class="ls-queue-name"><strong>${(track.title ?? "").replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c] ?? c))}</strong></span>
          <span class="ls-queue-time">${fmt(track.duration ?? 0)}</span>
        </button>`;
      })
      .join("");
    const more = total > limit ? `<p class="ls-queue-empty">队列共 ${total} 首，这里显示 ${start + 1}–${start + shown.length} 首</p>` : "";
    list.innerHTML = rows ? rows + more : '<p class="ls-queue-empty">队列是空的</p>';
  }

  /** 切换动画模式（按钮或 M 键）。 */
  setMode(mode: LyricMode): void {
    if (!LYRIC_MODES.some((item) => item.id === mode)) return;
    this.mode = mode;
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch {
      /* 忽略 */
    }
    this.applyModeChrome();
    this.activeIndex = -2;
    if (mode === "scroll") this.buildScrollList();
  }

  cycleMode(step = 1): void {
    const index = LYRIC_MODES.findIndex((item) => item.id === this.mode);
    const next = LYRIC_MODES[(index + step + LYRIC_MODES.length) % LYRIC_MODES.length];
    this.setMode(next.id);
  }

  private applyModeChrome(): void {
    this.root.dataset.mode = this.mode;
    const scroll = this.mode === "scroll";
    const box = this.root.querySelector(".ls-body") as HTMLElement | null;
    if (box) box.hidden = scroll;
    if (this.scrollBox) this.scrollBox.hidden = !scroll;
    this.modeBar?.querySelectorAll<HTMLElement>("[data-lyric-mode]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.lyricMode === this.mode));
    });
    if (scroll) {
      this.buildScrollList();
      if (this.activeIndex >= 0) this.syncScroll(this.activeIndex, false);
    }
  }

  private buildScrollList(): void {
    if (!this.scrollList) return;
    if (this.scrollList.dataset.count === String(this.lines.length) && this.scrollList.dataset.track === this.trackId) return;
    this.scrollList.dataset.count = String(this.lines.length);
    this.scrollList.dataset.track = this.trackId;
    this.scrollList.innerHTML = this.lines
      .map((line, index) => `<p class="ls-line" data-line="${index}">${(line.text ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c] ?? c))}</p>`)
      .join("");
  }

  private syncScroll(index: number, animate = true): void {
    if (!this.scrollList || !this.scrollBox) return;
    const lines = this.scrollList.children;
    for (let i = 0; i < lines.length; i += 1) {
      const element = lines[i] as HTMLElement;
      element.classList.toggle("is-active", i === index);
      element.classList.toggle("is-near", Math.abs(i - index) === 1);
    }
    const active = lines[index] as HTMLElement | undefined;
    if (!active) return;
    const boxHeight = this.scrollBox.clientHeight || 0;
    const target = active.offsetTop + active.offsetHeight / 2 - boxHeight / 2;
    this.scrollList.style.transition = animate ? "transform 560ms cubic-bezier(0.22, 0.61, 0.36, 1)" : "none";
    this.scrollList.style.transform = `translateY(${-Math.max(0, target)}px)`;
  }

  /** 键盘微调歌词偏移：[ 延后 50ms，] 提前 50ms。 */
  nudgeOffset(step: number): void {
    this.offset = Math.max(-3, Math.min(3, Math.round((this.offset + step) * 100) / 100));
    try {
      localStorage.setItem("rhine.lyricOffset", String(this.offset));
    } catch {
      /* 存不下也不影响本次使用 */
    }
    this.showOffset();
  }

  /** 舞台中央下方的一次性提示（音量、快进、同步偏移）。 */
  showHint(text: string): void {
    if (!this.open_) return;
    if (!this.offsetLabel) {
      const label = document.createElement("div");
      label.className = "ls-offset";
      this.root.append(label);
      this.offsetLabel = label;
    }
    this.offsetLabel.textContent = text;
    this.offsetLabel.dataset.visible = "true";
    window.clearTimeout(this.offsetTimer);
    this.offsetTimer = window.setTimeout(() => {
      if (this.offsetLabel) this.offsetLabel.dataset.visible = "false";
    }, 1400);
  }

  private showOffset(): void {
    const value = this.offset === 0
      ? "同步偏移 0"
      : `同步偏移 ${this.offset > 0 ? "+" : ""}${this.offset.toFixed(2)}s（${this.offset > 0 ? "歌词提前" : "歌词延后"}）`;
    this.showHint(value);
  }

  private offsetTimer = 0;

  private frameStep(delta: number): void {
    const state = this.options.getState();
    const seconds = this.clock();
    const duration = state.duration ?? 0;
    this.timeLabel.textContent = fmt(seconds);
    this.totalLabel.textContent = fmt(duration);
    this.progress.style.width = duration > 0 ? `${Math.min(1, seconds / duration) * 100}%` : "0%";

    this.syncControls(state);
    const index = this.indexAt(seconds);
    if (index !== this.activeIndex) {
      this.activeIndex = index;
      if (index >= 0) {
        if (this.mode === "scroll") {
          this.buildScrollList();
          this.syncScroll(index);
        }
        else this.paintLine(index);
      }
    }

    // 跟唱进度：当前行到下一行之间线性推进（滚动模式用行级高亮，不做逐字）
    if (index >= 0 && this.mode !== "scroll") {
      const chars = this.currentLine.querySelectorAll<HTMLElement>(".ls-char");
      const count = Math.max(1, chars.length);
      let sung: number;
      if (this.charTimes.length === count) {
        // TTML 逐字时间：直接按时间判断唱到哪个字
        sung = 0;
        while (sung < count && this.charTimes[sung] <= seconds) sung += 1;
      } else {
        const start = this.lines[index].time ?? 0;
        const end = index + 1 < this.lines.length ? (this.lines[index + 1].time ?? start + 4) : start + 4;
        const gap = Math.max(0.6, end - start);
        const perChar = Math.min(0.3, Math.max(0.08, (gap / count) * 0.75));
        const span = Math.max(0.3, perChar * count);
        const progress = Math.min(1, Math.max(0, (seconds - start) / span));
        sung = Math.round(progress * count);
      }
      for (let i = 0; i < count; i += 1) {
        const node = chars[i];
        const isSung = i < sung;
        const isCurrent = i === sung - 1 || (sung === 0 && i === 0);
        node.classList.toggle("is-sung", isSung);
        node.classList.toggle("is-current", isSung && isCurrent);
      }
    }

    // 律动交给 CSS 的缓慢呼吸，不再每帧写变量（那会触发整屏样式重算）
  }

  private syncControls(state: MusicPlayerState): void {
    if (!this.dock) return;
    const toggle = this.dock.querySelector<HTMLElement>('[data-ls="toggle"]');
    if (toggle) toggle.textContent = state.playing ? "❚❚" : "▶";
    const shuffle = this.dock.querySelector<HTMLElement>('[data-ls="shuffle"]');
    if (shuffle) shuffle.setAttribute("aria-pressed", String(!!state.shuffle));
    const repeat = this.dock.querySelector<HTMLElement>('[data-ls="repeat"]');
    if (repeat) {
      const labels = { off: "循环关", all: "列表循环", one: "单曲循环" } as const;
      repeat.textContent = labels[state.repeatMode] ?? "循环关";
      repeat.setAttribute("aria-pressed", String(state.repeatMode !== "off"));
    }
    if (this.queueOpen) this.renderQueue();
  }

  private paintPalette(): void {
    try {
      const size = 24;
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext("2d");
      if (!context || !this.cover.complete || !this.cover.naturalWidth) return;
      context.drawImage(this.cover, 0, 0, size, size);
      const data = context.getImageData(0, 0, size, size).data;
      let r = 0, g = 0, b = 0, n = 0;
      let bestSaturation = -1;
      let best = { r: 90, g: 110, b: 140 };
      for (let i = 0; i < data.length; i += 4) {
        const pr = data[i], pg = data[i + 1], pb = data[i + 2];
        r += pr; g += pg; b += pb; n += 1;
        const max = Math.max(pr, pg, pb);
        const min = Math.min(pr, pg, pb);
        const saturation = max === 0 ? 0 : (max - min) / max;
        const lightness = max / 255;
        if (saturation > bestSaturation && lightness > 0.25 && lightness < 0.92) {
          bestSaturation = saturation;
          best = { r: pr, g: pg, b: pb };
        }
      }
      if (!n) return;
      const avg = { r: r / n, g: g / n, b: b / n };
      this.root.style.setProperty("--wash-a", `rgb(${Math.round(avg.r)} ${Math.round(avg.g)} ${Math.round(avg.b)})`);
      this.root.style.setProperty("--wash-b", `rgb(${Math.round(best.r)} ${Math.round(best.g)} ${Math.round(best.b)})`);
    } catch {
      /* 取色失败就用默认配色 */
    }
  }

  /** 不再把音频接进 WebAudio：那条链路会给声音加上几十毫秒延迟，对同步有害。 */
  private attachAudio(): void {
    return;
  }

  private attachAudioDisabled(): void {
    const element = this.options.audio?.();
    if (!element || this.boundAudio === element) return;
    try {
      if (!this.audioContext) {
        const context = new AudioContext();
        const analyser = context.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.8;
        analyser.connect(context.destination);
        this.audioContext = context;
        this.analyser = analyser;
        this.buffer = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      }
      this.audioSource?.disconnect();
      const source = this.audioContext.createMediaElementSource(element);
      source.connect(this.analyser!);
      this.audioSource = source;
      this.boundAudio = element;
      void this.audioContext.resume().catch(() => {});
    } catch {
      this.analyser = undefined;
    }
  }

  private readEnergy(): number {
    if (!this.analyser || !this.buffer) return 0;
    this.analyser.getByteFrequencyData(this.buffer);
    let sum = 0;
    for (let i = 1; i < 6; i += 1) sum += this.buffer[i];
    return sum / (5 * 255);
  }
}
