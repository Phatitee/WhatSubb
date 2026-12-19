/**
 * Stops the page behind an overlay from scrolling without moving it. A visible scrollbar keeps
 * its space (scrollbar-gutter), and nothing is reserved when the page had no scrollbar, so the
 * layout width never changes. Nested locks are counted.
 */
let locks = 0;

export function lockPageScroll(): () => void {
  const root = document.documentElement;
  if (locks === 0) {
    const scrollbar = window.innerWidth - root.clientWidth;
    root.classList.add("pulse-scroll-lock");
    root.classList.toggle("pulse-scroll-lock-gutter", scrollbar > 0);
  }
  locks += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    locks = Math.max(0, locks - 1);
    if (locks === 0) root.classList.remove("pulse-scroll-lock", "pulse-scroll-lock-gutter");
  };
}
