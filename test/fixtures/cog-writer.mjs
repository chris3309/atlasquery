// Writes small tiled Float32 GeoTIFFs for tests, laid out like the Copernicus DEM files.
import { deflateSync } from 'node:zlib';

function encodeTile(values, tileWidth, tileHeight, { predictor, compression }) {
  let bytes;
  if (predictor === 3) {
    bytes = new Uint8Array(tileWidth * tileHeight * 4);
    const word = new DataView(new ArrayBuffer(4));
    for (let row = 0; row < tileHeight; row++) {
      const start = row * tileWidth * 4;
      for (let column = 0; column < tileWidth; column++) {
        word.setFloat32(0, values[row * tileWidth + column], false);
        for (let plane = 0; plane < 4; plane++) bytes[start + plane * tileWidth + column] = word.getUint8(plane);
      }
      for (let index = start + tileWidth * 4 - 1; index > start; index--) bytes[index] = (bytes[index] - bytes[index - 1]) & 255;
    }
  } else {
    bytes = new Uint8Array(values.buffer.slice(0));
  }
  return compression === 8 ? new Uint8Array(deflateSync(bytes)) : bytes;
}

// value(column, row, level) gives the height of a pixel; level 0 is full resolution and level n is 2^n coarser.
export function makeCog({
  width, height, tileWidth = 16, tileHeight = 16, west, north, resolution, rasterType = 2,
  overviews = 0, predictor = 3, compression = 8, ifdOffset = 8, value
}) {
  const levels = [];
  for (let level = 0; level <= overviews; level++) {
    const w = Math.ceil(width / 2 ** level);
    const h = Math.ceil(height / 2 ** level);
    const across = Math.ceil(w / tileWidth);
    const down = Math.ceil(h / tileHeight);
    const tiles = [];
    for (let tr = 0; tr < down; tr++) {
      for (let tc = 0; tc < across; tc++) {
        const values = new Float32Array(tileWidth * tileHeight);
        for (let row = 0; row < tileHeight; row++) {
          for (let column = 0; column < tileWidth; column++) {
            const c = tc * tileWidth + column;
            const r = tr * tileHeight + row;
            if (c < w && r < h) values[row * tileWidth + column] = value(c, r, level);
          }
        }
        tiles.push(encodeTile(values, tileWidth, tileHeight, { predictor, compression }));
      }
    }
    levels.push({ width: w, height: h, tiles });
  }

  // Each directory: entries plus out-of-line values, then tile data at the end.
  const directories = levels.map((level, index) => {
    const entries = [
      [256, 3, [level.width]], [257, 3, [level.height]], [258, 3, [32]], [259, 3, [compression]], [277, 3, [1]],
      [317, 3, [predictor]], [322, 3, [tileWidth]], [323, 3, [tileHeight]],
      [324, 4, level.tiles.map(() => 0)], [325, 4, level.tiles.map(tile => tile.length)], [339, 3, [3]]
    ];
    if (index > 0) entries.unshift([254, 4, [1]]);
    if (index === 0) {
      // With RasterPixelIsPoint (2), as in Copernicus files, west and north are the corner pixel's center;
      // with RasterPixelIsArea (1) they are its outer corner.
      entries.push([33550, 12, [resolution, resolution, 0]], [33922, 12, [0, 0, 0, west, north, 0]],
        [34735, 3, [1, 1, 0, 2, 1024, 0, 1, 2, 1025, 0, 1, rasterType]]);
    }
    return entries;
  });
  const sizes = { 3: 2, 4: 4, 12: 8 };
  let cursor = ifdOffset;
  const layout = directories.map(entries => {
    const start = cursor;
    cursor += 2 + entries.length * 12 + 4;
    const extra = entries.map(([, type, values]) => {
      const size = sizes[type] * values.length;
      if (size <= 4) return null;
      const at = cursor;
      cursor += size + (size % 2);
      return at;
    });
    return { start, extra };
  });
  const dataStart = cursor;
  let dataCursor = dataStart;
  for (const [index, level] of levels.entries()) {
    const offsets = directories[index].find(([tag]) => tag === 324)[2];
    level.tiles.forEach((tile, tileIndex) => {
      offsets[tileIndex] = dataCursor;
      dataCursor += tile.length;
    });
  }
  const bytes = new Uint8Array(dataCursor);
  const view = new DataView(bytes.buffer);
  bytes.set([0x49, 0x49]);
  view.setUint16(2, 42, true);
  view.setUint32(4, ifdOffset, true);
  const write = (type, at, values) => values.forEach((item, index) => {
    const position = at + index * sizes[type];
    if (type === 3) view.setUint16(position, item, true);
    else if (type === 4) view.setUint32(position, item, true);
    else view.setFloat64(position, item, true);
  });
  directories.forEach((entries, index) => {
    const { start, extra } = layout[index];
    view.setUint16(start, entries.length, true);
    entries.forEach(([tag, type, values], entryIndex) => {
      const at = start + 2 + entryIndex * 12;
      view.setUint16(at, tag, true);
      view.setUint16(at + 2, type, true);
      view.setUint32(at + 4, values.length, true);
      if (extra[entryIndex] == null) write(type, at + 8, values);
      else {
        view.setUint32(at + 8, extra[entryIndex], true);
        write(type, extra[entryIndex], values);
      }
    });
    view.setUint32(start + 2 + entries.length * 12, index + 1 < directories.length ? layout[index + 1].start : 0, true);
  });
  let at = dataStart;
  for (const level of levels) {
    for (const tile of level.tiles) {
      bytes.set(tile, at);
      at += tile.length;
    }
  }
  return bytes;
}

export function rangeReader(bytes, log = []) {
  return async (offset, length) => {
    log.push([offset, length]);
    return bytes.slice(offset, offset + length);
  };
}
