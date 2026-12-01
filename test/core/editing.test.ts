import { describe, expect, it, vi } from 'vitest';
import { createEditor, createTransaction, inlineFromString, type BlockData, type Extension } from '@/index';

const paragraph = (id: string, children: BlockData[] = []): BlockData => ({
  id, type: 'paragraph', content: inlineFromString(id), children,
});

describe('document edits and history', () => {
  it.each(['removeBlock', 'mergeBlock'])('%s migrates descendants and replays the complete tree', (command) => {
    const editor = createEditor({ initialData: { blocks: [paragraph('A'), paragraph('B', [paragraph('C'), paragraph('D')])] } });
    const before = editor.toData();
    editor.commands[command]!({ id: 'B' });
    const after = editor.toData();
    expect(after.blocks[0]?.children?.map(b => b.id)).toEqual(['C', 'D']);
    for (let i = 0; i < 2; i++) {
      expect(editor.undo()).toBe(true);
      expect(editor.toData()).toEqual(before);
      expect(editor.redo()).toBe(true);
      expect(editor.toData()).toEqual(after);
    }
    editor.destroy();
  });

  it('retains the unselected tail at each depth in both selection directions', () => {
    for (const reverse of [false, true]) {
      const editor = createEditor({ initialData: { blocks: [paragraph('A'), paragraph('B', [
        paragraph('C', [paragraph('D')]), paragraph('E')]), paragraph('F')] } });
      const before = editor.toData();
      const left = { blockId: 'A', offset: 1 }, right = { blockId: 'C', offset: 1 };
      const selection = { kind: 'text', anchor: reverse ? right : left, focus: reverse ? left : right };
      editor.commands.setSelection!({ selection });
      editor.commands.backspace!();
      expect(editor.toData().blocks.map(b => b.id)).toEqual(['A', 'D', 'E', 'F']);
      editor.undo();
      expect(editor.toData()).toEqual(before);
      expect(editor.getState().selection).toEqual(selection);
      editor.destroy();
    }
  });

  it('seeds a valid caret after deleting the final block', () => {
    const editor = createEditor({ initialData: { blocks: [paragraph('only')] } });
    editor.commands.removeBlock!({ id: 'only' });
    const [empty] = editor.toData().blocks;
    expect(empty).toMatchObject({ type: 'paragraph', content: [] });
    expect(editor.getState().selection).toEqual({ kind: 'caret', blockId: empty!.id, offset: 0 });
    editor.undo();
    expect(editor.toData().blocks[0]?.id).toBe('only');
    editor.destroy();
  });

  it('forward Delete merges only at the end and range deletion retains marks', () => {
    const editor = createEditor({ initialData: { blocks: [paragraph('A'), {
      ...paragraph('B'), content: [{ type: 'text', text: 'BCDE', marks: [{ type: 'bold' }] }],
    }] } });
    editor.commands.setSelection!({ selection: { kind: 'caret', blockId: 'B', offset: 0 } });
    expect(editor.commands.deleteForward!()).toBe(false);
    editor.commands.setSelection!({ selection: { kind: 'text', anchor: { blockId: 'B', offset: 1 }, focus: { blockId: 'B', offset: 3 } } });
    expect(editor.commands.deleteForward!()).toBe(true);
    expect(editor.getState().doc.blocks.get('B')!.content.map(r => [r.text, r.marks])).toEqual([
      ['B', [{ type: 'bold' }]], ['E', [{ type: 'bold' }]],
    ]);
    editor.commands.setSelection!({ selection: { kind: 'caret', blockId: 'A', offset: 1 } });
    expect(editor.commands.deleteForward!()).toBe(true);
    expect(editor.toData().blocks).toHaveLength(1);
    editor.destroy();
  });

  it('keeps failed undo on its original stack', () => {
    let fail = true;
    const ext: Extension = { name: 'rejectUndo', plugins: [{ name: 'gate',
      applyTransaction(tr) { if (fail && tr.meta.source === 'undo') throw new Error('retry'); },
    }] };
    const editor = createEditor({ extensions: [ext], initialData: { blocks: [paragraph('A')] } });
    editor.commands.setText!({ id: 'A', content: inlineFromString('edited') });
    expect(() => editor.undo()).toThrow('retry');
    expect(editor.canRedo()).toBe(false);
    expect(editor.canUndo()).toBe(true);
    fail = false;
    expect(editor.undo()).toBe(true);
    editor.destroy();
  });

  it('retains doc identity and notifies selection subscribers', () => {
    const editor = createEditor(), doc = editor.getState().doc;
    const listener = vi.fn();
    editor.subscribe(listener);
    editor.dispatch(createTransaction().setSelection({ kind: 'blocks', blockIds: [] }).build());
    expect(editor.getState().doc).toBe(doc);
    expect(listener).toHaveBeenCalledOnce();
    editor.destroy();
  });
});
