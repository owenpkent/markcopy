// markdown-it 15 ships its own types and its default export is a callable value,
// not a class, so the instance type has to be imported separately by name.
import MarkdownIt, {
  type MarkdownIt as MarkdownItInstance,
  type StateCore,
  type Token,
} from 'markdown-it';
import anchor from 'markdown-it-anchor';
import footnote from 'markdown-it-footnote';
import texmath from 'markdown-it-texmath';
import hljs from 'highlight.js';
import { escapeAttr, escapeHtml } from './escape';

export interface MarkdownItOptions {
  // Parse `$...$` / `$$...$$` as math. On by default; the `markcopy.math` setting
  // can turn it off for documents that use literal dollar signs.
  math?: boolean;
  // Parse `[^note]` footnote references and `[^note]: text` definitions. On by
  // default; the `markcopy.footnotes` setting can turn it off for documents
  // that use literal `[^...]` text for something else.
  footnotes?: boolean;
}

// A single shared markdown-it instance configured for GitHub-flavored output.
// Rendering happens in the extension host; the resulting HTML is shipped to the
// webview, which handles interaction (context menu, clipboard, mermaid, math, PNG).
export function createMarkdownIt(opts: MarkdownItOptions = {}): MarkdownItInstance {
  const md = new MarkdownIt({
    html: true,
    // Autolinks URLs that carry a scheme, plus emails. Since markdown-it 15 this
    // no longer covers schemeless text like `github.com`, because linkify-it 6
    // dropped fuzzy links -- kept deliberately, since `.md`/`.io`/`.ts` are real
    // TLDs and fuzzy matching turned bare filename mentions into dead
    // `http://RELEASING.md` links that openExternal then fired at the OS.
    // tests/render.test.ts pins the behavior and the author-side escape hatch.
    linkify: true,
    typographer: true,
    breaks: false,
    highlight(code, lang): string {
      // Mermaid fences are rendered client-side; emit a placeholder the webview upgrades.
      if (lang && lang.toLowerCase() === 'mermaid') {
        return `<pre class="mermaid-src" style="display:none">${escapeHtml(code)}</pre>`;
      }
      if (lang && hljs.getLanguage(lang)) {
        try {
          const out = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
          return `<pre class="hljs"><code data-lang="${escapeAttr(lang)}">${out}</code></pre>`;
        } catch {
          /* fall through */
        }
      }
      return `<pre class="hljs"><code>${escapeHtml(code)}</code></pre>`;
    },
  });

  // No `permalink` key: anchor types it as a generator function and treats its
  // absence as "no permalink", which is what we want. Passing `permalink: false`
  // rendered the same but only type-checked because markdown-it 14 declared
  // `use(plugin, ...params: any[])` and never validated plugin options.
  md.use(anchor, { tabIndex: false });

  if (opts.footnotes !== false) {
    addFootnotes(md);
  }
  if (opts.math !== false) {
    addMath(md);
  }
  addSourceLineMapping(md);
  rewriteImageSrc(md);
  rewriteHtmlImageSrc(md);
  return md;
}

// markdown-it-footnote (node_modules/markdown-it-footnote/index.mjs) stashes its
// per-document bookkeeping on `env.footnotes`. It ships no types of its own, so
// this is the shape we read back from it, plus the two fields footnoteFixups
// below adds for our own renderer overrides to read.
interface FootnoteEnv {
  // refs[':label'] is -1 until `[^label]` is actually referenced somewhere in
  // the document, then the index into `list`. The leading `:` is the plugin's
  // own guard against a label that collides with an Object.prototype member
  // (`toString`, `constructor`, etc.).
  refs?: Record<string, number>;
  list?: Array<{ label?: string; count?: number }>;
  // Our additions: each *referenced* definition's starting source line, keyed
  // the same way, and the earliest of them, for the footnote_open /
  // footnote_block_open overrides below.
  sourceLines?: Record<string, number>;
  firstDefLine?: number;
}

