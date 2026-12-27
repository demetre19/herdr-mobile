const HOLD_MS = 420;
const SLOP_PX = 12;
const EDGE_PX = 84;
const EDGE_STEP_PX = 9;

interface Slot {
  key: string;
  top: number;
  height: number;
}

interface Drag {
  list: string;
  key: string;
  offset: number;
  insert: number;
  slots: Slot[];
  gap: number;
}

export interface DragParams {
  /** Items reorder only among elements sharing this data-drag-list value. */
  list: string;
  key: string;
  /** Held and released without moving. */
  onhold: () => void;
  oncommit: (order: string[]) => void;
}

export function movedOrder(keys: readonly string[], key: string, insert: number): string[] {
  const order = keys.filter((entry) => entry !== key);
  order.splice(insert, 0, key);
  return order;
}

/**
 * Hold-to-lift reordering. A hold lifts the item: moving it reorders the list,
 * letting go in place opens its menu. The pressed node is only the handle; the
 * element that moves carries data-drag-list and data-drag-key.
 */
export class DragReorder {
  drag = $state.raw<Drag | null>(null);

  active(list: string, key: string): boolean {
    return this.drag?.list === list && this.drag.key === key;
  }

  /** The lifted item follows the finger; the others open a gap at the drop slot. */
  shift(list: string, key: string): string | undefined {
    const drag = this.drag;
    if (drag?.list !== list) return undefined;
    if (drag.key === key) return `translateY(${drag.offset}px)`;
    const source = drag.slots.findIndex((slot) => slot.key === drag.key);
    const index = drag.slots.findIndex((slot) => slot.key === key);
    if (source < 0 || index < 0) return undefined;
    const span = drag.slots[source].height + drag.gap;
    const rest = index > source ? index - 1 : index;
    const shift = (index > source ? -span : 0) + (rest >= drag.insert ? span : 0);
    return shift ? `translateY(${shift}px)` : undefined;
  }

  press = (node: HTMLElement, initial: DragParams) => {
    let params = initial;
    let timer = 0;
    let frame = 0;
    let pointer = -1;
    let startX = 0;
    let startY = 0;
    let clientY = 0;
    let lifted = false;
    let moved = false;
    let swallowClick = false;

    const measure = (): Slot[] => [...document.querySelectorAll<HTMLElement>('[data-drag-list]')]
      .filter((element) => element.dataset.dragList === params.list)
      .map((element) => {
        const bounds = element.getBoundingClientRect();
        return { key: element.dataset.dragKey || '', top: bounds.top + window.scrollY, height: bounds.height };
      });

    const reset = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      if (lifted) this.drag = null;
      timer = 0;
      pointer = -1;
      lifted = false;
      moved = false;
    };

    const track = () => {
      const drag = this.drag;
      if (!drag) return;
      const y = clientY + window.scrollY;
      const insert = drag.slots.filter((slot) => slot.key !== drag.key && y > slot.top + slot.height / 2).length;
      this.drag = { ...drag, offset: y - startY, insert };
    };

    // A finger resting at the edge sends no more moves, so scrolling runs on
    // its own clock.
    const scrollAtEdge = () => {
      const step = clientY < EDGE_PX ? -EDGE_STEP_PX : clientY > window.innerHeight - EDGE_PX ? EDGE_STEP_PX : 0;
      if (step && moved) {
        window.scrollBy(0, step);
        track();
      }
      frame = requestAnimationFrame(scrollAtEdge);
    };

    const lift = () => {
      timer = 0;
      lifted = true;
      swallowClick = true;
      navigator.vibrate?.(12);
      const slots = measure();
      this.drag = {
        list: params.list,
        key: params.key,
        offset: 0,
        insert: Math.max(0, slots.findIndex((slot) => slot.key === params.key)),
        slots,
        gap: slots.length > 1 ? Math.max(0, slots[1].top - slots[0].top - slots[0].height) : 0,
      };
      node.setPointerCapture?.(pointer);
      frame = requestAnimationFrame(scrollAtEdge);
    };

    const down = (event: PointerEvent) => {
      swallowClick = false;
      if (!event.isPrimary || event.button !== 0 || this.drag) return;
      // Buttons inside the handle (the pin) keep their own taps.
      const button = (event.target as Element).closest('button');
      if (button && button !== node) return;
      pointer = event.pointerId;
      startX = event.clientX;
      clientY = event.clientY;
      startY = event.clientY + window.scrollY;
      timer = window.setTimeout(lift, HOLD_MS);
    };

    const move = (event: PointerEvent) => {
      if (event.pointerId !== pointer) return;
      clientY = event.clientY;
      const travelled = Math.hypot(event.clientX - startX, event.clientY + window.scrollY - startY) > SLOP_PX;
      if (!lifted) {
        if (travelled) reset();
        return;
      }
      event.preventDefault();
      if (travelled) moved = true;
      if (moved) track();
    };

    const up = (event: PointerEvent) => {
      if (event.pointerId !== pointer) return;
      const drag = this.drag;
      const held = lifted && !moved;
      const dropped = lifted && moved && drag;
      reset();
      if (held) setTimeout(() => params.onhold());
      if (!dropped) return;
      const keys = drag.slots.map((slot) => slot.key);
      if (keys.indexOf(drag.key) !== drag.insert) params.oncommit(movedOrder(keys, drag.key, drag.insert));
    };

    const cancel = (event: PointerEvent) => {
      if (event.pointerId === pointer) reset();
    };
    const touchmove = (event: TouchEvent) => {
      if (lifted) event.preventDefault();
    };
    const contextmenu = (event: Event) => {
      if (timer || lifted) event.preventDefault();
    };
    const click = (event: MouseEvent) => {
      if (!swallowClick) return;
      swallowClick = false;
      event.preventDefault();
      event.stopPropagation();
    };
    const keydown = (event: KeyboardEvent) => {
      if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
      event.preventDefault();
      const keys = measure().map((slot) => slot.key);
      const target = keys.indexOf(params.key) + (event.key === 'ArrowUp' ? -1 : 1);
      if (target >= 0 && target < keys.length) params.oncommit(movedOrder(keys, params.key, target));
    };

    node.addEventListener('pointerdown', down);
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', up);
    node.addEventListener('pointercancel', cancel);
    // Non-passive, so a lifted card can stop the page from scrolling.
    node.addEventListener('touchmove', touchmove, { passive: false });
    node.addEventListener('contextmenu', contextmenu);
    node.addEventListener('click', click, true);
    node.addEventListener('keydown', keydown);
    return {
      update(next: DragParams) { params = next; },
      destroy() {
        reset();
        node.removeEventListener('pointerdown', down);
        node.removeEventListener('pointermove', move);
        node.removeEventListener('pointerup', up);
        node.removeEventListener('pointercancel', cancel);
        node.removeEventListener('touchmove', touchmove);
        node.removeEventListener('contextmenu', contextmenu);
        node.removeEventListener('click', click, true);
        node.removeEventListener('keydown', keydown);
      },
    };
  };
}
