// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fieldName, parseDna } from '../../src/blend/sdna';
import { dnaTable, type StructDef } from './fixture';

describe('fieldName', () => {
  it('reads a plain name', () => {
    expect(fieldName('totvert')).toEqual({ name: 'totvert', pointer: false, count: 1 });
  });

  it('strips the star of a pointer', () => {
    expect(fieldName('*next')).toEqual({ name: 'next', pointer: true, count: 1 });
  });

  it('strips both stars of a pointer to pointers', () => {
    expect(fieldName('**mat')).toEqual({ name: 'mat', pointer: true, count: 1 });
  });

  it('reads a function pointer as a pointer named for the function', () => {
    expect(fieldName('(*func)()')).toEqual({ name: 'func', pointer: true, count: 1 });
  });

  it('reads an array length', () => {
    expect(fieldName('name[66]')).toEqual({ name: 'name', pointer: false, count: 66 });
  });

  it('multiplies the bounds of a two-dimensional array', () => {
    expect(fieldName('mat[4][4]')).toEqual({ name: 'mat', pointer: false, count: 16 });
  });

  it('reads an array of pointers as a pointer with a count', () => {
    expect(fieldName('*arr[2]')).toEqual({ name: 'arr', pointer: true, count: 2 });
  });

  it('gives a count of zero to a bound that is not a whole number', () => {
    for (const raw of ['x[abc]', 'x[-1]', 'x[1.5]', 'x[]', 'x[4][y]']) {
      expect(fieldName(raw).count, raw).toBe(0);
    }
  });

  it('gives a count of zero to a bound past what a field can hold', () => {
    expect(fieldName('x[99999][99999]').count).toBe(0);
  });

  it('ignores a bound that is never closed', () => {
    expect(fieldName('x[4')).toEqual({ name: 'x', pointer: false, count: 1 });
  });
});

const THING: StructDef = {
  type: 'Thing',
  fields: [
    ['int', 'a'],
    ['void', '*p'],
    ['char', 'name[10]'],
    ['float', 'mat[4][4]'],
    ['int', '*q[2]'],
    ['short', 'tail'],
  ],
};
const OTHER: StructDef = {
  type: 'Other',
  fields: [
    ['Thing', 'inner'],
    ['int', 'n'],
  ],
};

describe('parseDna: offsets and sizes', () => {
  it('lays out a struct for 8-byte pointers', () => {
    const dna = parseDna(dnaTable([THING, OTHER], 8), 8);
    const fields = dna?.struct('Thing')?.fields();
    expect(fields?.map((f) => [f.name, f.type, f.offset, f.size, f.count, f.pointer])).toEqual([
      ['a', 'int', 0, 4, 1, false],
      ['p', 'void', 4, 8, 1, true],
      ['name', 'char', 12, 10, 10, false],
      ['mat', 'float', 22, 64, 16, false],
      ['q', 'int', 86, 16, 2, true],
      ['tail', 'short', 102, 2, 1, false],
    ]);
    // 4 + 8 + 10 + 64 + 16 + 2.
    expect(dna?.struct('Thing')?.size).toBe(104);
  });

  it('lays out the same struct for 4-byte pointers', () => {
    const dna = parseDna(dnaTable([THING, OTHER], 4), 4);
    const fields = dna?.struct('Thing')?.fields();
    expect(fields?.map((f) => [f.name, f.offset, f.size])).toEqual([
      ['a', 0, 4],
      ['p', 4, 4],
      ['name', 8, 10],
      ['mat', 18, 64],
      ['q', 82, 8],
      ['tail', 90, 2],
    ]);
    expect(dna?.struct('Thing')?.size).toBe(92);
  });

  it('sizes a nested struct field by the type table', () => {
    const dna = parseDna(dnaTable([THING, OTHER], 8), 8);
    const fields = dna?.struct('Other')?.fields();
    expect(fields?.map((f) => [f.name, f.offset, f.size])).toEqual([
      ['inner', 0, 104],
      ['n', 104, 4],
    ]);
  });

  it('lists every struct in order and finds one by type name', () => {
    const dna = parseDna(dnaTable([THING, OTHER]), 8);
    expect(dna?.structs.map((s) => s.type)).toEqual(['Thing', 'Other']);
    expect(dna?.struct('Other')).toBe(dna?.structs[1]);
    expect(dna?.struct('Missing')).toBeUndefined();
  });

  it('finds a field by its first spelling that is present', () => {
    const struct = parseDna(dnaTable([THING]), 8)?.struct('Thing');
    expect(struct?.field('a')?.offset).toBe(0);
    expect(struct?.field('nope', 'tail', 'a')?.name).toBe('tail');
    expect(struct?.field('a', 'tail')?.name).toBe('a');
    expect(struct?.field('nope', 'nada')).toBeUndefined();
    expect(struct?.field()).toBeUndefined();
  });

  it('gives the same list each time it is asked', () => {
    const struct = parseDna(dnaTable([THING]), 8)?.struct('Thing');
    expect(struct?.fields()).toBe(struct?.fields());
  });
});

