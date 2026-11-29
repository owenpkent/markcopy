// Display-only rule: Markdown table cells break long tokens so the table can
// shrink to a narrow pane (#296). jsdom does not lay anything out, so this reads
// the rules out of media/preview.css and matches their selectors against sample
// tables. The shrink itself is on the manual checklist in docs/TESTING.md and was
// measured in headless Chrome.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'media', 'preview.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

/** Selector lists of every rule whose body declares `overflow-wrap: anywhere`. */
function wrapSelectors(): string[] {
  const out: string[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = re.exec(css); m; m = re.exec(css)) {
    if (/overflow-wrap:\s*anywhere/.test(m[2])) {
      out.push(m[1].trim());
    }
  }
  return out;
}

function wraps(el: Element): boolean {
  return wrapSelectors().some((sel) => {
    try {
      return el.matches(sel);
    } catch {
      return false;
    }
  });
}

function cell(tableClass: string, tag: 'th' | 'td'): Element {
  document.body.innerHTML = `<div class="markdown-body"><table class="${tableClass}">
    <thead><tr><th>h</th></tr></thead><tbody><tr><td>d</td></tr></tbody></table></div>`;
  return document.querySelector(tag)!;
}

describe('Markdown table cell wrapping (stylesheet)', () => {
  it('lets Markdown table header and body cells break long tokens', () => {
    expect(wraps(cell('', 'th'))).toBe(true);
    expect(wraps(cell('', 'td'))).toBe(true);
  });
  it('leaves CSV and spreadsheet grid cells alone', () => {
    expect(wraps(cell('mc-csv', 'th'))).toBe(false);
    expect(wraps(cell('mc-csv', 'td'))).toBe(false);
    expect(wraps(cell('mc-csv mc-xlsx', 'td'))).toBe(false);
  });
  it('keeps the table scrolling as the fallback for tables that cannot fit', () => {
    expect(css).toMatch(/\.markdown-body table \{[^}]*display: block;[^}]*overflow: auto;/);
  });
  it('is not a property the rich-text copy reads', () => {
    const main = readFileSync(join(process.cwd(), 'src', 'webview', 'main.ts'), 'utf8');
    const props = main.slice(
      main.indexOf('const INLINE_PROPS'),
      main.indexOf('];', main.indexOf('const INLINE_PROPS')),
    );
    expect(props).not.toMatch(/overflow-wrap|word-break|min-width/);
  });
});
