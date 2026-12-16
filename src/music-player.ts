import { ReplayGain, type GainSettings } from "./music-replaygain.ts";
import type { MusicTrack } from "./music-types";
import { normalizeSongTransition, type SongTransitionMode } from "./music-song-transition.ts";
import { AudioClockSuspended, BrowserGaplessPlayer } from "./music-browser-gapless.ts";

export interface AudioOutputDevice { id: string; name: string }
export interface AudioCapabilities {
  nativeDriver?: "wasapi" | "coreaudio";
  decoderAvailable: boolean;
  nativeAvailable: boolean;
  devices: AudioOutputDevice[];
  decoder?: string | null;
  decoderError?: string | null;
  nativeError?: string | null;
}
interface NativeState {
  trackId: string; playing: boolean; currentTime: number; duration: number;
  deviceId: string; endedSerial: number; error?: string;
  nextTrackId?: string; boundarySerial?: number;
  underruns?: number; lateCallbacks?: number; switches?: number;
}

export interface MusicPlayerState {
  transport: "idle" | "loading" | "playing" | "paused" | "error";
  currentTrack: MusicTrack | null;
  queue: readonly MusicTrack[];
  currentIndex: number;
  /** Desktop player extras: shuffle order and repeat mode. */
  shuffle: boolean;
  repeatMode: "off" | "all" | "one";
  playing: boolean;
  loading: boolean;
  duration: number;
  currentTime: number;
  volume: number;
  songTransitionMode: SongTransitionMode;
  /** Legacy read-only projection; new settings use songTransitionMode. */
  songFadeEnabled: boolean;
  bgmVolume: number;
  bgmEnabled: boolean;
  bgmPlaying: boolean;
  error: string | null;
  bgmError: string | null;
  backend: "browser" | "coreaudio";
  outputDeviceId: string;
  outputDevices: AudioOutputDevice[];
  decoderAvailable: boolean;
  nativeAvailable: boolean;
  outputError: string | null;
  transitionWarning: string | null;
}

type Listener = (state: MusicPlayerState) => void;
type Transport = MusicPlayerState["transport"];
type Fade = { timer: ReturnType<typeof setTimeout>; finish: () => void };

const SONG_FADE_MS = 450;
const MANUAL_FADE_MS = 140;
const unit = (value: number) => Math.max(0, Math.min(1, value));
const seconds = (value: number) =>
  Number.isFinite(value) && value > 0 ? value : 0;
const isDsdTrack = (track: MusicTrack) =>
  /^(DSD|DSF|DFF)$/i.test(track.format) || /\.(dsf|dff)$/i.test(track.relativePath ?? "");
const uniqueTracks = (tracks: readonly MusicTrack[]): MusicTrack[] => {
  const seen = new Set<string>();
  return tracks.filter((track) => {
    if (seen.has(track.id)) return false;
    seen.add(track.id);
    return true;
  });
};

/** Music transport is independent from TerminalAudio and the Three.js scene lifecycle. */
const SHUFFLE_KEY = "rhine.desktop.shuffle";
const REPEAT_KEY = "rhine.desktop.repeat";
const VOLUME_KEY = "rhine.desktop.volume";
const readStoredVolume = (): number | undefined => {
  try {
    const raw = localStorage.getItem(VOLUME_KEY);
    if (raw === null) return undefined;
    const value = Number(raw);
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : undefined;
  } catch {
    return undefined;
  }
};
const readStoredShuffle = (): boolean => {
  try {
    return localStorage.getItem(SHUFFLE_KEY) === "1";
  } catch {
    return false;
  }
};
const readStoredRepeat = (): "off" | "all" | "one" => {
  try {
    const value = localStorage.getItem(REPEAT_KEY);
    return value === "all" || value === "one" ? value : "off";
  } catch {
    return "off";
  }
};
const storePreference = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode or a restricted profile: preferences simply stay in memory.
  }
};

export class MusicPlayer {
  private value: Omit<MusicPlayerState, "transport">;
  private listeners = new Set<Listener>();
  private song?: HTMLAudioElement;

  /** 供全屏歌词舞台做低频分析取用。 */
  get audioElement(): HTMLAudioElement | undefined { return this.song; }
  private songTrackId?: string;
  private songGain = 1;
  private songFade?: Fade & { target: number };
  private readonly bgm: HTMLAudioElement;
  /** 开启随机前的原始顺序，关掉随机时恢复。 */
  private preShuffleQueue?: MusicTrack[];
  private transport: Transport = "idle";
  private operation = 0;
  private bgmOperation = 0;
  private bgmTarget = 0;
  private bgmTask: Promise<void> = Promise.resolve();
  private fade?: Fade;
  private gestureReceived = false;
  private disposed = false;
  private pendingSeek: number | null = null;
  private preparation?: AbortController;
  private nativePoll?: ReturnType<typeof setTimeout>;
  private nativeEndedSerial = 0;
  private outputOperation = 0;
  private nativePollEpoch = 0;
  private gapless?: BrowserGaplessPlayer;
  private gaplessFallback = false;
  /** 单曲循环时把队列收成一首，原队列存在这里 */
  private repeatOneBackup?: { queue: readonly MusicTrack[]; index: number };
  private nativePreparedId?: string;
  private nativeHandoffId?: string;
  private nativePrepareGeneration = 0;
  private onlineSeekTimer?: ReturnType<typeof setTimeout>;
  private seekingOperation?: number;

  constructor(
    options: {
      volume?: number;
      songTransitionMode?: SongTransitionMode;
      songFadeEnabled?: boolean;
      bgmVolume?: number;
      bgmEnabled?: boolean;
    } = {},
  ) {
    const transitionMode = normalizeSongTransition(options.songTransitionMode, options.songFadeEnabled);
    this.value = {
      currentTrack: null,
      queue: [],
      currentIndex: -1,
      shuffle: readStoredShuffle(),
      repeatMode: readStoredRepeat(),
      playing: false,
      loading: false,
      duration: 0,
      currentTime: 0,
      volume: Number.isFinite(options.volume) ? unit(options.volume!) : (readStoredVolume() ?? 0.7),
      songTransitionMode: transitionMode,
      songFadeEnabled: transitionMode !== "gapless",
      bgmVolume: Number.isFinite(options.bgmVolume)
        ? unit(options.bgmVolume!)
        : 0.18,
      bgmEnabled: options.bgmEnabled ?? true,
      bgmPlaying: false,
      error: null,
      bgmError: null,
      backend: "browser",
      outputDeviceId: "default",
      outputDevices: [{ id: "default", name: "系统默认输出" }],
      decoderAvailable: false,
      nativeAvailable: false,
      outputError: null,
      transitionWarning: null,
    };
    this.bgm = new Audio("/audio/atmosphere.ogg");
    this.bgm.loop = true;
    this.bgm.preload = "none";
    this.bgm.volume = 0;
    this.bgm.addEventListener("error", this.onBgmError);
    document.addEventListener("pointerdown", this.onGesture, { capture: true });
    document.addEventListener("keydown", this.onGesture, { capture: true });
    // Intentionally no visibilitychange handler: music must continue in the background.
  }

  get state(): MusicPlayerState {
    // Queue edits always replace the array. Keep the shared read-only view
    // stable across progress ticks, including animation-frame lyric reads.
    const queue = this.value.queue;
    if (!Object.isFrozen(queue)) Object.freeze(queue);
    return { ...this.value, transport: this.transport };
  }

