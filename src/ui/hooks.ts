import { createEffect, createMemo, createSignal, onCleanup, onSettled, type Accessor } from 'solid-js';
import { isWide } from './media';

/** A counter that goes up every `ms`; read it where a label must stay right ("synced 2 min ago"). */
export function useTick(ms: number): Accessor<number> {
  const [tick, setTick] = createSignal(0);
  onSettled(() => {
    const t = setInterval(() => setTick((n) => n + 1), ms);
    return () => clearInterval(t);
  });
  return tick;
}

/** A flag that `flash()` turns on for `ms` ("Copied" after a copy); flashing again restarts the wait. */
export function useFlash(ms: number): [on: Accessor<boolean>, flash: () => void] {
  const [on, setOn] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const flash = () => {
    clearTimeout(timer);
    setOn(true);
    timer = setTimeout(() => setOn(false), ms);
  };
  return [on, flash];
}

/** Copies text and turns the flag on for a moment ("Copied"). Without clipboard access it shows the text in a prompt called `label`. */
export function useCopy(label: string): [copied: Accessor<boolean>, copy: (text: string) => Promise<void>] {
  const [copied, flashCopied] = useFlash(2000);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      flashCopied();
    } catch {
      window.prompt(label, text);
    }
  };
  return [copied, copy];
}

/**
 * Esc closes a side panel. As a drawer (narrow screens) any Esc does; docked,
 * only while focus is in the panel, so Esc still clears a selection or ends
 * editing on the page.
 */
export function useEscToClose(open: Accessor<boolean>, panel: () => HTMLElement | undefined, close: () => void): void {
  onSettled(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!open() || e.key !== 'Escape') return;
      if (isWide() && !panel()?.contains(e.target as Node)) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
}

/**
 * Height of the on-screen keyboard (or anything else covering the bottom of the window). 0 on Android, where the
 * page itself shrinks above the keyboard (`interactive-widget` in index.html).
 */
export function useKeyboardInset(): Accessor<number> {
  const [inset, setInset] = createSignal(0);
  onSettled(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => setInset(Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)));
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  });
  return inset;
}

/**
 * Keeps something in the page while it animates out: true while `open`, and after `open` turns false until the
 * animation `leave` starts has ended (`leave` returns none to go at once). It turns true with `open`, in the same
 * update, so an editor inside can take focus during the tap that opened it (phones open the keyboard only then).
 */
export function usePresence(open: Accessor<boolean>, leave: () => Animation | undefined): Accessor<boolean> {
  const [lingers, setLingers] = createSignal(false);
  const isOpen = createMemo(open);
  createEffect(isOpen, (now, was) => {
    if (now) return void setLingers(true);
    const anim = was ? leave() : undefined;
    if (!anim) return void setLingers(false);
    let live = true;
    anim.finished.then(() => live && setLingers(false), () => {});
    // Opening again cancels it, back to full size (the effect re-runs, so this runs first).
    return () => {
      live = false;
      anim.cancel();
    };
  });
  return () => isOpen() || lingers();
}