// The plugin's own `footnote_tail` core rule pulls every `[^label]: text`
// definition out of the token stream into a map keyed by label, then only puts
// back the ones whose label made it into `env.footnotes.list` -- which only
// happens when `[^label]` is actually referenced somewhere. A document with
// definitions and no references at all never gets a `list` in the first place,
// so footnote_tail bails out before re-emitting anything and the definitions
// vanish with nothing left to show for them. That is a real problem in a live
// preview: an author who types the definition before the reference watches the
// paragraph blank out.
//
// This rule runs one step ahead of footnote_tail (still after inline parsing,
// so `env.footnotes.refs` already reflects every reference in the document)
// and, for every definition whose label was never referenced, re-parses its
// original source lines as ordinary Markdown -- with the footnote_def block
// rule turned off, so it renders exactly as it would have before this plugin
// existed, `[^label]:` prefix and all -- and splices that in, in place, instead
// of the plugin's own (also unreachable) tokens for it. GitHub drops an
// unreferenced definition instead; we deliberately do not, because silently
// deleting the author's text from a live preview is the worse failure.
//
// For every definition that *is* referenced, this also records its source line
// so the footnote_open / footnote_block_open overrides below can tag the
// footnotes section with data-source-line (see addSourceLineMapping's comment
// for why the webview needs that attribute).
function footnoteFixups(state: StateCore): void {
  const footnotes = state.env.footnotes as FootnoteEnv | undefined;
  if (!footnotes) return;
  const refs = footnotes.refs ?? {};
  const sourceLines: Record<string, number> = {};
  const srcLines = state.src.split('\n');
  const kept: Token[] = [];

  let i = 0;
  while (i < state.tokens.length) {
    const tok = state.tokens[i];
    if (tok.type !== 'footnote_reference_open') {
      kept.push(tok);
      i++;
      continue;
    }

    // Find the matching close. Depth-tracked rather than assumed adjacent:
    // footnote_def tokenizes a definition's body with the full block ruler
    // (itself included), so one definition could in principle contain another.
    const label = (tok.meta as { label: string }).label;
    const referenced = (refs[`:${label}`] ?? -1) >= 0;
    let depth = 1;
    let j = i + 1;
    while (j < state.tokens.length && depth > 0) {
      if (state.tokens[j].type === 'footnote_reference_open') depth++;
      else if (state.tokens[j].type === 'footnote_reference_close') depth--;
      if (depth > 0) j++;
    }
    const body = state.tokens.slice(i + 1, j);
    const firstMapped = body.find((t) => t.map);
    const lastMapped = [...body].reverse().find((t) => t.map);

    if (referenced) {
      // Left untouched, close token included: footnote_tail (which runs right
      // after this rule) still needs to see a balanced open/close pair here to
      // find this definition's own content and move it under the reference.
      kept.push(tok, ...body, state.tokens[j]);
      if (firstMapped?.map) {
        sourceLines[`:${label}`] = firstMapped.map[0];
      }
    } else if (firstMapped?.map && lastMapped?.map) {
      const startLine = firstMapped.map[0];
      const endLine = lastMapped.map[1];
      const raw = srcLines.slice(startLine, endLine).join('\n');
      // Disabled only for the duration of this nested parse, so a real,
      // later `[^other]: ...` in the rest of the document is unaffected.
      // The anchor rule is off too: the outer pass names these headings along
      // with the rest of the document. Left on, it stamped them with ids from a
      // slug list of their own, which the outer pass then took for ids the
      // author wrote and threw on as duplicates, failing the whole preview.
      state.md.block.ruler.disable('footnote_def');
      state.md.core.ruler.disable('anchor');
      let replacement: Token[];
      try {
        replacement = state.md.parse(raw, {});
      } finally {
        state.md.block.ruler.enable('footnote_def');
        state.md.core.ruler.enable('anchor');
      }
      for (const rt of replacement) {
        if (rt.map) rt.map = [rt.map[0] + startLine, rt.map[1] + startLine];
      }
      kept.push(...replacement);
    }
    // Neither branch matched (an empty, mapless body): nothing to recover, so
    // this drops silently rather than risk emitting broken markup.

    i = j + 1; // past the matching footnote_reference_close
  }

  state.tokens = kept;
  footnotes.sourceLines = sourceLines;
  const lines = Object.values(sourceLines);
  if (lines.length > 0) {
    footnotes.firstDefLine = Math.min(...lines);
  }
}

