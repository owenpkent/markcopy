import { describe, it, expect } from 'vitest';
import { createMarkdownIt } from '../src/render';
import { htmlToMarkdown } from '../src/webview/markdownConvert';

describe('htmlToMarkdown', () => {
  it('converts bold and inline links', async () => {
    expect(
      await htmlToMarkdown('text with <strong>bold</strong> and <a href="https://x.io">link</a>'),
    ).toBe('text with **bold** and [link](https://x.io)');
  });

  it('uses ATX-style headings', async () => {
    expect(await htmlToMarkdown('<h2>Notes</h2>')).toBe('## Notes');
  });

  it('restores inline LaTeX from a rendered KaTeX element', async () => {
    const md = await htmlToMarkdown(
      'sum <span class="mc-math" data-display="0" data-tex="a^2+b^2"><span class="katex">x</span></span> here',
    );
    expect(md).toBe('sum $a^2+b^2$ here');
  });

  it('restores display LaTeX as a $$ block', async () => {
    const md = await htmlToMarkdown(
      '<div class="mc-math" data-display="1" data-tex="\\int_0^1 x^2 dx"><span class="katex">x</span></div>',
    );
    expect(md).toContain('$$\n\\int_0^1 x^2 dx\n$$');
  });

  it('converts a GFM table', async () => {
    const md = await htmlToMarkdown(
      '<table><thead><tr><th>A</th><th>B</th></tr></thead>' +
        '<tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
    );
    expect(md).toContain('| A | B |');
    expect(md).toContain('| 1 | 2 |');
  });

  it('uses dash bullets for lists', async () => {
    const md = await htmlToMarkdown('<ul><li>one</li><li>two</li></ul>');
    expect(md).toMatch(/-\s+one/);
    expect(md).toMatch(/-\s+two/);
  });

  it('drops a table with no rows instead of throwing', async () => {
    // Found by the paste-export fuzz target: the GFM plugin read rows[0] of it.
    expect(await htmlToMarkdown('before<table></table>after')).toBe('beforeafter');
    expect(await htmlToMarkdown('<table><tbody></tbody></table>')).toBe('');
  });
});

// Text the reader can see has to survive the trip: copied as Markdown, then shown
// by MarkCopy's own renderer.
describe('literal text in copied Markdown', () => {
  const parse = (html: string): HTMLElement => {
    const page = document.createElement('div');
    page.innerHTML = html;
    return page;
  };
  const roundTrip = async (html: string): Promise<HTMLElement> =>
    parse(createMarkdownIt().render(await htmlToMarkdown(html)));

  const TEXTS: [string, string][] = [
    ['a tag', '&lt;TBD&gt;'],
    ['a closing tag', 'x &lt;/b&gt; y'],
    ['a comment', '&lt;!-- note --&gt; after'],
    ['an autolink', 'at &lt;https://example.com&gt; now'],
    ['an entity', '&amp;copy; and &amp;#38; and &amp;lt;b&amp;gt;'],
    ['a tag split over elements', '&lt;<span>TBD</span>&gt;'],
    ['an entity split over elements', '&amp;<span>copy;</span>'],
    ['an entity with part of it colored', '&amp;co<span>py;</span> &amp;<span>#3</span>8;'],
    ['tildes with part of them colored', '~<span>~x~</span>~ and <span>~</span>~y~~'],
    ['a row of tildes', '~~~ x'],
    ['tildes after a backslash', '\\~~x~~ \\~~~'],
    ['a pipe', 'a | b'],
    ['a pipe after a backslash', 'a\\|b \\\\|c'],
    ['a private-use character', 'x\uE000y'],
    ['code', '<code>a | &lt;b&gt; &amp;amp; \\|</code>'],
    ['a price range', '$5 to $10'],
    ['shell variables', '$HOME and $PATH'],
    ['tildes', '~~not struck~~ ~this~'],
  ];

  it.each(TEXTS)('keeps %s in a paragraph', async (_name, html) => {
    expect((await roundTrip(`<p>${html}</p>`)).textContent?.trim()).toBe(parse(html).textContent);
  });

  it.each(TEXTS)('keeps %s in a table cell', async (_name, html) => {
    const page = await roundTrip(
      '<table><thead><tr><th>A</th><th>B</th></tr></thead>' +
        `<tbody><tr><td>${html}</td><td>73</td></tr></tbody></table>`,
    );
    const cells = Array.from(page.querySelectorAll('td')).map((td) => td.textContent);
    expect(cells).toEqual([parse(html).textContent, '73']);
  });

  it('leaves a plain comparison or ampersand as it reads', async () => {
    expect(await htmlToMarkdown('<p>R&amp;D</p>')).toBe('R&D');
    expect(await htmlToMarkdown('<p>~5 min; <b>Q&amp;A</b></p>')).toBe('~5 min; **Q&A**');
    expect(await htmlToMarkdown('<p>a &lt; b &amp; c, AT&amp;T, &lt;3</p>')).toBe(
      'a < b & c, AT&T, <3',
    );
  });
});
