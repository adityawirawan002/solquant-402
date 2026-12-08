/**
 * Local Node HTTP server for development and live smoke tests. Uses only
 * node:http; all business logic lives in src/app.mjs.
 */

import { createServer } from 'node:http';
import { handleRequest } from './app.mjs';

const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || '127.0.0.1';

const server = createServer(async (req, res) => {
  const started = Date.now();
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || `${host}:${port}`}`);
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (Array.isArray(value)) headers.set(key, value.join(', '));
      else if (value !== undefined) headers.set(key, value);
    }
    const request = new Request(url, { method: req.method || 'GET', headers });
    const response = await handleRequest(request, process.env, {});
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    const body = Buffer.from(await response.arrayBuffer());
    res.end(body);
    console.log(`${req.method} ${url.pathname}${url.search} -> ${response.status} (${Date.now() - started}ms)`);
  } catch (error) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, error: error?.message || 'Internal error' }));
    console.error('request failed', error);
  }
});

server.listen(port, host, () => {
  console.log(`SOLQUANT-402 listening on http://${host}:${port}`);
});
