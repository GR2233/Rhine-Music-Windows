import type { MusicTrack } from "./music-types";

export type GainMode = "off" | "track" | "album";
export interface GainSettings { mode: GainMode; preamp: number; protect: boolean; preferGain?: boolean }
type Measurement = { db: number; peak: number | null };

export function gainFactor(settings: GainSettings, result?: Measurement): number {
  if (settings.mode === "off" || !result || !Number.isFinite(result.db)) return 1;
  const db = Math.max(-40, Math.min(12, result.db + settings.preamp));
  const factor = 10 ** (db / 20);
  // Unknown peak: allow attenuation only when protection is on.
  return settings.protect ? Math.min(factor, result.peak && result.peak > 0 ? 1 / result.peak : 1) : factor;
}

export class ReplayGain {
  settings: GainSettings = { mode: "off", preamp: 0, protect: true };
  private entries = new Map<string, { result?: Measurement; ready: Promise<void>; controller: AbortController }>();
  private locked?: { key: string; result?: Measurement };

  // Keep the measurement, including an intentional no-gain decision, for
  // the entire play. A late result remains available for the next start.
  lock(track: MusicTrack): void {
    const key = this.key(track);
    if (this.locked?.key !== key) this.locked = { key, result: this.entries.get(key)?.result };
  }

  async beforeStart(track: MusicTrack, active: () => boolean): Promise<void> {
    const key = this.key(track);
    const entry = this.entries.get(key);
    if (!entry || this.locked?.key === key) return;
    if (!entry.result) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([entry.ready, new Promise<void>(resolve => {
        timer = setTimeout(resolve, this.settings.preferGain ? 2000 : 800);
      })]);
      clearTimeout(timer);
    }
    if (active() && key === this.key(track) && entry === this.entries.get(key)) this.lock(track);
  }
  private update: (track: MusicTrack) => void;
  constructor(update: (track: MusicTrack) => void) { this.update = update; }

  private key(track: MusicTrack) {
    return JSON.stringify([track.id, track.audioUrl, this.settings.mode]);
  }
  factor(track?: MusicTrack | null) {
    if (!track || this.settings.mode === "off") return 1;
    const key = this.key(track);
    return gainFactor(this.settings, this.locked?.key === key ? this.locked.result : this.entries.get(key)?.result);
  }
  clear() {
    for (const entry of this.entries.values()) entry.controller.abort();
    this.entries.clear();
    this.locked = undefined;
  }
  observe(current?: MusicTrack | null, ...ahead: MusicTrack[]) {
    const targets = this.settings.mode === "off" || !current ? [] : [current, ...ahead];
    if (!current || this.locked?.key !== this.key(current) || !targets.length) this.locked = undefined;
    const keys = new Set(targets.map(track => this.key(track)));
    for (const [key, entry] of this.entries) {
      if (!keys.has(key)) { entry.controller.abort(); this.entries.delete(key); }
    }
    for (const track of targets) {
      const key = this.key(track);
      if (this.entries.has(key)) continue;
      const controller = new AbortController();
      const entry = { controller, ready: Promise.resolve(), result: undefined as Measurement | undefined };
      this.entries.set(key, entry);
      const quality = new URLSearchParams(track.audioUrl.split("?")[1]).get("quality");
      entry.ready = fetch("/api/audio/replaygain", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trackId: track.id, quality, mode: this.settings.mode, volume: track.onlineVolume, preview: track !== current }),
        signal: controller.signal,
      }).then(response => response.ok ? response.json() as Promise<Measurement> : null).then(result => {
        if (this.entries.get(key) !== entry || key !== this.key(track)) return;
        if (result && Number.isFinite(result.db)) entry.result = result;
        if (this.locked?.key !== key) this.update(track);
      }).catch(() => { /* Analysis must never prevent playback. */ });
    }
  }
}
