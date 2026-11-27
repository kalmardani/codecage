// The attack table for a terminal. Every cell goes through the terminal
// sanitiser, because evidence quotes what the sandboxed program printed.
import { cell } from '../report/sanitize.js';

const LABEL = { blocked: 'blocked', open: 'GOT THROUGH', error: 'ERROR' };

export function renderAttackTable(outcomes, { runtime } = {}) {
  const rows = outcomes.map((o) => [o.id, LABEL[o.verdict] ?? o.verdict, o.durationMs === null ? '' : `${(o.durationMs / 1000).toFixed(1)}s`, cell(o.door, 48), cell(o.evidence, 90)]);
  const head = ['attack', 'result', 'time', 'door', 'evidence'];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]))).join('  ');
  const out = [];
  if (runtime) out.push(`runtime ${runtime}`, '');
  out.push(line(head), line(widths.map((w) => '-'.repeat(w))));
  for (const r of rows) out.push(line(r));
  const blocked = outcomes.filter((o) => o.verdict === 'blocked').length;
  const through = outcomes.filter((o) => o.verdict === 'open').length;
  const errors = outcomes.filter((o) => o.verdict === 'error').length;
  out.push('', `${blocked} of ${outcomes.length} blocked, ${through} got through, ${errors} errors`);
  return `${out.join('\n')}\n`;
}

export function renderAttackList(attacks) {
  const w = Math.max(...attacks.map((a) => a.id.length));
  return `${attacks.map((a) => `${a.id.padEnd(w)}  ${a.language.padEnd(6)}  ${a.title} (door ${a.door})`).join('\n')}\n`;
}
