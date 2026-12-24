import { describe, expect, it } from 'vitest';

import { escapeHtml } from '../../src/notifications/emailTemplates.js';

describe('escapeHtml', () => {
  it('escapes ampersands', () => {
    expect(escapeHtml('A & B')).toBe('A &amp; B');
    expect(escapeHtml('&&&')).toBe('&amp;&amp;&amp;');
  });

  it('escapes less-than and greater-than angle brackets', () => {
    expect(escapeHtml('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('escapes both double and single quotes', () => {
    expect(escapeHtml('"hello"')).toBe('&quot;hello&quot;');
    expect(escapeHtml("'hello'")).toBe('&#39;hello&#39;');
    expect(escapeHtml(`"a" and 'b'`)).toBe('&quot;a&quot; and &#39;b&#39;');
  });

  it('escapes all five characters together in attribute and element context', () => {
    const input = `<a href="https://example.org/?a=1&b='2'">Click & Go</a>`;
    expect(escapeHtml(input)).toBe(
      '&lt;a href=&quot;https://example.org/?a=1&amp;b=&#39;2&#39;&quot;&gt;Click &amp; Go&lt;/a&gt;',
    );
  });

  it('escapes already-escaped entities rather than skipping them', () => {
    expect(escapeHtml('&amp; &lt; &gt; &quot; &#39;')).toBe(
      '&amp;amp; &amp;lt; &amp;gt; &amp;quot; &amp;#39;',
    );
  });

  it('returns plain text and empty strings unchanged', () => {
    expect(escapeHtml('')).toBe('');
    expect(escapeHtml('StreamGive NGO 123')).toBe('StreamGive NGO 123');
  });
});