// A table written index by index, so a test can put a wrong one anywhere.
interface RawTable {
  names: string[];
  types: string[];
  sizes: number[];
  structs: [type: number, fields: [type: number, name: number][]][];
}

function raw(table: RawTable, tags = ['SDNA', 'NAME', 'TYPE', 'TLEN', 'STRC']): Uint8Array {
  const out: number[] = [];
  const text = (value: string): void => {
    for (const ch of value) {
      out.push(ch.charCodeAt(0));
    }
  };
  const u16 = (value: number): void => void out.push(value & 0xff, (value >> 8) & 0xff);
  const i32 = (value: number): void => {
    u16(value & 0xffff);
    u16(value >> 16);
  };
  const pad = (): void => {
    while (out.length % 4 !== 0) {
      out.push(0);
    }
  };
  text(tags[0]);
  text(tags[1]);
  i32(table.names.length);
  for (const name of table.names) {
    text(name);
    out.push(0);
  }
  pad();
  text(tags[2]);
  i32(table.types.length);
  for (const type of table.types) {
    text(type);
    out.push(0);
  }
  pad();
  text(tags[3]);
  table.sizes.forEach(u16);
  pad();
  text(tags[4]);
  i32(table.structs.length);
  for (const [type, fields] of table.structs) {
    u16(type);
    u16(fields.length);
    for (const [fieldType, name] of fields) {
      u16(fieldType);
      u16(name);
    }
  }
  return Uint8Array.from(out);
}

const GOOD: RawTable = {
  names: ['a', 'b', '*c'],
  types: ['int', 'Thing'],
  sizes: [4, 12],
  structs: [
    [
      1,
      [
        [0, 0],
        [0, 1],
        [0, 2],
      ],
    ],
  ],
};

