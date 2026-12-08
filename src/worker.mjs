/**
 * Cloudflare Workers entry point. Exports only `fetch`; the build script
 * inlines every local import into dist/worker.mjs.
 */

import { handleRequest } from './app.mjs';

export default {
  async fetch(request, env, ctx) {
    return handleRequest(request, env, { ctx });
  }
};
