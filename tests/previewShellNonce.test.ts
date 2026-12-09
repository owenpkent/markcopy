// @vitest-environment node
//
// The CSP nonce is a security token: it must come from the CSPRNG, never from
// Math.random, and be fresh for every page.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  Uri: { joinPath: vi.fn() },
  workspace: {},
  window: {},
}));

import { getNonce } from '../src/previewShell';

describe('getNonce', () => {
  afterEach(() => {
    vi.restoreAllMocks();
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
