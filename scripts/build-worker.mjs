#!/usr/bin/env node
/**
 * Zero-dependency bundler for the Cloudflare Worker.
 *
 * Resolves the local `src/**` import graph from src/worker.mjs and emits a
 * deterministic single-file ESM bundle at dist/worker.mjs. Strategy: flat
 * concatenation in dependency order with import/export syntax stripped, plus
 * a duplicate top-level declaration check. This is safe because every module
 * uses unique top-level names and has no top-level side effects other than
 * Object.freeze of local constants.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const entry = resolve(root, 'src/worker.mjs');
const outFile = resolve(root, 'dist/worker.mjs');

const IMPORT_RE = /^import\s+[\s\S]*?\sfrom\s+['"](\.{1,2}\/[^'"]+)['"];?[ \t]*$/gm;
const SIDE_EFFECT_IMPORT_RE = /^import\s+['"](\.{1,2}\/[^'"]+)['"];?[ \t]*$/gm;
const EXPORT_LIST_RE = /^export\s*\{[^}]*\}\s*;?[ \t]*$/gm;
const EXPORT_DEFAULT_RE = /^export\s+default\s+/gm;
const EXPORT_DECL_RE = /^export\s+(?=(?:async\s+)?(?:const|let|var|function|class)\b)/gm;
const TOP_DECL_RE = /^(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm;

const modules = new Map();
const order = [];
const visiting = new Set();

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

async function collect(file) {
  if (modules.has(file)) return;
  if (visiting.has(file)) throw new Error(`Circular import detected at ${relative(root, file)}`);
  visiting.add(file);
  let source;
  try {
    source = await readFile(file, 'utf8');
  } catch (error) {
    throw new Error(`Cannot read ${relative(root, file)}: ${error.message}`);
  }
  const code = stripComments(source);
  if (/\bimport\s*\(/.test(code)) {
    throw new Error(`${relative(root, file)} contains a dynamic import(); Workers bundle must be static`);
  }
  if (/\bfrom\s+['"]node:/.test(code) || /\brequire\s*\(/.test(code)) {
    throw new Error(`${relative(root, file)} uses a Node built-in; Workers bundle must be Web-standard`);
  }
  const deps = [];
  for (const match of source.matchAll(IMPORT_RE)) deps.push(match[1]);
  for (const match of source.matchAll(SIDE_EFFECT_IMPORT_RE)) deps.push(match[1]);
  for (const spec of deps) {
    if (!spec.startsWith('.')) throw new Error(`${relative(root, file)} imports non-local module ${spec}`);
    const dep = resolve(dirname(file), spec);
    if (!dep.startsWith(root + sep)) throw new Error(`Import escapes src/: ${spec}`);
    await collect(dep);
  }
  visiting.delete(file);
  modules.set(file, source);
  order.push(file);
}

function transform(source) {
  let out = source.replace(IMPORT_RE, '').replace(SIDE_EFFECT_IMPORT_RE, '');
  out = out.replace(EXPORT_LIST_RE, '');
  out = out.replace(EXPORT_DEFAULT_RE, 'const __workerDefault = ');
  out = out.replace(EXPORT_DECL_RE, '');
  return out.trim();
}

await collect(entry);

const seen = new Map();
const parts = [];
for (const file of order) {
  const id = relative(root, file).split(sep).join('/');
  const body = transform(modules.get(file));
  for (const match of body.matchAll(TOP_DECL_RE)) {
    const name = match[1];
    if (seen.has(name)) {
      throw new Error(`Top-level name collision "${name}" in ${id} (already declared in ${seen.get(name)})`);
    }
    seen.set(name, id);
  }
  parts.push(`// ─── ${id} ───\n${body}\n`);
}

const header = `/**
 * SOLQUANT-402 — generated Cloudflare Worker bundle. DO NOT EDIT.
 * Source: src/**  |  Build: npm run build:worker
 * Zero runtime dependencies; zero node: imports; zero dynamic import().
 */
`;
const bundle = `${header}${parts.join('\n')}\nexport default __workerDefault;\n`;

const stripped = stripComments(bundle)
  .replace(/`(?:\\[\s\S]|[^`\\])*`/g, '``')
  .replace(/'(?:\\[\s\S]|[^'\\\n])*'/g, "''")
  .replace(/"(?:\\[\s\S]|[^"\\\n])*"/g, '""');
const leftovers = stripped.split('\n').filter((line) => /^\s*(import|export)\s/.test(line));
const allowed = leftovers.filter((line) => /^export\s+default\s+__workerDefault;$/.test(line.trim()));
if (leftovers.length !== allowed.length) {
  throw new Error(`Module syntax remains after bundling:\n${leftovers.join('\n')}`);
}
if (/\bfrom\s+['"][^./]/.test(stripped)) throw new Error('Bare module specifier remains in bundle');

await mkdir(dirname(outFile), { recursive: true });
await writeFile(outFile, bundle, 'utf8');

console.log(
  JSON.stringify(
    {
      out: relative(root, outFile),
      bytes: Buffer.byteLength(bundle),
      modules: order.map((f) => relative(root, f).split(sep).join('/')),
      exportsFetch: /export\s+default\s+__workerDefault;/.test(bundle) && /\basync\s+fetch\s*\(/.test(bundle)
    },
    null,
    2
  )
);
