// A small reader for tiled, single-band Float32 Cloud Optimized GeoTIFFs, such as the Copernicus DEM.
// It reads only the header and the tiles it needs with HTTP range requests, so no library is required.
// readRange(offset, length) must resolve to a Uint8Array of exactly those bytes.

const headerBytes = 16384;
const typeSizes = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8 };
const tags = {
  width: 256, height: 257, bitsPerSample: 258, compression: 259, samplesPerPixel: 277, predictor: 317,
  tileWidth: 322, tileHeight: 323, tileOffsets: 324, tileByteCounts: 325, sampleFormat: 339,
  pixelScale: 33550, tiepoint: 33922, geoKeys: 34735, noData: 42113
};
const rasterPixelIsPoint = 2;

function fail(message) {
  throw new Error(`Surface data could not be read: ${message}`);
}

export async function openCog(readRange) {
  let header = await readRange(0, headerBytes);
  const view = () => new DataView(header.buffer, header.byteOffset, header.byteLength);
  // Makes sure the first `end` bytes are loaded, reading more of the file when the header is longer.
  const ensure = async end => {
    if (end <= header.length) return;
    const more = await readRange(header.length, Math.max(end - header.length, headerBytes));
    const joined = new Uint8Array(header.length + more.length);
    joined.set(header);
    joined.set(more, header.length);
    header = joined;
    if (end > header.length) fail('the file ended early.');
  };
  if (header.length < 8) fail('the file is too short.');
  const order = String.fromCharCode(header[0], header[1]);
  if (order !== 'II' && order !== 'MM') fail('it is not a TIFF file.');
  const little = order === 'II';
  const magic = view().getUint16(2, little);
  if (magic === 43) fail('BigTIFF files are not supported.');
  if (magic !== 42) fail('it is not a TIFF file.');

  const readValues = async (type, count, valueOffset) => {
    const size = typeSizes[type];
    if (!size) fail(`unknown TIFF field type ${type}.`);
    await ensure(valueOffset + size * count);
    const data = view();
    const values = [];
    for (let index = 0; index < count; index++) {
      const at = valueOffset + index * size;
      if (type === 3) values.push(data.getUint16(at, little));
      else if (type === 4) values.push(data.getUint32(at, little));
      else if (type === 12) values.push(data.getFloat64(at, little));
      else if (type === 11) values.push(data.getFloat32(at, little));
      else if (type === 16) values.push(Number(data.getBigUint64(at, little)));
      else values.push(header[at]);
    }
    return type === 2 ? String.fromCharCode(...values).replace(/\0+$/, '') : values;
  };

  const directories = [];
  let next = view().getUint32(4, little);
  const seen = new Set();
  while (next && directories.length < 32) {
    if (seen.has(next)) fail('the directory list loops.');
    seen.add(next);
    await ensure(next + 2);
    const count = view().getUint16(next, little);
    await ensure(next + 2 + count * 12 + 4);
    const fields = new Map();
    for (let index = 0; index < count; index++) {
      const entry = next + 2 + index * 12;
      const data = view();
      const tag = data.getUint16(entry, little);
      const type = data.getUint16(entry + 2, little);
      const valueCount = data.getUint32(entry + 4, little);
      const size = (typeSizes[type] ?? 0) * valueCount;
      const valueOffset = size <= 4 ? entry + 8 : data.getUint32(entry + 8, little);
      fields.set(tag, { type, count: valueCount, valueOffset });
    }
    const field = async (tag, fallback) => {
      const entry = fields.get(tag);
      return entry ? readValues(entry.type, entry.count, entry.valueOffset) : fallback;
    };
    const directory = {
      width: (await field(tags.width))?.[0],
      height: (await field(tags.height))?.[0],
      tileWidth: (await field(tags.tileWidth))?.[0],
      tileHeight: (await field(tags.tileHeight))?.[0],
      bitsPerSample: (await field(tags.bitsPerSample, [1]))[0],
      sampleFormat: (await field(tags.sampleFormat, [1]))[0],
      samplesPerPixel: (await field(tags.samplesPerPixel, [1]))[0],
      compression: (await field(tags.compression, [1]))[0],
      predictor: (await field(tags.predictor, [1]))[0]
    };
    if (directories.length === 0) {
      directory.pixelScale = await field(tags.pixelScale);
      directory.tiepoint = await field(tags.tiepoint);
      directory.geoKeys = await field(tags.geoKeys, []);
      const noData = await field(tags.noData);
      directory.noData = noData == null ? null : Number(noData);
    }
    if (!directory.tileWidth || !directory.tileHeight || !fields.has(tags.tileOffsets) || !fields.has(tags.tileByteCounts)) {
      fail('it is not tiled.');
    }
    directory.offsets = await field(tags.tileOffsets);
    directory.byteCounts = await field(tags.tileByteCounts);
    directories.push(directory);
    await ensure(next + 2 + count * 12 + 4);
    next = view().getUint32(next + 2 + count * 12, little);
  }

  const base = directories[0];
  if (!base) fail('it has no image.');
  for (const directory of directories) {
    if (directory.bitsPerSample !== 32 || directory.sampleFormat !== 3 || directory.samplesPerPixel !== 1) {
      fail('only single-band 32-bit float images are supported.');
    }
    if (![1, 8, 32946].includes(directory.compression)) fail(`compression ${directory.compression} is not supported.`);
    if (![1, 3].includes(directory.predictor)) fail(`predictor ${directory.predictor} is not supported.`);
  }
  if (!base.pixelScale || !base.tiepoint || base.tiepoint.length < 6) fail('it has no georeference.');

  // GeoKey 1025 (GTRasterTypeGeoKey) says whether the tiepoint marks a pixel's corner or its center.
  let rasterType = 1;
  for (let index = 4; index + 3 < base.geoKeys.length; index += 4) {
    if (base.geoKeys[index] === 1025 && base.geoKeys[index + 1] === 0) rasterType = base.geoKeys[index + 3];
  }
  const [scaleX, scaleY] = base.pixelScale;
  const [pixelI, pixelJ, , modelX, modelY] = base.tiepoint;
  const shift = rasterType === rasterPixelIsPoint ? 0.5 : 0;
  // The image's outer edges, treating each pixel as an area.
  const west = modelX - (pixelI + shift) * scaleX;
  const north = modelY + (pixelJ + shift) * scaleY;
  const east = west + base.width * scaleX;
  const south = north - base.height * scaleY;

  const levels = directories
    .filter(directory => directory.width && directory.height)
    .map(directory => ({
      ...directory,
      resolutionX: (east - west) / directory.width,
      resolutionY: (north - south) / directory.height,
      tilesAcross: Math.ceil(directory.width / directory.tileWidth),
      tilesDown: Math.ceil(directory.height / directory.tileHeight)
    }))
    .sort((a, b) => b.width - a.width);
  return { west, east, north, south, noData: base.noData, rasterType, levels };
}