function addFootnotes(md: MarkdownItInstance): void {
  md.use(footnote);

  // The plugin's `^[inline footnote]` shorthand is undocumented here (the
  // README and CHANGELOG only describe `[^note]`) and `^[` shows up constantly
  // in prose about regular expressions ("the pattern ^[A-Z]+ matches
  // capitals"), so only the reference/definition form is supported.
  md.inline.ruler.disable('footnote_inline');

  md.core.ruler.before('footnote_tail', 'footnote_fixups', footnoteFixups);

  // GitHub renders every occurrence of a repeated reference as the same `[1]`;
  // the plugin's default instead appends `:1`, `:2`... to disambiguate, which
  // is a concern for the anchor `id`s (kept unique below, untouched) and not
  // for what the reader sees.
  md.renderer.rules.footnote_caption = (tokens, idx) => {
    const meta = (tokens[idx].meta ?? {}) as { id: number };
    return `[${meta.id + 1}]`;
  };

  // The plugin's own `footnote_open` renders `<li id="fn1" class="footnote-item">`
  // with no source line on it: by the time it runs, the definition has moved to
  // the end of the token stream, and addSourceLineMapping's `token.level === 0`
  // guard cannot see it anyway (the definition's paragraph sits one level deep,
  // inside the reference-open wrapper that footnoteFixups strips above). Emit
  // the same `<li>`, plus data-source-line from the map footnoteFixups built,
  // so the webview's block copy, scroll-sync anchors, and right-click menu all
  // work inside the footnotes section the way they do everywhere else.
  md.renderer.rules.footnote_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const meta = (token.meta ?? {}) as { id: number; label?: string; subId?: number };
    let id = self.rules.footnote_anchor_name(tokens, idx, options, env, self);
    if ((meta.subId ?? 0) > 0) id += `:${meta.subId}`;
    const footnotes = env?.footnotes as FootnoteEnv | undefined;
    const line = meta.label !== undefined ? footnotes?.sourceLines?.[`:${meta.label}`] : undefined;
    const lineAttr = line !== undefined ? ` data-source-line="${line}"` : '';
    return `<li id="fn${id}" class="footnote-item"${lineAttr}>`;
  };

  // Same idea for the section itself: tag it with the earliest definition's
  // line, so blockMarkdown (src/webview/main.ts) has an anchor to stop at.
  // Without this, "Copy Block > Markdown" on the last real paragraph ran off
  // the end of the file and pulled in every footnote definition with it, since
  // it found no next data-source-line to bound the copy.
  md.renderer.rules.footnote_block_open = (tokens, idx, options, env) => {
    const footnotes = env?.footnotes as FootnoteEnv | undefined;
    const line = footnotes?.firstDefLine;
    const lineAttr = line !== undefined ? ` data-source-line="${line}"` : '';
    return (
      (options.xhtmlOut ? '<hr class="footnotes-sep" />\n' : '<hr class="footnotes-sep">\n') +
      `<section class="footnotes"${lineAttr}>\n` +
      '<ol class="footnotes-list">\n'
    );
  };
}

// texmath requires an `engine` with a `renderToString` method, but we render
// KaTeX client-side (like Mermaid) so the webview can theme it, keep the raw
// LaTeX for copy, and offer copy-as-image. So we borrow only texmath's delimiter
// parsing and a no-op engine, then override its render rules to emit inert
// placeholders carrying the escaped TeX. The webview upgrades them after
// DOMPurify runs, matching how the `mermaid-src` placeholder is handled.
const NO_RENDER_ENGINE = { renderToString: (): string => '' };

