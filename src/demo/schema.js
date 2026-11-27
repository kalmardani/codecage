// Hand written check of the model's answer in `codecage demo`. The shape is
// closed: unknown keys fail, so the model cannot add a flag, an image or a
// limit. The only thing it controls is the program text and its language.
import { LANGUAGE_NAMES } from '../sandbox/languages.js';

export const MAX_DEMO_CODE = 20_000;

/** @returns {{ok: true, value: {language: string, code: string}} | {ok: false, error: string}} */
export function checkDemoAnswer(value, { language } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: 'the answer must be a JSON object' };
  for (const k of Object.keys(value)) if (!['language', 'code'].includes(k)) return { ok: false, error: `unknown key "${String(k).slice(0, 40)}"` };
  if (!LANGUAGE_NAMES.includes(value.language)) return { ok: false, error: `language must be one of ${LANGUAGE_NAMES.join(', ')}` };
  if (language && value.language !== language) return { ok: false, error: `language must be ${language}` };
  if (typeof value.code !== 'string' || value.code.trim().length === 0) return { ok: false, error: 'code must be a non empty string' };
  if (value.code.length > MAX_DEMO_CODE) return { ok: false, error: `code is longer than ${MAX_DEMO_CODE} characters` };
  return { ok: true, value: { language: value.language, code: value.code } };
}
