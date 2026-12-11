/**
 * 无边框窗口的界面侧：右上角窗口按钮、最大化状态同步、
 * 以及把头部高度和可点击区域报给外壳（外壳据此区分拖窗口和点按钮）。
 */
type WebViewBridge = { postMessage(message: string): void };

const bridge = (window as unknown as { chrome?: { webview?: WebViewBridge } }).chrome?.webview;

const ICONS = {
  min: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6h7"/></svg>',
  max: '<svg viewBox="0 0 12 12" aria-hidden="true"><rect x="2.5" y="2.5" width="7" height="7" rx="1.2"/></svg>',
  restore: '<svg viewBox="0 0 12 12" aria-hidden="true"><rect x="2" y="4" width="5.6" height="5.6" rx="1.1"/><path d="M4.4 2.5h4.2a1.2 1.2 0 0 1 1.2 1.2v4.2"/></svg>',
  close: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6"/></svg>',
};

export function initWindowChrome(): void {
  if (!bridge) return;
  // 顶栏由 music-app 异步构建；等页面就绪再挂
  if (!document.querySelector(".music-header")) {
    let tries = 0;
    const wait = () => {
      if (document.querySelector(".music-header")) initWindowChrome();
      else if ((tries += 1) < 200) window.setTimeout(wait, 100);
    };
    window.setTimeout(wait, 100);
    return;
  }

  // 最上面单独一行：只有三颗窗口按钮，原有导航保持在下面
  const bar = document.createElement("div");
  bar.className = "rhine-titlebar";
  bar.setAttribute("aria-hidden", "false");

  const host = document.createElement("div");
  host.className = "rhine-window-controls";
  host.setAttribute("role", "group");
  host.setAttribute("aria-label", "窗口控制");
  host.innerHTML = [
    `<button type="button" data-win="min" aria-label="最小化" title="最小化">${ICONS.min}</button>`,
    `<button type="button" data-win="max" aria-label="最大化" title="最大化">${ICONS.max}</button>`,
    `<button type="button" data-win="close" aria-label="关闭" title="关闭">${ICONS.close}</button>`,
  ].join("");
  bar.append(host);
  document.body.append(bar);
  document.body.dataset.windowChrome = "true";

  host.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>("[data-win]");
    if (!button) return;
    bridge.postMessage(`window:${button.dataset.win}`);
  });

  const syncMaximized = (maximized: boolean) => {
    host.dataset.maximized = String(maximized);
    const max = host.querySelector<HTMLElement>('[data-win="max"]');
    if (!max) return;
    max.innerHTML = maximized ? ICONS.restore : ICONS.max;
    max.setAttribute("aria-label", maximized ? "还原" : "最大化");
  };
  (window as unknown as { __rhineWindowState?: (maximized: boolean) => void }).__rhineWindowState = syncMaximized;

  // 边缘指针：WebView2 盖住整个客户区，系统不会把缩放指针交给它，只能自己画
  const edgeClasses = ["rhine-cursor-ew", "rhine-cursor-ns", "rhine-cursor-nwse", "rhine-cursor-nesw"];
  let lastEdge = "";
  const updateEdgeCursor = (event: PointerEvent) => {
    const x = event.clientX;
    const y = event.clientY;
    const width = window.innerWidth;
    const height = window.innerHeight;
    const edge = 6;
    const left = x <= edge;
    const right = x >= width - edge;
    const top = y <= edge;
    const bottom = y >= height - edge;
    let next = "";
    if (top && left) next = "rhine-cursor-nwse";
    else if (top && right) next = "rhine-cursor-nesw";
    else if (bottom && left) next = "rhine-cursor-nesw";
    else if (bottom && right) next = "rhine-cursor-nwse";
    else if (left || right) next = "rhine-cursor-ew";
    else if (top || bottom) next = "rhine-cursor-ns";
    if (next === lastEdge) return;
    lastEdge = next;
    for (const name of edgeClasses) document.documentElement.classList.toggle(name, name === next);
  };
  window.addEventListener("pointermove", updateEdgeCursor, true);
  window.addEventListener("pointerleave", () => {
    if (!lastEdge) return;
    lastEdge = "";
    for (const name of edgeClasses) document.documentElement.classList.remove(name);
  });

  // 让 <html> 也带上主题：窗口缩放时未重绘的底色由它决定，不能是浅色
  const stageEl = document.querySelector<HTMLElement>("#stage");
  const syncTheme = () => {
    document.documentElement.dataset.shellTheme = stageEl?.dataset.theme === "day" ? "day" : "night";
  };
  if (stageEl) {
    new MutationObserver(syncTheme).observe(stageEl, { attributes: true, attributeFilter: ["data-theme"] });
    syncTheme();
  }

  // 拖动 / 缩放：WebView2 子窗口铺满客户区，系统拦不到边缘，
  // 所以由页面在按下时告诉外壳，再由外壳走系统的移动/缩放循环。
  const interactive = "button, a, input, select, textarea, [role=button], [contenteditable=true]";
  const headerBottom = () => {
    const header = document.querySelector<HTMLElement>(".ls-head")
      ?? document.querySelector<HTMLElement>(".music-header");
    return header ? header.getBoundingClientRect().bottom : 0;
  };

  let pending: { x: number; y: number; kind: string } | null = null;

  window.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest(interactive)) return;
    const x = event.clientX;
    const y = event.clientY;
    const width = window.innerWidth;
    const height = window.innerHeight;
    const edge = 6;
    const vertical = y <= edge ? "top" : y >= height - edge ? "bottom" : "";
    const horizontal = x <= edge ? "left" : x >= width - edge ? "right" : "";
    if (vertical || horizontal) {
      // 边缘按下也要等移动，否则贴着边的普通点击会变成缩放
      pending = { x, y, kind: "window:resize:" + vertical + horizontal };
      return;
    }
    if (y <= headerBottom()) pending = { x, y, kind: "window:drag" };
  }, true);

  // 移动超过 4px 才真正开始拖窗口/缩放：单击和双击就不会被系统的移动循环吞掉
  window.addEventListener("pointermove", (event) => {
    if (!pending) return;
    const dx = Math.abs(event.clientX - pending.x);
    const dy = Math.abs(event.clientY - pending.y);
    if (dx < 4 && dy < 4) return;
    const kind = pending.kind;
    pending = null;
    bridge.postMessage(kind);
  }, true);

  window.addEventListener("pointerup", () => { pending = null; }, true);
  window.addEventListener("pointercancel", () => { pending = null; }, true);

  // 双击头部切换最大化
  window.addEventListener("dblclick", (event) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest(interactive)) return;
    if (event.clientY <= headerBottom()) bridge.postMessage("window:max");
  }, true);

  // 上报头部高度与可点区域
  let frame = 0;
  const report = () => {
    const header = document.querySelector<HTMLElement>(".music-header");
    if (!header) return;
    const height = Math.round(header.getBoundingClientRect().bottom);
    const rects: string[] = [];
    const collect = (root: ParentNode) => {
      root.querySelectorAll<HTMLElement>("button, a, input, select, textarea, [role=button]").forEach((el) => {
        const box = el.getBoundingClientRect();
        if (box.width < 1 || box.height < 1 || box.top > height) return;
        rects.push(`${Math.round(box.left)},${Math.round(box.top)},${Math.round(box.width)},${Math.round(box.height)}`);
      });
    };
    collect(header);
    collect(bar);
    bridge.postMessage(`window:rects:${height}|${rects.join(";")}`);
  };
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      report();
    });
  };
  window.addEventListener("resize", schedule);
  window.setInterval(schedule, 2000);
  if (window.ResizeObserver) new ResizeObserver(schedule).observe(document.body);
  schedule();
}
