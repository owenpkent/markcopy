// Copy as > Markdown on a slide with nothing selected. A deck has no source text, so
// the action used to slice an empty string, write it to the clipboard and say "Copied".
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { renderDeckHtml } from '../../src/pptx/read';
import { buildPptx, paraXml, runXml, spShape, txBodyXml, xfrmXml } from '../pptx/fixture';
import { boot, type Harness } from '../webview/harness';

const SAMPLE = renderDeckHtml(readFileSync(join(__dirname, '../../sample.pptx'))).html;

let h: Harness;

beforeAll(async () => {
  h = await boot();
});

beforeEach(async () => {
  h.reset();
  await h.render({ html: SAMPLE, kind: 'pptx' });
});

const slides = (): HTMLElement[] =>
  Array.from(h.content().querySelectorAll<HTMLElement>('section.mc-pptx-slide'));

/** Right-click a slide away from its text and tables, and copy it as Markdown. */
async function copySlide(slide: HTMLElement): Promise<string | undefined> {
  h.reset();
  await h.rightClick(slide).click('Copy as', 'Markdown');
  return h.lastClip()?.plain;
}

describe('Copy as > Markdown on a slide', () => {
  it('copies every slide of the sample, title included', async () => {
    expect(slides()).toHaveLength(6);
    for (const slide of slides()) {
      const title = slide.querySelector('h1, h2')?.textContent?.trim();
      const md = await copySlide(slide);
      expect(title).toBeTruthy();
      expect(md).toContain(title);
    }
  });

  it('takes only the slide that was clicked', async () => {
    const [first, second] = slides();
    const md = await copySlide(second);
    expect(md).toContain(second.querySelector('h1, h2')?.textContent?.trim());
    expect(md).not.toContain(first.querySelector('h1, h2')?.textContent?.trim());
  });

  it('leaves out the slide number, which the viewer draws', async () => {
    const slide = slides()[1];
    slide.querySelector('.mc-pptx-number')!.textContent = 'NUMBERLABEL';
    const md = await copySlide(slide);
    expect(md).toContain(slide.querySelector('h1, h2')?.textContent?.trim());
    expect(md).not.toContain('NUMBERLABEL');
    // The page itself keeps it: the copy works on a clone.
    expect(slide.querySelector('.mc-pptx-number')).not.toBeNull();
  });

  it('includes the speaker notes shown under the slide', async () => {
    const txBody = (text: string): string =>
      txBodyXml(paraXml({ bullet: 'none', runs: runXml(text) }));
    const shape = spShape({
      xfrm: xfrmXml(0, 0, 1000000, 1000000),
      txBody: txBody('On the slide'),
    });
    const notes = spShape({ ph: { type: 'body' }, txBody: txBody('Say this') });
    const deck = buildPptx({ slides: [{ spTree: shape, notes }] });
    await h.render({ html: renderDeckHtml(deck).html, kind: 'pptx' });
    const md = await copySlide(slides()[0]);
    expect(md).toContain('On the slide');
    expect(md).toContain('Say this');
  });

  it('says there is nothing to copy for an empty slide, and leaves the clipboard alone', async () => {
    await h.render({
      html: '<section class="mc-pptx-slide" data-source-line="0"><div class="mc-pptx-canvas"></div></section>',
      kind: 'pptx',
    });
    h.reset();
    const menu = h.rightClick(slides()[0]);
    await menu.click('Copy as', 'Markdown');
    expect(h.clips).toHaveLength(0);
    expect(document.getElementById('mc-toast')?.textContent).toBe('Nothing to copy');
  });
});

describe('Copy as > Markdown on a Markdown block', () => {
  it('still returns the source as written', async () => {
    await h.render({ html: '<p data-source-line="0">a <em>b</em></p>', source: 'a _b_\n' });
    await h.rightClick(h.find('p')).click('Copy as', 'Markdown');
    expect(h.lastClip()?.plain).toBe('a _b_');
  });
});
