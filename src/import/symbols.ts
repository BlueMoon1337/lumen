/**
 * PowerPoint's symbol fonts draw pictures in place of letters: in Wingdings an l is a round bullet, and
 * the arrow PowerPoint makes of --> is its letter à. Not every computer has these fonts, and a web view
 * may not use them, so their characters are read as ordinary ones that look the same.
 */

/** From ! (0x21) on, in the order of the font. */
const WINGDINGS = [
  ...'✏✂✁👓🔔📖🕯☎✆✉✉📪📫📬📭📁📂📄📃📑🗄⌛⌨🖱🖲💻💾💾💾✇✍',
  ...'✍✌👌👍👎☜☞☝☟✋☺😐☹💣☠⚐⚑✈☼💧❄✝✞✠✠✡☪☯ॐ☸♈♉',
  ...'♊♋♌♍♎♏♐♑♒♓&&●❍■□❐❑❒⬧⧫◆❖⬥⌧⍓⌘❀✿“” ',
  ...'⓪①②③④⑤⑥⑦⑧⑨⑩⓿❶❷❸❹❺❻❼❽❾❿❦☙❧❦❧☙❦❧·•',
  ...'▪○○○◉◎❍▪◻▲✦★✶✴✹✵⌖⌖✧◇◇✪✰🕐🕑🕒🕓🕔🕕🕖🕗🕘',
  ...'🕙🕚🕛↲↳↰↱↵↴↶↷❦❧❦❧❦❧❦❧❦❧⌫⌦◅➢△▽⇦➲⇧⇩←',
  ...'→↑↓↖↗↙↘←➔↑↓↖↗↙↘⇦⇨⇧⇩⇔⇕↖↗↙↘▫▫✗✓☒☑',
];
const SYMBOL = [
  ...'!∀#∃%&∋()∗+,−./0123456789:;<=>?',
  ...'≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_',
  ...'‾αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼ ',
  ...' '.repeat(32),
  ...'€ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓°±″≥×∝∂•÷≠≡≈…|—↵',
  ...'ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓',
  ...'◊⟨®©™∑⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪ ⟩∫⌠⎮⌡⎞⎟⎠⎤⎥⎦⎫⎬⎭',
];
/** Of these, the ones used most. */
const pairs = (letters: string, looks: string) => new Map([...letters].map((c, i) => [c.charCodeAt(0), [...looks][i]]));
const WINGDINGS_2 = pairs('OPQRST\x95\x96\x97\x98\x9a\x9b\x9c\x9d\x9e\x9f\xa0\xa1\xa2\xa3\xa4\xa5\xa6\xae', '✗✓☒☑☒☒·•●●○○○○◉◉▪■■□□□□◆');
const WINGDINGS_3 = pairs('!"#$pqrstuvwxyz{|}~\x80\x81\x82\x83\x84', '←→↑↓▲▼△▽◄►◁▷◣◢◤◥◂▸▴▾▲▼◄►');
const WEBDINGS = pairs('3456Yacgnr', '◄►▲▼♥✔□■●✖');
/** The Equation Editor's own, for what Symbol doesn't have. */
const MT_EXTRA = pairs('#$%&():;<=>?@ABCDIJKLMNOPQRSUVWXYZ[]^`abcdefhlmop', 'ˋˆ˜˙⌣⌢∼≃⊲≪⊳≫≜≙≐∐ƛ∩℧…⋯⋮⋰⋱∥∵∡∢∪△□▭▱↗↙↘↖‵↦↕⇕○⊙≻ℏℓ∓∘≺');
/** Zapf Dingbats, which old PowerPoint's bullets are in: Unicode has them in the font's order, all but these. */
const DINGBATS = pairs('%*+Hlnstuw\xa8\xa9\xaa\xab\xd5\xd6\xd7', '☎☛☞★●■▲▼◆◗♣♦♥♠→↔↕');
const dingbat = (code: number) =>
  DINGBATS.get(code) ??
  (code >= 0xac && code <= 0xb5
    ? String.fromCharCode(0x2460 + code - 0xac)
    : code > 0x20 && code < 0x7f
      ? String.fromCharCode(0x2700 + code - 0x20)
      : code > 0xa0 && code < 0xff
        ? String.fromCharCode(0x2700 + code - 0x40)
        : undefined);

/** What a symbol font shows for a character: undefined for another font's, or one not listed here. */
function symbol(font: string, char: string): string | undefined {
  // Files give them as the letter, or as a character set aside for the font (U+F06C for l). Any other
  // isn't in the font, and is shown as it is in another.
  if (char > '\xff' && !isSetAside(char)) return char;
  const code = char.charCodeAt(0) & 0xff;
  switch (font.toLowerCase()) {
    case 'wingdings':
      return WINGDINGS[code - 0x21];
    case 'wingdings 2':
      return WINGDINGS_2.get(code);
    case 'wingdings 3':
      return WINGDINGS_3.get(code);
    case 'webdings':
      return WEBDINGS.get(code);
    case 'symbol':
      return SYMBOL[code - 0x21]?.trim() || undefined;
    case 'mt extra':
      return MT_EXTRA.get(code);
    case 'monotype sorts':
    case 'zapfdingbats':
    case 'zapf dingbats':
    case 'itc zapf dingbats':
      return dingbat(code);
    case 'starsymbol':
    case 'opensymbol':
      // LibreOffice's, in which it keeps both of theirs.
      return char === '\uf02d' ? '–' : isSetAside(char) ? WINGDINGS[code - 0x21] : undefined;
  }
  return undefined;
}

const isSetAside = (char: string) => char >= '\uf000' && char <= '\uf0ff';
export const isSymbolFont = (font: string) =>
  /^(wingdings( [23])?|webdings|symbol|starsymbol|opensymbol|mt extra|monotype sorts|(itc )?zapf ?dingbats)$/i.test(font);

/** A bullet of a symbol font as an ordinary character; undefined if its font is an ordinary one. */
export function symbolBullet(font: string | undefined, char: string): string | undefined {
  if (font && isSymbolFont(font)) return symbol(font, char) ?? (isSetAside(char) || /ding|sorts/i.test(font) ? '•' : undefined);
  return isSetAside(char) ? (WINGDINGS[(char.charCodeAt(0) & 0xff) - 0x21] ?? '•') : undefined;
}

/** Text whose symbols (in `symbols`, or all of it if it's in a symbol font itself) are ordinary characters. */
export function plainSymbols(text: string, symbols: string | undefined, font: string | undefined): string {
  const all = !!font && isSymbolFont(font);
  if (!all && !/[\uf000-\uf0ff]/.test(text)) return text;
  const from = all ? font : symbols && isSymbolFont(symbols) ? symbols : 'Wingdings';
  return [...text].map((c) => (all || isSetAside(c) ? (symbol(from, c) ?? c) : c)).join('');
}