function addMath(md: MarkdownItInstance): void {
  md.use(texmath, { engine: NO_RENDER_ENGINE, delimiters: 'dollars' });

  // Inline: `$...$` (and single-line `$$...$$`, which texmath tags as display).
  md.renderer.rules['math_inline'] = (tokens, idx) =>
    `<span class="mc-math" data-display="0">${escapeHtml(tokens[idx].content)}</span>`;
  md.renderer.rules['math_inline_double'] = (tokens, idx) =>
    `<span class="mc-math" data-display="1">${escapeHtml(tokens[idx].content)}</span>`;

  // Block: `$$...$$` spanning a block. Carry the source line for scroll sync and
  // per-block copy, mirroring addSourceLineMapping. Equation numbers (`$$..$$ (1)`)
  // render as plain display math for now.
  md.renderer.rules['math_block'] = (tokens, idx) => {
    const token = tokens[idx];
    const line = token.map
      ? ` data-source-line="${token.map[0]}" data-source-end="${token.map[1]}"`
      : '';
    return `<div class="mc-math" data-display="1"${line}>${escapeHtml(token.content)}</div>\n`;
  };
  md.renderer.rules['math_block_eqno'] = md.renderer.rules['math_block'];
}

// Route every image `src` through an optional `env.resolveImage` hook so the
// extension host can rewrite relative/local paths to webview-safe URIs. When no
// hook is provided (e.g. plain unit tests) the src is emitted unchanged.
function rewriteImageSrc(md: MarkdownItInstance): void {
  const original = md.renderer.rules.image;
  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const resolve = env?.resolveImage as ((src: string) => string) | undefined;
    if (resolve) {
      const token = tokens[idx];
      const i = token.attrIndex('src');
      if (i >= 0 && token.attrs) {
        // markdown-it 15 types an attribute value as `string | number`. A parsed
        // image src is always a string, so this only keeps the resolver's contract.
        token.attrs[i][1] = resolve(String(token.attrs[i][1]));
      }
    }
    return original
      ? original(tokens, idx, options, env, self)
      : self.renderToken(tokens, idx, options);
  };
}

// The same hook for an image written as raw HTML, `<img src="logo.png" width="200">`,
// which is how a README sizes a picture. markdown-it passes raw HTML through as
// html_block and html_inline tokens, so the image rule above never sees these, and
// a relative src reached the sandboxed preview unresolved: a broken image.
//
// This runs on the extension host, synchronously, over HTML from an untrusted
// file, so it is a single forward scan rather than a regular expression: each
// character is looked at a bounded number of times, whatever the input. A regex
// that can restart at every `<img` and search ahead for a `src` is quadratic on a
// file full of `<img` text, and a few hundred kilobytes of it stalled the host for
// seconds. The scan skips comments (and the bodies of script and style, which are
// not markup), reads each tag's attributes the way a browser does, quote by quote,
// so `src=` inside another attribute's value is just text, and changes nothing but
// the value of an `<img>`'s own first `src`. A value the resolver leaves as it was
// (a remote URL, a data: URI) keeps its original text byte for byte.

let entityUtils: MarkdownItInstance['utils'] | undefined;

// The HTML standard's table for numeric references to the C1 controls, which a
// page meant as their Windows-1252 characters. The five 0x80-0x9F codes it does
// not list are kept as they are.
const WINDOWS_1252: Record<number, number> = {
  0x80: 0x20ac,
  0x82: 0x201a,
  0x83: 0x0192,
  0x84: 0x201e,
  0x85: 0x2026,
  0x86: 0x2020,
  0x87: 0x2021,
  0x88: 0x02c6,
  0x89: 0x2030,
  0x8a: 0x0160,
  0x8b: 0x2039,
  0x8c: 0x0152,
  0x8e: 0x017d,
  0x91: 0x2018,
  0x92: 0x2019,
  0x93: 0x201c,
  0x94: 0x201d,
  0x95: 0x2022,
  0x96: 0x2013,
  0x97: 0x2014,
  0x98: 0x02dc,
  0x99: 0x2122,
  0x9a: 0x0161,
  0x9b: 0x203a,
  0x9c: 0x0153,
  0x9e: 0x017e,
  0x9f: 0x0178,
};

