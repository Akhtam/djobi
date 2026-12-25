/**
 * Whether the candidate could see a control. Contact details are written without review, so a box
 * nobody can see must not collect them.
 */

/** Rendered at all: not `display: none` or `visibility: hidden`, itself or through an ancestor. */
export function isRendered(el: Element): boolean {
  // Absent in jsdom, which lays nothing out.
  if (typeof el.checkVisibility !== 'function') return true;
  return el.checkVisibility({ visibilityProperty: true });
}

/** {@link isRendered}, and not transparent, collapsed to a pixel or parked off the page's edge. */
export function isVisible(el: Element): boolean {
  if (typeof el.checkVisibility !== 'function') return true;
  if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;

  const { width, height, right, bottom } = el.getBoundingClientRect();
  if (width <= 1 || height <= 1) return false;

  // Scroll offsets added back, so a field merely scrolled past still counts.
  let x = right;
  let y = bottom;
  for (let parent = el.parentElement; parent; parent = parent.parentElement) {
    x += parent.scrollLeft;
    y += parent.scrollTop;
  }
  return x > 0 && y > 0;
}
