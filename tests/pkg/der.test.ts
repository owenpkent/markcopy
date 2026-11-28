// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { Der } from '../../src/pkg/der';

function integer(...content: number[]): Der {
  return new Der(new Uint8Array([0x02, content.length, ...content]));
}

describe('Der.int', () => {
  it('reads small and zero-padded integers', () => {
    expect(integer(0x00).int(integer(0x00).read(0))).toBe(0);
    const padded = integer(0x00, 0xff, 0xff);
    expect(padded.int(padded.read(0))).toBe(0xffff);
  });

  it('reads the largest six-byte value exactly', () => {
    const der = integer(0x7f, 0xff, 0xff, 0xff, 0xff, 0xff);
    expect(der.int(der.read(0))).toBe(0x7fffffffffff);
  });

  it('reads the true maximum, 2^48 - 1, which needs a sign octet', () => {
    const max = integer(0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff);
    expect(max.int(max.read(0))).toBe(2 ** 48 - 1);
    const low = integer(0x00, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00);
    expect(low.int(low.read(0))).toBe(2 ** 47);
  });

  it('gives undefined for redundant leading zeros, which X.690 forbids', () => {
    // A padded PKCS#12 version of 3 stays "not determined".
    const padded = integer(0x00, 0x03);
    expect(padded.int(padded.read(0))).toBeUndefined();
    const twoZeros = integer(0x00, 0x00, 0x80);
    expect(twoZeros.int(twoZeros.read(0))).toBeUndefined();
  });

  it('gives undefined for 2^48 and for eight octets', () => {
    const at = integer(0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00);
    expect(at.int(at.read(0))).toBeUndefined();
    const eight = integer(0x00, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00);
    expect(eight.int(eight.read(0))).toBeUndefined();
  });

  it('gives undefined past 2^48 instead of an inexact number (issue 289)', () => {
    // A seven-byte value above 2^53, like the one the fuzzer found.
    const big = integer(0x70, 0x7f, 0xff, 0xff, 0xff, 0xff, 0xf8);
    expect(big.int(big.read(0))).toBeUndefined();
    const seven = integer(0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00);
    expect(seven.int(seven.read(0))).toBeUndefined();
  });

  it('gives undefined for a negative or empty integer', () => {
    const neg = integer(0x80, 0x01);
    expect(neg.int(neg.read(0))).toBeUndefined();
    const empty = new Der(new Uint8Array([0x02, 0x00]));
    expect(empty.int(empty.read(0))).toBeUndefined();
  });
});