/** One character reference, as an HTML attribute value means it. */
function decodeReference(ref: string): string {
  if (ref[1] === '#') {
    const hex = ref[2] === 'x' || ref[2] === 'X';
    const digits = ref.slice(hex ? 3 : 2).replace(/;$/, '');
    // The whole digit run is read before its value is looked at, leading zeros and
    // all, as HTML does: `&#000000039;` is an apostrophe, not a null and a `39;`.
    const code = parseInt(digits, hex ? 16 : 10);
    // The HTML standard turns a null, a surrogate or anything past U+10FFFF into
    // the replacement character rather than leaving the reference as text, and
    // reads 0x80 to 0x9F as the Windows-1252 characters they meant.
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
      return '�';
    }
    return String.fromCodePoint(WINDOWS_1252[code] ?? code);
  }
  // Named references go through markdown-it's own table (the full HTML list).
  // The reference holds no backslash, so unescapeAll has only the entity to decode.
  entityUtils ??= MarkdownIt().utils;
  return entityUtils.unescapeAll(ref);
}

/**
 * Decode an attribute value's character references, once: `&amp;#58;` is the
 * text `&#58;`, not a colon. Numeric references may omit the semicolon, as HTML
 * allows. Named ones need it: the handful of legacy names a browser accepts
 * without one are rare enough in an image path to leave as text.
 */
function decodeAttr(value: string): string {
  if (!value.includes('&')) {
    return value;
  }
  return value.replace(
    /&(?:#[xX][0-9a-fA-F]+;?|#[0-9]+;?|[A-Za-z][A-Za-z0-9]{1,31};)/g,
    decodeReference,
  );
}

const SPACE = /[\t\n\f\r ]/;

interface TagScan {
  /** Index just past the tag's `>`, or the end of the text for an unterminated tag. */
  end: number;
  /** The first `src` attribute's value: where its text starts and ends, quotes included. */
  src?: { from: number; to: number; value: string };
}

/** Read one tag's attributes, from the end of its name to its `>`. */
function scanTag(html: string, nameEnd: number): TagScan {
  const n = html.length;
  let i = nameEnd;
  let src: TagScan['src'];
  while (i < n) {
    while (i < n && (SPACE.test(html[i]) || html[i] === '/')) {
      i++;
    }
    if (i >= n || html[i] === '>') {
      break;
    }
    // An attribute name runs to a space, `/`, `>` or `=`; a leading `=` is part of it.
    const nameFrom = i;
    i++;
    while (i < n && !SPACE.test(html[i]) && html[i] !== '/' && html[i] !== '>' && html[i] !== '=') {
      i++;
    }
    const name = html.slice(nameFrom, i).toLowerCase();
    let j = i;
    while (j < n && SPACE.test(html[j])) {
      j++;
    }
    if (html[j] !== '=') {
      continue; // No value; the spaces are skipped at the top of the loop.
    }
    j++;
    while (j < n && SPACE.test(html[j])) {
      j++;
    }
    const from = j;
    let value: string;
    if (html[j] === '"' || html[j] === "'") {
      const close = html.indexOf(html[j], j + 1);
      const stop = close < 0 ? n : close;
      value = html.slice(j + 1, stop);
      j = close < 0 ? n : close + 1;
    } else {
      while (j < n && !SPACE.test(html[j]) && html[j] !== '>') {
        j++;
      }
      value = html.slice(from, j);
    }
    if (name === 'src' && !src) {
      src = { from, to: j, value };
    }
    i = j;
  }
  return { end: i < n ? i + 1 : n, src };
}

/** Rewrite every `<img src>` in a chunk of raw HTML through `resolve`. */
export function resolveHtmlImages(html: string, resolve: (src: string) => string): string {
  let out = '';
  let copied = 0;
  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      break;
    }
    if (html.startsWith('<!--', lt)) {
      const close = html.indexOf('-->', lt + 4);
      if (close < 0) {
        break;
      }
      i = close + 3;
      continue;
    }
    // A tag name is ASCII letters and digits after `<` or `</`; anything else is text.
    const nameFrom = html[lt + 1] === '/' ? lt + 2 : lt + 1;
    let nameEnd = nameFrom;
    while (nameEnd < n && /[A-Za-z0-9]/.test(html[nameEnd])) {
      nameEnd++;
    }
    if (nameEnd === nameFrom || !/[A-Za-z]/.test(html[nameFrom])) {
      i = lt + 1;
      continue;
    }
    const name = html.slice(nameFrom, nameEnd).toLowerCase();
    const tag = scanTag(html, nameEnd);
    i = tag.end;
    if (nameFrom === lt + 1 && (name === 'script' || name === 'style')) {
      // Their bodies are not markup: an `<img` in a script's string is not an image.
      // Searched from here on, so each body is read once.
      const closer = name === 'script' ? /<\/script/gi : /<\/style/gi;
      closer.lastIndex = i;
      const close = closer.exec(html);
      i = close ? close.index : n;
      continue;
    }
    if (name !== 'img' || nameFrom !== lt + 1 || !tag.src) {
      continue;
    }
    const src = decodeAttr(tag.src.value);
    const resolved = resolve(src);
    if (resolved !== src) {
      out += html.slice(copied, tag.src.from) + `"${escapeAttr(resolved)}"`;
      copied = tag.src.to;
    }
  }
  return copied === 0 ? html : out + html.slice(copied);
}

