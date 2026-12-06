// @vitest-environment node
//
// Damaged Zstandard blocks that keep fzstd as published running. The decoder is
// synchronous, so a regression would block the thread Vitest's own timeout runs on and
// hang the whole suite. Each case therefore runs in a child process that is killed.
import { spawnSync } from 'node:child_process';
import { buildSync } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DAMAGED } from '../../src/pkg/decompress';
import {
  b64,
  concat,
  VECTOR_ZST,
  zstdFrame,
  zstdSequences,
  zstdWeights,
  type ZstdBlock,
} from './debFixture';

let dir: string;
let script: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'markcopy-zstd-test-'));
  script = join(dir, 'decode.js');
  buildSync({
    stdin: {
      contents: `
        import { unzstdUntil } from './src/pkg/decompress';
        const [input, stop] = process.argv.slice(2);
        let length = 0;
        let error = null;
        try {
          unzstdUntil(Buffer.from(input, 'base64'), 1024 * 1024, (chunk) => {
            length += chunk.length;
            return stop === 'stop';
          });
        } catch (e) {
          error = e.message;
        }
        console.log(JSON.stringify({ length, error }));
      `,
      resolveDir: join(__dirname, '..', '..'),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: script,
    logLevel: 'silent',
  });
}, 60_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Decode in a child process: the bytes delivered and the error, or a failure if it was killed. */
function decode(input: Uint8Array, stop = false): { length: number; error: string | null } {
  const args = [script, Buffer.from(input).toString('base64'), stop ? 'stop' : 'all'];
  const run = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 10_000 });
  expect(run.error, 'the decoder did not return').toBeUndefined();
  expect(run.status, run.stderr).toBe(0);
  return JSON.parse(run.stdout) as { length: number; error: string | null };
}

const RAW: ZstdBlock = [0, [0x61, 0x62, 0x63]];

describe('Zstandard Huffman weights that never end', () => {
  it.each([
    ['the first symbol takes all 64 states', [0xf1, 0x07]],
    ['the first symbol takes all 32 states', [0xf0, 0x03]],
    ['one symbol with no states comes first', [0x11, 0xf0, 0x07]],
    ['a run of symbols with no states comes first', [0x11, 0xcc, 0x1f]],
  ])(
    'are refused when %s',
    (_name, table) => {
      expect(decode(zstdFrame(zstdWeights(table)))).toEqual({ length: 0, error: DAMAGED });
    },
    20_000,
  );

  it('do not take back an earlier block of the same frame', () => {
    const frame = zstdFrame(RAW, zstdWeights());
    expect(decode(frame, true)).toEqual({ length: 3, error: null });
    expect(decode(frame)).toEqual({ length: 3, error: DAMAGED });
  }, 30_000);

  it('do not take back an earlier frame', () => {
    const frames = concat(b64(VECTOR_ZST), zstdFrame(zstdWeights()));
    expect(decode(frames)).toEqual({ length: 10240, error: DAMAGED });
  }, 20_000);
});

describe('Zstandard sequences that do not fit their block', () => {
  it.each([
    ['the matches are too long', 0, 0, 52],
    ['the literals are too long', 35, 0, 0],
    ['a match length code does not exist', 35, 0, 200],
    ['a literal length code does not exist', 200, 0, 52],
  ])(
    'are refused when %s',
    (_name, literal, offset, match) => {
      const frame = zstdFrame(RAW, zstdSequences(literal, offset, match));
      expect(decode(frame)).toEqual({ length: 3, error: DAMAGED });
    },
    20_000,
  );
});
