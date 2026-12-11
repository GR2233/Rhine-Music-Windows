import "./music-library-drawer.css";
import type { MusicPlayer } from "./music-player.ts";
import type { MusicAlbum, MusicLibrary, MusicTrack } from "./music-types";
import { albumInScope, readPlayScope } from "./music-play-scope";

type Row = { track: MusicTrack; album: MusicAlbum };
type SortKey = "order" | "title" | "artist" | "duration";

const clock = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds <= 0) return "--:--";
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
};

const normalize = (value: string): string => value.toLocaleLowerCase().normalize("NFKC");

/**
 * A practical "all tracks" drawer on top of the album shelf: search, sort,
 * one-click playback with the filtered list as the queue, plus shuffle and
 * repeat controls that the desktop shell also drives through the tray.
 */
export class LibraryDrawer {
  private readonly root: HTMLElement;
  private readonly list: HTMLElement;
  private readonly search: HTMLInputElement;
  private readonly sort: HTMLSelectElement;
  private readonly countLabel: HTMLElement;
  private readonly footer: HTMLElement;
  private readonly queueButton: HTMLButtonElement;

  private rows: Row[] = [];
  private visible: Row[] = [];
  private opened = false;
  private loading: Promise<void> | undefined;
  private loadedAt = 0;
  private scrollFrame = 0;
  private rowHeight = 53;
  private static readonly OVERSCAN = 8;
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly unsubscribe: () => void;

  constructor(private readonly player: MusicPlayer) {
    this.root = document.createElement("div");
    this.root.className = "library-drawer-root";
    this.root.dataset.open = "false";
    this.root.innerHTML = `
      <div class="library-drawer-scrim" data-drawer-close></div>
      <aside class="library-drawer" role="dialog" aria-modal="true" aria-label="全部歌曲">
        <header class="library-drawer-head">
          <div><small>ALL TRACKS</small><h2>全部歌曲</h2></div>
          <div class="library-drawer-count"></div>
          <button type="button" data-drawer-close aria-label="关闭全部歌曲">×</button>
        </header>
        <div class="library-drawer-tools">
          <input type="search" placeholder="搜索歌名 / 歌手 / 专辑" aria-label="搜索歌曲" />
          <select aria-label="排序">
            <option value="order">按专辑顺序</option>
            <option value="title">按歌名</option>
            <option value="artist">按歌手</option>
            <option value="duration">按时长</option>
          </select>
          <button type="button" class="drawer-toggle drawer-queue" data-drawer-queue title="将此搜索结果替换为播放队列" hidden disabled>替换队列</button>
        </div>
        <div class="library-drawer-list" role="list"></div>
        <footer class="library-drawer-foot"><span data-drawer-now>未在播放</span><span data-drawer-total></span></footer>
      </aside>`;
    document.body.append(this.root);

    this.list = this.root.querySelector(".library-drawer-list") as HTMLElement;
    this.search = this.root.querySelector("input[type=search]") as HTMLInputElement;
    this.sort = this.root.querySelector("select") as HTMLSelectElement;
    this.countLabel = this.root.querySelector(".library-drawer-count") as HTMLElement;
    this.footer = this.root.querySelector(".library-drawer-foot") as HTMLElement;
    this.queueButton = this.root.querySelector("[data-drawer-queue]") as HTMLButtonElement;

    this.root.addEventListener("click", (event) => {
      const target = event.target as HTMLElement;
      if (target.closest("[data-drawer-close]")) {
        this.close();
        return;
      }
      if (target === this.queueButton) {
        const queue = this.visible.map((entry) => entry.track);
        if (queue.length) void this.player.play(queue[0].id, queue);
        return;
      }
      const row = target.closest<HTMLElement>(".library-row");
      if (!row) return;
      const id = row.dataset.trackId;
      if (!id) return;
      const queue = this.visible.map((entry) => entry.track);
      void this.player.play(id, queue);
    });

    this.search.addEventListener("input", () => {
      clearTimeout(this.searchTimer);
      this.searchTimer = setTimeout(() => this.render(), 120);
    });
    this.sort.addEventListener("change", () => this.render());

    document.addEventListener(
      "keydown",
      (event) => {
        if (!this.opened) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          this.close();
        }
        if (event.key === "/" && this.opened && document.activeElement !== this.search) {
          event.preventDefault();
          event.stopPropagation();
          this.search.focus();
        }
      },
      true,
    );

    // 只渲染视口内的行：9 万首时一次性建 DOM 会直接卡死。
    this.list.addEventListener("scroll", () => {
      if (this.scrollFrame) return;
      this.scrollFrame = requestAnimationFrame(() => {
        this.scrollFrame = 0;
        this.renderWindow();
      });
    }, { passive: true });

