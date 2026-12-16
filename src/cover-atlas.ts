import * as THREE from "three";
import { generatedCoverSource, releaseGeneratedCovers } from "./generated-album-cover.ts";
import type { MusicSelectionLighting } from "./music-lighting";
import type { ArchiveRecord } from "./data";
import { MUSIC_COVER, createAlbumPrintMaterial } from "./music-model.ts";

// Paper insert inside the thin lid, shared by shelf, selection and viewer.
export const COVER_SIZE = MUSIC_COVER;
export type CoverImage = { source: CanvasImageSource; width: number; height: number };
type DecodedCoverImage = CoverImage & { decodedSize: number; pixels: number; preview?: boolean };
type DecodeJob = { url: string; generation: number; size: number; resolve: (image: DecodedCoverImage | undefined) => void; image?: HTMLImageElement; controller?: AbortController };
export const COVER_PAINT_SIZE = 1024;
export const COVER_FAST_SIZE = 256;
// Use the same UV margin at every texture resolution. A fixed two-pixel inset
// made the 256px atlas artwork smaller than its 1024px lifted/returning copy.
export const COVER_INSET = 1 / 64;
const COVER_PAINT_MARGIN = COVER_PAINT_SIZE * COVER_INSET;

export function containCover(
  width: number,
  height: number,
  boxWidth: number,
  boxHeight: number,
) {
  const scale = Math.min(
    boxWidth / Math.max(1, width),
    boxHeight / Math.max(1, height),
  );
  const drawnWidth = width * scale,
    drawnHeight = height * scale;
  return {
    x: (boxWidth - drawnWidth) / 2,
    y: (boxHeight - drawnHeight) / 2,
    width: drawnWidth,
    height: drawnHeight,
  };
}

export function paintCover(
  canvas: HTMLCanvasElement,
  record: (Pick<ArchiveRecord, "title"> & Partial<Pick<ArchiveRecord, "id" | "en" | "album">> & { artist?: string }) | undefined,
  image?: CoverImage,
) {
  const metadata = { id: record?.id, title: record?.title ?? "未命名专辑", artist: record?.album?.artist ?? record?.artist ?? record?.en };
  const generated = !image ? generatedCoverSource(metadata) : undefined;
  if (generated) image = { source: generated, width: generated.width, height: generated.height };
  const context = canvas.getContext("2d")!;
  // Paint in one logical coordinate space, including fallback art and labels.
  // Ownership can move between atlas/selection/snapshot without rescaling art.
  const width = COVER_PAINT_SIZE,
    height = COVER_PAINT_SIZE,
    margin = COVER_PAINT_MARGIN;
  context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
  context.clearRect(0, 0, width, height);
  if (image) {
    const box = containCover(image.width, image.height, width - margin * 2, height - margin * 2);
    context.drawImage(
      image.source,
      box.x + margin,
      box.y + margin,
      box.width,
      box.height,
    );
    return;
  }
}

/** One fixed-size atlas for the visible pool, regardless of total library size. */
export class CoverAtlas {
  readonly array: THREE.InstancedMesh;
  readonly selected: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshLambertMaterial>;
  private readonly atlasCanvas = document.createElement("canvas");
  private readonly selectedCanvas = document.createElement("canvas");
  private readonly selectedFastCanvas = document.createElement("canvas");
  private readonly tileCanvas = document.createElement("canvas");
  private readonly uploadCanvas = document.createElement("canvas");
  private readonly uploadTexture: THREE.Texture;
  private readonly atlas: THREE.CanvasTexture;
  private readonly selectedTexture: THREE.CanvasTexture;
  private readonly selectedFastTexture: THREE.CanvasTexture;
  private displayCanvas: HTMLCanvasElement;
  private readonly pendingImages = new Map<string, Promise<DecodedCoverImage | undefined>>();
  private readonly decodedImages = new Map<string, DecodedCoverImage | undefined>();
  private readonly decodeJobs = new Map<string, DecodeJob>();
  private readonly decodeQueue: DecodeJob[] = [];
  private readonly activeJobs = new Set<DecodeJob>();
  private readonly dirtySlots = new Set<number>();
  private readonly coverReady: THREE.InstancedBufferAttribute;
  private gpuInitialized = false;
  private uploadedBytes = 0;
  private uploadBatches = 0;
  private uploadedTiles = 0;
  private peakDecodes = 0;
  private decodedPixels = 0;
  private readonly maxDecodeConcurrency = 3;
  private readonly maxDecodedPixels = 4 * 1024 * 1024;
  private parked = false;
  private readonly slotKeys: (string | undefined)[];
  private readonly recordKeys = new WeakMap<ArchiveRecord, string>();
  private selectedRecord?: ArchiveRecord;
  private selectedKey?: string;
  private selectedUpgradeTimer = 0;
  private generation = 0;
  private disposed = false;
  private readonly columns: number;
  private readonly rows: number;
  private readonly tileWidth: number;
  private readonly tileHeight: number;
  private readonly renderer?: THREE.WebGLRenderer;
  private tileTexture?: THREE.Texture;
  private readonly coverTile: THREE.InstancedBufferAttribute;
  private readonly cellByKey = new Map<string, number>();
  private readonly cellReady = new Set<number>();
  private readonly dirtyCells = new Set<number>();
  private readonly slotCells: Int32Array;
  private readonly paintQueue: { cell: number; record?: ArchiveRecord; key: string }[] = [];
  private readonly priorityCells = new Set<number>();
  private nextCell = 0;
  // Only unbound cells enter this insertion-ordered eviction list.
  private readonly freeCells = new Map<number, string>();
  private readonly slotUsers: Set<number>[] = [];
  private readonly uploadPosition = new THREE.Vector2();
  private warmedRecords?: readonly unknown[];
  private paintedThisFrame = 0;
  private static readonly PAINTS_PER_FRAME = 3;

