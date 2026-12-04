// The "View in 3D" button of a Blender file page, driven through the real
// preview bundle. The button has to survive the webview's sanitizing with its
// action attribute and post exactly `viewIn3d` (nothing the host would have to
// trust). It stays enabled and keeps its label: the host ignores a repeat click
// while an export runs, so the page holds no state to keep in step.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { boot, type Harness } from '../webview/harness';

let h: Harness;

beforeAll(async () => {
  h = await boot();
});

// The markup src/blend/render.ts builds for the button, around the page's title.
const PAGE =
  '<div class="mc-exe mc-blend"><div class="mc-info-head"><div class="mc-info-title">' +
  '<h1>gush.blend</h1><p>Blender 4.5 file</p>' +
  '<p class="mc-blend-actions"><button type="button" class="mc-info-read" data-mc-action="view-3d">View in 3D</button> ' +
  '<span class="mc-exe-note">Blender exports the scene to a temporary GLB, which opens in the 3D preview.</span></p>' +
  '</div></div></div>';

const viewMessages = (): unknown[] => h.posted.filter((m) => m.type === 'viewIn3d');

beforeEach(async () => {
  h.reset();
  await h.render({ html: PAGE, kind: 'blend' });
});

describe('the View in 3D button', () => {
  it('survives sanitizing, with its action attribute, still a plain button', () => {
    const button = h.find('button.mc-info-read');
    expect(button.getAttribute('data-mc-action')).toBe('view-3d');
    expect(button.getAttribute('type')).toBe('button');
    expect(button.textContent).toBe('View in 3D');
  });

  it('posts exactly a viewIn3d message when clicked', async () => {
    h.find('button.mc-info-read').click();
    await h.settle();

    expect(viewMessages()).toEqual([{ type: 'viewIn3d' }]);
  });

  it('stays enabled and keeps its label, so a repeat click reaches the host', async () => {
    const button = h.find('button.mc-info-read') as HTMLButtonElement;

    button.click();
    await h.settle();

    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe('View in 3D');
    button.click();
    await h.settle();
    expect(viewMessages()).toHaveLength(2);
  });

  it('is the only thing on the page that asks for a model', async () => {
    h.find('h1').click();
    h.find('.mc-exe-note').click();
    await h.settle();

    expect(viewMessages()).toEqual([]);
  });

  it('does not ask for a read of the file', async () => {
    h.find('button.mc-info-read').click();
    await h.settle();

    expect(h.posted.filter((m) => m.type === 'readFile')).toEqual([]);
  });
});
