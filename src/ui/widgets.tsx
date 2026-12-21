import type { JSX } from '@solidjs/web';

/** A small spinning ring, sized for a line of text. */
export function Spinner() {
  return <span class="inline-block h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-faint border-t-transparent" aria-hidden="true" />;
}

/** Classes for the pill at the top centre of the page (AI notices, sync download progress). */
export const TOP_BANNER =
  'fixed top-[max(0.75rem,env(safe-area-inset-top))] left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-full border border-line bg-surface px-4 py-2 text-sm text-ink shadow-lg';

/** Classes for the row of icon buttons at the top right; each adds its place (`right-*`) and color. */
export const TOP_ICON = 'top-icon fixed top-3 z-40 flex size-[34px] items-center justify-center rounded-md hover:bg-hover hover:text-ink';

/** Dims the page behind a side panel on narrow screens, where it is a drawer; pressing it closes the panel. */
export function DrawerBackdrop(props: { onClose(): void }) {
  return <div class="fixed inset-0 z-50 bg-black/20 lg:hidden" aria-hidden="true" onMouseDown={() => props.onClose()} />;
}

/** A panel icon; `side` says which edge the sidebar sits on. */
export function SidebarIcon(props: { side?: 'left' | 'right' }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
      <rect x="1.75" y="2.25" width="12.5" height="11.5" rx="2" />
      <path d={(props.side ?? 'left') === 'left' ? 'M6 2.5v11' : 'M10 2.5v11'} />
    </svg>
  );
}

/** The small bordered button of the settings sections. Without `onClick` it submits its form. */
export function Button(props: { primary?: boolean; disabled?: boolean; onClick?: () => void; children: JSX.Element }) {
  return (
    <button
      type={props.onClick ? 'button' : 'submit'}
      disabled={props.disabled}
      onClick={() => props.onClick?.()}
      class={[
        'rounded border px-2.5 py-1 text-xs disabled:opacity-50',
        props.primary ? 'border-accent bg-selection text-accent hover:opacity-90' : 'border-line hover:bg-hover',
      ]}
    >
      {props.children}
    </button>
  );
}

/** "just now", "40s ago", "5 min ago", or the date. */
export function ago(at: number): string {
  const s = Math.round((Date.now() - at) / 1000);
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  return new Date(at).toLocaleString();
}
