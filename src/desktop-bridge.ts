import type { MusicPlayer } from "./music-player.ts";

/**
 * Desktop (Electron) bridge.
 *
 * The packaged player exposes a tiny command surface on `window.__rhine` so the
 * Electron shell can drive playback from the tray, global media keys and the
 * Windows app menu without reaching into private player internals.
 */
export type DesktopCommand =
  | "toggle"
  | "play"
  | "pause"
  | "next"
  | "previous"
  | "stop"
  | "shuffle"
  | "repeat"
  | "seek";

export function installDesktopBridge(player: MusicPlayer): void {
  const summary = () => {
    const state = player.state;
    return {
      playing: state.playing,
      loading: state.loading,
      transport: state.transport,
      title: state.currentTrack?.title ?? null,
      artist: state.currentTrack?.artist ?? null,
      albumId: state.currentTrack?.albumId ?? null,
      currentTime: state.currentTime,
      duration: state.duration,
      shuffle: state.shuffle,
      volume: state.volume,
      repeatMode: state.repeatMode,
      queue: state.queue.map((track) => track.id),
      error: state.error,
    };
  };

  const bridge = {
    summary,
    async cmd(name: DesktopCommand, value?: number | string): Promise<ReturnType<typeof summary>> {
      switch (name) {
        case "toggle":
          await player.toggle();
          break;
        case "play": {
          const track = player.state.currentTrack ?? player.state.queue[0];
          if (track) await player.play(track.id);
          break;
        }
        case "pause":
          if (player.state.playing) await player.toggle();
          break;
        case "next":
          await player.next();
          break;
        case "previous":
          await player.previous();
          break;
        case "stop":
          player.stop();
          break;
        case "shuffle":
          player.setShuffle(value === undefined ? !player.state.shuffle : Boolean(value));
          break;
        case "repeat": {
          const modes = ["off", "all", "one"] as const;
          const next =
            typeof value === "string" && (modes as readonly string[]).includes(value)
              ? (value as (typeof modes)[number])
              : modes[(modes.indexOf(player.state.repeatMode) + 1) % modes.length];
          player.setRepeatMode(next);
          break;
        }
        case "seek":
          if (typeof value === "number") player.seek(value);
          break;
      }
      return summary();
    },
  };

  Object.defineProperty(window, "__rhine", { value: bridge, configurable: true });
}
