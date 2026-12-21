import { onSettled } from 'solid-js';

/**
 * A solid strip behind the top buttons, like Dynalist's header, so text scrolls
 * under a surface instead of showing through the icons. It takes the color of
 * whatever it covers at the top (the desk around a book page, else the page)
 * and draws a hairline once the outline has scrolled under it.
 */
export function TopBar() {
  let el: HTMLDivElement | undefined;
  onSettled(() => {
    const update = () => {
      if (el) el.dataset.scrolled = String(window.scrollY > 0);
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  });
  return <div ref={el} class="top-bar" aria-hidden="true" data-testid="top-bar" />;
}
