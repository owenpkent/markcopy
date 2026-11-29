import { bytesSource } from '../../src/binary/reader';
import { BlendError, readBlend, renderBlendHtml } from '../../src/blend';
import { checkPage, startCost } from './binaryOracle';

const HEADS = ['BLENDER-v405', 'BLENDER_v249', 'BLENDER17-01v0501'];

// Random bytes almost never begin with "BLENDER", so left alone the fuzzer
// would spend its time on the first check of the walker. Input that is not
// already a .blend, and is not compressed (the unpacking is worth reaching
// too), gets one of the three headers written over its start, picked by a byte
// of the input, so the mutated block headers and struct table behind it are
// what gets exercised.
export function withHeader(data: Buffer): Buffer {
  const packed =
    data.length >= 4 &&
    ((data[0] === 0x1f && data[1] === 0x8b) || data.readUInt32LE(0) === 0xfd2fb528);
  if (packed || data.length < 32 || data.subarray(0, 7).toString('latin1') === 'BLENDER') {
    return data;
  }
  const out = Buffer.from(data);
  out.write(HEADS[data[31] % HEADS.length], 0, 'latin1');
  return out;
}

/** Read one file and check the page and what it cost (fuzz/targets/binaryOracle.ts). */
export async function readAndCheck(bytes: Buffer): Promise<string> {
  const done = startCost('fuzz.blend', bytes.length);
  let html = '';
  let info: unknown;
  try {
    const read = await readBlend(bytesSource(bytes));
    // The thumbnail's PNG is bytes the reader made, not text from the file.
    info = { ...read, thumbnail: undefined };
    html = renderBlendHtml(read, {
      fileName: 'fuzz.blend',
      fileSize: bytes.length,
      sha256: 'f'.repeat(64),
    });
  } catch (err) {
    if (!(err instanceof BlendError)) {
      throw err;
    }
  }
  done(html);
  checkPage('fuzz.blend', html, bytes, info);
  return html;
}

// readBlend is async (it reads through a ByteSource), so this target is too;
// Jazzer.js awaits the promise, and fuzz/run.js runs it without --sync.
// A BlendError is the reader's documented answer to a file that is not a
// .blend; anything else (a RangeError from a view past the buffer, a
// TypeError, a CostError or a PageError) is a finding.
export async function fuzz(data: Buffer): Promise<void> {
  await readAndCheck(data);
  const headed = withHeader(data);
  if (headed !== data) {
    await readAndCheck(headed);
  }
}
