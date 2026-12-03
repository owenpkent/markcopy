// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bytesSource } from '../src/binary/reader';
import { readBlend } from '../src/blend';
import { fuzz, readAndCheck, withHeader } from '../fuzz/targets/blend.fuzz';
import { buildBlend, gzipBlend, zstdBlend } from './blend/fixture';

const seedDir = join(__dirname, '..', 'fuzz', 'corpus', 'blend');

describe('blend fuzz target', () => {
  it('runs over every committed seed without a finding', async () => {
    const names = readdirSync(seedDir);
    expect(names.length).toBeGreaterThan(10);
    for (const name of names) {
      await fuzz(readFileSync(join(seedDir, name)));
    }
  });

  it('accepts a real file, junk, and an empty input without throwing', async () => {
    await fuzz(Buffer.from(buildBlend({ scenes: [{ name: 'Scene', start: 1, end: 10 }] })));
    await fuzz(Buffer.alloc(0));
    await fuzz(Buffer.alloc(4096, 0x41));
    await fuzz(Buffer.alloc(4096, 0xff));
  });

  it('checks the page of a real file', async () => {
    const html = await readAndCheck(Buffer.from(buildBlend({ layout: 'large' })));
    expect(html).toContain('5.1');
  });

  it('turns junk into a file whose blocks the reader reaches', async () => {
    const info = await readBlend(bytesSource(withHeader(Buffer.alloc(4096, 0))));
    expect(info.version).toBeTruthy();
  });

  it('heads other input with each of its three headers, picked by byte 31', () => {
    const heads = [0, 1, 2].map((pick) => {
      const data = Buffer.alloc(64, 0x41);
      data[31] = pick;
      return withHeader(data).subarray(0, 17).toString('latin1');
    });
    expect(heads[0].startsWith('BLENDER-v405')).toBe(true);
    expect(heads[1].startsWith('BLENDER_v249')).toBe(true);
    expect(heads[2]).toBe('BLENDER17-01v0501');
  });

  it('leaves a real file, and a compressed one, alone', () => {
    const real = Buffer.from(buildBlend());
    expect(withHeader(real).equals(real)).toBe(true);
    const gz = Buffer.from(gzipBlend(real));
    expect(withHeader(gz)).toBe(gz);
    const zst = Buffer.from(zstdBlend(real));
    expect(withHeader(zst)).toBe(zst);
  });

  it('leaves an input too short to hold the header alone', () => {
    const short = Buffer.alloc(20, 7);
    expect(withHeader(short)).toBe(short);
  });
});
