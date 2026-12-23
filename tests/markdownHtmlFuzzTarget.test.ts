// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fuzz, isScriptUrl } from '../fuzz/targets/markdown-html.fuzz';

const char = (code: number): string => String.fromCharCode(code);

describe('markdown-html fuzz target script URL check', () => {
  it.each([
    ['plain', 'javascript:alert(1)'],
    ['mixed case', 'JaVaScRiPt:alert(1)'],
    ['vbscript', 'vbscript:msgbox(1)'],
    ['a tab inside the scheme', `jav${char(0x09)}ascript:alert(1)`],
    ['a line feed inside the scheme', `jav${char(0x0a)}ascript:alert(1)`],
    ['a carriage return inside the scheme', `jav${char(0x0d)}ascript:alert(1)`],
    ['a tab before the colon', `javascript${char(0x09)}:alert(1)`],
    ['a leading control character', `${char(0x01)}javascript:alert(1)`],
    ['leading spaces', '  javascript:alert(1)'],
  ])('reports %s', (_name, value) => {
    expect(isScriptUrl(value)).toBe(true);
  });

  it.each([
    ['DEL inside the scheme', `jav${char(0x7f)}ascript:alert(1)`],
    ['a C1 control inside the scheme', `jav${char(0x80)}ascript:alert(1)`],
    ['another control character inside the scheme', `jav${char(0x01)}ascript:alert(1)`],
    ['a web address', 'https://example.com/?q=javascript:alert(1)'],
    ['a relative path', 'docs/javascript.md'],
    ['a fragment', '#javascript:alert(1)'],
    ['an address that does not parse', 'https://['],
    ['nothing', ''],
  ])('does not report %s', (_name, value) => {
    expect(isScriptUrl(value)).toBe(false);
  });

  it('passes the nightly input that was a false alarm (#389)', () => {
    const seed = readFileSync(
      join(__dirname, '../fuzz/corpus/markdown-html/del-in-script-scheme.md'),
    );
    // The DEL is what makes the case; an editor that dropped it would leave a
    // plain javascript: URL, which DOMPurify removes and the check passes.
    expect(seed.includes(0x7f)).toBe(true);
    expect(() => fuzz(seed)).not.toThrow();
  });
});
