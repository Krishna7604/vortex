#!/usr/bin/env node
// Vortex Learn checker: `node docs/learn/check.mjs` (from the repo root or anywhere).
// 1. Every <figure class="code" data-file data-start> excerpt must match the source file line for line
//    (whitespace-trimmed), so the docs never show code that isn't there.
// 2. Every .flow JSON must parse, and each step's from/to must name a lane.
// 3. Every chapter in assets/chapters.js with a file must exist; every page must load the shared assets.
// Exit code 1 on any problem.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');
const problems = [];
const pages = readdirSync(here).filter((f) => f.endsWith('.html') && !f.startsWith('_'));

const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
let figures = 0, flows = 0;

for (const page of pages) {
  const html = readFileSync(join(here, page), 'utf8');
  if (!html.includes('assets/learn.js') || !html.includes('assets/chapters.js')) problems.push(`${page}: must load assets/chapters.js and assets/learn.js`);

  for (const m of html.matchAll(/<figure class="code"([^>]*)>\s*<script type="text\/x-code">([\s\S]*?)<\/script>([\s\S]*?)<\/figure>/g)) {
    const attrs = m[1];
    const file = /data-file="([^"]+)"/.exec(attrs)?.[1];
    const start = Number(/data-start="(\d+)"/.exec(attrs)?.[1]);
    if (!file || !start) continue; // illustrative snippet, not tied to a file
    figures++;
    const path = join(repo, file);
    if (!existsSync(path)) { problems.push(`${page}: ${file} does not exist`); continue; }
    const src = readFileSync(path, 'utf8').split('\n');
    const lines = m[2].replace(/^\n/, '').replace(/\s+$/, '').split('\n');
    lines.forEach((l, i) => {
      const want = (src[start - 1 + i] ?? '<end of file>').trim();
      if (l.trim() !== want) problems.push(`${page}: ${file}:${start + i}\n    page:   ${l.trim()}\n    source: ${want}`);
    });
    for (const n of m[3].matchAll(/data-line="(\d+)"/g)) {
      const ln = Number(n[1]);
      if (ln < start || ln >= start + lines.length) problems.push(`${page}: ${file} note on line ${ln} is outside the excerpt ${start}-${start + lines.length - 1}`);
    }
  }

  for (const m of html.matchAll(/<div class="flow"[^>]*>\s*<script type="application\/json">([\s\S]*?)<\/script>/g)) {
    flows++;
    let data;
    try { data = JSON.parse(m[1]); } catch (e) { problems.push(`${page}: flow JSON: ${e.message}`); continue; }
    const lanes = new Set((data.lanes || []).map((l) => l.id));
    (data.steps || []).forEach((s, i) => {
      if (s.divider) return;
      for (const k of ['from', 'to']) if (s[k] !== undefined && !lanes.has(s[k])) problems.push(`${page}: flow "${data.title}" step ${i + 1}: unknown lane "${s[k]}"`);
    });
  }
}

const chaptersSrc = readFileSync(join(here, 'assets/chapters.js'), 'utf8');
for (const m of chaptersSrc.matchAll(/file: '([^']+)'/g)) if (!existsSync(join(here, m[1]))) problems.push(`chapters.js: ${m[1]} does not exist`);
for (const p of pages) if (!chaptersSrc.includes(`'${p}'`)) problems.push(`${p}: not listed in assets/chapters.js`);

if (problems.length) {
  console.error(`✗ ${problems.length} problem(s):\n` + problems.map((p) => '  - ' + p).join('\n'));
  process.exit(1);
}
console.log(`✓ ${pages.length} pages, ${figures} code excerpts match the source, ${flows} flows valid`);
void decode;
