import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { setMusicAlbums, columnFiles, fileLocation, records } from "../src/data.ts";
import { selectionCell, fileAtCell, wrap } from "../src/archive-loop.ts";
import {
  musicWheelDelta,
  MusicWheelSteps,
  mountMusicWheelNavigation,
} from "../src/music-wheel-navigation.ts";

const input = (deltaY, overrides = {}) => ({
  deltaY,
  deltaX: 0,
  deltaMode: 0,
  ctrlKey: false,
  shiftKey: false,
  ...overrides,
});
assert.equal(
  musicWheelDelta(input(3, { deltaMode: 1 }), 800),
  48,
  "Three line units convert to 48 pixels",
);
assert.equal(
  musicWheelDelta(input(-1, { deltaMode: 2 }), 800),
  -800,
  "Page units use the browse viewport height",
);
assert.equal(
  musicWheelDelta(input(100, { ctrlKey: true }), 800),
  0,
  "Pinch and Ctrl+wheel retain browser zoom",
);
assert.equal(
  musicWheelDelta(input(100, { shiftKey: true }), 800),
  0,
  "Shift+wheel is not album navigation",
);
assert.equal(
  musicWheelDelta(input(10, { deltaX: 100 }), 800),
  0,
  "Horizontal trackpad gestures never switch columns",
);
assert.equal(musicWheelDelta(input(NaN), 800), 0);

const steps = new MusicWheelSteps();
assert.deepEqual(
  [25, 25, 25, 25].map((delta, i) => steps.consume(delta, i * 16)),
  [0, 0, 0, 1],
  "Small touchpad deltas accumulate into one album instead of one album per event",
);
assert.equal(
  steps.consume(200, 80),
  2,
  "A fast gesture can advance several albums",
);
assert.equal(steps.consume(10000, 96), 2, "Oversized events are bounded");
assert.equal(
  steps.consume(1, 112),
  0,
  "No backlog remains after an oversized event",
);
steps.reset();
assert.equal(steps.consume(40, 0), 0);
assert.equal(steps.consume(-40, 16), 0);
assert.equal(
  steps.consume(-60, 32),
  -1,
  "Reversing a gesture never consumes the forward remainder",
);
steps.reset();
assert.equal(steps.consume(40, 0), 0);
assert.equal(
  steps.consume(60, 300),
  0,
  "Separate gestures do not inherit partial movement",
);

