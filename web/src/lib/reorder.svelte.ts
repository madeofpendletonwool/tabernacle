// Dragging a row of a list to a new place by its handle: touch and mouse
// (pointer capture, scrolling near the edges), arrow keys on the handle.
// The setlist builder and the album map use it. The list's rows are its own
// <li>s, and the handles have the class "grip".

export class Reorder {
  drag = $state<{ from: number; to: number; dy: number; h: number } | null>(null);

  constructor(
    private list: () => HTMLElement | undefined,
    /** Asked to move a row; keeps it where it is by doing nothing. */
    private move: (from: number, to: number) => void,
  ) {}

  start = (ev: PointerEvent, i: number) => {
    const el = this.list();
    if (ev.button !== 0 || !el) return;
    ev.preventDefault();
    const handle = ev.currentTarget as HTMLElement;
    handle.setPointerCapture(ev.pointerId);
    const rects = [...el.querySelectorAll<HTMLElement>(':scope > li')].map((r) => {
      const b = r.getBoundingClientRect();
      return { top: b.top + scrollY, h: b.height };
    });
    const startY = ev.clientY + scrollY;
    let lastY = ev.clientY;
    this.drag = { from: i, to: i, dy: 0, h: rects[i].h };
    const update = () => {
      const dy = lastY + scrollY - startY;
      const center = rects[i].top + rects[i].h / 2 + dy;
      let to = 0;
      rects.forEach((r, k) => k !== i && r.top + r.h / 2 < center && to++);
      this.drag = { from: i, to, dy, h: rects[i].h };
    };
    let raf = 0;
    const tick = () => {
      const edge = 80;
      const v = lastY < edge ? -(edge - lastY) / 5 : lastY > innerHeight - edge ? (lastY - innerHeight + edge) / 5 : 0;
      if (v) {
        scrollBy(0, v);
        update();
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const moved = (e: PointerEvent) => {
      lastY = e.clientY;
      update();
    };
    const end = () => {
      cancelAnimationFrame(raf);
      handle.removeEventListener('pointermove', moved);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      const d = this.drag;
      this.drag = null;
      if (d) this.move(d.from, d.to);
    };
    handle.addEventListener('pointermove', moved);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  };

  /** How far row k is shifted while one is dragged (px). */
  shift(k: number): number {
    if (!this.drag) return 0;
    const { from, to, dy, h } = this.drag;
    if (k === from) return dy;
    if (from < to && k > from && k <= to) return -h;
    if (from > to && k >= to && k < from) return h;
    return 0;
  }

  key = (e: KeyboardEvent, i: number) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const to = i + (e.key === 'ArrowUp' ? -1 : 1);
    this.move(i, to);
    requestAnimationFrame(() => this.list()?.querySelectorAll<HTMLElement>('.grip')[to]?.focus());
  };
}
