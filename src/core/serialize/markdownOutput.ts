import type { Attrs, InlineSeq, JSONValue, TextRun } from '../types';

export const NO_TABLE_HEADER = '<!-- xiaodao-table:no-header -->';

const ESCAPE_RE = /([\\`*_[\]])/g;

function escapeMdText(s: string): string {
  return s.replace(ESCAPE_RE, '\\$1');
}

function hasMark(run: TextRun, type: string): boolean {
  return !!run.marks?.some((m) => m.type === type);
}

/** Serialize a single InlineSeq into a Markdown inline string. */
export function inlineToMarkdown(seq: InlineSeq): string {
  let out = '';
  for (const run of seq) {
    if (run.type !== 'text') continue;
    const text = run.text;
    if (text.length === 0) continue;
    const marks = run.marks ?? [];
    let s = hasMark(run, 'code') ? `\`${text}\`` : escapeMdText(text);
    if (hasMark(run, 'bold')) s = `**${s}**`;
    if (hasMark(run, 'italic')) s = `*${s}*`;
    if (hasMark(run, 'strikethrough')) s = `~~${s}~~`;
    if (hasMark(run, 'underline')) s = `++${s}++`;
    const link = marks.find((m) => m.type === 'link');
    const href = typeof link?.attrs?.href === 'string' ? link.attrs.href : undefined;
    if (href) s = `[${s}](${href})`;
    out += s;
  }
  return out;
}

interface TableCellShape {
  readonly covered?: boolean;
  readonly content?: InlineSeq;
}

export function tableToMarkdownLines(attrs: Attrs): string[] {
  const rows = typeof attrs.rows === 'number' ? attrs.rows : 0;
  const cols = typeof attrs.cols === 'number' ? attrs.cols : 0;
  const rawCells = Array.isArray(attrs.cells) && attrs.cells.length > 0 ? attrs.cells : [];
  const headerRow = attrs.headerRow === true;
  if (rows === 0 || cols === 0) return [];
  const cellText = (r: number, c: number): string => {
    const row = rawCells[r] as JSONValue[] | undefined;
    const cell = row?.[c] as TableCellShape | undefined;
    if (!cell || cell.covered) return '';
    return escapeMdCell(inlineToMarkdown(cell.content ?? []));
  };
  const header = Array.from({ length: cols }, (_, c) => cellText(0, c));
  const sep = Array.from({ length: cols }, () => '---');
  const body: string[] = [];
  for (let r = 1; r < rows; r++) {
    body.push(`| ${Array.from({ length: cols }, (_, c) => cellText(r, c)).join(' | ')} |`);
  }
  return [`| ${header.join(' | ')} |`, `| ${sep.join(' | ')} |`, ...body, ...(headerRow ? [] : [NO_TABLE_HEADER])];
}

export function escapeMdCell(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}