    this.unsubscribe = this.player.subscribe(() => this.syncState());
    this.syncState();
  }

  toggle(): void {
    if (this.opened) this.close();
    else this.open();
  }

  get isOpen(): boolean {
    return this.opened;
  }

  /** Keep the side panel on the same palette as the main stage. */
  syncTheme(theme: string): void {
    this.root.dataset.theme = theme;
  }

  /** External search boxes (the header field) drive this panel. */
  setQuery(query: string): void {
    if (this.search.value === query) return;
    this.search.value = query;
    if (this.opened) this.render();
  }

  open(query?: string): void {
    this.opened = true;
    this.root.dataset.open = "true";
    if (query !== undefined) this.search.value = query;
    void this.ensureRows();
    this.render();
    // Opening from the header field keeps the caret where the user is typing.
    if (query === undefined) setTimeout(() => this.search.focus(), 240);
  }

  close(): void {
    this.opened = false;
    this.root.dataset.open = "false";
    this.search.blur();
  }

  dispose(): void {
    this.unsubscribe();
    this.root.remove();
  }

  private async ensureRows(): Promise<void> {
    if (this.rows.length && Date.now() - this.loadedAt < 5000) return;
    this.loading ??= (async () => {
      try {
        const lazy = (window as unknown as { __rhineLazyLibrary?: boolean }).__rhineLazyLibrary === true;
        const response = await fetch(lazy ? "/api/library/summary" : "/api/library", { cache: "no-store" });
        if (!response.ok) throw new Error(`音乐库读取失败 (${response.status})`);
        const library = (await response.json()) as MusicLibrary;
        const rows: Row[] = [];
        const scope = readPlayScope();
        if (lazy) {
          const albumById = new Map((library.albums ?? []).map((album) => [album.id, album]));
          let offset = 0;
          for (;;) {
            const page = await (await fetch(`/api/library/track-index?offset=${offset}&limit=20000`, { cache: "no-store" })).json() as {
              total: number; tracks: { id: string; albumId: string; title: string; artist: string; duration: number; trackNumber?: number; discNumber?: number; format?: string }[];
            };
            for (const raw of page.tracks ?? []) {
              const album = albumById.get(raw.albumId);
              if (!album || !albumInScope(album, scope)) continue;
              rows.push({ track: { ...(raw as unknown as MusicTrack), albumId: album.id }, album });
            }
            offset += page.tracks?.length ?? 0;
            if (!page.tracks?.length || offset >= page.total) break;
          }
        } else {
          for (const album of library.albums ?? []) {
            if (!albumInScope(album, scope)) continue;
            for (const track of album.tracks ?? []) rows.push({ track: { ...track, albumId: album.id }, album });
          }
        }
        this.rows = rows;
        this.loadedAt = Date.now();
        this.render();
      } catch (error) {
        this.list.innerHTML = `<p class="library-drawer-empty">读取音乐库失败：${String(
          (error as Error).message ?? error,
        )}<br />请确认本地音乐服务正在运行。</p>`;
      } finally {
        this.loading = undefined;
      }
    })();
    await this.loading;
  }

  private filtered(): Row[] {
    const query = normalize(this.search.value.trim());
    const key = this.sort.value as SortKey;
    const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
    const order = (rows: Row[]): Row[] => {
      if (key === "order") {
        // 按专辑顺序：专辑名 → 碟号 → 音轨号
        return [...rows].sort((a, b) =>
          collator.compare(a.album.title, b.album.title) ||
          collator.compare(a.album.artist ?? "", b.album.artist ?? "") ||
          (a.track.discNumber ?? 1) - (b.track.discNumber ?? 1) ||
          (a.track.trackNumber ?? 9999) - (b.track.trackNumber ?? 9999) ||
          collator.compare(a.track.title, b.track.title));
      }
      return [...rows].sort((a, b) => {
        if (key === "duration") return a.track.duration - b.track.duration;
        if (key === "artist") {
          // 按歌手：歌手 → 同歌手的专辑 → 音轨号
          return collator.compare(a.track.artist ?? "", b.track.artist ?? "") ||
            collator.compare(a.album.title, b.album.title) ||
            (a.track.trackNumber ?? 9999) - (b.track.trackNumber ?? 9999) ||
            collator.compare(a.track.title, b.track.title);
        }
        return collator.compare(a.track.title, b.track.title);
      });
    };
    if (!query) return order(this.rows);
    // Same rule as the header search: leading matches only, song titles first
    // and performers second, compared without regard to case.
    const byTitle: Row[] = [];
    const byArtist: Row[] = [];
    const byAlbum: Row[] = [];
    for (const row of this.rows) {
      const title = normalize(row.track.title ?? "");
      if (title.startsWith(query)) {
        byTitle.push(row);
        continue;
      }
      if (normalize(row.track.artist ?? "").startsWith(query)) {
        byArtist.push(row);
        continue;
      }
      // Album-name hits only for tracks that did not already match above.
      if (normalize(row.album.title ?? "").startsWith(query)) byAlbum.push(row);
    }
    return [...order(byTitle), ...order(byArtist), ...order(byAlbum)];
  }

  private render(): void {
    if (!this.opened) return;
    this.visible = this.filtered();
    const hasQuery = !!this.search.value.trim();
    this.queueButton.hidden = !hasQuery;
    this.queueButton.disabled = !hasQuery || this.visible.length === 0;
    this.countLabel.textContent = `${this.visible.length} / ${this.rows.length} 首`;
    if (!this.visible.length) {
      this.list.innerHTML = `<p class="library-drawer-empty">${
        this.rows.length ? "没有匹配的歌曲。" : "音乐库里还没有歌，先在托盘菜单里选一个文件夹。"
      }</p>`;
      this.syncState();
      return;
    }
    this.list.scrollTop = 0;
    this.measureRowHeight();
    this.renderWindow();
    this.syncState();
  }

  /** 用一条隐藏的探针行量出真实行高：字体或缩放变化时不至于把行压扁。 */
  private measureRowHeight(): void {
    if (this.rowHeight > 0) return;
    const probe = document.createElement("button");
    probe.type = "button";
    probe.className = "library-row";
    probe.style.visibility = "hidden";
    probe.style.position = "absolute";
    probe.style.pointerEvents = "none";
    probe.innerHTML = `<span class="library-row-index">00</span><span class="library-row-main"><span class="library-row-title">量高</span><span class="library-row-meta">量高 · 量高</span></span><span class="library-row-format">FLAC</span><span class="library-row-time">0:00</span>`;
    this.list.append(probe);
    const measured = probe.offsetHeight;
    probe.remove();
    if (measured > 0) this.rowHeight = measured;
  }

  /** 只渲染滚动视口附近的行，用上下占位块撑出总高度。 */
  private renderWindow(): void {
    if (!this.opened) return;
    const rowHeight = this.rowHeight;
    const overscan = LibraryDrawer.OVERSCAN;
    const total = this.visible.length;
    if (!total) return;
    const viewport = this.list.clientHeight || 600;
    const start = Math.max(0, Math.floor(this.list.scrollTop / rowHeight) - overscan);
    const end = Math.min(total, Math.ceil((this.list.scrollTop + viewport) / rowHeight) + overscan);
    const current = this.player.state.currentTrack?.id;
    const fragment = document.createDocumentFragment();
    if (start > 0) {
      const spacer = document.createElement("div");
      spacer.className = "library-row-spacer";
      spacer.style.height = `${start * rowHeight}px`;
      fragment.append(spacer);
    }
    for (let index = start; index < end; index += 1) {
      const row = this.visible[index];
      if (!row) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "library-row";
      button.dataset.trackId = row.track.id;
      button.dataset.current = String(row.track.id === current);
      button.setAttribute("role", "listitem");
      button.style.height = `${rowHeight}px`;
      const meta = [row.track.artist, row.album.title].filter(Boolean).join(" · ");
      button.innerHTML = `
        <span class="library-row-index">${String(index + 1).padStart(2, "0")}</span>
        <span class="library-row-main">
          <span class="library-row-title"></span>
          <span class="library-row-meta"></span>
        </span>
        <span class="library-row-format">${row.track.format}</span>
        <span class="library-row-time">${clock(row.track.duration)}</span>`;
      (button.querySelector(".library-row-title") as HTMLElement).textContent = row.track.title;
      (button.querySelector(".library-row-meta") as HTMLElement).textContent = meta;
      fragment.append(button);
    }
    if (end < total) {
      const spacer = document.createElement("div");
      spacer.className = "library-row-spacer";
      spacer.style.height = `${(total - end) * rowHeight}px`;
      fragment.append(spacer);
    }
    this.list.replaceChildren(fragment);
  }

  private syncState(): void {
    const state = this.player.state;
    const current = state.currentTrack;
    this.footer.querySelector("[data-drawer-now]")!.textContent = current
      ? `${state.playing ? "▶" : "❙❙"} ${current.title} — ${current.artist}`
      : "未在播放";
    const rows = this.list.querySelectorAll<HTMLElement>(".library-row");
    for (const row of rows) {
      const active = row.dataset.trackId === current?.id;
      if (active) row.dataset.current = "true";
      else delete row.dataset.current;
    }
  }

  /** Scrolls the playing track into view inside the drawer. */
  revealCurrent(): void {
    const row = this.list.querySelector<HTMLElement>('.library-row[data-current="true"]');
    row?.scrollIntoView({ block: "center" });
  }
}
