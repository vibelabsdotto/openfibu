/** One character of a document text and whether it is highlighted. */
export type Glyph = { ch: string; highlighted: boolean };

/**
 * `**text**` highlights a part of the introduction, the additional text or the
 * closing text of an invoice or quote. Anything else with asterisks stays as
 * written: `** a **`, `*** a ***`, a single `**`.
 */
const HIGHLIGHT =
  /(?<!\*)\*\*(?![\s*])((?:[^*]|\*(?!\*))+?)(?<![\s*])\*\*(?!\*)/g;

export function highlightGlyphs(text: string): Glyph[] {
  const glyphs: Glyph[] = [];
  const add = (part: string, highlighted: boolean) => {
    for (const ch of part) glyphs.push({ ch, highlighted });
  };
  let end = 0;
  for (const match of text.matchAll(HIGHLIGHT)) {
    add(text.slice(end, match.index), false);
    add(match[1], true);
    end = match.index + match[0].length;
  }
  add(text.slice(end), false);
  return glyphs;
}

/** The text without markers, for the invoice data that knows no formatting. */
export const withoutHighlight = (text: string) => text.replace(HIGHLIGHT, '$1');