export async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Undoes TIFF predictor 3 (floating point): bytes are split into planes, most significant first,
// then differenced along each row. Returns the decoded 32-bit floats.
export function undoFloatPredictor(bytes, width, rows) {
  const rowBytes = width * 4;
  if (bytes.length < rowBytes * rows) fail('a tile was shorter than expected.');
  const values = new Float32Array(width * rows);
  const word = new DataView(new ArrayBuffer(4));
  for (let row = 0; row < rows; row++) {
    const start = row * rowBytes;
    for (let index = start + 1; index < start + rowBytes; index++) bytes[index] = (bytes[index] + bytes[index - 1]) & 255;
    for (let column = 0; column < width; column++) {
      word.setUint8(0, bytes[start + column]);
      word.setUint8(1, bytes[start + width + column]);
      word.setUint8(2, bytes[start + 2 * width + column]);
      word.setUint8(3, bytes[start + 3 * width + column]);
      values[row * width + column] = word.getFloat32(0, false);
    }
  }
  return values;
}

// Reads one internal tile of a level as a Float32Array of tileWidth × tileHeight values.
// Missing tiles (byte count 0) come back as null. Little-endian files are assumed for unpredicted data.
export async function readCogTile(cog, level, column, row, readRange) {
  if (column < 0 || row < 0 || column >= level.tilesAcross || row >= level.tilesDown) return null;
  const index = row * level.tilesAcross + column;
  const offset = level.offsets[index];
  const length = level.byteCounts[index];
  if (!length) return null;
  let bytes = await readRange(offset, length);
  if (level.compression !== 1) bytes = await inflate(bytes);
  const count = level.tileWidth * level.tileHeight;
  if (level.predictor === 3) return undoFloatPredictor(bytes, level.tileWidth, level.tileHeight);
  if (bytes.length < count * 4) fail('a tile was shorter than expected.');
  const copy = bytes.slice(0, count * 4);
  return new Float32Array(copy.buffer);
}
