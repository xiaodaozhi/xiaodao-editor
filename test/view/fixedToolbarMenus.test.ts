import { mount } from '@vue/test-utils';
import { expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import BlockEditor from '@/view/BlockEditor.vue';
import { popupViewport } from '@/view/ui/popup';

it.each([
  { button: '.tt-plus', popup: '.plus-menu', gap: 6 },
  { button: '.tt-handle', popup: '.block-settings-menu', gap: 8 },
])('keeps the $button menu attached while the page or its container scrolls', async ({ button, popup, gap }) => {
  const viewportWidth = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1000);
  const viewportHeight = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800);
  const scroller = document.createElement('div');
  document.body.append(scroller);
  const wrapper = mount(BlockEditor, { attachTo: scroller, props: { toolbarPosition: 'top' } });

  try {
    wrapper.get<HTMLElement>('.block-content').element.focus();
    await nextTick();
    const trigger = wrapper.get<HTMLButtonElement>(`.fixed-toolbar ${button}`);
    expect(trigger.element.disabled).toBe(false);
    let anchor = new DOMRect(100, 160, 36, 36);
    vi.spyOn(trigger.element, 'getBoundingClientRect').mockImplementation(() => anchor);
    await trigger.trigger('mousedown');
    await trigger.trigger('click');

    const menu = document.body.querySelector<HTMLElement>(popup)!;
    await vi.waitFor(() => expect(menu.style.top).toBe(`${anchor.bottom + gap}px`));

    anchor = new DOMRect(100, 120, 36, 36);
    document.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(menu.style.top).toBe(`${anchor.bottom + gap}px`));

    await wrapper.setProps({ toolbarPosition: 'bottom' });
    scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 50 }));
    anchor = new DOMRect(80, 450, 36, 36);
    scroller.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => {
      expect(menu.style.left).toBe(`${anchor.left}px`);
      expect(menu.style.bottom).toBe(`${popupViewport().bottom - anchor.top + gap}px`);
    });

    menu.dispatchEvent(new MouseEvent('mouseleave'));
    await nextTick();
    expect(menu.classList.contains('menu-closing')).toBe(false);

    scroller.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();
    expect(menu.classList.contains('menu-closing')).toBe(true);
  } finally {
    wrapper.unmount();
    scroller.remove();
    viewportWidth.mockRestore();
    viewportHeight.mockRestore();
  }
});
