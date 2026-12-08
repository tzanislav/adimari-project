'use strict';

const CHUNK_BYTES = 64 * 1024;
const MAX_BOXES = 2_000;

class Mp4FormatError extends Error {
  constructor(message) {
    super(message);
    this.name = 'Mp4FormatError';
  }
}

// Reads only the parts of an MP4 needed to answer: can it start quickly, how
// long is it, and which codecs does it use? `readRange(start, end)` returns an
// inclusive byte range.
const inspectMp4 = async ({ size, readRange }) => {
  let chunk = { start: 0, data: Buffer.alloc(0) };
  let boxCount = 0;

  const read = async (offset, length) => {
    if (offset < 0 || offset + length > size) throw new Mp4FormatError('The file is incomplete or is not an MP4.');
    if (offset < chunk.start || offset + length > chunk.start + chunk.data.length) {
      const end = Math.min(size, offset + Math.max(length, CHUNK_BYTES)) - 1;
      chunk = { start: offset, data: await readRange(offset, end) };
      if (chunk.data.length < length) throw new Mp4FormatError('The file is incomplete or is not an MP4.');
    }
    return chunk.data.subarray(offset - chunk.start, offset - chunk.start + length);
  };

  const readBox = async (offset, limit) => {
    boxCount += 1;
    if (boxCount > MAX_BOXES) throw new Mp4FormatError('The file structure is too complex to check.');
    const header = await read(offset, 8);
    const type = header.toString('latin1', 4, 8);
    let boxSize = header.readUInt32BE(0);
    let headerSize = 8;
    if (boxSize === 1) {
      boxSize = Number((await read(offset + 8, 8)).readBigUInt64BE(0));
      headerSize = 16;
    } else if (boxSize === 0) {
      boxSize = limit - offset;
    }
    if (boxSize < headerSize || offset + boxSize > limit) {
      throw new Mp4FormatError('The file is incomplete or is not an MP4.');
    }
    return { type, body: offset + headerSize, end: offset + boxSize };
  };

  const findBoxes = async (parent, types) => {
    const found = {};
    let offset = parent.body;
    while (offset + 8 <= parent.end && types.some((type) => !found[type])) {
      const box = await readBox(offset, parent.end);
      if (types.includes(box.type) && !found[box.type]) found[box.type] = box;
      offset = box.end;
    }
    return found;
  };

  let moov = null;
  let mediaBeforeIndex = false;
  let offset = 0;
  while (offset + 8 <= size && !moov) {
    const box = await readBox(offset, size);
    if (offset === 0 && !['ftyp', 'moov', 'free', 'skip', 'wide', 'mdat'].includes(box.type)) {
      throw new Mp4FormatError('The file is not an MP4.');
    }
    if (box.type === 'mdat') mediaBeforeIndex = true;
    if (box.type === 'moov') moov = box;
    offset = box.end;
  }
  if (!moov) throw new Mp4FormatError('The file has no video index. It may be damaged.');

  const result = { fastStart: !mediaBeforeIndex, durationSeconds: null, videoCodec: null, audioCodec: null };
  offset = moov.body;
  while (offset + 8 <= moov.end) {
    const box = await readBox(offset, moov.end);
    if (box.type === 'mvhd') {
      const version = (await read(box.body, 1))[0];
      const fields = await read(box.body, version === 1 ? 32 : 20);
      const timescale = fields.readUInt32BE(version === 1 ? 20 : 12);
      const duration = version === 1 ? Number(fields.readBigUInt64BE(24)) : fields.readUInt32BE(16);
      const isUnknown = duration === 0 || (version === 0 && duration === 0xFFFFFFFF);
      if (timescale && !isUnknown) result.durationSeconds = Math.round((duration / timescale) * 10) / 10;
    } else if (box.type === 'trak') {
      const { mdia } = await findBoxes(box, ['mdia']);
      const { hdlr, minf } = mdia ? await findBoxes(mdia, ['hdlr', 'minf']) : {};
      if (hdlr && minf) {
        const handler = (await read(hdlr.body + 8, 4)).toString('latin1');
        const field = { vide: 'videoCodec', soun: 'audioCodec' }[handler];
        const { stbl } = field && !result[field] ? await findBoxes(minf, ['stbl']) : {};
        const { stsd } = stbl ? await findBoxes(stbl, ['stsd']) : {};
        // version/flags (4), entry count (4), entry size (4), codec name (4)
        if (stsd && stsd.end - stsd.body >= 16) {
          result[field] = (await read(stsd.body + 12, 4)).toString('latin1').trim();
        }
      }
    }
    offset = box.end;
  }
  return result;
};

module.exports = { Mp4FormatError, inspectMp4 };
