// What the .blend reader produces. Facts only: the renderer writes the markup.

// The shared reader's error under this feature's name. See ReadError.
export { ReadError as BlendError } from '../binary/reader';

/** The preview image Blender saves in the file, re-encoded as a PNG. */
export interface BlendThumbnail {
  width: number;
  height: number;
  png: Uint8Array;
}

/** A scene and the frame range it renders, from the file's render-info blocks. */
export interface BlendScene {
  name: string;
  startFrame: number;
  endFrame: number;
}

/** One type of data-block (objects, meshes, materials) and what the file holds of it. */
export interface BlendKind {
  /** The two-letter code the file uses, such as "OB". */
  code: string;
  label: string;
  count: number;
  /** The first names, in file order. Shorter than `count` when the list was capped. */
  names: string[];
}

export interface BlendMesh {
  name: string;
  vertices: number;
  edges: number;
  faces: number;
}

/** A file path stored in a data-block: where an image, sound or font was read from. */
export interface BlendPath {
  /** What holds the path, such as "Image". */
  kind: string;
  name: string;
  path: string;
}

/** Another .blend this file links data from. */
export interface BlendLibrary {
  path: string;
  /** Data-blocks linked from it. */
  linked: number;
  /** Data-blocks packed from it into this file. Absent when nothing from it was packed. */
  packed?: number;
}

export interface BlendInfo {
  /** The Blender version that saved the file, such as "4.2" or "2.93". */
  version: string;
  /** The same as the file states it: 402, 293. */
  fileVersion: number;
  subversion?: number;
  pointerSize: 4 | 8;
  /** The header layout: the one every version read until 5.0, or the larger one 5.0 introduced. */
  layout: 'legacy' | 'large';
  compression: 'none' | 'gzip' | 'zstd';
  /** Bytes of unpacked data that were walked, for a compressed file. */
  unpackedSize?: number;
  buildHash?: string;
  /** ISO 8601 date of the commit Blender was built from. */
  buildDate?: string;
  /** Where the file was when it was last saved, as that machine wrote it. */
  savedAs?: string;
  thumbnail?: BlendThumbnail;
  scenes: BlendScene[];
  /** Scenes of the file's own, which `scenes` may list only some of. */
  sceneCount: number;
  kinds: BlendKind[];
  meshes: BlendMesh[];
  /** Meshes in the file, which `meshes` may list only the first of. */
  meshCount: number;
  paths: BlendPath[];
  libraries: BlendLibrary[];
  /** File blocks walked, of every type. */
  blocks: number;
  /** False when the walk stopped before the file's end marker. */
  complete: boolean;
  warnings: string[];
}
