// Neutralise untrusted text before it reaches a terminal. Output of sandboxed
// code may carry escape sequences that move the cursor, rewrite earlier lines
// or change the window title, so human readable output goes through here.
// Newlines and tabs stay. JSON output does not need this, JSON.stringify
// escapes every control character.

const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u0080-\u009f‪-‮⁦-⁩‎‏]/g;

/** Remove control, C1 and bidi override characters, keep \n \r \t. */
export function stripControl(s) {
  return String(s ?? '').replace(CONTROL, '');
}

/** Terminal safe: no escape sequences or control characters from untrusted text. */
export function termText(s) {
  return stripControl(String(s ?? '').replace(/\x1b/g, ''));
}

/** One line for a table cell: control characters removed, newlines folded, length capped. */
export function cell(s, max = 80) {
  const t = termText(s).replace(/[\r\n\t]+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 3)}...` : t;
}
