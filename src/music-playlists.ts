/**
 * 自建歌单：接口调用 + 面板/选择器的呈现片段。
 * 只保存曲目 ID，音频文件不复制、不改动。
 */
import "./music-playlists.css";

export type Playlist = {
  id: string;
  name: string;
  trackIds: string[];
  createdAt: string;
  updatedAt: string;
};

export type PlaylistRow = { id: string; title: string; artist: string; duration: number };

const json = <T,>(value: T): T => value;

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store",
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    ...init,
  });
  const text = await response.text();
  const data = text ? (JSON.parse(text) as unknown as { error?: string }) : {};
  if (!response.ok) throw new Error((data as { error?: string }).error ?? `请求失败（${response.status}）`);
  return data as T;
}

export async function loadPlaylists(): Promise<Playlist[]> {
  const data = await request<{ playlists: Playlist[] }>("/api/playlists");
  return json(data.playlists ?? []);
}

export async function createPlaylist(name: string): Promise<Playlist> {
  const data = await request<{ playlist: Playlist }>("/api/playlists", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
  return data.playlist;
}

export async function renamePlaylist(id: string, name: string): Promise<Playlist> {
  const data = await request<{ playlist: Playlist }>(`/api/playlists/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });
  return data.playlist;
}

export async function deletePlaylist(id: string): Promise<void> {
  await request(`/api/playlists/${id}`, { method: "DELETE" });
}

export async function addTrackToPlaylist(id: string, trackId: string): Promise<Playlist> {
  const data = await request<{ playlist: Playlist }>(`/api/playlists/${id}/tracks`, {
    method: "POST",
    body: JSON.stringify({ trackId }),
  });
  return data.playlist;
}

export async function addTracksToPlaylist(id: string, trackIds: string[]): Promise<Playlist> {
  if (!trackIds.length) throw new Error("没有选择歌曲");
  try {
    const data = await request<{ playlist: Playlist }>(`/api/playlists/${id}/tracks`, {
      method: "POST",
      body: JSON.stringify({ trackIds }),
    });
    if (data?.playlist) return data.playlist;
  } catch {
    // 服务端还是旧版（不支持批量）：退回逐首加入
  }
  let playlist: Playlist | undefined;
  for (const trackId of trackIds) playlist = await addTrackToPlaylist(id, trackId);
  if (!playlist) throw new Error("加入失败");
  return playlist;
}

export async function removeTrackFromPlaylist(id: string, trackId: string): Promise<Playlist> {
  const data = await request<{ playlist: Playlist }>(`/api/playlists/${id}/tracks/${trackId}`, { method: "DELETE" });
  return data.playlist;
}

const escape = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);

const clock = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds <= 0) return "--:--";
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

/** 歌单列表（歌单模式下的一级视图）。 */
export function playlistListMarkup(playlists: readonly Playlist[]): string {
  if (!playlists.length) {
    return `<div class="playlist-empty">
      <p>还没有歌单。</p>
      <button type="button" class="primary-button" data-playlist-new>新建歌单</button>
    </div>`;
  }
  const rows = playlists
    .map(
      (playlist, index) => `<button type="button" class="playlist-row" style="--i:${Math.min(index, 11)}" data-playlist-open="${escape(playlist.id)}" aria-label="打开歌单 ${escape(playlist.name)}">
        <span class="playlist-row-index">#${index + 1}</span>
        <span class="playlist-row-icon" aria-hidden="true">♫</span>
        <span class="playlist-row-main"><strong>${escape(playlist.name)}</strong><small>${playlist.trackIds.length} 首</small></span>
        <span class="playlist-row-play" data-playlist-play="${escape(playlist.id)}" role="button" tabindex="0" aria-label="播放 ${escape(playlist.name)}">播放</span>
      </button>`,
    )
    .join("");
  return `<div class="playlist-toolbar"><button type="button" class="text-button" data-playlist-new>＋ 新建歌单</button></div>${rows}`;
}

/** 歌单详情：曲目列表，可播放、移出。 */
export function playlistDetailMarkup(playlist: Playlist, rows: readonly PlaylistRow[]): string {
  const total = rows.reduce((sum, row) => sum + (Number.isFinite(row.duration) ? row.duration : 0), 0);
  const list = rows.length
    ? rows
        .map(
          (row, index) => `<div class="playlist-track" data-playlist-track="${escape(row.id)}" role="button" tabindex="0">
            <span class="playlist-track-index">#${index + 1}</span>
            <span class="playlist-track-main"><strong>${escape(row.title)}</strong><small>${escape(row.artist)}</small></span>
            <span class="playlist-track-time">${clock(row.duration)}</span>
            <button type="button" class="playlist-track-locate" data-playlist-locate="${escape(row.id)}" title="定位到专辑" aria-label="定位 ${escape(row.title)} 所在专辑">↗</button>
            <button type="button" class="playlist-track-remove" data-playlist-remove="${escape(row.id)}" aria-label="从歌单移出 ${escape(row.title)}">×</button>
          </div>`,
        )
        .join("")
    : `<p class="playlist-empty-line">这个歌单还没有歌。用「添加歌曲」批量加入，或在「单曲」里用 ＋ 逐首加入。</p>`;
  return `<div class="playlist-detail-head">
      <button type="button" class="text-button" data-playlist-back>← 返回歌单</button>
      <span class="playlist-detail-meta">${rows.length} 首 · ${clock(total)}</span>
    </div>
    <div class="playlist-detail-title"><small>PLAYLIST</small><h3>${escape(playlist.name)}</h3></div>
    <div class="playlist-detail-actions">
      <button type="button" class="playlist-action is-primary" data-playlist-play="${escape(playlist.id)}">播放全部</button>
      <button type="button" class="playlist-action" data-playlist-add="${escape(playlist.id)}">＋ 添加歌曲</button>
      <button type="button" class="playlist-action" data-playlist-rename="${escape(playlist.id)}">重命名</button>
      <button type="button" class="playlist-action is-danger" data-playlist-delete="${escape(playlist.id)}">删除</button>
    </div>
    <div class="playlist-track-list">${list}</div>`;
}

/** 「加入歌单」弹层。 */
export function playlistPickerElement(
  trackId: string,
  trackTitle: string,
  playlists: readonly Playlist[],
  handlers: { pick: (playlistId: string) => void; create: (name: string) => void; close: () => void },
): HTMLElement {
  const root = document.createElement("div");
  root.className = "playlist-picker";
  root.innerHTML = `<div class="playlist-picker-scrim" data-picker-close></div>
    <div class="playlist-picker-card" role="dialog" aria-modal="true" aria-label="加入歌单">
      <header><div><small>ADD TO PLAYLIST</small><h3>${escape(trackTitle)}</h3></div><button type="button" data-picker-close aria-label="关闭">×</button></header>
      <div class="playlist-picker-list">
        ${playlists
          .map(
            (playlist) => `<button type="button" class="playlist-pick-row" data-picker-pick="${escape(playlist.id)}">
              <span>${escape(playlist.name)}</span><small>${playlist.trackIds.length} 首</small>
            </button>`,
          )
          .join("") || '<p class="playlist-picker-empty">还没有歌单，先建一个。</p>'}
      </div>
      <form class="playlist-picker-new" data-picker-form>
        <input type="text" name="name" maxlength="60" placeholder="新歌单名称" aria-label="新歌单名称" />
        <button type="submit" class="primary-button">新建并加入</button>
      </form>
    </div>`;
  root.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest("[data-picker-close]")) {
      handlers.close();
      return;
    }
    const pick = target.closest<HTMLElement>("[data-picker-pick]");
    if (pick?.dataset.pickerPick) handlers.pick(pick.dataset.pickerPick);
  });
  root.querySelector("form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = root.querySelector<HTMLInputElement>("input[name=name]");
    const name = input?.value.trim() ?? "";
    if (name) handlers.create(name);
    else input?.focus();
  });
  void trackId;
  return root;
}

/** 简单的单行输入弹层：新建 / 重命名歌单共用。 */
export function playlistPrompt(
  title: string,
  value: string,
  handlers: { submit: (name: string) => void; close: () => void },
): HTMLElement {
  const root = document.createElement("div");
  root.className = "playlist-picker";
  root.innerHTML = `<div class="playlist-picker-scrim" data-prompt-close></div>
    <form class="playlist-picker-card playlist-prompt" data-prompt-form>
      <header><div><small>PLAYLIST</small><h3>${escape(title)}</h3></div><button type="button" data-prompt-close aria-label="关闭">×</button></header>
      <div class="playlist-prompt-body">
        <input type="text" name="name" maxlength="60" value="${escape(value)}" aria-label="歌单名称" />
      </div>
      <div class="playlist-picker-new"><button type="button" class="text-button" data-prompt-close>取消</button><button type="submit" class="primary-button">确定</button></div>
    </form>`;
  root.addEventListener("click", (event) => {
    if ((event.target as HTMLElement).closest("[data-prompt-close]")) handlers.close();
  });
  root.querySelector("form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = root.querySelector<HTMLInputElement>("input[name=name]");
    const name = input?.value.trim() ?? "";
    if (name) handlers.submit(name);
    else input?.focus();
  });
  requestAnimationFrame(() => {
    const input = root.querySelector<HTMLInputElement>("input[name=name]");
    input?.focus();
    input?.select();
  });
  return root;
}

/** 删除歌单的确认弹层（避免原生 confirm 在那个 WebView 里弹出系统样式）。 */
export function playlistConfirm(message: string, handlers: { confirm: () => void; close: () => void }): HTMLElement {
  const root = document.createElement("div");
  root.className = "playlist-picker";
  root.innerHTML = `<div class="playlist-picker-scrim" data-confirm-close></div>
    <div class="playlist-picker-card playlist-prompt" role="dialog" aria-modal="true" aria-label="确认">
      <header><div><small>CONFIRM</small><h3>${escape(message)}</h3></div><button type="button" data-confirm-close aria-label="关闭">×</button></header>
      <div class="playlist-prompt-body"><p class="playlist-confirm-note">歌曲文件不会被删除，只会移除这个歌单。</p></div>
      <div class="playlist-picker-new">
        <button type="button" class="text-button" data-confirm-close>取消</button>
        <button type="button" class="primary-button" data-confirm-ok>删除</button>
      </div>
    </div>`;
  root.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest("[data-confirm-ok]")) handlers.confirm();
    else if (target.closest("[data-confirm-close]")) handlers.close();
  });
  return root;
}

export type PickableTrack = { id: string; title: string; artist: string; album: string; duration: number };

/** 批量把歌曲加入某个歌单：搜索 + 多选。 */
export function addTracksPickerElement(
  playlist: Playlist,
  tracks: readonly PickableTrack[],
  handlers: { add: (ids: string[]) => void; close: () => void },
): HTMLElement {
  const already = new Set(playlist.trackIds);
  const root = document.createElement("div");
  root.className = "playlist-picker";
  root.innerHTML = `<div class="playlist-picker-scrim" data-picker-close></div>
    <div class="playlist-picker-card playlist-add-card" role="dialog" aria-modal="true" aria-label="添加歌曲">
      <header><div><small>ADD TRACKS</small><h3>加入到《${escape(playlist.name)}》</h3></div><button type="button" data-picker-close aria-label="关闭">×</button></header>
      <div class="playlist-add-search"><input type="search" placeholder="搜索歌名 / 歌手 / 专辑" aria-label="搜索歌曲" /></div>
      <div class="playlist-add-list"></div>
      <div class="playlist-add-foot">
        <span class="playlist-add-count">已选 0 首</span>
        <button type="button" class="text-button" data-picker-close>取消</button>
        <button type="button" class="primary-button" data-add-confirm disabled>加入歌单</button>
      </div>
    </div>`;

  const list = root.querySelector(".playlist-add-list") as HTMLElement;
  const search = root.querySelector("input[type=search]") as HTMLInputElement;
  const countLabel = root.querySelector(".playlist-add-count") as HTMLElement;
  const confirm = root.querySelector("[data-add-confirm]") as HTMLButtonElement;
  const selected = new Set<string>();

  const normalize = (value: string) => value.toLocaleLowerCase().normalize("NFKC");

  const paint = () => {
    const query = normalize(search.value.trim());
    const visible = tracks.filter((track) => {
      if (already.has(track.id)) return false;
      if (!query) return true;
      return (
        normalize(track.title).includes(query) ||
        normalize(track.artist).includes(query) ||
        normalize(track.album).includes(query)
      );
    });
    if (!visible.length) {
      list.innerHTML = `<p class="playlist-picker-empty">没有可加入的歌曲。</p>`;
    } else {
      list.innerHTML = visible
        .slice(0, 400)
        .map(
          (track) => `<label class="playlist-add-row">
            <input type="checkbox" value="${escape(track.id)}" ${selected.has(track.id) ? "checked" : ""} />
            <span class="playlist-add-main"><strong>${escape(track.title)}</strong><small>${escape(track.artist)} · ${escape(track.album)}</small></span>
            <span class="playlist-add-time">${clock(track.duration)}</span>
          </label>`,
        )
        .join("");
    }
    countLabel.textContent = `已选 ${selected.size} 首`;
    confirm.disabled = selected.size === 0;
  };

  list.addEventListener("change", (event) => {
    const input = event.target as HTMLInputElement;
    if (input.type !== "checkbox") return;
    if (input.checked) selected.add(input.value);
    else selected.delete(input.value);
    countLabel.textContent = `已选 ${selected.size} 首`;
    confirm.disabled = selected.size === 0;
  });
  search.addEventListener("input", paint);
  root.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest("[data-picker-close]")) handlers.close();
  });
  confirm.addEventListener("click", () => {
    if (selected.size) handlers.add([...selected]);
  });
  paint();
  return root;
}
