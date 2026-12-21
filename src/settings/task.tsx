import { createSignal, Show, type Accessor } from 'solid-js';

export type Run = (work: () => Promise<unknown>) => Promise<void>;

/** Runs work that talks to the sync server, one button at a time: whether it is under way, and what went wrong. */
export function useTask(): { busy: Accessor<boolean>; problem: Accessor<string | null>; run: Run } {
  const [busy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal<string | null>(null);
  const run: Run = async (work) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      setProblem(error instanceof TypeError ? 'Could not reach the sync server. Are you online?' : (error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, problem, run };
}

/** What went wrong, in red under the section; nothing while `text` is null. */
export function Problem(props: { text: string | null }) {
  return (
    <Show when={props.text}>
      <p role="alert" class="mt-2 text-xs text-red-500">
        {props.text}
      </p>
    </Show>
  );
}