describe('parseDna: malformed tables', () => {
  it('reads the hand-built table the other cases are variations of', () => {
    const dna = parseDna(raw(GOOD), 8);
    expect(
      dna
        ?.struct('Thing')
        ?.fields()
        .map((f) => [f.name, f.offset, f.size]),
    ).toEqual([
      ['a', 0, 4],
      ['b', 4, 4],
      ['c', 8, 8],
    ]);
  });

  it('refuses empty input', () => {
    expect(parseDna(new Uint8Array(0), 8)).toBeUndefined();
  });

  it('refuses each of the five tags being wrong', () => {
    const tags = ['SDNA', 'NAME', 'TYPE', 'TLEN', 'STRC'];
    for (let i = 0; i < tags.length; i++) {
      const wrong = [...tags];
      wrong[i] = 'XXXX';
      expect(parseDna(raw(GOOD, wrong), 8), tags[i]).toBeUndefined();
    }
  });

  it('refuses a name count larger than any table holds', () => {
    const data = raw(GOOD);
    new DataView(data.buffer).setInt32(8, 0x10001, true);
    expect(parseDna(data, 8)).toBeUndefined();
  });

  it('refuses a negative count', () => {
    const data = raw(GOOD);
    new DataView(data.buffer).setInt32(8, -1, true);
    expect(parseDna(data, 8)).toBeUndefined();
  });

  it('refuses a name count past the data', () => {
    const data = raw(GOOD);
    new DataView(data.buffer).setInt32(8, 5000, true);
    expect(parseDna(data, 8)).toBeUndefined();
  });

  it('refuses a name that is never terminated', () => {
    const data = new Uint8Array([...Buffer.from('SDNANAME'), 2, 0, 0, 0, 0x61, 0, 0x62]);
    expect(parseDna(data, 8)).toBeUndefined();
  });

  it('refuses a table cut off in the middle of the type sizes', () => {
    const data = raw(GOOD);
    const at = Buffer.from(data).indexOf('TLEN');
    expect(parseDna(data.subarray(0, at + 5), 8)).toBeUndefined();
  });

  it('refuses a table cut off before the struct count', () => {
    const data = raw(GOOD);
    const at = Buffer.from(data).indexOf('STRC');
    expect(parseDna(data.subarray(0, at + 6), 8)).toBeUndefined();
  });

  it('refuses a struct count past the data', () => {
    const data = raw(GOOD);
    const at = Buffer.from(data).indexOf('STRC');
    new DataView(data.buffer).setInt32(at + 4, 40, true);
    expect(parseDna(data, 8)).toBeUndefined();
  });

  it('refuses a struct whose field count runs past the data', () => {
    const data = raw(GOOD);
    const at = Buffer.from(data).indexOf('STRC');
    new DataView(data.buffer).setUint16(at + 10, 0xffff, true);
    expect(parseDna(data, 8)).toBeUndefined();
  });

  it('refuses a struct whose type index is out of range', () => {
    expect(parseDna(raw({ ...GOOD, structs: [[2, []]] }), 8)).toBeUndefined();
    expect(parseDna(raw({ ...GOOD, structs: [[0xffff, []]] }), 8)).toBeUndefined();
  });

  it('refuses a table whose last struct is cut off', () => {
    const data = raw(GOOD);
    expect(parseDna(data.subarray(0, data.length - 3), 8)).toBeUndefined();
  });
});

describe('parseDna: fields that point outside the table', () => {
  const fieldsOf = (table: RawTable) =>
    parseDna(raw(table), 8)
      ?.structs[0].fields()
      .map((f) => f.name);

  it('stops the list at a field whose type index is out of range', () => {
    const structs: RawTable['structs'] = [
      [
        1,
        [
          [0, 0],
          [9, 1],
          [0, 2],
        ],
      ],
    ];
    expect(fieldsOf({ ...GOOD, structs })).toEqual(['a']);
  });

  it('stops the list at a field whose name index is out of range', () => {
    const structs: RawTable['structs'] = [
      [
        1,
        [
          [0, 0],
          [0, 1],
          [0, 3],
          [0, 2],
        ],
      ],
    ];
    expect(fieldsOf({ ...GOOD, structs })).toEqual(['a', 'b']);
  });

  it('stops the list at a field too large to place', () => {
    const table: RawTable = {
      ...GOOD,
      // 65535 bytes times 30000 is past what one field may hold.
      names: ['a', 'big[30000]'],
      sizes: [65535, 12],
      structs: [
        [
          1,
          [
            [0, 0],
            [0, 1],
            [0, 0],
          ],
        ],
      ],
    };
    expect(fieldsOf(table)).toEqual(['a']);
  });

  it('keeps a struct with no fields', () => {
    const dna = parseDna(raw({ ...GOOD, structs: [[1, []]] }), 8);
    expect(dna?.struct('Thing')?.fields()).toEqual([]);
  });

  it('keeps the first of two structs that share a type name', () => {
    const table: RawTable = {
      ...GOOD,
      structs: [
        [1, [[0, 0]]],
        [1, [[0, 1]]],
      ],
    };
    const dna = parseDna(raw(table), 8);
    expect(dna?.structs).toHaveLength(2);
    expect(dna?.struct('Thing')?.fields()[0].name).toBe('a');
  });
});
