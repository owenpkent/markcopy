import {
  asMessage,
  exportMessage,
  settingMessage,
  toastMessage,
  type ExportMessage,
  type ToastMessage,
  type UpdateSettingMessage,
  numberField,
} from './common';
import { isPreviewSetting } from './settings';

// Webview to host messages of the spreadsheet, deck and Word previews
// (src/ooxmlEditor.ts and the sessions built on it).
export type OoxmlMessage =
  | { type: 'ready' }
  | { type: 'revealInOS' }
  | { type: 'openExternal' }
  | ExportMessage
  | UpdateSettingMessage
  | { type: 'openSettings' }
  | ToastMessage
  | { type: 'openLink'; href: string }
  | { type: 'selectSheet'; index: number }
  // The "Read this file" button of a file-information page (src/fileInfoEditor.ts).
  | { type: 'readFile' }
  // The "View in 3D" button of a Blender file page (src/blendEditor.ts).
  | { type: 'viewIn3d' };

export function parseOoxmlMessage(raw: unknown): OoxmlMessage | undefined {
  const msg = asMessage(raw);
  if (!msg) {
    return undefined;
  }
  switch (msg.type) {
    case 'ready':
    case 'revealInOS':
    case 'openExternal':
    case 'openSettings':
    case 'readFile':
    case 'viewIn3d':
      return { type: msg.type };
    case 'pdfHtml':
    case 'docxXhtml':
    case 'pptxXhtml':
      return exportMessage(msg);
    case 'updateSetting':
      return settingMessage(msg, isPreviewSetting);
    case 'toast':
      return toastMessage(msg);
    case 'openLink':
      return typeof msg.href === 'string' ? { type: 'openLink', href: msg.href } : undefined;
    case 'selectSheet': {
      const index = numberField(msg.index);
      return Number.isInteger(index) && index >= 0 ? { type: 'selectSheet', index } : undefined;
    }
    default:
      return undefined;
  }
}
