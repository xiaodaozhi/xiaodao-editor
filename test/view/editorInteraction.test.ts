import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { BlockEditor, type Editor, createEditor, inlineFromString } from '@/index';

afterEach(() => vi.restoreAllMocks());

describe('editing UI', () => {
  it('retains the block and announces a clipboard failure after every fallback fails', async () => {
    const editor = createEditor({ initialData: { blocks: [{ type: 'paragraph', id: 'source', content: inlineFromString('keep') }] } });
    const wrapper = mount(BlockEditor, { attachTo: document.body, props: { editor, toolbarPosition: 'top', locale: 'en-US' } });
    const fail = vi.fn().mockRejectedValue(new Error('denied'));
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const originalExec = Object.getOwnPropertyDescriptor(document, 'execCommand');
    try {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: fail, writeText: fail } });
      Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
      wrapper.get<HTMLElement>('.block-content').element.focus();
      await nextTick();
      await wrapper.get('.tt-handle').trigger('click');
      const cut = [...document.querySelectorAll<HTMLButtonElement>('.bsm-action')].find(b => b.textContent?.includes('Cut'))!;
      cut.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      await flushPromises();
      expect(fail).toHaveBeenCalled();
      expect(editor.getState().doc.blocks.has('source')).toBe(true);
      expect(wrapper.get('[role="alert"]').text()).toBe('Could not write to the clipboard');
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
      if (originalExec) Object.defineProperty(document, 'execCommand', originalExec);
      else Reflect.deleteProperty(document, 'execCommand');
      wrapper.unmount();
      editor.destroy();
    }
  });

  it.each([false, true])('cuts only the captured block after async clipboard success (edited=%s)', async (edited) => {
    const editor = createEditor({ initialData: { blocks: [
      { type: 'paragraph', id: 'source', content: inlineFromString('copied') },
      { type: 'paragraph', id: 'other', content: inlineFromString('keep') },
    ] } });
    const wrapper = mount(BlockEditor, { attachTo: document.body, props: { editor, toolbarPosition: 'top', locale: 'en-US' } });
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    let finishWrite!: () => void;
    const writeText = vi.fn(() => new Promise<void>((resolve) => { finishWrite = resolve; }));
    try {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
      wrapper.get<HTMLElement>('[data-block-id="source"] .block-content').element.focus();
      await nextTick();
      await wrapper.get('.tt-handle').trigger('click');
      const cut = [...document.querySelectorAll<HTMLButtonElement>('.bsm-action')].find(b => b.textContent?.includes('Cut'))!;
      cut.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      expect(writeText).toHaveBeenCalledWith('copied');
      wrapper.get<HTMLElement>('[data-block-id="other"] .block-content').element.focus();
      if (edited) editor.commands.setText!({ id: 'source', content: inlineFromString('new content') });
      expect(editor.getState().doc.root).toEqual(['source', 'other']);
      finishWrite();
      await flushPromises();
      expect(editor.getState().doc.root).toEqual(edited ? ['source', 'other'] : ['other']);
      if (edited) expect(editor.getState().doc.blocks.get('source')?.content).toEqual(inlineFromString('new content'));
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
      wrapper.unmount();
      editor.destroy();
    }
  });

  it('leaves composing Enter and toolbar activation outside the document keymap', async () => {
    const editor = createEditor({ initialData: 'hello' });
    const wrapper = mount(BlockEditor, { attachTo: document.body, props: { editor, toolbarPosition: 'top' } });
    try {
      const content = wrapper.get<HTMLElement>('.block-content');
      content.element.focus();
      await content.trigger('compositionstart');
      await content.trigger('keydown', { key: 'Enter' });
      expect(editor.toData().blocks).toHaveLength(1);
      await content.trigger('compositionend');
      const button = wrapper.get('.tt-plus');
      for (const key of ['Enter', ' ']) {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        button.element.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
      }
      expect(editor.toData().blocks).toHaveLength(1);
      await button.trigger('click');
      expect(document.querySelector('.plus-menu')).toBeTruthy();
    } finally { wrapper.unmount(); editor.destroy(); }
  });

  it('allows a composing Enter in a table cell', async () => {
    const editor = createEditor({ initialData: '| A | B |\n| --- | --- |' });
    const wrapper = mount(BlockEditor, { attachTo: document.body, props: { editor } });
    try {
      await wrapper.get('.table-cell-inner').trigger('dblclick');
      const cell = wrapper.get('.table-cell-inner');
      await cell.trigger('compositionstart');
      const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      cell.element.dispatchEvent(enter);
      expect(enter.defaultPrevented).toBe(false);
      await cell.trigger('compositionend');
      expect(editor.toData().blocks).toHaveLength(1);
    } finally { wrapper.unmount(); editor.destroy(); }
  });

  it('serializes only formats with active listeners', async () => {
    const wrapper = mount(BlockEditor);
    const editor = (wrapper.vm as unknown as { editor: Editor }).editor;
    const json = vi.spyOn(editor, 'toData'), md = vi.spyOn(editor, 'toMarkdown');
    try {
      const change = () => editor.commands.setText!({ id: editor.getState().doc.root[0], content: inlineFromString('edit') });
      change();
      expect(json).not.toHaveBeenCalled();
      expect(md).not.toHaveBeenCalled();
      const onChange = vi.fn();
      await wrapper.setProps({ onChange });
      change();
      expect(onChange).toHaveBeenCalledOnce();
      expect(json).toHaveBeenCalledOnce();
      expect(md).not.toHaveBeenCalled();
    } finally { wrapper.unmount(); }
  });
});
