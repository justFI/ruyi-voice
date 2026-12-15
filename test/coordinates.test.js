const test = require("node:test");
const assert = require("node:assert/strict");
const { mapNormalizedPoint, displayForCapture } = require("../app/coordinates");

test("maps normalized 0..1000 coordinates accurately onto single and offset multi-monitor bounds", () => {
  const primary = { x: 0, y: 0, width: 1920, height: 1080 };
  assert.deepEqual(mapNormalizedPoint({ x: 0, y: 0 }, primary), { x: 0, y: 0 });
  assert.deepEqual(mapNormalizedPoint({ x: 500, y: 500 }, primary), {
    x: 960,
    y: 540,
  });
  assert.deepEqual(mapNormalizedPoint({ x: 1000, y: 1000 }, primary), {
    x: 1919,
    y: 1079,
  });

  // Secondary monitor placed to the right of the primary 1920x1080 display
  const secondary = { x: 1920, y: 0, width: 1680, height: 1050 };
  assert.deepEqual(
    mapNormalizedPoint({ x: 500, y: 200 }, secondary, {
      width: 3360,
      height: 2100,
    }),
    { x: 2760, y: 210 },
  );
});

test("compensates for capture letterboxing and pillarboxing when frame aspect differs from display bounds", () => {
  // 16:10 display (1680x1050) captured inside a 16:9 video frame (1920x1080) -> pillarboxed left/right
  const display16x10 = { x: 0, y: 0, width: 1680, height: 1050 };
  const frame16x9 = { width: 1920, height: 1080 };
  // Center remains exact center
  assert.deepEqual(
    mapNormalizedPoint({ x: 500, y: 500 }, display16x10, frame16x9),
    { x: 840, y: 525 },
  );
  // Active width fraction = 1.6 / (16/9) = 0.9 -> padX = 0.05 on each side
  // Normalized x = 50 (left edge of active screen) maps to display x = 0
  assert.deepEqual(
    mapNormalizedPoint({ x: 50, y: 200 }, display16x10, frame16x9),
    { x: 0, y: 210 },
  );
  // Normalized x = 950 (right edge of active screen) maps to display right edge
  assert.deepEqual(
    mapNormalizedPoint({ x: 950, y: 200 }, display16x10, frame16x9),
    { x: 1679, y: 210 },
  );

  // 16:9 display (1920x1080) captured inside a 16:10 frame (1680x1050) -> letterboxed top/bottom
  const display16x9 = { x: 0, y: 0, width: 1920, height: 1080 };
  const frame16x10 = { width: 1680, height: 1050 };
  // Active height fraction = 1.6 / (16/9) = 0.9 -> padY = 0.05 on top and bottom
  assert.deepEqual(
    mapNormalizedPoint({ x: 500, y: 50 }, display16x9, frame16x10),
    { x: 960, y: 0 },
  );
  assert.deepEqual(
    mapNormalizedPoint({ x: 500, y: 950 }, display16x9, frame16x10),
    { x: 960, y: 1079 },
  );
});

test("selects the exact captured display when available and falls back to primary if unplugged", () => {
  const primary = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
  const ext = { id: 2, bounds: { x: 1920, y: 0, width: 1680, height: 1050 } };
  assert.equal(displayForCapture([primary, ext], "2", primary), ext);
  assert.equal(displayForCapture([primary], "2", primary), primary);
  assert.equal(displayForCapture([primary, ext], null, primary), primary);
});
