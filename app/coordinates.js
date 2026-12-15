// Map normalized 0..1000 model coordinates onto target display DIP bounds,
// compensating for any capture aspect-ratio letterboxing or pillarboxing.
function mapNormalizedPoint(step, bounds, frameSize) {
  let nx = Math.max(0, Math.min(1, step.x / 1000));
  let ny = Math.max(0, Math.min(1, step.y / 1000));
  if (
    frameSize &&
    frameSize.width > 0 &&
    frameSize.height > 0 &&
    bounds.width > 0 &&
    bounds.height > 0
  ) {
    const frameAspect = frameSize.width / frameSize.height;
    const displayAspect = bounds.width / bounds.height;
    const ratio = frameAspect / displayAspect;
    if (ratio > 1.01) {
      // Pillarbox: horizontal padding on left/right of captured video.
      const activeWidth = 1 / ratio;
      const padX = (1 - activeWidth) / 2;
      nx = Math.max(0, Math.min(1, (nx - padX) / activeWidth));
    } else if (ratio < 0.99) {
      // Letterbox: vertical padding on top/bottom of captured video.
      const activeHeight = ratio;
      const padY = (1 - activeHeight) / 2;
      ny = Math.max(0, Math.min(1, (ny - padY) / activeHeight));
    }
  }
  return {
    x:
      bounds.x +
      Math.min(bounds.width - 1, Math.max(0, Math.round(nx * bounds.width))),
    y:
      bounds.y +
      Math.min(bounds.height - 1, Math.max(0, Math.round(ny * bounds.height))),
  };
}

function displayForCapture(displays, capturedId, primaryDisplay) {
  if (capturedId != null && Array.isArray(displays)) {
    const hit = displays.find((d) => String(d.id) === String(capturedId));
    if (hit) return hit;
  }
  return primaryDisplay;
}

module.exports = { mapNormalizedPoint, displayForCapture };
