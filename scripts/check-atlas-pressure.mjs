import assert from "node:assert/strict"
import { CoverAtlas } from "../src/cover-atlas.ts"
import { setTimeout as wait } from "node:timers/promises"

class Canvas {
  width = 0; height = 0; token = "empty"; tiles = new Map(); calls = []; sources = [];
  context;
  toDataURL() { return `data:image/png;base64,${Buffer.from(this.token).toString("base64")}`; }
  getContext() {
    return this.context ??= {
      font: "400 16px sans-serif",
      measureText(text) {
        const size = Number(this.font.match(/([\d.]+)px/)?.[1] ?? 16);
        return { width: Array.from(text).length * size * 0.56,
          actualBoundingBoxLeft: 0, actualBoundingBoxRight: Array.from(text).length * size * 0.56,
          actualBoundingBoxAscent: size * 0.78, actualBoundingBoxDescent: size * 0.2 };
      },
      setTransform: (...args) => this.calls.push(["transform", ...args]),
      clearRect: (x, y) => { this.token = "cleared"; this.tiles.delete(`${x},${y}`); },
      fillRect: () => { this.token = "placeholder"; },
      beginPath() {}, arc() {}, stroke() {}, moveTo() {}, lineTo() {},
      fillText: (title) => { this.calls.push(["text", title]); if (this.token === "placeholder") this.token = `generated:${title}`; },
      drawImage: (source, ...args) => {
        this.sources.push(source);
        const token = args.length === 8 ? source.tiles.get(`${args[0]},${args[1]}`) ?? source.token : source.token;
        this.token = token;
        this.calls.push(["draw", token, ...args]);
        if (args.length === 2) this.tiles.set(`${args[0]},${args[1]}`, token);
      },
    };
  }
}
const pending = new Map();
const imageSources = [];
let decodes = 0;
class DeferredImage {
  naturalWidth = 1200; naturalHeight = 800; token = "";
  set src(value) { if (value) { this.token = value; imageSources.push(value); } else this.reject?.(new DOMException("Cancelled", "AbortError")); }
  decode() {
    decodes++;
    return new Promise((resolve, reject) => { this.reject = reject; pending.set(this.token, { resolve, reject }); });
  }
}
const previousDocument = globalThis.document, previousImage = globalThis.Image;
globalThis.document = { createElement: (name) => { assert.equal(name, "canvas"); return new Canvas(); } };
globalThis.Image = DeferredImage;
const record = (id) => ({ id, title: `Album ${id}`, album: { id, title: `Album ${id}`, coverUrl: `cover-${id}` } });
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };


globalThis.window = globalThis
const atlas = new CoverAtlas(612,8192,16)
const slots = Array(612).fill(null)
const renderer = {initTexture(){},copyTextureToTexture(){}}
try {
  for (let turn=0;turn<200;turn++) {
    for (let slot=0;slot<slots.length;slot++) {
      const r = record(String(Math.floor((turn*31+slot)/2)))
      slots[slot] = r
      atlas.setSlot(slot,r)
    }
    for (let slot=0;slot<slots.length;slot++) {
      const cell=atlas.slotCells[slot]
      assert.ok(cell>=0 && atlas.slotUsers[cell].has(slot))
      assert.ok(!atlas.freeCells.has(cell))
      assert.equal(atlas.cellByKey.get(atlas.recordKey(slots[slot])),cell)
    }
    assert.ok(atlas.paintQueue.length<=624)
  }
  atlas.reset()
  const selected=record('selected')
  atlas.setSlot(0,selected)
  atlas.beginFrame()
  pending.get("cover-selected").resolve()
  await flush()
  assert.equal(atlas.decodedImages.get("cover-selected").decodedSize,96)
  assert.equal(atlas.flushUploads(renderer),1)
  assert.equal(atlas.flushUploads(renderer),0)
  await atlas.select(selected)
  await wait(210)
  pending.get("cover-selected").resolve()
  await flush()
  assert.equal(atlas.selected.material.map.image.token,'cover-selected')
  assert.ok(atlas.decodedImages.get("cover-selected").decodedSize>96)
  const currentCell=atlas.slotCells[0]
  atlas.park()
  atlas.park()
  assert.equal(atlas.getStats().cachedBytes,0)
  assert.equal(atlas.flushUploads(renderer),0)
  assert.equal(atlas.slotCells[0],currentCell)
  assert.equal(atlas.selected.material.map.image.token,'cover-selected')
  const paused=record('paused')
  atlas.setSlot(1,paused)
  atlas.beginFrame()
  assert.ok(!pending.has("cover-paused"))
  atlas.resume()
  atlas.resume()
  pending.get("cover-paused").resolve()
  await flush()
  assert.equal(atlas.flushUploads(renderer),1)
  assert.equal(atlas.slotCells[0],currentCell)
  assert.equal(atlas.coverReady.getX(0),1)
  atlas.reset()
  atlas.setSlot(0,selected)
  assert.equal(atlas.slotCells[0],0)
  assert.equal(atlas.coverReady.getX(0),0)
  const previousFetch = globalThis.fetch, previousBitmap = globalThis.createImageBitmap
  try {
    const url="/api/online/qq/cover?albumMid=demo"
    const online=record('online')
    online.album.coverUrl=url
    globalThis.fetch=async path=>{assert.equal(path,url);return {ok:true,blob:async()=>({token:"compressed"})}}
    globalThis.createImageBitmap=async(source,options)=>({
      token:source.token,width:options.resizeWidth,height:options.resizeHeight??options.resizeWidth,
    })
    await atlas.loadImage(url)
    assert.equal(atlas.decodedImages.get(url).preview,true)
    await atlas.select(online)
    await wait(210)
    pending.get(url).resolve()
    await flush()
    assert.equal(atlas.decodedImages.get(url).decodedSize,1024)
    assert.equal(atlas.selected.material.map.image.token,url)
  } finally {
    globalThis.fetch=previousFetch
    globalThis.createImageBitmap=previousBitmap
  }
  console.log("122400 bindings, shared cells, eviction, reset, preview, settled high-resolution and idle uploads OK")
} finally { atlas.dispose() }
