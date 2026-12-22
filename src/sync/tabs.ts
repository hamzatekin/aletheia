import type { Engine } from '@/commands';
import type { Node } from '@/model';
import { PEER_OP, REMOTE_OP } from '@/persistence/repository';
import type { LastTyping } from '@/app/last-typing';
import type { SyncService } from './service';

type Message =
  /** Nodes a tab just saved. `local` = edited there (not pulled from the server). */
  | { type: 'nodes'; nodes: { id: string; after: Node | null }[]; local: boolean }
  /** A tab replaced every node (import, joining sync with "use synced notes"). */
  | { type: 'replaced' }
  /** A tab turned sync on or off. */
  | { type: 'sync-key' };

export interface TabsOptions {
  /** Tabs on the same channel share one database. Default: the real notes'. */
  channel?: string;
  /** What a tab was typing when it closed, for the tabs still open to save. */
  lastTyping?: LastTyping;
}

/**
 * Keep every open tab of the app (and the installed app) showing the same
 * notes. They share one IndexedDB, but each holds the tree in memory; without
 * this a tab left open shows, and then saves, stale copies of nodes.
 *
 * Each saved change is broadcast to the other tabs, which show it without
 * saving it again. A tab that comes back into view re-reads the disk too, in
 * case the browser froze it and it missed messages.
 */
export function connectTabs(engine: Engine, sync: SyncService | null, opts: TabsOptions = {}): void {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(opts.channel ?? 'aletheia-tabs');
  const send = (m: Message) => channel.postMessage(m);

  engine.onOperation((op) => {
    if (op.type === PEER_OP || op.changes.length === 0) return;
    send({ type: 'nodes', nodes: op.changes.map((c) => ({ id: c.id, after: c.after })), local: op.type !== REMOTE_OP });
  });
  engine.onReplace(() => send({ type: 'replaced' }));

  let { key, lastKey } = sync?.state.getState() ?? { key: null, lastKey: null };
  let following = false;
  sync?.state.subscribe((s) => {
    if (s.key === key && s.lastKey === lastKey) return;
    ({ key, lastKey } = s);
    if (!following) send({ type: 'sync-key' });
  });

  channel.onmessage = (event: MessageEvent<Message>) => {
    const m = event.data;
    if (m.type === 'nodes') {
      engine.applyPeer(m.nodes);
      // Backup in case that tab closes before its own upload runs.
      if (m.local) sync?.schedule();
    } else if (m.type === 'replaced') {
      // Another tab replaced every node: start over from the disk.
      window.location.reload();
    } else if (m.type === 'sync-key' && sync) {
      following = true;
      void sync.reloadKey().finally(() => {
        following = false;
      });
    }
  };

  // One at a time: a re-read that began before typing was put back would show the text without it.
  let refreshing = Promise.resolve();
  const refresh = () => {
    refreshing = refreshing
      .then(() => engine.reload())
      .then(() => opts.lastTyping?.restore())
      .catch((error: unknown) => console.error('reading the notes again failed', error));
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh();
  });
  // Another tab closed while typing. This one shows it already, but the disk may have missed it.
  window.addEventListener('storage', (e) => {
    if (opts.lastTyping && e.key === opts.lastTyping.key && e.newValue !== null) refresh();
  });
}