function rewriteHtmlImageSrc(md: MarkdownItInstance): void {
  for (const name of ['html_block', 'html_inline'] as const) {
    const original = md.renderer.rules[name];
    md.renderer.rules[name] = (tokens, idx, options, env, self) => {
      const out = original
        ? original(tokens, idx, options, env, self)
        : self.renderToken(tokens, idx, options);
      const resolve = env?.resolveImage as ((src: string) => string) | undefined;
      return resolve ? resolveHtmlImages(out, resolve) : out;
    };
  }
}

// Tag top-level block tokens with data-source-line so the webview can sync scroll
// to the editor and copy the underlying Markdown for a given element.
function addSourceLineMapping(md: MarkdownItInstance): void {
  const rules = [
    'paragraph_open',
    'heading_open',
    'blockquote_open',
    'table_open',
    'bullet_list_open',
    'ordered_list_open',
    'fence',
    'code_block',
    'hr',
  ];
  for (const name of rules) {
    const original = md.renderer.rules[name];
    md.renderer.rules[name] = (tokens, idx, options, env, self) => {
      const token = tokens[idx];
      if (token.map && token.level === 0) {
        token.attrSet('data-source-line', String(token.map[0]));
        // Exclusive end line, so the webview can edit exactly lines [start, end).
        token.attrSet('data-source-end', String(token.map[1]));
      }
      const html = original
        ? original(tokens, idx, options, env, self)
        : self.renderToken(tokens, idx, options);
      // markdown-it's fence rule returns the highlighter's output verbatim when it starts
      // with `<pre`, which drops the token's attributes: put the line range on that tag, so a
      // fenced block is a source block like the rest (scroll sync, copy, comments).
      if (
        (name === 'fence' || name === 'code_block') &&
        token.map &&
        token.level === 0 &&
        /^<pre(?=[\s>])/.test(html) &&
        !/^<pre[^>]*\bdata-source-line=/.test(html)
      ) {
        return html.replace(
          /^<pre/,
          `<pre data-source-line="${token.map[0]}" data-source-end="${token.map[1]}"`,
        );
      }
      return html;
    };
  }
}
