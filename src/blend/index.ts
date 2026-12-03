// Reading a Blender file's metadata into the preview's HTML.
//
// Free of the `vscode` module, like src/pe and src/pkg, so the reader and the
// markup both unit-test and fuzz directly.
export { readBlend, versionText } from './read';
export {
  BlendError,
  type BlendInfo,
  type BlendKind,
  type BlendLibrary,
  type BlendMesh,
  type BlendPath,
  type BlendScene,
  type BlendThumbnail,
} from './model';
export { renderBlendHtml, THUMB_MEDIA_ID, type RenderOptions } from './render';