// Exercise event ownership without a WebGL renderer. Native control and pane
// scrolling must remain untouched even when the archive behind them is ready.
class FakeElement extends EventTarget {
  constructor({
    native = false,
    scrollHeight = 800,
    clientHeight = 800,
    overflowY = "visible",
    parentElement = null,
  } = {}) {
    super();
    Object.assign(this, {
      native,
      scrollHeight,
      clientHeight,
      overflowY,
      parentElement,
    });
  }
  closest() {
    return this.native ? this : null;
  }
}
globalThis.Element = FakeElement;
globalThis.window = new EventTarget();
globalThis.getComputedStyle = (element) => ({ overflowY: element.overflowY });
// Wheel events within one rendering frame become one signed displacement.
let frameId = 0;
const frames = new Map();
globalThis.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
globalThis.cancelAnimationFrame = id => frames.delete(id);
function flushFrame() {
  const pending = [...frames.values()];
  frames.clear();
  for (const run of pending) run(performance.now());
}
const stage = new FakeElement();
const canvas = new FakeElement({ parentElement: stage });
let enabled = true;
let lane = 0;
const moves = [];
const controller = mountMusicWheelNavigation(stage, {
  enabled: () => enabled,
  context: () => lane,
  navigate: (direction) => moves.push(direction),
});
function dispatch(deltaY, target = canvas, overrides = {}) {
  const event = new Event("wheel", { cancelable: true });
  Object.assign(event, input(deltaY, overrides));
  Object.defineProperty(event, "target", { value: target });
  stage.dispatchEvent(event);
  return event;
}
assert.equal(dispatch(100).defaultPrevented, true);
assert.deepEqual(moves, []);
flushFrame();
assert.deepEqual(moves, [1]);
assert.equal(dispatch(48, canvas, { ctrlKey: true }).defaultPrevented, false);
assert.equal(
  dispatch(48, new FakeElement({ native: true, parentElement: stage }))
    .defaultPrevented,
  false,
  "Inputs, developer panels, dialogs, and detail content keep native wheel ownership",
);
assert.equal(
  dispatch(
    48,
    new FakeElement({
      scrollHeight: 1000,
      overflowY: "auto",
      parentElement: stage,
    }),
  ).defaultPrevented,
  false,
  "Scrollable content keeps native scrolling, including at its boundary",
);
enabled = false;
assert.equal(
  dispatch(48).defaultPrevented,
  false,
  "Intro, details, loading, and modal panels can disable archive wheel input",
);
enabled = true;
dispatch(40);
lane = 1;
dispatch(60);
flushFrame();
assert.deepEqual(
  moves,
  [1],
  "Partial wheel gestures do not follow the user into a new singer column",
);
dispatch(40);
flushFrame();
assert.deepEqual(moves, [1, 1]);
dispatch(40);
stage.dispatchEvent(new Event("keydown"));
dispatch(60);
flushFrame();
assert.deepEqual(
  moves,
  [1, 1],
  "Keyboard and pointer navigation cancel partial wheel gestures",
);
dispatch(100);
stage.dispatchEvent(new Event("pointerdown"));
flushFrame();
assert.deepEqual(moves, [1, 1], "a click cancels a queued scroll");
controller.dispose();
assert.equal(
  dispatch(48).defaultPrevented,
  false,
  "Disposing removes the non-passive wheel listener",
);
// Exercise the actual app step function and the same physical row mapping
// used by the shelf, so a correct label alone cannot make this test pass.
const app = await readFile(new URL("../src/music-app.ts", import.meta.url), "utf8");
const tree = ts.createSourceFile("music-app.ts", app, ts.ScriptTarget.Latest, true);
const stepSource = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "stepAlbum");
assert.ok(stepSource);
const stepCode = ts.transpileModule(stepSource.getText(tree), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
setMusicAlbums(Array.from({ length: 17 }, (_, i) => ({
  id: String(i), title: String(i), artist: "test", tracks: [], genreId: "a", coverUrl: "tile-" + i,
})), [{ id: "a", name: "test" }]);
for (const arrayMode of ["filled", "realistic"]) {
  const loop = arrayMode === "filled";
  const files = columnFiles(0);
  let cursor = files[0], cell = { lane: 0, row: 12 };
  const commit = (index, navigation) => {
    const expected = loop ? navigation.direction : fileLocation(index).row - cell.row;
    assert.equal(navigation.direction, expected, "bounded shelves use the clamped distance");
    cursor = index;
    cell = loop ? selectionCell(index, cell, navigation) : fileLocation(index);
    assert.equal(fileAtCell(cell), cursor, "wheel selection and the physical shelf row must agree");
  };
  const step = new Function("records", "columnFiles", "fileLocation", "wrap", "preferences", "navigationSelection", "select",
    stepCode + "; return stepAlbum;")(records, columnFiles, fileLocation, wrap, { arrayMode }, () => cursor, commit);
  const wheel = mountMusicWheelNavigation(stage, { enabled: () => true, navigate: step });
  for (const distance of [6, 1, -4, -6, -1, 5, 6, 6, 2, -3, 1]) {
    const initialRow = cell.row;
    const target = files.indexOf(cursor) + distance;
    const ordinal = loop ? wrap(target, files.length) : Math.max(0, Math.min(files.length - 1, target));
    for (let n = Math.abs(distance); n > 0; n -= 2) dispatch(Math.sign(distance) * Math.min(2, n) * 100);
    flushFrame();
    assert.equal(cursor, files[ordinal]);
    if (loop) assert.equal(cell.row, initialRow + distance, "keep every coalesced wheel step");
    for (const offset of [-1, 1]) {
      if (!loop && files[ordinal + offset] === undefined) continue;
      const preview = fileAtCell({ lane: cell.lane, row: cell.row + offset });
      assert.equal(records[preview].album.coverUrl, records[files[wrap(ordinal + offset, files.length)]].album.coverUrl);
    }
  }
  if (loop) {
    // Simulate a handoff that left the physical row five positions behind.
    cell.row -= 5;
    dispatch(100);
    flushFrame();
    assert.equal(fileAtCell(cell), cursor, "one wheel tick corrects a stale row without a click");
    assert.equal(fileAtCell({ ...cell, row: cell.row + 1 }), files[wrap(files.indexOf(cursor) + 1, files.length)]);
  }
  wheel.dispose();
}
// A burst may travel more than one full cycle of a short column.
setMusicAlbums(records.slice(0, 3).map(record => record.album), [{ id: "a", name: "test" }]);
const short = columnFiles(0);
for (const distance of [6, -6, 5, -5]) {
  const next = selectionCell(short[wrap(distance, 3)], { lane: 0, row: 12 }, { axis: "row", direction: distance });
  assert.equal(next.row, 12 + distance);
}
console.log(
  "Music wheel navigation passed: pixel/line/page units, trackpad accumulation, fast input, reversal, column isolation, native scroll and zoom ownership.",
);
