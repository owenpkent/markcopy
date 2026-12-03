// The struct table every .blend carries (its DNA1 block).
//
// Blender writes its data as C structs, and the layout of those changes from
// version to version, so each file describes its own: a list of field names
// ("*next", "name[66]", "mat[4][4]"), a list of type names with their sizes,
// and for each struct the fields it has, in order. Structs are packed with
// explicit padding fields, so a field's offset is the sum of the sizes before
// it. Reading a value through this table, by name, is what lets one reader take
// files from Blender 2.5 and from 5.1.
//
// Layout, all little-endian: "SDNA", "NAME", a count, that many NUL-terminated
// strings, padding to four bytes, "TYPE" and the same again, padding, "TLEN"
// and one 16-bit size per type, padding, "STRC", a count, then per struct a
// 16-bit type index, a 16-bit field count and that many (type, name) pairs of
// 16-bit indexes.
//
// No `vscode` import: this runs in the file-info worker.

/** Indexes are 16-bit, so no table has more entries than this. */
const MAX_ENTRIES = 0x10000;
/** A field's whole size, array included. Past this the name is not believed. */
const MAX_FIELD = 0x40000000;

export interface DnaField {
  /** The name without its pointer stars and array bounds. */
  name: string;
  type: string;
  offset: number;
  /** The whole field: an element's size times the array's length. */
  size: number;
  /** Elements in the array, 1 for a plain field. */
  count: number;
  pointer: boolean;
}

export interface DnaStruct {
  type: string;
  /** The struct's size as the type table states it. */
  size: number;
  fields(): DnaField[];
  field(...names: string[]): DnaField | undefined;
}

export interface Dna {
  structs: DnaStruct[];
  struct(type: string): DnaStruct | undefined;
}

const align4 = (value: number): number => (value + 3) & ~3;

function tag(data: Uint8Array, at: number, text: string): boolean {
  if (at + 4 > data.length) {
    return false;
  }
  for (let i = 0; i < 4; i++) {
    if (data[at + i] !== text.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

/** `count` NUL-terminated strings from `at`. Returns them and where they end, or nothing when they run out. */
function strings(data: Uint8Array, at: number, count: number): [string[], number] | undefined {
  const out: string[] = [];
  let pos = at;
  for (let i = 0; i < count; i++) {
    const end = data.indexOf(0, pos);
    if (end < 0) {
      return undefined;
    }
    // Identifiers are ASCII. Anything else is shown as it is and matches nothing.
    out.push(end - pos > 256 ? '' : String.fromCharCode(...data.subarray(pos, end)));
    pos = end + 1;
  }
  return [out, pos];
}

/** Split "*name[4][4]" into its name, whether it is a pointer, and how many elements it holds. */
export function fieldName(raw: string): { name: string; pointer: boolean; count: number } {
  // "*next", "**mat" and the function pointer "(*func)()".
  const pointer = raw.startsWith('*') || raw.startsWith('(');
  let start = 0;
  while (start < raw.length && (raw[start] === '*' || raw[start] === '(')) {
    start++;
  }
  let end = start;
  while (end < raw.length && raw[end] !== '[' && raw[end] !== ')') {
    end++;
  }
  let count = 1;
  let at = end;
  while (at < raw.length) {
    const open = raw.indexOf('[', at);
    const close = open < 0 ? -1 : raw.indexOf(']', open);
    if (close < 0) {
      break;
    }
    const length = Number(raw.slice(open + 1, close));
    count = Number.isInteger(length) && length >= 0 ? count * length : 0;
    at = close + 1;
  }
  return { name: raw.slice(start, end), pointer, count: count > MAX_FIELD ? 0 : count };
}

/** Read the struct table, or nothing when it is not laid out as one. */
export function parseDna(data: Uint8Array, pointerSize: number): Dna | undefined {
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  const count = (at: number): number | undefined => {
    if (at + 4 > data.length) {
      return undefined;
    }
    const value = view.getInt32(at, true);
    return value >= 0 && value <= MAX_ENTRIES ? value : undefined;
  };
  if (!tag(data, 0, 'SDNA') || !tag(data, 4, 'NAME')) {
    return undefined;
  }
  const nameCount = count(8);
  const names = nameCount === undefined ? undefined : strings(data, 12, nameCount);
  if (!names) {
    return undefined;
  }
  let pos = align4(names[1]);
  if (!tag(data, pos, 'TYPE')) {
    return undefined;
  }
  const typeCount = count(pos + 4);
  const types = typeCount === undefined ? undefined : strings(data, pos + 8, typeCount);
  if (!types || typeCount === undefined) {
    return undefined;
  }
  pos = align4(types[1]);
  if (!tag(data, pos, 'TLEN') || pos + 4 + typeCount * 2 > data.length) {
    return undefined;
  }
  const sizes = pos + 4;
  const sizeOf = (type: number): number => view.getUint16(sizes + type * 2, true);
  pos = align4(sizes + typeCount * 2);
  if (!tag(data, pos, 'STRC')) {
    return undefined;
  }
  const structCount = count(pos + 4);
  if (structCount === undefined) {
    return undefined;
  }
  pos += 8;
  const structs: DnaStruct[] = [];
  const byType = new Map<string, DnaStruct>();
  for (let i = 0; i < structCount; i++) {
    if (pos + 4 > data.length) {
      return undefined;
    }
    const type = view.getUint16(pos, true);
    const fieldCount = view.getUint16(pos + 2, true);
    const first = pos + 4;
    pos = first + fieldCount * 4;
    if (type >= typeCount || pos > data.length) {
      return undefined;
    }
    // Worked out when a struct is first asked about: a file has a thousand
    // structs and the reader looks inside six.
    let fields: DnaField[] | undefined;
    let byName: Map<string, DnaField> | undefined;
    const struct: DnaStruct = {
      type: types[0][type],
      size: sizeOf(type),
      fields() {
        if (!fields) {
          fields = [];
          let offset = 0;
          for (let f = 0; f < fieldCount; f++) {
            const fieldType = view.getUint16(first + f * 4, true);
            const nameIndex = view.getUint16(first + f * 4 + 2, true);
            if (fieldType >= typeCount || nameIndex >= names[0].length) {
              break;
            }
            const parsed = fieldName(names[0][nameIndex]);
            const size = (parsed.pointer ? pointerSize : sizeOf(fieldType)) * parsed.count;
            if (size > MAX_FIELD || offset + size > MAX_FIELD) {
              break;
            }
            fields.push({
              name: parsed.name,
              type: types[0][fieldType],
              offset,
              size,
              count: parsed.count,
              pointer: parsed.pointer,
            });
            offset += size;
          }
        }
        return fields;
      },
      field(...wanted) {
        // Looked up once per data-block, and a struct may claim 65,535 fields.
        if (!byName) {
          byName = new Map();
          for (const field of struct.fields()) {
            if (!byName.has(field.name)) {
              byName.set(field.name, field);
            }
          }
        }
        for (const name of wanted) {
          const found = byName.get(name);
          if (found) {
            return found;
          }
        }
        return undefined;
      },
    };
    structs.push(struct);
    if (struct.type !== '' && !byType.has(struct.type)) {
      byType.set(struct.type, struct);
    }
  }
  return { structs, struct: (type) => byType.get(type) };
}
