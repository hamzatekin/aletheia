/**
 * The Worker. Static assets (the app) are served by Cloudflare without running
 * this code; only `/api/*` reaches it (see `run_worker_first` in wrangler.jsonc):
 * `/api/sync/*` is the sync API, `/api/ai/*` the proxy to the Claude relay (and speech to text),
 * `/api/capture` adds items from Claude Code, `/api/pages/*` serves the pages sent with them,
 * `/api/feed` is the read-only feed for pergent, `/api/mcp` lets Claude Code search and read the notes.
 */
import { handleAi, type AiEnv } from './ai';
import { handleCapture } from './capture';
import { handleFeed, type FeedEnv } from './feed';
import { handleMcp } from './mcp';
import { handlePages } from './pages';
import { handleSync } from './sync';

interface Env extends AiEnv, FeedEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

/** Runs a handler; one that throws is logged and answers 500. */
async function guard(name: string, handle: () => Promise<Response>): Promise<Response> {
  try {
    return await handle();
  } catch (error) {
    console.error(`${name} failed`, error);
    return Response.json({ error: 'server error' }, { status: 500 });
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/sync/')) return guard('sync', () => handleSync(request, env));
    if (pathname.startsWith('/api/ai/')) return guard('ai', () => handleAi(request, env));
    if (pathname === '/api/capture') return guard('capture', () => handleCapture(request, env));
    if (pathname.startsWith('/api/pages/')) return guard('pages', () => handlePages(request, env));
    if (pathname === '/api/feed') return guard('feed', () => handleFeed(request, env));
    if (pathname === '/api/mcp') return guard('mcp', () => handleMcp(request, env));
    if (pathname.startsWith('/api/')) return Response.json({ error: 'not found' }, { status: 404 });
    return env.ASSETS.fetch(request);
  },
};
