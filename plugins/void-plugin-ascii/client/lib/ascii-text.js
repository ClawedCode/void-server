// Pure helper for the ASCII generator page (unit-tested in tests/client-ascii-text.test.js).

/**
 * Renders text in a block font ({ height, glyphs }, e.g. font/ansi-shadow.json): one string with
 * `font.height` rows. Letters are upper-cased; a character the font lacks is drawn as a space.
 */
export const generateAsciiText = (text, font) => {
  const lines = Array.from({ length: font.height }, () => '');
  for (const char of text.toUpperCase()) {
    const glyph = font.glyphs[char] || font.glyphs[' '];
    glyph.forEach((row, i) => { lines[i] += row; });
  }
  return lines.join('\n');
};
