// markcopy.export.openAfter in the Preferences menu: the current value is the
// checked row, a click asks the host for another, and a change made elsewhere
// reaches an open page without a render.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { boot, type Harness } from '../webview/harness';

let h: Harness;

beforeAll(async () => {
  h = await boot();
});

beforeEach(() => {
  h.reset();
});

const checkedRows = (): string[] =>
  Array.from(document.querySelectorAll('[role="menuitemradio"][aria-checked="true"]')).map(
    (row) => row.textContent ?? '',
  );

describe('After Export', () => {
  it('offers the four choices and writes the one clicked', async () => {
    await h.render({ html: '<p>Text</p>' });
    const menu = h.rightClick(h.find('p'));
    await menu.click('Preferences', 'After Export');
    expect(menu.labels()).toEqual([
      'Open in Default App',
      'Open in VS Code',
      'Ask Each Time',
      'Do Nothing',
    ]);
    expect(checkedRows().join()).toContain('Ask Each Time');
    await menu.click('Do Nothing');
    expect(h.posted).toContainEqual({
      type: 'updateSetting',
      key: 'export.openAfter',
      value: 'nothing',
    });
  });

  it('follows a change made outside the page', async () => {
    await h.render({ html: '<p>Text</p>' });
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'exportOpenAfter', value: 'vscode' },
        origin: window.origin,
      }),
    );
    const menu = h.rightClick(h.find('p'));
    await menu.click('Preferences', 'After Export');
    expect(checkedRows().join()).toContain('Open in VS Code');
  });
});
