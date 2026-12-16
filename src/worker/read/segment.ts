import type { BinaryImage } from './threshold.ts';

export interface GlyphBox {
  x: number;
  y: number;
  w: number;
  h: number;
  pixelCount: number;
  bitmap: BinaryImage;
}

/**
 * Connected-components segmentation (8-connected) for kills fields.
 * Filters out tiny noise specks and returns glyphs sorted left-to-right.
 */
export function segmentConnectedComponents(
  bin: BinaryImage,
  minPixels = 6,
  minHeightRatio = 0.25,
): GlyphBox[] {
  const { width, height, data } = bin;
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  const boxes: GlyphBox[] = [];
  const minH = Math.max(3, Math.floor(height * minHeightRatio));

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const startIdx = y * width + x;
      if (data[startIdx] === 0 || visited[startIdx]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = startIdx;
      visited[startIdx] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let count = 0;
      const pixels: number[] = [];

      while (head < tail) {
        const idx = queue[head++];
        pixels.push(idx);
        count++;
        const cy = Math.floor(idx / width);
        const cx = idx - cy * width;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= width) continue;
            const nIdx = ny * width + nx;
            if (data[nIdx] === 1 && !visited[nIdx]) {
              visited[nIdx] = 1;
              queue[tail++] = nIdx;
            }
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (count < minPixels || bh < minH) continue;

      const sub = new Uint8Array(bw * bh);
      for (const idx of pixels) {
        const py = Math.floor(idx / width) - minY;
        const px = idx - Math.floor(idx / width) * width - minX;
        sub[py * bw + px] = 1;
      }

      boxes.push({
        x: minX,
        y: minY,
        w: bw,
        h: bh,
        pixelCount: count,
        bitmap: { width: bw, height: bh, data: sub },
      });
    }
  }

  boxes.sort((a, b) => a.x - b.x);
  return boxes;
}

/**
 * Fixed 5-cell segmentation for the MM:SS timer.
 * Splits the crop horizontally into 5 equal cells and tightly trims each cell's foreground bbox.
 */
export function segmentTimerFixedCells(bin: BinaryImage, cellCount = 5): GlyphBox[] {
  const { width, height, data } = bin;
  const boxes: GlyphBox[] = [];
  const cellW = width / cellCount;

  for (let i = 0; i < cellCount; i++) {
    const x0 = Math.floor(i * cellW);
    const x1 = Math.min(width, Math.floor((i + 1) * cellW));

    let minX = x1;
    let maxX = x0 - 1;
    let minY = height;
    let maxY = -1;
    let count = 0;

    for (let y = 0; y < height; y++) {
      for (let x = x0; x < x1; x++) {
        if (data[y * width + x] === 1) {
          count++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (count === 0 || maxX < minX || maxY < minY) {
      const w = Math.max(1, x1 - x0);
      boxes.push({
        x: x0,
        y: 0,
        w,
        h: height,
        pixelCount: 0,
        bitmap: { width: w, height, data: new Uint8Array(w * height) },
      });
      continue;
    }

    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const sub = new Uint8Array(bw * bh);
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        sub[y * bw + x] = data[(minY + y) * width + (minX + x)];
      }
    }

    boxes.push({
      x: minX,
      y: minY,
      w: bw,
      h: bh,
      pixelCount: count,
      bitmap: { width: bw, height: bh, data: sub },
    });
  }

  return boxes;
}
