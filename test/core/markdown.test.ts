import { describe, expect, it } from 'vitest';
import { Editor } from '@/core/Editor';
import { inlineText, type BlockData } from '@/core/types';

function paragraph(text = '', children?: readonly BlockData[]): BlockData {
  return {
    type: 'paragraph',
    content: text ? [{ type: 'text', text }] : [],
    children,
  };
}

function exportMarkdown(blocks: readonly BlockData[]): string {
  const editor = new Editor({ extensions: [], initialData: { blocks } });
  const markdown = editor.toMarkdown();
  editor.destroy();
  return markdown;
}

interface BlockShape {
  type: string;
  text: string;
  children: BlockShape[];
}

function blockShape(block: BlockData): BlockShape {
  return {
    type: block.type,
    text: inlineText(block.content ?? []),
    children: (block.children ?? []).map(blockShape),
  };
}

function expectRoundTrip(blocks: readonly BlockData[], expectedMarkdown: string): void {
  const editor = new Editor({ extensions: [], initialData: { blocks } });
  const markdown = editor.toMarkdown();
  expect(markdown).toBe(expectedMarkdown);

  editor.setDocFromMarkdown(markdown);
  expect(editor.toData().blocks.map(blockShape)).toEqual(blocks.map(blockShape));
  expect(editor.toMarkdown()).toBe(markdown);
  editor.destroy();
}

describe('Markdown empty paragraphs', () => {
  it.each([
    { name: 'adjacent paragraphs', paragraphs: ['A', 'B'], expected: 'A\n\nB' },
    { name: 'one empty paragraph', paragraphs: ['A', '', 'B'], expected: 'A\n\n\n\nB' },
    { name: 'two empty paragraphs', paragraphs: ['A', '', '', 'B'], expected: 'A\n\n\n\n\n\nB' },
    { name: 'empty paragraphs at both ends', paragraphs: ['', '', 'A', ''], expected: '\n\n\n\nA\n\n' },
    { name: 'an all-empty document', paragraphs: ['', '', ''], expected: '\n\n\n\n' },
  ])('round-trips $name', ({ paragraphs, expected }) => {
    expectRoundTrip(paragraphs.map((text) => paragraph(text)), expected);
  });

  it('keeps a fresh document empty', () => {
    expect(exportMarkdown([])).toBe('');
    expectRoundTrip([paragraph()], '');
  });

  it('round-trips empty paragraphs in nested document order', () => {
    const blocks = [paragraph('A', [paragraph(), paragraph('B')]), paragraph('C')];

    expectRoundTrip(blocks, 'A\n\n  \n\n  B\nC');
  });

  it('round-trips a leading empty paragraph with children', () => {
    const blocks = [paragraph('', [paragraph('A'), paragraph()]), paragraph('B')];

    expectRoundTrip(blocks, '\n\n  A\n\n  \n\nB');
  });

  it('outputs ordinary paragraph separators and uninterrupted list items', () => {
    const list = (text: string): BlockData => ({ type: 'bulletList', content: [{ type: 'text', text }] });
    const blocks = [paragraph('A'), paragraph('B'), list('C'), { type: 'tableOfContents' }, list('D')];

    expect(exportMarkdown(blocks)).toBe('A\n\nB\n\n- C\n- D');
    expectRoundTrip([list('C'), paragraph(), list('D')], '- C\n\n\n\n- D');
  });

  it('imports CRLF and counts complete pairs beyond the normal separator', () => {
    const editor = new Editor({ extensions: [], initialData: 'A\r\nB\r\n\r\n\r\n\r\n\r\nC\r\n' });

    expect(editor.toData().blocks.map(blockShape)).toEqual([paragraph('A\nB'), paragraph(), paragraph('C')].map(blockShape));
    expect(editor.toMarkdown()).toBe('A\nB\n\n\n\nC');
    editor.destroy();
  });

  it('restores empty paragraphs around fenced blocks and tables', () => {
    const code = '```text\nA\n\n\n\nB\n```';
    const math = '$$$\nx\n\n\n\ny\n$$$';
    const table = '| A | B |\n| --- | --- |\n| C | D |';
    const editor = new Editor({ extensions: [], initialData: ['', code, '', math, '', table, '', 'C', ''].join('\n\n') });
    const blocks = editor.toData().blocks;

    expect(blocks.map(({ type }) => type)).toEqual([
      'paragraph', 'codeBlock', 'paragraph', 'equation', 'paragraph', 'table', 'paragraph', 'paragraph', 'paragraph',
    ]);
    expect(inlineText(blocks[1]?.content ?? [])).toBe('A\n\n\n\nB');
    expect(blocks[3]?.attrs?.expression).toBe('x\n\n\n\ny');
    expect(blocks.filter(({ type }) => type === 'paragraph').map(blockShape)).toEqual([
      paragraph(), paragraph(), paragraph(), paragraph(), paragraph('C'), paragraph(),
    ].map(blockShape));
    editor.destroy();
  });
});

describe('Markdown round trips', () => {
  it('keeps table dimensions, header state, escaped pipes and backslashes', () => {
    const row = ['A|B', 'C\\|D'].map(text => ({ content: [{ type: 'text', text }] }));
    for (const headerRow of [true, false]) {
      const e = new Editor({ extensions: [], initialData: { blocks: [{
        type: 'table', attrs: { rows: 2, cols: 2, headerRow, cells: [row, row] },
      }] } });
      const md = e.toMarkdown();
      e.setDocFromMarkdown(md);
      const attrs = e.toData().blocks[0]!.attrs!;
      expect(attrs).toMatchObject({ rows: 2, cols: 2, headerRow });
      expect(e.toMarkdown()).toBe(md);
      expect(attrs.cells).toMatchObject([row, row]);
      e.destroy();
    }
  });

  it('preserves shorter fence lines inside longer fenced code', () => {
    const fence = String.fromCharCode(96);
    const text = ['before', fence.repeat(3), fence.repeat(5), 'after'].join('\n');
    const e = new Editor({ extensions: [], initialData: { blocks: [{
      type: 'codeBlock', attrs: { language: 'md' }, content: [{ type: 'text', text }],
    }] } });
    const md = e.toMarkdown();
    expect(md.startsWith(fence.repeat(6) + 'md')).toBe(true);
    e.setDocFromMarkdown(md);
    expect(e.toData().blocks).toMatchObject([{ type: 'codeBlock', content: [{ text }] }]);
    e.destroy();
  });

  it('restores nested fenced code and its original whitespace', () => {
    const fence = String.fromCharCode(96).repeat(3);
    const md = ['parent', '  ' + fence + 'js', '    code', '  ' + fence].join('\n');
    const e = new Editor({ extensions: [], initialData: md });
    const child = e.toData().blocks[0]?.children?.[0];
    expect(child).toMatchObject({ type: 'codeBlock', content: [{ text: '  code' }] });
    expect(e.toMarkdown()).toBe(md);
    e.destroy();
  });

  it('uses both extension hooks through the public Markdown entry points', () => {
    const e = new Editor({ extensions: [{ name: 'widget', schema: { type: 'widget', content: 'none' },
      serialize: { toMarkdown: () => '%widget%' },
      deserialize: { fromMarkdown: line => line === '%widget%' ? { type: 'widget' } : null },
    }], initialData: '%widget%' });
    expect(e.toData().blocks[0]?.type).toBe('widget');
    expect(e.toMarkdown()).toBe('%widget%');
    e.destroy();
  });
});
