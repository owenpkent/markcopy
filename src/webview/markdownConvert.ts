// Converts rendered preview HTML back to Markdown for "Copy Selection as
// Markdown". Turndown (and its GFM plugin) are only needed on that path, so they
// are imported lazily on first use and the configured instance is cached.
import type TurndownService from 'turndown';

let _turndown: TurndownService | undefined;

async function getTurndown(): Promise<TurndownService> {
  if (_turndown) {
    return _turndown;
  }
  const [{ default: TurndownService }, { gfm }] = await Promise.all([
    import('turndown'),
    import('turndown-plugin-gfm'),
  ]);
  // Configured to match the flavor the source is typically written in.
  const turndown = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
    strongDelimiter: '**',
    linkStyle: 'inlined',
  });
  turndown.use(gfm);

  // Text on screen has to still be there when the Markdown is rendered. Turndown
  // escapes most of Markdown's own syntax but not `~~`, and not HTML's, so a
  // literal `<TBD>` came back as an unknown tag, which shows as nothing, and
  // `&copy;` as a sign. This is where text becomes Markdown, so it holds for every
  // copy, and code (which Turndown does not pass here) stays as it is. Only what
  // could start a tag or an entity is touched: `a < b & c` reads the same.
  //
  // Text arrives one node at a time, and a change of color in the middle of a word
  // makes two nodes that are joined again afterwards. So a `<` or `~` at the end of
  // a node is escaped whatever follows, and so is a `;` that could complete an
  // entity begun in an earlier node (escaping the `&` there would spoil "R&D").
  const escapeMarkdown = turndown.escape.bind(turndown);
  turndown.escape = (text) =>
    escapeMarkdown(text)
      .replace(/<(?=[a-z/!?]|$)/gi, '\\<')
      .replace(/&(?=#?\w+;)/g, '&amp;')
      .replace(/^(#?\w*);/, '$1\\;')
      // Turndown escapes the first of three at the start; the rule below does all.
      .replace(/^\\(?=~~~)/, '')
      .replace(/~(?=~|$)/g, '\\~');

  // The plugin writes a cell as it comes. A '|' in it would end the cell and a line
  // break the row, and the values after either would move or vanish. Done on the
  // finished cell, so it covers code, links and alt text too.
  turndown.addRule('mcTableCell', {
    filter: ['th', 'td'],
    replacement: (cell, node) => {
      const text = cell.trim().replace(/\n\s*/g, ' ').replace(/\|/g, '\\|');
      return `${node.parentNode?.firstChild === node ? '| ' : ' '}${text} |`;
    },
  });

  // Restore LaTeX from a rendered KaTeX element instead of serializing its spans.
  // The original source is stashed on `data-tex` by renderKatex().
  turndown.addRule('mcMath', {
    filter: (node) => node.nodeType === 1 && node.classList.contains('mc-math'),
    replacement: (_content, node) => {
      const el = node as HTMLElement;
      const tex = (el.getAttribute('data-tex') ?? '').trim();
      return el.getAttribute('data-display') === '1' ? `\n\n$$\n${tex}\n$$\n\n` : `$${tex}$`;
    },
  });

  // The GFM table rule reads the first row of every <table> to decide whether it
  // has a heading, and throws on one with no rows (a selection can end up with an
  // empty table, and so can pasted HTML). An empty table has nothing to convert.
  // Rules added later win over the plugin's, so this one is checked first.
  turndown.addRule('emptyTable', {
    filter: (node) => node.nodeName === 'TABLE' && (node as HTMLTableElement).rows.length === 0,
    replacement: () => '',
  });

  _turndown = turndown;
  return turndown;
}

export async function htmlToMarkdown(html: string): Promise<string> {
  const turndown = await getTurndown();
  return turndown.turndown(html);
}
