// @vitest-environment node
//
// The CSP nonce is a security token: it must come from the CSPRNG, never from
// Math.random, and be fresh for every page.
import type * as NodeCrypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  Uri: { joinPath: vi.fn() },
  workspace: {},
  window: {},
}));

// The real randomBytes, wrapped so a test can see that it is the source.
const randomBytesSpy = vi.hoisted(() => vi.fn());
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeCrypto>();
  randomBytesSpy.mockImplementation(actual.randomBytes);
  return { ...actual, randomBytes: randomBytesSpy };
});

import { getNonce } from '../src/previewShell';

describe('getNonce', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is exactly 16 bytes from crypto.randomBytes, as hex', () => {
    randomBytesSpy.mockClear();
    const nonce = getNonce();
    expect(randomBytesSpy).toHaveBeenCalledTimes(1);
    expect(randomBytesSpy).toHaveBeenCalledWith(16);
    const bytes = randomBytesSpy.mock.results[0].value as Buffer;
    expect(nonce).toBe(bytes.toString('hex'));
  });

  it('is 128 bits of hex, valid in a CSP nonce source and in a URL query', () => {
    expect(getNonce()).toMatch(/^[0-9a-f]{32}$/);
  });

  it('never calls Math.random', () => {
    const random = vi.spyOn(Math, 'random');
    getNonce();
    expect(random).not.toHaveBeenCalled();
  });

  it('does not depend on Math.random: a fixed generator still gives fresh values', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const seen = new Set(Array.from({ length: 200 }, () => getNonce()));
    expect(seen.size).toBe(200);
  });
});
