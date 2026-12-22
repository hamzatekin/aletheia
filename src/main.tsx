import { render } from '@solidjs/web';
import '@fontsource-variable/inter';
import '@fontsource-variable/literata';
import './index.css';
import { App } from './App';
import { httpComplete, httpStep, httpTranscribe } from './ai/client';
import { registerAiSlashCommands } from './ai/slash-commands';
import { createAiService } from './ai/service';
import { bootstrap } from './app/bootstrap';
import { createLastTyping } from './app/last-typing';
import { inSandbox, mainSyncKey, sandboxDb } from './app/sandbox';
import { watchNavigations } from './app/routing';
import { nameAllFromNotes, watchNameFromNote } from './editor/first-line';
import { localChats } from './agent/chats';
import { createAgentService } from './agent/service';
import { EditorSession } from './editor/session';
import { SearchIndex } from './search';
import { applySettings, createSettingsStore, loadSettings } from './store/settings-store';
import { createUiStore } from './store/ui-store';
import './editor/default-slash-commands';
import { DexieRepository } from './persistence';
import { httpSyncApi, SyncService } from './sync/service';
import { tabLock, takeKeyFromLocation, watchBrowser } from './sync/browser';
import { createClock } from './sync/clock';
import { connectTabs } from './sync/tabs';
import { isWide } from './ui/media';
import { dependOn } from './ui/store';
import { canRecord, startRecording, toBase64Wav } from './voice/recorder';
import { createVoiceService } from './voice/service';

// Loading from IndexedDB takes a few ms; render once, with data, no spinner.
// /sandbox is a second outline in its own database that starts blank and never syncs.
const repository = new DexieRepository(inSandbox ? sandboxDb() : undefined);
// Edits are stamped by this clock, which never runs behind a change it has seen.
const clock = createClock();
const engine = await bootstrap(repository, clock.now, !inSandbox);
for (const n of engine.tree.all()) clock.observe(n.updatedAt);
const ui = createUiStore();
const session = new EditorSession(engine);
const search = new SearchIndex(engine);
const sync = inSandbox
  ? undefined
  : new SyncService(engine, repository, httpSyncApi(), {
      clock,
      lock: tabLock(),
      afterReplace: () => ui.blur(),
      // Save the line or note being typed before a pulled change to it lands, so the typing is not lost.
      beforeApply: () => session.flush(),
    });
// Reloading, closing the page or switching apps can come before a pause in typing saves it.
// Ahead of watchBrowser's listener, which uploads what is saved when the app is hidden.
const lastTyping = createLastTyping(engine, inSandbox ? 'aletheia:sandbox-typing' : 'aletheia:typing');
document.addEventListener('visibilitychange', () => session.flush());
window.addEventListener('pagehide', () => lastTyping.save(() => session.flush()));
if (sync) {
  await sync.start();
  sync.setPendingJoin(takeKeyFromLocation());
  watchBrowser(sync);
}
connectTabs(engine, sync ?? null, { lastTyping, ...(inSandbox ? { channel: 'aletheia-sandbox-tabs' } : {}) });
// With sync started and the other tabs listening, so both hear of it.
void lastTyping.restore();
// An item typed as one block takes its first line as its name when the caret leaves it
// (or, if the app was closed while in it, on the next start).
watchNameFromNote(engine, ui, session);
nameAllFromNotes(engine);
// The sandbox borrows the real notes' sync key for AI (read once; reopen it after turning sync on).
const sandboxKey = inSandbox ? await mainSyncKey() : null;
// Components showing what AI or voice can do (Ask AI, the mic, the menus) follow sync turning on or off.
const syncKey = () => {
  if (!sync) return sandboxKey;
  dependOn(sync.state);
  return sync.state.getState().key;
};
const complete = httpComplete();
const ai = createAiService({ engine, session, key: syncKey, complete });
const agent = createAgentService({ engine, session, search, key: syncKey, step: httpStep(), chats: localChats(inSandbox ? 'aletheia:sandbox-chats' : 'aletheia:chats') });
const voice = createVoiceService({ engine, key: syncKey, complete, transcribe: httpTranscribe(), record: startRecording, encode: toBase64Wav, canRecord });
registerAiSlashCommands(ai);
// On narrow screens the sidebar would cover the page, so start with it hidden (without saving that).
const saved = loadSettings();
const settings = createSettingsStore({ ...saved, sidebarOpen: saved.sidebarOpen && isWide() });
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
const apply = () => {
  applySettings(settings.getState(), document.documentElement, darkQuery.matches);
  // The phone's status bar (installed app) matches the page's background.
  if (themeColor) themeColor.content = getComputedStyle(document.body).backgroundColor;
};
apply();
settings.subscribe(apply);
darkQuery.addEventListener('change', apply);
if (import.meta.env.DEV) {
  // Test hook: Playwright drives the engine directly to build large trees.
  (window as unknown as { __aletheia: unknown }).__aletheia = { engine, ui, session, search, settings, sync, ai, agent, voice };
}
// Before the router starts, so the first Back is told apart from a click (Outline.tsx leaves the scroll to the router then).
watchNavigations();
render(
  () => <App engine={engine} ui={ui} session={session} search={search} settings={settings} sync={sync} ai={ai} agent={agent} voice={voice} />,
  document.getElementById('root')!,
);
// The first search is quick when the index is ready. Safari has no requestIdleCallback.
(window.requestIdleCallback ?? setTimeout)(() => search.warm());
// Installed app (PWA): lets it open offline. See pwa/sw.js.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/sw.js');
}
