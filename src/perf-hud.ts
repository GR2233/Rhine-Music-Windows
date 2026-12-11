/**
 * Tiny on-screen frame meter for diagnosing stutter on real machines.
 * F3 toggles it. It only samples requestAnimationFrame timings, so it cannot
 * change what the scene renders.
 */
type Sample = { at: number; frames: number[] };

const SHORT_WINDOW = 5000;

export function installPerfHud(): void {
  const hud = document.createElement("div");
  hud.id = "rhine-perf-hud";
  hud.style.cssText = [
    "position:fixed",
    "left:12px",
    "bottom:12px",
    "z-index:99999",
    "padding:6px 9px",
    "font:11px/1.45 ui-monospace,Consolas,monospace",
    "color:#f4f1ea",
    "background:rgba(18,22,26,.72)",
    "border:1px solid rgba(255,255,255,.18)",
    "border-radius:4px",
    "pointer-events:none",
    "white-space:pre",
    "letter-spacing:.02em",
  ].join(";");
  hud.textContent = "perf: warming up…";
  document.body.append(hud);

  const renderer = (() => {
    try {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
      if (!gl) return "no webgl";
      const info = gl.getExtension("WEBGL_debug_renderer_info");
      const name = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      return String(name).replace(/\s*\(0x[0-9a-f]+\)/i, "");
    } catch {
      return "unknown";
    }
  })();

  let visible = false;
  hud.style.display = "none";
  let last = performance.now();
  let frames: number[] = [];
  let recent: Sample[] = [];
  let lastPaint = last;
  let renderedLast = 0;

  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "F3") return;
      visible = !visible;
      hud.style.display = visible ? "block" : "none";
    },
    true,
  );

  const paint = (now: number) => {
    const span = frames.reduce((sum, value) => sum + value, 0);
    const rafFps = span > 0 ? Math.round((frames.length / span) * 1000) : 0;
    const rendered = (window as unknown as { __rhineRendered?: number }).__rhineRendered ?? 0;
    const paintSpan = Math.max(1, now - lastPaint);
    const fps = Math.round(((rendered - renderedLast) / paintSpan) * 1000);
    renderedLast = rendered;
    const sorted = [...frames].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
    const cut = now - SHORT_WINDOW;
    recent = recent.filter((entry) => entry.at >= cut);
    const longFrames = recent.reduce((sum, entry) => sum + entry.frames.filter((value) => value > 50).length, 0);
    const worst = Math.max(0, ...recent.flatMap((entry) => entry.frames));
    const quality = (() => {
      try {
        const raw = localStorage.getItem("rhine-music-preferences");
        return raw ? (JSON.parse(raw).quality ?? "?") : "?";
      } catch {
        return "?";
      }
    })();
    const target = (() => {
      try {
        const raw = localStorage.getItem("rhine-music-preferences");
        return raw ? (JSON.parse(raw).fpsLimit ?? 60) : 60;
      } catch {
        return 60;
      }
    })();
    const canvas = document.querySelector<HTMLCanvasElement>("#three-scene canvas");
    const size = canvas ? `${canvas.width}×${canvas.height}` : "no canvas";
    const stats = (window as unknown as { __rhineFrameStats?: { total: number; slots: number; flush: number; render: number } }).__rhineFrameStats;
    const round = (value: number | undefined) => Math.round(value ?? 0);
    hud.textContent = [
      `FPS ${fps} / ${target}   RAF ${rafFps}   p95 ${Math.round(p95)}ms   5s worst ${Math.round(worst)}ms   >50ms×${longFrames}`,
      `${size} @${window.devicePixelRatio}   quality=${quality}   ${renderer}`,
      `focus=${document.hasFocus() ? "yes" : "no"}   visibility=${document.visibilityState}`,
      stats ? `frame ${round(stats.total)}ms = slots ${round(stats.slots)} + flush ${round(stats.flush)} + render ${round(stats.render)}` : "frame: n/a",
    ].join("\n");
    frames = [];
    lastPaint = now;
  };

  const tick = (now: number) => {
    const delta = now - last;
    last = now;
    if (delta > 0 && delta < 2000) {
      frames.push(delta);
      recent.push({ at: now, frames: [delta] });
    }
    if (now - lastPaint >= 500) paint(now);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  Object.defineProperty(window, "__rhinePerf", {
    configurable: true,
    value: () => ({
      renderer,
      text: hud.textContent,
      quality: (() => {
        try {
          const raw = localStorage.getItem("rhine-music-preferences");
          return raw ? JSON.parse(raw).quality : null;
        } catch {
          return null;
        }
      })(),
    }),
  });
}
