import { renderBlendHtml, THUMB_MEDIA_ID } from './blend';
import { FileInfoEditorProvider } from './fileInfoEditor';
import type { Digest } from './fileInspect';
import type { FileInfoResult } from './fileInfoTask';
import type { RenderResult } from './ooxmlEditor';

// A read-only custom editor for Blender files (.blend). Without it VS Code
// shows "the file is not displayed because it is binary"; with it the version
// that saved the file, the thumbnail saved in it and what it holds are a page
// of ordinary headings and tables in the shared shell.
//
// How the file is approached (asked for first, read in a worker, never run) is
// FileInfoEditorProvider's, shared with the executable and package previews.
// This class says only which reader runs and how its result is drawn.
export class BlendEditorProvider extends FileInfoEditorProvider {
  public static readonly viewType = 'markcopy.blendPreview';
  protected readonly viewType = BlendEditorProvider.viewType;
  protected readonly kind = 'blend';
  protected readonly infoKind = 'blend';
  protected readonly noun = 'Blender file';
  protected readonly promise =
    'Reading it shows the Blender version that saved it, the thumbnail saved in it, and what it contains; nothing in the file is run.';
  // The default app for a .blend is Blender, which opens the file the way Word
  // opens a .docx. The other kinds turn this off because theirs would run them.
  protected override readonly opensInDefaultApp: boolean = true;

  protected renderInfo(
    result: Extract<FileInfoResult, { ok: true }>,
    fileName: string,
    digest: Digest,
  ): RenderResult {
    if (result.kind !== 'blend') {
      throw new Error('the reader answered for a different kind of file.');
    }
    const { info } = result;
    return {
      html: renderBlendHtml(info, {
        fileName,
        fileSize: digest.size,
        sha256: digest.sha256,
        hashNote: digest.hashNote,
      }),
      // The thumbnail rides the same channel a Word document's pictures do.
      media: info.thumbnail
        ? [
            {
              id: THUMB_MEDIA_ID,
              mime: 'image/png',
              base64: Buffer.from(info.thumbnail.png).toString('base64'),
            },
          ]
        : undefined,
    };
  }
}