  constructor(count: number, maxTextureSize: number, anisotropy: number, lighting?: MusicSelectionLighting, renderer?: THREE.WebGLRenderer) {
    // Keep the enlarged 612-slot shelf below an 8192px texture edge at the
    // existing 256px cover resolution; preserve smaller pools' original grid.
    this.columns = count > 512 ? 24 : 16;
    this.rows = Math.ceil(count / this.columns);
    this.renderer = renderer;
    this.tileWidth = Math.min(
      96,
      Math.floor(maxTextureSize / this.columns),
      Math.floor(maxTextureSize / this.rows),
    );
    this.tileHeight = this.tileWidth;
    this.atlasCanvas.width = this.columns * this.tileWidth;
    this.atlasCanvas.height = this.rows * this.tileHeight;
    this.tileCanvas.width = this.tileWidth;
    this.tileCanvas.height = this.tileHeight;
    this.uploadCanvas.width = this.tileWidth;
    this.uploadCanvas.height = this.tileHeight;
    // This CPU-only source is copied directly into a subregion of the atlas.
    // It must never be initialized as a separate GPU texture.
    this.uploadTexture = new THREE.Texture(this.uploadCanvas);
    this.uploadTexture.colorSpace = THREE.SRGBColorSpace;
    this.uploadTexture.generateMipmaps = false;
    this.selectedCanvas.width = COVER_PAINT_SIZE;
    this.selectedCanvas.height = COVER_PAINT_SIZE;
    // A 256px copy is enough while the shelf is moving; the enlarged face is
    // refined from the same source once the wheel settles.
    this.selectedFastCanvas.width = COVER_FAST_SIZE;
    this.selectedFastCanvas.height = COVER_FAST_SIZE;
    this.displayCanvas = this.selectedFastCanvas;
    this.slotKeys = Array(count);
    this.atlas = new THREE.CanvasTexture(this.atlasCanvas);
    this.atlas.colorSpace = THREE.SRGBColorSpace;
    // No whole-atlas mip pyramid: independent transparent tile margins prevent bleed.
    this.atlas.generateMipmaps = false;
    this.atlas.minFilter = THREE.LinearFilter;
    // Atlas derivatives at steep shelf angles must not sample another tile.
    // Detailed selected art keeps anisotropic filtering on its own texture.
    this.atlas.anisotropy = 1;
    this.atlas.userData.maxAnisotropy = 1;
    this.selectedTexture = new THREE.CanvasTexture(this.selectedCanvas);
    this.selectedTexture.colorSpace = THREE.SRGBColorSpace;
    this.selectedTexture.anisotropy = Math.min(16, anisotropy);
    this.selectedTexture.userData.maxAnisotropy = 16;
    this.selectedFastTexture = new THREE.CanvasTexture(this.selectedFastCanvas);
    this.selectedFastTexture.colorSpace = THREE.SRGBColorSpace;
    this.selectedFastTexture.anisotropy = this.selectedTexture.anisotropy;
    this.selectedFastTexture.userData.maxAnisotropy = 16;
    const geometry = new THREE.PlaneGeometry(
      COVER_SIZE.width,
      COVER_SIZE.height,
    ).translate(COVER_SIZE.x, COVER_SIZE.y, COVER_SIZE.z);
    const tileOffsets = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      tileOffsets.set(
        [
          (i % this.columns) / this.columns,
          1 - (Math.floor(i / this.columns) + 1) / this.rows,
          1 / this.columns,
          1 / this.rows,
        ],
        i * 4,
      );
    }
    this.coverTile = new THREE.InstancedBufferAttribute(tileOffsets, 4);
    this.coverTile.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("coverTile", this.coverTile);
    this.slotCells = new Int32Array(count).fill(-1);
    this.coverReady = new THREE.InstancedBufferAttribute(new Float32Array(count), 1);
    this.coverReady.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("coverReady", this.coverReady);
    // Instances, selected art and snapshots use one matte diffuse material and
    // one moving light field; no ownership-specific brightness/scale switches.
    const makePrint = (texture: THREE.Texture) => {
      const print = createAlbumPrintMaterial(texture);
      const compile = print.onBeforeCompile;
      print.onBeforeCompile = (shader, renderer) => {
        compile.call(print, shader, renderer);
        lighting?.shadePrint(shader);
      };
      print.customProgramCacheKey = () => `album-diffuse-print-${Boolean(lighting)}-v4`;
      return print;
    };
    const material = makePrint(this.atlas);
    const compileAtlas = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      compileAtlas.call(material, shader, renderer);
      shader.vertexShader = "attribute vec4 coverTile;\nattribute float coverReady;\nvarying float vCoverReady;\nvarying vec4 vCoverTile;\n" + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace(
        "#include <uv_vertex>",
        "#include <uv_vertex>\nvCoverReady = coverReady;\nvCoverTile = coverTile;\nvMapUv = coverTile.xy + uv * coverTile.zw;",
      );
      shader.uniforms.coverAtlasTexel = { value: new THREE.Vector2(1 / this.atlasCanvas.width, 1 / this.atlasCanvas.height) };
      shader.fragmentShader = "varying float vCoverReady;\nvarying vec4 vCoverTile;\nuniform vec2 coverAtlasTexel;\n" + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace("#include <map_fragment>",
        "if (vCoverReady < 0.5) discard;\n" + THREE.ShaderChunk.map_fragment.replace("texture2D( map, vMapUv )", "texture2D( map, clamp(vMapUv, vCoverTile.xy + coverAtlasTexel * 0.5, vCoverTile.xy + vCoverTile.zw - coverAtlasTexel * 0.5) )"));
    };
    material.customProgramCacheKey = () => `album-diffuse-atlas-${Boolean(lighting)}-v4`;
    this.array = new THREE.InstancedMesh(geometry, material, count);
    this.array.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.array.frustumCulled = false;
    this.array.visible = false;
    this.array.name = "Album cover atlas";
    this.array.receiveShadow = true;
    this.selected = new THREE.Mesh(
      new THREE.PlaneGeometry(COVER_SIZE.width, COVER_SIZE.height).translate(
        COVER_SIZE.x,
        COVER_SIZE.y,
        COVER_SIZE.z,
      ),
      makePrint(this.selectedTexture),
    );
    this.selected.userData.albumCover = true;
    this.selected.visible = false;
    this.selected.name = "Selected album cover";
    this.selected.receiveShadow = true;
  }

  private cachedImage(url?: string) {
    if (!url || !this.decodedImages.has(url)) return undefined;
    const image = this.decodedImages.get(url);
    this.decodedImages.delete(url);
    this.decodedImages.set(url, image);
    return image;
  }

  private loadImage(url?: string, priority = false) {
    if (!url) return Promise.resolve(undefined);
    if (this.disposed) return Promise.resolve(undefined);
    const size = priority ? COVER_PAINT_SIZE : this.tileWidth;
    if (this.decodedImages.has(url)) {
      const cached = this.cachedImage(url);
      if (!cached || (cached.preview ? !priority : cached.decodedSize >= Math.min(size, Math.max(cached.width, cached.height)))) return Promise.resolve(cached);
    }
    let pending = this.pendingImages.get(url);
    if (pending) {
      const job = this.decodeJobs.get(url);
      if (job && priority) {
        job.size = Math.max(job.size, size);
        const index = this.decodeQueue.indexOf(job);
        if (index > 0) { this.decodeQueue.splice(index, 1); this.decodeQueue.unshift(job); }
      }
      return pending;
    }
    let resolve!: DecodeJob["resolve"];
    pending = new Promise<DecodedCoverImage | undefined>((done) => { resolve = done; });
    const job: DecodeJob = { url, generation: this.generation, size, resolve };
    this.pendingImages.set(url, pending);
    this.decodeJobs.set(url, job);
    if (priority) this.decodeQueue.unshift(job);
    else this.decodeQueue.push(job);
    this.pumpDecodes();
    return pending;
  }

  private async decodeCover(job: DecodeJob): Promise<DecodedCoverImage | undefined> {
    // Decoding hundreds of remote originals through <img> also populates the
    // browser's full-size decoded image cache. Decode shelf thumbnails from
    // compressed blobs and keep the original URL for the detail/selected cover.
    if (job.size === this.tileWidth && typeof createImageBitmap === "function" &&
        /^\/api\/online\/(qq|netease)\/cover\?/.test(job.url)) {
      const controller = job.controller = new AbortController();
      try {
        const response = await fetch(job.url, { signal: controller.signal });
        if (!response.ok) return undefined;
        const bitmap = await createImageBitmap(await response.blob(), {
          resizeWidth: this.tileWidth, resizeQuality: "low",
        });
        if (controller.signal.aborted || this.disposed || job.generation !== this.generation) {
          bitmap.close();
          return undefined;
        }
        return { source: bitmap, width: bitmap.width, height: bitmap.height,
          pixels: bitmap.width * bitmap.height, decodedSize: this.tileWidth, preview: true };
      } catch {
        if (controller.signal.aborted) return undefined;
        // Unsupported encodings can still use the standard image decoder.
      }
    }
    const image = job.image = new Image();
    image.crossOrigin = "anonymous";
    image.src = job.url;
    await image.decode();
    if (this.disposed || job.generation !== this.generation) return undefined;
    // Background slots only retain tile-sized thumbnails. Priority can
    // upgrade an in-flight source before its canvas is produced.
    const width = image.naturalWidth,
      height = image.naturalHeight;
    const scale = Math.min(1, job.size / Math.max(width, height));
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));
    // Resize on the decoder/worker side when possible; doing a full-size
    // drawImage into a 96px canvas on the main thread is what made fast
    // scrolling stutter even on very fast GPUs.
    if (typeof createImageBitmap === "function") {
      try {
        const bitmap = await createImageBitmap(image, {
          resizeWidth: targetWidth,
          resizeHeight: targetHeight,
          resizeQuality: "low",
        });
        return {
          source: bitmap,
          width,
          height,
          decodedSize: Math.max(bitmap.width, bitmap.height),
          pixels: bitmap.width * bitmap.height,
        };
      } catch { /* fall back to a canvas below */ }
    }
    const source = document.createElement("canvas");
    source.width = targetWidth;
    source.height = targetHeight;
    source
      .getContext("2d")!
      .drawImage(image, 0, 0, source.width, source.height);
    return { source, width, height, decodedSize: Math.max(source.width, source.height), pixels: source.width * source.height };
  }

  private pumpDecodes() {
    while (!this.parked && !this.disposed && this.activeJobs.size < this.maxDecodeConcurrency && this.decodeQueue.length) {
      const job = this.decodeQueue.shift()!;
      this.activeJobs.add(job);
      this.peakDecodes = Math.max(this.peakDecodes, this.activeJobs.size);
      void this.decodeCover(job)
        .catch(() => undefined)
        .then((decoded) => {
          if (job.image) job.image.src = "";
          this.activeJobs.delete(job);
          if (!this.parked && !this.disposed && job.generation === this.generation) {
            this.decodedPixels -= this.decodedImages.get(job.url)?.pixels ?? 0;
            this.decodedImages.delete(job.url);
            this.decodedImages.set(job.url, decoded);
            this.decodedPixels += decoded?.pixels ?? 0;
            while (this.decodedImages.size > 300 || this.decodedPixels > this.maxDecodedPixels) {
              const first = this.decodedImages.keys().next().value!;
              this.decodedPixels -= this.decodedImages.get(first)?.pixels ?? 0;
              this.decodedImages.delete(first);
            }
          }
          if (this.decodeJobs.get(job.url) === job) {
            this.decodeJobs.delete(job.url);
            this.pendingImages.delete(job.url);
          }
          job.resolve(this.disposed || job.generation !== this.generation ? undefined : decoded);
          this.pumpDecodes();
        });
    }
  }

  private recordKey(record: ArchiveRecord | undefined) {
    // Description/metadata refreshes replace record objects without changing
    // their print. Cache only the visual identity, not the object reference.
    let key = record ? this.recordKeys.get(record) : "";
    if (record && key === undefined) {
      key = JSON.stringify([record.id, record.album?.coverUrl, record.title, record.album?.artist]);
      this.recordKeys.set(record, key);
    }
    return key!;
  }

  /** Copy an album's already painted cell, including its UV inset. */
  private copyCover(canvas: HTMLCanvasElement, key: string) {
    const cell = this.cellByKey.get(key);
    if (cell === undefined || !this.cellReady.has(cell)) return false;
    const context = canvas.getContext("2d")!;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(
      this.atlasCanvas,
      (cell % this.columns) * this.tileWidth,
      Math.floor(cell / this.columns) * this.tileHeight,
      this.tileWidth, this.tileHeight,
      0, 0, canvas.width, canvas.height,
    );
    return true;
  }

  /**
   * Point one instance at its album's cell. Because cells belong to albums, a
   * scroll only rewrites four floats; nothing is repainted or re-uploaded.
   */
  setSlot(slot: number, record: ArchiveRecord | undefined) {
    const key = this.recordKey(record);
    const currentCell = this.slotCells[slot];
    // A slot can still remember its old album after its atlas cell has been
    // evicted and handed to another album. Re-bind that slot instead of
    // leaving its UVs pointing at the new album's cover.
    if (currentCell >= 0 && this.slotKeys[slot] === key && this.cellByKey.get(key) === currentCell) return;
    if (currentCell >= 0) {
      const users = this.slotUsers[currentCell];
      users.delete(slot);
      if (!users.size) {
        this.freeCells.set(currentCell, this.slotKeys[slot]!);
        this.priorityCells.delete(currentCell);
      }
    }
    this.slotKeys[slot] = key;
    const cell = this.cellFor(key, record);
    this.slotCells[slot] = cell;
    if (cell < 0) {
      this.coverReady.setX(slot, 0);
      this.coverReady.needsUpdate = true;
      return;
    }
    this.freeCells.delete(cell);
    (this.slotUsers[cell] ??= new Set()).add(slot);
    const array = this.coverTile.array as Float32Array;
    const base = slot * 4;
    array[base] = (cell % this.columns) / this.columns;
    array[base + 1] = 1 - (Math.floor(cell / this.columns) + 1) / this.rows;
    array[base + 2] = 1 / this.columns;
    array[base + 3] = 1 / this.rows;
    this.coverTile.needsUpdate = true;
    this.coverReady.setX(slot, this.cellReady.has(cell) ? 1 : 0);
    this.coverReady.needsUpdate = true;
    if (!this.cellReady.has(cell)) {
      this.priorityCells.add(cell);
      if (!this.dirtyCells.has(cell)) this.prioritizePaint(cell, record, key);
    }
  }

  /** Newly visible tiles go ahead of the long warm-up queue. */
  private prioritizePaint(cell: number, record: ArchiveRecord | undefined, key: string) {
    const index = this.paintQueue.findIndex((entry) => entry.cell === cell);
    if (index > 0) {
      const [entry] = this.paintQueue.splice(index, 1);
      this.paintQueue.unshift(entry);
    } else if (index < 0) {
      this.paintQueue.unshift({ cell, record, key });
    }
  }

  /** Reserve (and queue the first paint of) the cell that owns this album. */
  private cellFor(key: string, record: ArchiveRecord | undefined) {
    const existing = this.cellByKey.get(key);
    if (existing !== undefined) return existing;
    if (this.nextCell < this.columns * this.rows) {
      const cell = this.nextCell++;
      this.cellByKey.set(key, cell);
      this.freeCells.set(cell, key);
      this.paintQueue.push({ cell, record, key });
      return cell;
    }
    const oldest = this.freeCells.entries().next().value;
    if (!oldest) return -1;
    const [victim, oldKey] = oldest;
    this.freeCells.delete(victim);
    this.cellByKey.delete(oldKey);
    this.cellReady.delete(victim);
    this.dirtyCells.delete(victim);
    this.priorityCells.delete(victim);
    for (let index = this.paintQueue.length - 1; index >= 0; index -= 1) {
      if (this.paintQueue[index].cell === victim) this.paintQueue.splice(index, 1);
    }
    this.cellByKey.set(key, victim);
    this.freeCells.set(victim, key);
    this.paintQueue.push({ cell: victim, record, key });
    return victim;
  }

  /** Paint every album into its own cell, so scrolling never paints again. */
  warmAll(records: readonly { id?: string; album?: { coverUrl?: string }; title?: string; artist?: string }[]) {
    for (const record of records) {
      this.cellFor(this.recordKey(record as ArchiveRecord), record as ArchiveRecord);
    }
  }

  /** Starts a frame budget for first paints; later frames continue the queue. */
  beginFrame() {
    this.paintedThisFrame = 0;
    const budget = CoverAtlas.PAINTS_PER_FRAME;
    while (this.paintQueue.length && this.paintedThisFrame < budget) {
      const entry = this.paintQueue.shift()!;
      this.paintCell(entry.cell, entry.record, entry.key);
      this.paintedThisFrame++;
    }
  }

  private paintCell(cell: number, record: ArchiveRecord | undefined, key: string) {
    const coverUrl = record?.album?.coverUrl;
    const cached = this.cachedImage(coverUrl);
    const paint = (image?: CoverImage) => {
      if (this.disposed || this.cellByKey.get(key) !== cell) return;
      if (image) paintCover(this.tileCanvas, record, image);
      else paintCover(this.tileCanvas, record);
      const x = (cell % this.columns) * this.tileWidth;
      const y = Math.floor(cell / this.columns) * this.tileHeight;
      const context = this.atlasCanvas.getContext("2d")!;
      context.clearRect(x, y, this.tileWidth, this.tileHeight);
      context.drawImage(this.tileCanvas, x, y);
      this.dirtyCells.add(cell);
    };
    if (cached) paint(cached);
    else if (!coverUrl) paint();
    else void this.loadImage(coverUrl).then((image) => paint(image));
  }

  /** A cell reached the GPU: reveal every instance that points at it. */
  private markCellReady(cell: number) {
    this.cellReady.add(cell);
    this.priorityCells.delete(cell);
    let changed = false;
    for (const slot of this.slotUsers[cell] ?? []) {
      if (this.coverReady.getX(slot) < 0.5) {
        this.coverReady.setX(slot, 1);
        changed = true;
      }
    }
    if (changed) this.coverReady.needsUpdate = true;
  }

  private ensureGpu(renderer: THREE.WebGLRenderer) {
    if (this.gpuInitialized) return;
    // Allocate immutable GPU storage without synchronously uploading the
    // full CPU canvas. Subsequent slots arrive through texSubImage2D copies.
    this.atlas.source.dataReady = false;
    try {
      renderer.initTexture(this.atlas);
      this.gpuInitialized = true;
    } finally {
      this.atlas.source.dataReady = true;
    }
  }

  async select(record: ArchiveRecord | undefined) {
    this.selectedRecord = record;
    const key = this.recordKey(record);
    if (this.selectedKey === key) return;
    const generation = this.generation;
    const cached = this.cachedImage(record?.album?.coverUrl);
    const coverUrl = record?.album?.coverUrl;
    const highReady = Boolean(cached && !cached.preview &&
      cached.decodedSize >= Math.min(COVER_PAINT_SIZE, Math.max(cached.width, cached.height)));
    const canvas = highReady ? this.selectedCanvas : this.selectedFastCanvas;
    // 优先用已解码的图；没有的话先用货架上这张专辑自己的格子垫底，
    // 而不是生成式的占位封面——否则切换专辑会看到「文字封面 → 真封面」闪一下。
    if (cached) paintCover(canvas, record, cached);
    else if (!this.copyCover(canvas, key)) paintCover(canvas, record);
    this.displayCanvas = canvas;
    const texture = highReady ? this.selectedTexture : this.selectedFastTexture;
    this.selected.material.map = texture;
    texture.needsUpdate = true;
    this.selectedKey = key;
    window.clearTimeout(this.selectedUpgradeTimer);
    this.selectedUpgradeTimer = 0;
    if (highReady) return;
    const url = coverUrl;
    if (!url) return;
    // The visible cover is already the right album (shelf tile above). Decode
    // and upload the enlarged source only once the wheel has settled, so a
    // burst of selections cannot queue dozens of full-size bitmap upgrades.
    this.selectedUpgradeTimer = window.setTimeout(() => {
      this.selectedUpgradeTimer = 0;
      if (this.disposed || generation !== this.generation || this.selectedKey !== key) return;
      void this.loadImage(url, true).then(async (image) => {
        // Selection can overtake an already resizing shelf thumbnail.
        if (image && (image.preview || image.decodedSize < Math.min(COVER_PAINT_SIZE, Math.max(image.width, image.height)))
            && !this.disposed && generation === this.generation && this.selectedKey === key)
          image = await this.loadImage(url, true);
        if (this.disposed || generation !== this.generation || this.selectedKey !== key) return;
        paintCover(this.selectedCanvas, record, image);
        this.displayCanvas = this.selectedCanvas;
        this.selected.material.map = this.selectedTexture;
        this.selectedTexture.needsUpdate = true;
      });
    }, 180);
  }

  /**
   * Freeze the current selected cover for an outgoing card. Reused cards keep
   * one canvas/texture/material pair, so fast scrolling only redraws pixels.
   */
  snapshot(mesh: THREE.Mesh, upgrade = true, maxSize = 0) {
    const source = this.displayCanvas;
    const size = maxSize > 0
      ? Math.min(maxSize, source.width, source.height)
      : source.width;
    let canvas = mesh.userData.snapshotCanvas as HTMLCanvasElement | undefined;
    if (!canvas || canvas.width !== size || canvas.height !== size) {
      canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      mesh.userData.snapshotCanvas = canvas;
    }
    canvas.getContext("2d")!.drawImage(source, 0, 0, size, size);
    let texture = mesh.userData.snapshotTexture as THREE.CanvasTexture | undefined;
    if (!texture) {
      texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = this.selectedTexture.anisotropy;
      mesh.userData.snapshotTexture = texture;
      mesh.material = this.selected.material.clone();
      mesh.material.onBeforeCompile = this.selected.material.onBeforeCompile;
      mesh.material.customProgramCacheKey = this.selected.material.customProgramCacheKey;
      (mesh.material as THREE.MeshLambertMaterial).map = texture;
    }
    texture.needsUpdate = true;
    const record = this.selectedRecord;
    mesh.userData.coverDisposed = false;
    if (!upgrade) return;
    void this.loadImage(record?.album?.coverUrl, true).then((image) => {
      if (mesh.userData.coverDisposed || this.disposed) return;
      // A pending original may fail after the selection has moved on. Its
      // returning snapshot still needs the full 800px generated source.
      paintCover(canvas!, record, image);
      texture!.needsUpdate = true;
    });
  }

  /** Up to 8 × 256² RGBA pixels (2 MiB), instead of re-uploading 108 MiB. */
  flushUploads(renderer: THREE.WebGLRenderer, maxTiles = 1) {
    if (this.disposed || this.parked || !this.dirtyCells.size) return 0;
    if (!this.gpuInitialized) {
      // Allocate immutable GPU storage without synchronously uploading the
      // full CPU canvas. Subsequent slots arrive through texSubImage2D copies.
      this.atlas.source.dataReady = false;
      try { renderer.initTexture(this.atlas); this.gpuInitialized = true; }
      finally { this.atlas.source.dataReady = true; }
    }
    const context = this.uploadCanvas.getContext("2d")!;
    const destination = this.uploadPosition;
    let uploaded = 0;
    const limit = Math.max(1, Math.min(64, Math.floor(maxTiles) || 8));
    const ordered: number[] = [];
    for (const cell of this.priorityCells) {
      if (this.dirtyCells.has(cell)) ordered.push(cell);
      if (ordered.length >= limit) break;
    }
    if (ordered.length < limit) for (const cell of this.dirtyCells) {
      if (!this.priorityCells.has(cell)) ordered.push(cell);
      if (ordered.length >= limit) break;
    }
    for (const cell of ordered) {
      if (!this.dirtyCells.has(cell)) continue;
      const x = (cell % this.columns) * this.tileWidth;
      const y = Math.floor(cell / this.columns) * this.tileHeight;
      context.clearRect(0, 0, this.tileWidth, this.tileHeight);
      context.drawImage(this.atlasCanvas, x, y, this.tileWidth, this.tileHeight, 0, 0, this.tileWidth, this.tileHeight);
      // Canvas rows run downwards; WebGL destination origins run upwards.
      destination.set(x, this.atlasCanvas.height - y - this.tileHeight);
      renderer.copyTextureToTexture(this.uploadTexture, this.atlas, null, destination);
      this.dirtyCells.delete(cell);
      this.markCellReady(cell);
      this.uploadedBytes += this.tileWidth * this.tileHeight * 4;
      this.uploadedTiles++;
      if (++uploaded >= limit) break;
    }
    if (uploaded) this.uploadBatches++;
    return uploaded;
  }

  /** Bounded wait for the currently visible requests; no whole-library preload. */
  /**
   * Warm the tile cache for every album while the opening animation plays, so
   * scrolling the shelf never waits on a decode. Bounded by `timeoutMs`: a huge
   * library is warmed as far as it gets, and the rest keeps loading lazily.
   */
  async preloadAll(urls: readonly (string | undefined)[], timeoutMs = 3000) {
    const unique = [...new Set(urls.filter((url): url is string => Boolean(url)))];
    if (!unique.length || this.disposed) return { urls: 0, settled: true, milliseconds: 0 };
    const started = performance.now();
    const pending = unique.map((url) => this.loadImage(url, false));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = await Promise.race([
      Promise.all(pending).then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), Math.max(200, Math.min(8000, timeoutMs)));
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    return {
      urls: unique.length,
      settled,
      milliseconds: Math.round(performance.now() - started),
      cachedImages: this.decodedImages.size,
      cachedBytes: this.decodedPixels * 4,
    };
  }

  async prepareVisible(timeoutMs = 1200) {
    const pending = [...this.pendingImages.values()];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settled = !pending.length || await Promise.race([
      Promise.all(pending).then(() => true),
      new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, Math.min(3000, timeoutMs))); }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    return { settled, ...this.getStats() };
  }

  getStats() {
    return {
      atlasWidth: this.atlasCanvas.width, atlasHeight: this.atlasCanvas.height,
      atlasBytes: this.atlasCanvas.width * this.atlasCanvas.height * 4,
      tileWidth: this.tileWidth, tileHeight: this.tileHeight,
      activeDecodes: this.activeJobs.size, queuedDecodes: this.decodeQueue.length,
      pendingImages: this.pendingImages.size, peakDecodes: this.peakDecodes,
      cachedImages: this.decodedImages.size, cachedBytes: this.decodedPixels * 4,
      dirtyTiles: this.dirtyCells.size, uploadedTiles: this.uploadedTiles,
      uploadedBytes: this.uploadedBytes, uploadBatches: this.uploadBatches,
      gpuInitialized: this.gpuInitialized,
    };
  }

  // Keep the painted CPU canvas and cell assignments. Recreating the GPU
  // texture from it on resume avoids both blank tiles and another 612 decodes.
  park() {
    if (this.disposed || this.parked) return;
    this.parked = true;
    this.decodedImages.clear();
    this.decodedPixels = 0;
    releaseGeneratedCovers();
    if (this.gpuInitialized) this.atlas.dispose();
    this.selectedTexture.dispose();
    this.selectedFastTexture.dispose();
  }

  resume() {
    if (this.disposed || !this.parked) return;
    this.parked = false;
    if (this.gpuInitialized) {
      this.atlas.needsUpdate = true;
      // Upload the full CPU backing once, before any subregion copy.
      if (this.renderer) this.renderer.initTexture(this.atlas);
    }
    this.selectedTexture.needsUpdate = true;
    this.selectedFastTexture.needsUpdate = true;
    this.pumpDecodes();
  }

  private cancelDecodes() {
    for (const job of this.decodeQueue.splice(0)) job.resolve(undefined);
    for (const job of this.activeJobs) { job.resolve(undefined); job.controller?.abort(); if (job.image) job.image.src = ""; }
    this.pendingImages.clear();
    this.decodeJobs.clear();
    for (const image of this.decodedImages.values()) {
      if (image && "close" in image.source && typeof image.source.close === "function") image.source.close();
    }
    this.decodedImages.clear();
    this.decodedPixels = 0;
  }

  /**
   * The album layout changed (genre switch, re-sort). Slot contents are
   * re-assigned from the new records on the next frame and setSlot repaints
   * only the tiles that actually changed, so this deliberately keeps both the
   * decoded artwork and the current tiles.
   */
  beginLayoutChange() {
    this.selectedRecord = undefined;
    this.selectedKey = undefined;
  }

  reset() {
    this.generation++;
    // Slot identities stay: every frame re-assigns slots from the current
    // records, and setSlot repaints only the tiles whose album really changed.
    // Clearing them here forced the whole shelf — hundreds of 800px prints —
    // to repaint in a single frame on every genre switch.
    this.selectedRecord = undefined;
    this.selectedKey = undefined;
    // Pending decodes belong to the previous layout, but already decoded
    // artwork stays valid: a genre switch shows mostly the same covers and
    // must not re-download and re-decode the whole shelf.
    for (const job of this.decodeQueue.splice(0)) job.resolve(undefined);
    for (const job of this.activeJobs) { job.resolve(undefined); job.controller?.abort(); if (job.image) job.image.src = ""; }
    this.pendingImages.clear();
    this.decodeJobs.clear();
    // A full reload invalidates every cell mapping as well.
    this.cellByKey.clear();
    this.cellReady.clear();
    this.dirtyCells.clear();
    this.paintQueue.length = 0;
    this.slotCells.fill(-1);
    this.slotKeys.fill(undefined);
    this.freeCells.clear();
    this.slotUsers.length = 0;
    this.priorityCells.clear();
    this.nextCell = 0;
    this.warmedRecords = undefined;
  }
  dispose() {
    this.disposed = true;
    window.clearTimeout(this.selectedUpgradeTimer);
    this.generation++;
    this.cancelDecodes();
    this.dirtyCells.clear();
    this.uploadTexture.dispose();
    this.atlas.dispose();
    this.selectedTexture.dispose();
    this.selectedFastTexture.dispose();
    this.array.geometry.dispose();
    (this.array.material as THREE.Material).dispose();
    this.selected.geometry.dispose();
    this.selected.material.dispose();
    this.atlasCanvas.width = this.atlasCanvas.height = 1;
    this.selectedCanvas.width = this.selectedCanvas.height = 1;
    this.selectedFastCanvas.width = this.selectedFastCanvas.height = 1;
    this.tileCanvas.width = this.tileCanvas.height = 1;
    this.uploadCanvas.width = this.uploadCanvas.height = 1;
  }
}