  subscribe(listener: Listener): () => void {
    if (this.disposed) return () => {};
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private windowsOutput = false;
  async refreshOutputs(): Promise<AudioCapabilities> {
    const response = await fetch("/api/audio/capabilities");
    const capabilities = await response.json() as AudioCapabilities & { error?: string };
    if (!response.ok) throw new Error(capabilities.error || "无法读取音频输出");
    if (!this.disposed) {
      this.windowsOutput = capabilities.nativeDriver === "wasapi";
      this.value.decoderAvailable = capabilities.decoderAvailable;
      this.value.nativeAvailable = capabilities.nativeAvailable;
      this.value.outputDevices = capabilities.devices;
      this.value.outputError = capabilities.nativeError ?? (this.windowsOutput ? null : capabilities.decoderError) ?? null;
      this.emit();
    }
    return capabilities;
  }

  async setBackend(backend: "browser" | "coreaudio", deviceId = "default", discovered?: AudioCapabilities): Promise<void> {
    if (this.disposed) return;
    const outputRequest = ++this.outputOperation;
    if (backend === "coreaudio") {
      const capabilities = discovered ?? await this.refreshOutputs();
      if (outputRequest !== this.outputOperation || this.disposed) return;
      if (!capabilities.nativeAvailable) throw new Error(capabilities.nativeError || "CoreAudio 输出不可用，请检查 FFmpeg 和 Apple Command Line Tools");
    }
    if (this.value.backend === "coreaudio") await this.cancelNativeNext();
    if (outputRequest !== this.outputOperation || this.disposed) return;
    void this.gapless?.trackId;
    const current = this.value.currentTrack;
    const position = this.gapless?.trackId ? this.gapless.position : this.value.currentTime;
    const resume = this.expectsSong();
    ++this.operation;
    this.preparation?.abort();
    this.gapless?.stop(); this.cancelNativeNext();
    this.gaplessFallback = false; this.value.transitionWarning = null;
    this.releaseSong();
    this.value.playing = false; this.value.loading = false; this.value.error = null;
    this.transport = resume ? "loading" : current ? "paused" : "idle";
    if (this.value.backend === "coreaudio") await this.nativeCommand({ action: "stop" }).catch(() => {});
    if (outputRequest !== this.outputOperation || this.disposed) return;
    this.value.backend = backend;
    this.value.outputDeviceId = deviceId;
    this.value.outputError = null;
    if (backend === "coreaudio") {
      try { await this.nativeCommand({ action: "device", deviceId }); }
      catch (error) {
        if (outputRequest !== this.outputOperation || this.disposed) return;
        this.value.backend = "browser";
        this.transport = current ? "paused" : "idle";
        this.value.outputError = error instanceof Error ? error.message : "输出设备不可用";
        this.emit(); throw error;
      }
      if (outputRequest !== this.outputOperation || this.disposed) return;
    }
    this.stopNativePoll();
    this.value.currentTime = position;
    this.pendingSeek = current ? position : null;
    this.emit();
    if (resume && current) {
      await this.play(current.id);
      if (outputRequest === this.outputOperation && !(this.windowsOutput && this.value.backend === "coreaudio"))
        this.seek(position);
    }
  }

  async setOutputDevice(deviceId: string): Promise<void> {
    if (this.disposed) return;
    const outputRequest = ++this.outputOperation;
    if (this.value.backend !== "coreaudio") { this.value.outputDeviceId = deviceId; this.emit(); return; }
    try {
      await this.cancelNativeNext();
      if (outputRequest !== this.outputOperation || this.disposed) return;
      const state = await this.nativeCommand({ action: "device", deviceId });
      if (outputRequest !== this.outputOperation || this.disposed) return;
      this.adoptNativePosition(state);
      this.value.outputDeviceId = state.deviceId;
      this.value.outputError = null;
      this.emit();
      this.prepareSuccessor();
    } catch (error) {
      if (outputRequest !== this.outputOperation || this.disposed) return;
      this.value.outputError = error instanceof Error ? error.message : "输出设备不可用";
      if (this.windowsOutput) await this.nativeFailure(this.operation, error);
      else this.fail(this.value.outputError);
      throw error;
    }
  }

  setQueue(tracks: readonly MusicTrack[], options: { keepOrder?: boolean } = {}): void {
    if (this.disposed) return;
    void this.gapless?.trackId;
    let queue = uniqueTracks(tracks);
    // 随机播放时换队列（比如切分类）也要保持随机，否则会退回顺序播放
    if (this.value.shuffle && !options.keepOrder) {
      this.preShuffleQueue = [...queue];
      queue = this.shuffleTracks(queue, this.value.currentTrack);
    }
    if (this.value.repeatMode === "one" && this.value.currentTrack) {
      // 单曲循环期间队列视图保持一首，新队列记到备份里，退出时还原
      const track = this.value.currentTrack;
      const at = queue.findIndex((item) => item.id === track.id);
      this.repeatOneBackup = { queue, index: at >= 0 ? at : 0 };
      this.value.queue = [track];
      this.value.currentIndex = 0;
      this.emit();
      return;
    }
    this.value.queue = queue;
    const apply = () => {
      const id = this.value.currentTrack?.id;
      const index = queue.findIndex((track) => track.id === id);
      if (id && index === -1) {
        this.stop(); this.value.currentTrack = null; this.value.duration = 0;
      } else if (index !== -1) this.value.currentTrack = queue[index];
      this.value.currentIndex = index; this.prepareSuccessor(); this.emit();
    };
    if (this.value.backend === "coreaudio" && this.nativePreparedId) {
      const operation = this.operation;
      void this.cancelNativeNext().then(() => {
        if (!this.disposed && operation === this.operation && this.value.queue === queue) apply();
      });
    } else apply();
  }

  /** 把一首歌插到当前曲目之后，不打断正在播放的，也不改动随机顺序的其余部分。 */
  playNext(track: MusicTrack): void {
    if (this.disposed || !track || track.id === this.value.currentTrack?.id) return;
    const insert = (items: readonly MusicTrack[]) => {
      const queue = items.filter(item => item.id !== track.id);
      const at = queue.findIndex(item => item.id === this.value.currentTrack?.id);
      queue.splice(at + 1, 0, track);
      return queue;
    };
    if (this.preShuffleQueue) this.preShuffleQueue = insert(this.preShuffleQueue);
    this.setQueue(insert(this.repeatOneBackup?.queue ?? this.value.queue), { keepOrder: true });
  }

  appendTrack(track: MusicTrack): boolean {
    const queue = this.repeatOneBackup?.queue ?? this.value.queue;
    if (this.disposed || queue.some(item => item.id === track.id)) return false;
    if (this.preShuffleQueue) this.preShuffleQueue.push(track);
    this.setQueue([...queue, track], { keepOrder: true });
    return true;
  }

  private warmKey = "";
  private warmUntil = 0;
  private warmController?: AbortController;

  private warmOnline(track: MusicTrack): void {
    const url = track.audioUrl;
    if (!/^\/api\/online\/(qq|netease)\/stream\?/.test(url)) return;
    if (this.warmKey === url && performance.now() < this.warmUntil) return;
    this.warmController?.abort();
    const controller = this.warmController = new AbortController();
    this.warmKey = url;
    this.warmUntil = performance.now() + 12000;
    void fetch(url.replace("/stream?", "/url?") + "&warm=1", {
      cache: "no-store", signal: controller.signal,
    }).then(response => response.body?.cancel()).catch(() => {
      if (controller === this.warmController) this.warmKey = "";
    });
  }

  async play(id: string, tracks?: readonly MusicTrack[], automatic = false): Promise<void> {
    if (this.disposed) return;
    // 单曲循环时换歌：用新队列替换，并按新歌重建「单曲」队列
    if (this.value.repeatMode === "one" && tracks) {
      const nextQueue = uniqueTracks(tracks);
      const nextIndex = nextQueue.findIndex((track) => track.id === id);
      if (nextIndex !== -1) {
        this.repeatOneBackup = { queue: nextQueue, index: nextIndex };
        this.value.queue = [nextQueue[nextIndex]];
        this.value.currentIndex = 0;
      }
    }
    let queue = tracks ? uniqueTracks(tracks) : this.value.queue;
    let index = queue.findIndex((track) => track.id === id);
    // 随机模式下手动点歌：把新队列也打乱，否则接下来会按顺序播
    if (tracks && index !== -1 && this.value.shuffle) {
      this.preShuffleQueue = [...queue];
      queue = this.shuffleTracks(queue, queue[index]);
      index = 0;
      this.value.queue = queue;
    }
    if (tracks && (queue.length !== this.value.queue.length || queue.some((track, i) => track.id !== this.value.queue[i]?.id))) {
      this.gaplessFallback = false; this.value.transitionWarning = null;
    }
    if (index === -1) {
      this.value.error = "这首歌曲已不在播放队列中，请重新选择。";
      this.emit();
      return;
    }
    const track = queue[index];
    if (this.value.repeatMode === "one" && queue.length > 1) {
      // 单曲循环：队列只留这一首，原队列留给退出循环时还原
      this.repeatOneBackup = { queue, index };
      queue = [track];
      index = 0;
      this.value.queue = queue;
      this.value.currentIndex = 0;
    }
    const manual = !automatic && !!this.value.currentTrack && this.value.currentTrack.id !== track.id;
    if (manual) this.warmOnline(track);
    if (this.value.backend === "coreaudio") return this.playNative(track, queue, index, manual);
    if (this.value.songTransitionMode === "gapless" && !this.gaplessFallback)
      return this.playGapless(track, queue, index);
    this.gapless?.stop();
    this.preparation?.abort();
    // Updating the queue in a play request keeps cross-album switches in the same fade.
    this.value.queue = queue;
    const request = ++this.operation;
    const retainedSeek = this.value.currentTrack?.id === id ? this.pendingSeek : null;
    this.cancelSongFade();
    const resume =
      this.songTrackId === id && this.song && !this.song.ended
        ? this.song
        : undefined;
    this.value.currentTrack = track;
    this.value.currentIndex = index;
    this.value.error = null;
    this.value.loading = true;
    this.transport = "loading";
    this.value.playing = !!resume && !resume.paused;
    this.value.currentTime = resume
      ? this.pendingSeek ?? seconds(resume.currentTime)
      : retainedSeek ?? 0;
    this.value.duration =
      (resume ? seconds(resume.duration) : 0) || seconds(track.duration);
    if (!resume) this.pendingSeek = retainedSeek;
    const unsupported = this.unsupported(track);
    if (unsupported) {
      this.fail(unsupported);
      return;
    }
    this.emit();
    if (request !== this.operation || this.disposed) return;

    // Count the outgoing envelope toward the gain lookup budget.
    const gainReady = this.normalization.settings.mode !== "off" && !resume
      ? this.normalization.beforeStart(track, () => request === this.operation && !this.disposed)
      : undefined;
    if (!resume) {
      const outgoing = this.song;
      if (
        outgoing &&
        !outgoing.paused &&
        !outgoing.ended &&
        this.value.songTransitionMode !== "gapless"
      ) {
        await this.fadeSong(outgoing, 0, manual ? MANUAL_FADE_MS : SONG_FADE_MS);
        if (request !== this.operation || this.disposed) return;
      }
      // Release the outgoing source before the next one can start: songs never overlap.
      this.releaseSong();
      this.pendingSeek = retainedSeek;
    }
    let audioUrl = track.audioUrl;
    // Older indexes marked DSD undecodable. Always prepare a PCM source for it,
    // including when that cached entry predates decodedAudioUrl.
    const dsd = isDsdTrack(track);
    const decodedAudioUrl = track.decodedAudioUrl || (dsd ? `/api/decoded-audio/${encodeURIComponent(track.id)}` : undefined);
    if (!resume && decodedAudioUrl && (dsd || track.localDecodable !== false)) {
      const controller = new AbortController();
      this.preparation = controller;
      try {
        const response = await fetch(`/api/audio/prepare/${encodeURIComponent(track.id)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", signal: controller.signal });
        const result = await response.json() as { audioUrl?: string; duration?: number; error?: string };
        if (request !== this.operation || this.disposed || controller.signal.aborted) return;
        if (!response.ok) {
          if (response.status !== 503 || dsd || !track.browserPlayable) throw new Error(result.error || "音频解码失败");
        } else {
          audioUrl = result.audioUrl || decodedAudioUrl;
          this.value.duration = seconds(result.duration || 0) || this.value.duration;
        }
      } catch (error) {
        if (request !== this.operation || this.disposed || controller.signal.aborted) return;
        this.fail(error instanceof Error ? error.message : "本地解码失败"); return;
      } finally { if (this.preparation === controller) this.preparation = undefined; }
      if (request !== this.operation || this.disposed) return;
    }
    if (gainReady) {
      await gainReady;
      if (request !== this.operation || this.disposed) return;
    }
    const audio = this.song ?? this.createSong(track, audioUrl);

    // A shared transition promise keeps rapid BGM toggles from bypassing this silence gate.
    await this.reconcileBgm();
    if (request !== this.operation || this.disposed || this.song !== audio)
      return;
    try {
      if (this.songNode && this.gainContext?.state === "suspended") void this.gainContext.resume().catch(() => {});
      await audio.play();
      if (request !== this.operation || this.disposed || this.song !== audio) {
        if (this.song !== audio || !this.expectsSong()) audio.pause();
        return;
      }
      if (!audio.paused) {
        this.transport = "playing";
        this.value.playing = true;
        this.value.loading = false;
        this.emit();
        if (request !== this.operation || this.disposed || this.song !== audio)
          return;
        if (this.value.songTransitionMode === "fade-in-out") await this.fadeSong(audio, 1, manual ? MANUAL_FADE_MS : SONG_FADE_MS);
        else this.setSongGain(1);
      }
    } catch (error) {
      if (request !== this.operation || this.disposed || this.song !== audio)
        return;
      this.fail(this.playbackError(track, error));
    }
  }

  async reloadOnlineTrack(id: string): Promise<void> {
    const track = this.value.currentTrack;
    if (this.disposed || track?.id !== id || !track.audioUrl.startsWith("/api/online/")) return;
    if (this.normalization.settings.mode !== "off") this.observeNormalization();
    if (this.windowsOutput && this.value.backend === "coreaudio") {
      this.pendingSeek = this.value.currentTime;
      if (this.expectsSong()) await this.play(id);
      return;
    }
    const position = this.pendingSeek ?? (this.gapless?.trackId === id ? this.gapless.position :
      this.songTrackId === id && this.song ? seconds(this.song.currentTime) : this.value.currentTime);
    const resume = this.expectsSong();
    ++this.operation;
    this.preparation?.abort();
    this.gapless?.stop();
    this.releaseSong();
    this.pendingSeek = position;
    if (resume) await this.play(id);
    else if (this.transport === "paused") this.createSong(track);
  }

  async toggle(): Promise<void> {
    if (this.disposed) return;
    void this.gapless?.trackId;
    if (this.value.backend === "coreaudio") {
      if (this.expectsSong()) {
        const request = ++this.operation;
        const cancelled = this.cancelNativeNext();
        this.transport = "paused"; this.value.playing = false; this.value.loading = false;
        this.emit();
        try {
          await cancelled;
          if (request !== this.operation || this.disposed) return;
          const state = await this.nativeCommand({ action: "pause" });
          if (request !== this.operation || this.disposed) return;
          this.adoptNativePosition(state); this.emit();
        } catch (error) { if (request === this.operation && !this.disposed) this.fail(error instanceof Error ? error.message : "原生输出暂停失败"); }
      } else { const track = this.value.currentTrack ?? this.value.queue[0]; if (track) await this.play(track.id); }
      return;
    }
    if (this.transport === "loading" || this.transport === "playing") {
      ++this.operation;
      this.preparation?.abort();
      if (this.gapless?.trackId) this.value.currentTime = this.gapless.pause();
      this.cancelSongFade();
      this.transport = "paused";
      this.song?.pause();
      if (this.songTrackId !== this.value.currentTrack?.id) this.releaseSong();
      else this.setSongGain(1);
      this.value.playing = false;
      this.value.loading = false;
      this.emit();
      await this.reconcileBgm();
      return;
    }
    const track = this.value.currentTrack ?? this.value.queue[0];
    if (track) await this.play(track.id);
  }

  async next(): Promise<void> {
    if (this.disposed) return;
    if (this.value.backend === "coreaudio" && !(this.windowsOutput && this.transport === "loading")) {
      const operation = this.operation; await this.cancelNativeNext();
      if (operation !== this.operation || this.disposed) return;
    }
    void this.gapless?.trackId;
    const index = this.stepIndex(1);
    if (index === null) {
      this.stop();
      return;
    }
    await this.play(this.value.queue[index].id);
  }

  async previous(): Promise<void> {
    if (this.disposed) return;
    if (this.value.backend === "coreaudio" && !(this.windowsOutput && this.transport === "loading")) {
      const operation = this.operation; await this.cancelNativeNext();
      if (operation !== this.operation || this.disposed) return;
    }
    void this.gapless?.trackId;
    if (this.value.currentTime > 3 && (this.song || this.gapless?.trackId || this.value.backend === "coreaudio")) {
      this.seek(0);
      return;
    }
    const index = this.stepIndex(-1);
    const track = index === null ? undefined : this.value.queue[index];
    if (track) {
      if (track.id === this.value.currentTrack?.id) this.seek(0);
      await this.play(track.id);
    }
  }

  setShuffle(enabled: boolean): void {
    if (this.value.shuffle === enabled) return;
    this.value.shuffle = enabled;
    if (enabled) {
      // 记住原顺序，并把队列打乱一次：当前歌曲留在首位，其余随机排列。
      this.preShuffleQueue = [...this.value.queue];
      this.setQueue(this.shuffleTracks(this.value.queue, this.value.currentTrack), { keepOrder: true });
    } else if (this.preShuffleQueue) {
      const current = this.value.currentTrack;
      const restored = this.preShuffleQueue;
      this.preShuffleQueue = undefined;
      const present = current ? restored.some((track) => track.id === current.id) : true;
      this.setQueue(present || !current ? restored : [current, ...restored], { keepOrder: true });
    }
    storePreference(SHUFFLE_KEY, enabled ? "1" : "0");
    this.emit();
  }

  setRepeatMode(mode: "off" | "all" | "one"): void {
    if (this.value.repeatMode === mode) return;
    const previous = this.value.repeatMode;
    this.value.repeatMode = mode;
    if (mode === "one") {
      // 单曲循环：队列只留当前这一首，任何「下一首」都只会回到它
      const track = this.value.currentTrack;
      if (track) {
        this.repeatOneBackup = { queue: [...this.value.queue], index: this.value.currentIndex };
        this.value.queue = [track];
        this.value.currentIndex = 0;
      }
      this.cancelPreparedSuccessor();
    } else if (previous === "one" && this.repeatOneBackup) {
      const { queue, index } = this.repeatOneBackup;
      this.repeatOneBackup = undefined;
      const currentId = this.value.currentTrack?.id;
      const at = queue.findIndex((track) => track.id === currentId);
      this.value.queue = queue;
      this.value.currentIndex = at >= 0 ? at : Math.max(0, Math.min(index, queue.length - 1));
      this.value.currentTrack = queue[this.value.currentIndex] ?? this.value.currentTrack;
    }
    if (this.song) this.song.loop = mode === "one";
    storePreference(REPEAT_KEY, mode);
    this.emit();
  }

  /** 队列末尾或单曲循环时，取消正在解码或已排定的下一首。 */
  private cancelPreparedSuccessor(): void {
    if (this.value.backend === "browser") {
      this.gapless?.cancelNext();
    } else {
      this.cancelNativeNext(false);
      this.nativePreparedId = undefined;
    }
  }

  /** One step along the queue: honours shuffle, repeat-all and repeat-one. */
  /** 打乱队列：当前曲目留在首位，其余随机排列。 */
  private shuffleTracks(queue: readonly MusicTrack[], keepFirst?: MusicTrack | null): MusicTrack[] {
    const rest = queue.filter((track) => track.id !== keepFirst?.id);
    for (let index = rest.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(Math.random() * (index + 1));
      const value = rest[index];
      rest[index] = rest[swap];
      rest[swap] = value;
    }
    return keepFirst ? [keepFirst, ...rest] : rest;
  }

  upcomingTrack(): MusicTrack | undefined {
    const index = this.stepIndex(1, true);
    return index === null || index === this.value.currentIndex ? undefined : this.value.queue[index];
  }

  private stepIndex(step: 1 | -1, natural = false): number | null {
    const queue = this.value.queue;
    if (queue.length === 0) return null;
    const current = this.value.currentIndex;
    if (current < 0) return 0;
    if (natural && this.value.repeatMode === "one") return current;
    // 随机播放已把队列本身打乱（见 setShuffle），这里按顺序走即可，
    // 这样"队列面板"显示的就是真正的播放顺序。
    const next = current + step;
    if (next >= 0 && next < queue.length) return next;
    if (this.value.repeatMode === "all") return (next + queue.length) % queue.length;
    return null;
  }

  seek(position: number): void {
    if (this.disposed || !Number.isFinite(position)) return;
    if (this.value.backend === "coreaudio") {
      if (this.transport === "loading") { this.pendingSeek = Math.max(0, position); this.value.currentTime = this.pendingSeek; this.emit(); return; }
      const target = Math.max(0, this.value.duration > 0 ? Math.min(this.value.duration, position) : position);
      this.value.currentTime = target; this.emit();
      const operation = ++this.operation;
      const online = this.windowsOutput && this.value.currentTrack?.audioUrl?.startsWith("/api/online/");
      clearTimeout(this.onlineSeekTimer);
      this.seekingOperation = operation;
      const commit = async () => {
        if (operation !== this.operation || this.disposed) return;
        try {
          await this.cancelNativeNext();
          if (operation !== this.operation || this.disposed) return;
          const state = await this.nativeCommand({ action: "seek", position: target });
          if (operation === this.operation && !this.disposed) {
            this.adoptNativePosition(state); this.emit(); this.prepareSuccessor();
          }
        } catch (error) {
          if (operation === this.operation && !this.disposed) this.fail((error as Error).message);
        } finally {
          if (this.seekingOperation === operation) this.seekingOperation = undefined;
        }
      };
      // Repeated key events or mini-player scrubs should open only the final range.
      if (online) this.onlineSeekTimer = setTimeout(() => void commit(), 48);
      else void commit();
      return;
    }
    if (this.gapless?.trackId) {
      this.gapless.seek(position); this.prepareSuccessor(); return;
    }
    if (!this.song && this.transport === "loading") { this.pendingSeek = Math.max(0, position); this.value.currentTime = this.pendingSeek; this.emit(); return; }
    if (
      this.disposed ||
      !this.song ||
      this.songTrackId !== this.value.currentTrack?.id ||
      !Number.isFinite(position)
    )
      return;
    const duration = seconds(this.song.duration) || this.value.duration;
    const target = Math.max(
      0,
      duration > 0 ? Math.min(duration, position) : position,
    );
    this.pendingSeek = target;
    if (this.song.readyState >= 1) this.applySeek(this.song);
    this.value.currentTime = target;
    this.emit();
  }

  stop({ clearCurrent = false } = {}): void {
    if (this.disposed) return;
    ++this.operation;
    this.preparation?.abort();
    this.gapless?.stop(); void this.cancelNativeNext(false);
    this.gaplessFallback = false; this.value.transitionWarning = null;
    if (this.value.backend === "coreaudio") void this.nativeCommand({ action: "stop" }).catch(() => {});
    this.transport = "idle";
    this.releaseSong();
    this.value.playing = false;
    this.value.loading = false;
    this.value.currentTime = 0;
    this.value.error = null;
    if (clearCurrent) {
      this.pendingSeek = null;
      this.value.currentTrack = null;
      this.value.currentIndex = -1;
      this.value.duration = 0;
    }
    this.emit();
    void this.reconcileBgm();
  }

  private readonly normalization = new ReplayGain(track => this.applyNormalization(track));
  private gainContext?: AudioContext;
  private songNode?: GainNode;
  private songSource?: MediaElementAudioSourceNode;
  private observedQueue?: readonly MusicTrack[];
  private observedKey = "";

  setReplayGain(settings: GainSettings): void {
    this.observedKey = "";
    this.normalization.settings = { ...settings };
    this.observeNormalization();
    const current = this.value.currentTrack;
    if (current) this.applyNormalization(current);
    const next = this.value.queue[this.stepIndex(1, true) ?? -1];
    if (next && next !== current) this.applyNormalization(next);
  }

  private gainLookahead(): MusicTrack[] {
    const { queue, currentIndex, repeatMode } = this.value;
    if (currentIndex < 0 || repeatMode === "one") return [];
    const upcoming: MusicTrack[] = [];
    // Shuffle is already reflected in queue order. Do not walk past the end
    // unless list repeat is enabled, or request a duplicate of this song.
    for (let step = 1; step <= 2 && step < queue.length; step++) {
      const position = currentIndex + step;
      if (position >= queue.length && repeatMode !== "all") break;
      upcoming.push(queue[position % queue.length]);
    }
    return upcoming;
  }

  private observeNormalization(): void {
    this.normalization.observe(this.value.currentTrack, ...this.gainLookahead());
  }

  private applyNormalization(track: MusicTrack): void {
    const factor = this.normalization.factor(track);
    if (this.song && this.songTrackId === track.id) {
      if (!this.songNode && this.normalization.settings.mode !== "off" && typeof AudioContext !== "undefined") {
        try {
          const context = this.gainContext ??= new AudioContext();
          if (context.state === "suspended") void context.resume().catch(() => {});
          const node = context.createGain();
          node.connect(context.destination);
          this.songSource = context.createMediaElementSource(this.song);
          this.songSource.connect(node);
          this.songNode = node;
        } catch { /* Native element volume remains available. */ }
      }
      if (this.songNode) this.songNode.gain.setTargetAtTime(factor, this.songNode.context.currentTime, .055);
      this.setSongGain(this.songGain);
    }
    this.gapless?.refreshGain();
    if (this.windowsOutput && this.value.backend === "coreaudio")
      void this.nativeCommand({ action: "replayGain", trackId: track.id, replayGain: factor }).catch(() => {});
  }

  setVolume(volume: number): void {
    if (this.disposed || !Number.isFinite(volume)) return;
    this.value.volume = unit(volume);
    // Muting is temporary: remember the last audible level so a restart does
    // not come back silent.
    if (this.value.volume > 0.001) storePreference(VOLUME_KEY, String(this.value.volume));
    this.gapless?.volume(this.value.volume);
    if (this.value.backend === "coreaudio") void this.nativeCommand({ action: "volume", volume: this.value.volume }).catch((error) => { this.value.outputError = error.message; this.emit(); });
    this.setSongGain(this.songGain);
    this.emit();
  }

  setSongTransitionMode(mode: SongTransitionMode): void {
    if (this.disposed) return;
    const transitionMode = normalizeSongTransition(mode);
    const previous = this.value.songTransitionMode;
    const position = this.gapless?.trackId ? this.gapless.position : this.value.currentTime;
    const resume = this.expectsSong();
    this.value.songTransitionMode = transitionMode;
    this.value.songFadeEnabled = transitionMode !== "gapless";
    this.gaplessFallback = false; this.value.transitionWarning = null;
    if (this.value.backend === "coreaudio") {
      const output = this.outputOperation;
      const operation = this.operation;
      void this.cancelNativeNext().then(() => {
        if (this.disposed || this.value.backend !== "coreaudio" || output !== this.outputOperation || operation !== this.operation || this.value.songTransitionMode !== transitionMode) return;
        return this.nativeCommand({ action: "transition", transitionMode });
      }).then(state => {
        if (state && operation === this.operation) { this.adoptNativePosition(state); this.emit(); this.prepareSuccessor(); }
      }).catch((error) => {
        if (this.disposed || this.value.backend !== "coreaudio" || output !== this.outputOperation) return;
        this.value.outputError = error instanceof Error ? error.message : "无法更新歌曲衔接方式";
        this.emit();
      });
    } else if (previous !== transitionMode && (previous === "gapless" || transitionMode === "gapless")) {
      // A transport change retains the actual position and paused state. It
      // cannot leave a previously scheduled next source alive in the old engine.
      ++this.operation; this.preparation?.abort();
      this.gapless?.stop(); this.releaseSong();
      this.value.currentTime = position; this.pendingSeek = position;
      this.value.playing = false; this.value.loading = false;
      this.transport = this.value.currentTrack ? "paused" : "idle";
      if (resume && this.value.currentTrack) void this.play(this.value.currentTrack.id);
    }
    if ((this.songFade?.target === 0 && transitionMode === "gapless") ||
      (this.songFade?.target === 1 && transitionMode !== "fade-in-out")) {
      this.cancelSongFade();
      // Finishing an incoming fade must restore full user volume. An outgoing
      // switch retains source ownership until its awaiting operation resumes.
      if (this.songTrackId === this.value.currentTrack?.id) this.setSongGain(1);
    }
    this.emit();
  }

  /** Compatibility for callers with an older saved boolean. */
  setSongFadeEnabled(enabled: boolean): void {
    this.setSongTransitionMode(enabled ? "fade-in-out" : "gapless");
  }

  setBgmVolume(volume: number): void {
    if (this.disposed || !Number.isFinite(volume)) return;
    this.value.bgmVolume = unit(volume);
    this.emit();
    void this.reconcileBgm();
  }

  setBgmEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.value.bgmEnabled = enabled;
    this.value.bgmError = null;
    this.emit();
    void this.reconcileBgm();
  }

  dispose(): void {
    if (this.disposed) return;
    clearTimeout(this.onlineSeekTimer);
    // pagehide may unload this document before a normal fetch reaches the local
    // service. This tiny request must survive unload; hidden tabs still keep
    // playing because visibilitychange never calls dispose().
    if (this.value.backend === "coreaudio") void this.nativeCommand({ action: "stop" }, true).catch(() => {});
    this.preparation?.abort();
    this.warmController?.abort();
    this.normalization.clear();
    void this.gainContext?.close().catch(() => {});
    this.gapless?.dispose(); this.gapless = undefined;
    ++this.nativePrepareGeneration;
    this.stopNativePoll();
    this.disposed = true;
    ++this.operation;
    ++this.bgmOperation;
    this.cancelFade();
    this.releaseSong();
    this.bgm.pause();
    this.bgm.removeEventListener("error", this.onBgmError);
    this.bgm.removeAttribute("src");
    this.bgm.load();
    document.removeEventListener("pointerdown", this.onGesture, {
      capture: true,
    });
    document.removeEventListener("keydown", this.onGesture, { capture: true });
    this.listeners.clear();
  }

  private createSong(track: MusicTrack, source = track.audioUrl): HTMLAudioElement {
    const audio = new Audio();
    // 单曲循环直接让音频元素自己循环，任何「下一首」逻辑都绕不过它
    audio.loop = this.value.repeatMode === "one";
    this.song = audio;
    this.songTrackId = track.id;
    this.songGain = this.value.songTransitionMode === "fade-in-out" ? 0 : 1;
    audio.preload = "metadata";
    if (this.normalization.settings.mode !== "off") {
      this.applyNormalization(track);
      if (this.songNode) {
        this.songNode.gain.cancelScheduledValues(0);
        this.songNode.gain.value = this.normalization.factor(track);
      }
    }
    this.setSongGain(this.songGain);
    const active = () =>
      !this.disposed &&
      this.song === audio &&
      this.value.currentTrack?.id === track.id;
    audio.addEventListener("loadedmetadata", () => {
      if (!active()) return;
      this.value.duration = seconds(audio.duration) || seconds(track.duration);
      this.applySeek(audio);
      this.emit();
    });
    audio.addEventListener("durationchange", () => {
      if (!active()) return;
      this.value.duration = seconds(audio.duration) || seconds(track.duration);
      this.emit();
    });
    audio.addEventListener("timeupdate", () => {
      if (!active() || this.pendingSeek !== null) return;
      this.value.currentTime = seconds(audio.currentTime);
      this.emit();
    });
    audio.addEventListener("playing", () => {
      if (!active() || audio.paused) return;
      if (this.transport !== "loading" && this.transport !== "playing") {
        audio.pause();
        return;
      }
      this.transport = "playing";
      this.value.playing = true;
      this.value.loading = false;
      this.emit();
    });
    audio.addEventListener("waiting", () => {
      if (!active() || this.transport !== "playing") return;
      this.value.loading = true;
      this.emit();
    });
    audio.addEventListener("pause", () => {
      if (!active() && this.song === audio && audio.paused) {
        this.cancelSongFade();
        return;
      }
      if (
        !active() ||
        this.transport !== "playing" ||
        audio.ended ||
        !audio.paused
      )
        return;
      ++this.operation;
      this.cancelSongFade();
      this.setSongGain(1);
      this.transport = "paused";
      this.value.playing = false;
      this.value.loading = false;
      this.emit();
    });
    audio.addEventListener("ended", () => {
      if (!active() && this.song === audio && audio.ended) {
        // The outgoing song can finish naturally during its fade-out.
        this.cancelSongFade();
        return;
      }
      if (!active() || this.transport !== "playing") return;
      this.cancelSongFade();
      this.value.playing = false;
      this.value.loading = false;
      this.value.currentTime = this.value.duration;
      const index = this.stepIndex(1, true);
      const next = index === null ? undefined : this.value.queue[index];
      if (next) {
        // No idle intermediate state, so BGM never appears between songs.
        void this.play(next.id, undefined, true);
      } else {
        ++this.operation;
        this.transport = "idle";
        this.emit();
        void this.reconcileBgm();
      }
    });
    audio.addEventListener("error", () => {
      if (active()) this.fail(this.playbackError(track, audio.error));
      else if (this.song === audio) this.cancelSongFade();
    });
    audio.src = source || `/api/audio/${encodeURIComponent(track.id)}`;
    return audio;
  }

  private applySeek(audio: HTMLAudioElement): void {
    if (this.pendingSeek === null || audio.readyState < 1) return;
    const target = Math.max(
      0,
      seconds(audio.duration) > 0
        ? Math.min(audio.duration, this.pendingSeek)
        : this.pendingSeek,
    );
    try {
      audio.currentTime = target;
      this.pendingSeek = null;
      this.value.currentTime = target;
    } catch {
      // Metadata may still be arriving; retain the user's seek until it is available.
    }
  }

  private releaseSong(): void {
    this.cancelSongFade();
    this.songSource?.disconnect(); this.songSource = undefined;
    this.songNode?.disconnect(); this.songNode = undefined;
    const old = this.song;
    this.song = undefined;
    this.songTrackId = undefined;
    this.songGain = 1;
    this.pendingSeek = null;
    if (!old) return;
    old.pause();
    old.removeAttribute("src");
    old.load();
  }

  private setSongGain(gain: number): void {
    this.songGain = unit(gain);
    if (this.song) this.song.volume = unit(this.value.volume * this.songGain *
      (this.songNode || this.songTrackId !== this.value.currentTrack?.id ? 1 : this.normalization.factor(this.value.currentTrack)));
  }

  private fadeSong(audio: HTMLAudioElement, target: number, duration: number): Promise<void> {
    this.cancelSongFade();
    if (this.song !== audio) return Promise.resolve();
    const start = this.songGain;
    if (audio.paused || audio.ended || Math.abs(start - target) < 0.001) {
      this.setSongGain(target);
      return Promise.resolve();
    }
    const startedAt = performance.now();
    return new Promise((resolve) => {
      const fade: Fade & { target: number } = {
        timer: 0 as unknown as ReturnType<typeof setTimeout>,
        finish: resolve, target,
      };
      const step = () => {
        if (this.songFade !== fade) return;
        const progress = Math.min(1, (performance.now() - startedAt) / duration);
        this.setSongGain(start + (target - start) * progress);
        if (progress < 1) fade.timer = setTimeout(step, 16);
        else {
          this.songFade = undefined;
          resolve();
        }
      };
      this.songFade = fade;
      step();
    });
  }

  private cancelSongFade(): void {
    if (!this.songFade) return;
    const fade = this.songFade;
    this.songFade = undefined;
    clearTimeout(fade.timer);
    fade.finish();
  }

  private expectsSong(): boolean {
    return this.transport === "loading" || this.transport === "playing";
  }

  private unsupported(track: MusicTrack): string | null {
    if (!track.browserPlayable && !track.localDecodable && !isDsdTrack(track))
      return `${track.format} 无法在当前浏览器中播放，请选择浏览器支持的音频文件。`;
    return null;
  }

  private playbackError(track: MusicTrack, error: unknown): string {
    const name = error instanceof DOMException ? error.name : "";
    if (name === "NotAllowedError")
      return "浏览器暂未允许播放，请点击播放按钮重试。";
    const media = this.song?.error;
    if (media?.code === 2)
      return "音频读取失败：请检查本地服务和音乐文件是否仍然可用。";
    if (name === "AbortError") return "歌曲播放被中断，请点击播放按钮重试。";
    if (/M4A|ALAC/i.test(`${track.format} ${track.codec ?? ""}`)) {
      return "此 M4A / ALAC 文件未能由当前浏览器解码，或文件已不可用。请检查原文件，或尝试支持该编码的浏览器。";
    }
    if (media?.code === 4 && track.format === "ONLINE") {
      return "当前账号无法播放这首歌：可能受版权或会员限制。";
    }
    if (
      media?.code === 3 ||
      media?.code === 4 ||
      name === "NotSupportedError"
    ) {
      return `无法播放此 ${track.format} 文件：当前浏览器不支持它的编码，或文件已损坏、不可读取。`;
    }
    return `播放失败，请检查 ${track.format} 文件及本地音乐服务后重试。`;
  }

  private fail(message: string): void {
    ++this.operation;
    this.preparation?.abort();
    this.gapless?.stop(); this.cancelNativeNext();
    if (this.value.backend === "coreaudio") void this.nativeCommand({ action: "stop" }).catch(() => {});
    this.transport = "error";
    this.releaseSong();
    this.value.playing = false;
    this.value.loading = false;
    this.value.error = message;
    this.emit();
    void this.reconcileBgm();
  }

  private gaplessWarning(error?: unknown): void {
    this.gaplessFallback = true;
    if (!error && this.value.transitionWarning) return;
    const message = error instanceof Error ? error.message : "";
    // Server and decoder errors can contain local paths; only our fixed public
    // messages cross this UI boundary.
    this.value.transitionWarning = /本次队列改用普通播放。$/.test(message) && !/[\\/]/.test(message)
      ? message : "暂时无法保证连续音频接续，本次队列改用普通播放。";
    this.emit();
  }

  private async playGapless(track: MusicTrack, queue: readonly MusicTrack[], index: number): Promise<void> {
    void this.gapless?.trackId;
    const request = ++this.operation;
    const same = this.value.currentTrack?.id === track.id;
    const position = same ? this.pendingSeek ?? (this.gapless?.trackId === track.id ? this.gapless.position : this.value.currentTime) : 0;
    this.preparation?.abort();
    const controller = new AbortController(); this.preparation = controller;
    this.releaseSong();
    this.value.queue = [...queue]; this.value.currentTrack = track; this.value.currentIndex = index;
    this.value.currentTime = position; this.value.duration = seconds(track.duration);
    this.value.playing = false; this.value.loading = true; this.value.error = null;
    this.transport = "loading"; this.emit();
    try {
      this.gapless ??= new BrowserGaplessPlayer({
        progress: (current, position, duration) => {
          if (this.disposed || this.value.backend !== "browser" || this.value.currentTrack?.id !== current.id) return;
          this.value.currentTime = position; this.value.duration = duration; this.emit();
        },
        boundary: (current, duration) => {
          if (this.disposed || this.value.backend !== "browser" || this.value.songTransitionMode !== "gapless") return;
          const index = this.value.queue.findIndex(item => item.id === current.id);
          if (index < 0) { this.stop(); return; }
          this.value.currentTrack = current; this.value.currentIndex = index;
          this.value.currentTime = 0; this.value.duration = duration;
          this.value.playing = true; this.value.loading = false; this.transport = "playing";
          this.emit(); this.prepareSuccessor();
        },
        ended: () => {
          if (this.disposed || this.value.backend !== "browser" || this.transport !== "playing") return;
          // 用循环模式决定后继：单曲循环回到本曲，列表循环绕回队首
          const successor = this.stepIndex(1, true);
          const next = successor === null ? undefined : this.value.queue[successor];
          if (next) { this.gaplessWarning(); void this.play(next.id, undefined, true); }
          else {
            this.transport = "idle"; this.value.playing = false;
            this.value.currentTime = this.value.duration; this.emit(); void this.reconcileBgm();
          }
        },
        interrupted: position => {
          if (this.disposed || this.value.backend !== "browser") return;
          ++this.operation; this.preparation?.abort();
          this.value.currentTime = position; this.value.playing = false; this.value.loading = false;
          this.transport = "paused"; this.emit();
        },
      });
      this.gapless.trackGain = track => this.normalization.factor(track);
      this.gapless.volume(this.value.volume);
      // resume() is invoked in this synchronous gesture turn, before any await.
      const unlocked = this.gapless.unlock();
      await Promise.all([unlocked, this.reconcileBgm()]);
      if (request !== this.operation || this.disposed) return;
      if (this.normalization.settings.mode !== "off") {
        if (!same) this.gapless.stop();
        await this.normalization.beforeStart(track, () => request === this.operation && !this.disposed);
        if (request !== this.operation || this.disposed) return;
      }
      await this.gapless.play(track, position, controller.signal);
      if (request !== this.operation || this.disposed) return;
      if (this.pendingSeek !== null) { this.gapless.seek(this.pendingSeek); this.pendingSeek = null; }
      this.value.duration = this.gapless.duration; this.value.currentTime = this.gapless.position;
      this.value.playing = true; this.value.loading = false; this.transport = "playing";
      this.emit(); this.prepareSuccessor();
    } catch (error) {
      if (request !== this.operation || this.disposed || controller.signal.aborted) return;
      if (error instanceof AudioClockSuspended) {
        this.value.playing = false; this.value.loading = false; this.transport = "paused";
        this.emit(); return;
      }
      this.gapless?.stop(); this.gaplessWarning(error);
      this.pendingSeek = position > 0 ? position : null;
      await this.play(track.id);
    } finally { if (this.preparation === controller) this.preparation = undefined; }
  }

  private prepareSuccessor(): void {
    if (this.disposed || this.value.songTransitionMode !== "gapless" || this.gaplessFallback || this.transport !== "playing") return;
    // 单曲循环时不能预载下一首，否则无缝切换会直接跳到下一首，看起来像单曲循环失效
    const successor = this.stepIndex(1, true);
    const next = successor === null ? undefined : this.value.queue[successor];
    if (!next || next.id === this.value.currentTrack?.id) {
      this.cancelPreparedSuccessor();
      return;
    }
    const operation = this.operation;
    if (this.value.backend === "browser") {
      void this.gapless?.prepareNext(next).catch(error => {
        if (operation !== this.operation || this.disposed || (error instanceof DOMException && error.name === "AbortError")) return;
        this.gaplessWarning(error);
      });
    } else {
      const cancelled = this.cancelNativeNext();
      const generation = this.nativePrepareGeneration;
      void cancelled.then(() => {
        if (generation !== this.nativePrepareGeneration || this.disposed || operation !== this.operation) return;
        const nextIndex = this.stepIndex(1, true);
        const next = nextIndex === null ? undefined : this.value.queue[nextIndex];
        if (!next || next.id === this.value.currentTrack?.id) return;
        this.nativePreparedId = next.id;
        return this.nativeCommand({ action: "prepareNext", trackId: next.id, afterTrackId: this.value.currentTrack?.id });
      }).catch(error => {
        if (operation !== this.operation || generation !== this.nativePrepareGeneration || this.disposed) return;
        this.nativePreparedId = undefined; this.gaplessWarning(error);
      });
    }
  }

  private cancelNativeNext(adopt = true, supersede = false): Promise<void> {
    const expected = this.nativePreparedId ?? this.nativeHandoffId;
    this.nativeHandoffId = adopt ? expected : undefined;
    const operation = this.operation;
    ++this.nativePrepareGeneration; this.nativePreparedId = undefined;
    if (!this.disposed && this.value.backend === "coreaudio")
      return this.nativeCommand({ action: "cancelNext", supersede }).then(state => {
        if (adopt && !this.disposed && operation === this.operation && this.value.backend === "coreaudio") {
          this.adoptNativePosition(state, expected); this.nativeHandoffId = undefined;
        }
      }, () => {});
    return Promise.resolve();
  }

  private adoptNativePosition(state: NativeState, successor?: string): void {
    if (state.trackId !== this.value.currentTrack?.id && state.trackId === successor) {
      const index = this.value.queue.findIndex(track => track.id === state.trackId);
      if (index >= 0) { this.value.currentIndex = index; this.value.currentTrack = this.value.queue[index]; }
      else {
        this.stop(); this.value.currentTrack = null; this.value.currentIndex = -1; this.value.duration = 0;
        this.emit(); return;
      }
    }
    if (state.trackId === this.value.currentTrack?.id) {
      this.value.currentTime = state.currentTime; this.value.duration = state.duration;
    }
  }

  private async nativeCommand(command: Record<string, unknown>, keepalive = false): Promise<NativeState> {
    if (this.windowsOutput && typeof command.trackId === "string" && command.action !== "replayGain") {
      const track = this.value.queue.find(t => t.id === command.trackId);
      if (command.action === "play" || command.action === "prepareNext")
        command = { ...command, replayGain: this.normalization.factor(track) };
      const url = track?.audioUrl;
      if (url?.startsWith("/api/online/")) command = { ...command, quality: new URLSearchParams(url.split("?")[1]).get("quality") };
    }
    const response = await fetch("/api/output/command", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command), keepalive });
    const result = await response.json() as NativeState & { error?: string };
    if (!response.ok) throw new Error(result.error || "原生音频输出失败");
    // A scan can finish during a native fade or decoder startup, before the
    // clip exists. Reconcile its gain after the host acknowledges the load.
    if (this.windowsOutput && !this.disposed && this.value.backend === "coreaudio" &&
        (command.action === "play" || command.action === "prepareNext")) {
      const track = this.value.queue.find(t => t.id === command.trackId);
      if (track && this.normalization.factor(track) !== command.replayGain) this.applyNormalization(track);
    }
    return result;
  }

  private async playNative(track: MusicTrack, queue: readonly MusicTrack[], index: number, manual: boolean): Promise<void> {
    const request = ++this.operation;
    const cancelled = this.cancelNativeNext(false, this.windowsOutput && this.transport === "loading");
    const same = this.value.currentTrack?.id === track.id;
    if (!same) this.pendingSeek = null;
    this.value.queue = [...queue]; this.value.currentTrack = track; this.value.currentIndex = index;
    this.value.loading = true; this.value.playing = false; this.value.error = null;
    this.value.currentTime = same ? this.value.currentTime : 0;
    this.value.duration = seconds(track.duration); this.transport = "loading"; this.emit();
    await Promise.all([cancelled, this.reconcileBgm()]);
    if (request !== this.operation || this.disposed) return;
    try {
      if (this.windowsOutput && this.normalization.settings.mode !== "off") {
        const active = () => request === this.operation && !this.disposed;
        const outgoing = manual
          ? this.nativeCommand({ action: "stop", manual: true, transitionMode: this.value.songTransitionMode })
          : undefined;
        await Promise.all([outgoing, this.normalization.beforeStart(track, active)]);
        if (!active()) return;
      }
      const initialPosition = this.windowsOutput ? this.pendingSeek ?? undefined : undefined;
      const state = await this.nativeCommand({ action: "play", manual, trackId: track.id, position: initialPosition, deviceId: this.value.outputDeviceId, volume: this.value.volume, transitionMode: this.value.songTransitionMode });
      if (request !== this.operation || this.disposed) return;
      // Windows already primed at the requested position. Only re-seek if
      // the listener moved the slider while the new clip was opening.
      if (this.pendingSeek === initialPosition) this.pendingSeek = null;
      this.nativeEndedSerial = state.endedSerial;
      this.checkNativeTiming(state, true);
      this.value.duration = state.duration; this.value.currentTime = state.currentTime;
      this.value.playing = state.playing; this.value.loading = false;
      this.transport = state.playing ? "playing" : "paused";
      this.emit(); if (this.transport === "playing") this.startNativePoll();
      if (this.pendingSeek !== null) { const position = this.pendingSeek; this.pendingSeek = null; this.seek(position); }
      else this.prepareSuccessor();
    } catch (error) { await this.nativeFailure(request, error); }
  }

  private async nativeFailure(request: number, error: unknown): Promise<void> {
    if (request !== this.operation || this.disposed || this.value.backend !== "coreaudio") return;
    const message = error instanceof Error ? error.message : "原生音频播放失败";
    if (!this.windowsOutput) return this.fail(message);
    this.stopNativePoll();
    await this.nativeCommand({ action: "stop" }).catch(() => {});
    if (request !== this.operation || this.disposed) return;
    this.value.backend = "browser";
    this.value.outputError = message + "，已切回浏览器输出。";
    this.pendingSeek = this.value.currentTime;
    const track = this.value.currentTrack;
    if (track && this.expectsSong()) await this.play(track.id);
    else this.emit();
  }

  private audioCounters = { underruns: 0, lateCallbacks: 0, switches: 0 };
  private audioReportAfter = 0;
  private checkNativeTiming(state: NativeState, reset = false): void {
    if (!this.windowsOutput) return;
    const counters = this.audioCounters;
    const { underruns = 0, lateCallbacks = 0, switches = 0 } = state;
    const fault = underruns > counters.underruns ? "starved"
      : lateCallbacks > counters.lateCallbacks ? "late" : switches > counters.switches ? "rerouted" : "";
    counters.underruns = underruns;
    counters.lateCallbacks = lateCallbacks;
    counters.switches = switches;
    if (reset || !fault || performance.now() < this.audioReportAfter) return;
    this.audioReportAfter = performance.now() + 15000;
    const bridge = (globalThis as unknown as { chrome?: { webview?: { postMessage(message: string): void } } }).chrome?.webview;
    try { bridge?.postMessage("audio:" + fault); } catch { /* The host can be closing */ }
  }

  private startNativePoll(): void {
    this.stopNativePoll();
    const epoch = this.nativePollEpoch;
    const poll = async () => {
      if (this.disposed || this.value.backend !== "coreaudio" || epoch !== this.nativePollEpoch) return;
      const request = this.operation;
      if (this.seekingOperation === request) {
        this.nativePoll = setTimeout(poll, 200);
        return;
      }
      try {
        const response = await fetch("/api/output/state");
        const state = await response.json() as NativeState & { error?: string };
        if (!response.ok) throw new Error(state.error || "无法读取 原生音频状态");
        if (this.disposed || this.value.backend !== "coreaudio" || epoch !== this.nativePollEpoch) return;
        if (request === this.operation && this.transport === "playing" && state.trackId !== this.value.currentTrack?.id) {
          const index = this.value.queue.findIndex(track => track.id === state.trackId);
          if ((state.trackId === this.nativePreparedId || state.trackId === this.nativeHandoffId) && index >= 0) {
            this.value.currentTrack = this.value.queue[index]; this.value.currentIndex = index;
            if (state.playing) this.prepareSuccessor();
          } else throw new Error("原生音频进程已重启或状态已改变，请重新播放");
        }
        if (request === this.operation && state.trackId === this.value.currentTrack?.id && this.transport !== "loading") {
          if (state.error) throw new Error(state.error);
          this.checkNativeTiming(state);
          this.value.currentTime = state.currentTime; this.value.duration = state.duration;
          this.value.playing = state.playing;
          if (state.endedSerial !== this.nativeEndedSerial && this.transport === "playing") {
            this.nativeEndedSerial = state.endedSerial;
            const successor = this.stepIndex(1, true);
            const next = successor === null ? undefined : this.value.queue[successor];
            if (next) {
              if (this.value.songTransitionMode === "gapless") this.gaplessWarning();
              void this.play(next.id, undefined, true);
            }
            else { this.transport = "idle"; this.value.playing = false; void this.reconcileBgm(); }
          }
          this.emit();
        }
      } catch (error) {
        if (!this.disposed && request === this.operation && this.value.backend === "coreaudio" && this.expectsSong()) await this.nativeFailure(request, error);
      }
      if (!this.disposed && this.value.backend === "coreaudio" && epoch === this.nativePollEpoch) this.nativePoll = setTimeout(poll, 200);
    };
    this.nativePoll = setTimeout(poll, 200);
  }

  private stopNativePoll(): void { ++this.nativePollEpoch; if (this.nativePoll) clearTimeout(this.nativePoll); this.nativePoll = undefined; }

  private onGesture = (): void => {
    if (this.disposed) return;
    this.gestureReceived = true;
    void this.reconcileBgm();
  };

  private onBgmError = (): void => {
    if (this.disposed) return;
    ++this.bgmOperation;
    this.cancelFade();
    this.bgm.pause();
    this.bgm.volume = 0;
    this.bgmTarget = -1;
    this.value.bgmPlaying = false;
    this.value.bgmError = "氛围配乐无法加载，歌曲播放功能仍可使用。";
    this.emit();
  };

  private reconcileBgm(): Promise<void> {
    const idle = this.transport === "idle" || this.transport === "error";
    const target =
      !this.disposed && this.gestureReceived && this.value.bgmEnabled && idle
        ? this.value.bgmVolume
        : 0;
    if (target === this.bgmTarget) return this.bgmTask;
    this.bgmTarget = target;
    const request = ++this.bgmOperation;
    this.cancelFade();
    this.bgmTask = (async () => {
      if (target > 0) {
        try {
          await this.bgm.play();
          if (this.disposed || request !== this.bgmOperation) {
            if (this.disposed || this.bgmTarget <= 0) this.bgm.pause();
            return;
          }
          this.value.bgmError = null;
          this.value.bgmPlaying = true;
          this.emit();
        } catch {
          if (!this.disposed && request === this.bgmOperation) {
            this.bgmTarget = -1;
            this.value.bgmPlaying = false;
            this.value.bgmError =
              "氛围配乐暂未获准播放或无法读取，请再次点击界面重试。";
            this.emit();
          }
          return;
        }
      }
      if (this.disposed || request !== this.bgmOperation) return;
      await this.fadeBgm(target, target > 0 ? 650 : 220);
      if (this.disposed || request !== this.bgmOperation) return;
      if (target === 0) this.bgm.pause();
      this.value.bgmPlaying = target > 0 && !this.bgm.paused;
      this.emit();
    })();
    return this.bgmTask;
  }

  private fadeBgm(target: number, duration: number): Promise<void> {
    this.cancelFade();
    const start = this.bgm.volume;
    if (this.bgm.paused || Math.abs(start - target) < 0.001) {
      this.bgm.volume = target;
      return Promise.resolve();
    }
    const startedAt = performance.now();
    return new Promise((resolve) => {
      const fade: Fade = {
        timer: 0 as unknown as ReturnType<typeof setTimeout>,
        finish: resolve,
      };
      const step = () => {
        if (this.fade !== fade) return;
        const progress = Math.min(
          1,
          (performance.now() - startedAt) / duration,
        );
        this.bgm.volume = unit(start + (target - start) * progress);
        if (progress < 1) fade.timer = setTimeout(step, 24);
        else {
          this.fade = undefined;
          resolve();
        }
      };
      this.fade = fade;
      step();
    });
  }

  private cancelFade(): void {
    if (!this.fade) return;
    const fade = this.fade;
    this.fade = undefined;
    clearTimeout(fade.timer);
    fade.finish();
  }

  private emit(): void {
    if (this.disposed) return;
    if (this.nativePoll && this.transport !== "playing") this.stopNativePoll();
    if (this.transport === "playing" && this.value.songTransitionMode !== "gapless" &&
        this.value.duration > 0 && this.value.duration - this.value.currentTime <= 9) {
      const next = this.upcomingTrack();
      if (next) this.warmOnline(next);
    }
    if (this.normalization.settings.mode !== "off") {
      const key = [this.value.currentTrack?.audioUrl, this.value.currentTrack?.id, this.value.currentIndex,
        this.value.repeatMode, this.value.songTransitionMode].join("|");
      if (this.observedQueue !== this.value.queue || key !== this.observedKey) {
        this.observedQueue = this.value.queue;
        this.observedKey = key;
        this.observeNormalization();
        if (this.value.playing && this.value.currentTrack) this.normalization.lock(this.value.currentTrack);
      }
    }
    const snapshot = this.state;
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch (error) {
        console.error("MusicPlayer state listener failed", error);
      }
    }
  }
}
