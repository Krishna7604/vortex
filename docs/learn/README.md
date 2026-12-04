# Vortex Learn: interactive chapters

A small static site that records **what we built in Vortex, phase by phase, and how each part works**:
the request, what was built, the problem, internals, real code line by line, step-through data flows,
trade-offs and the decisions. Open `index.html` in a browser. No build step, no server, no external
assets (works from `file://`).

```
docs/learn/
  index.html                  the map: whole system, timeline, glossary
  NN-<slug>.html              one chapter per build phase / plan
  _template.html              copy this for a new chapter
  assets/chapters.js          THE chapter list (sidebar, pager, timeline)
  assets/learn.js             shared components
  assets/learn.css            shared styles (light + dark)
  check.mjs                   node docs/learn/check.mjs: code excerpts match source, flows valid
```

## Adding a chapter (do this after every build step)

1. Copy `_template.html` to `NN-<slug>.html` and set `data-chapter` on `<body>` to the chapter id.
2. Add (or update) the entry in `assets/chapters.js` (`status: 'done'`, `file`, `date`, `summary`).
   Move the matching `status: 'next'` entry if there is one.
3. Add the chapter to the timeline on `index.html`, and new terms to its glossary. Mark new boxes on the
   system map with class `new` only on the chapter page, not on the index.
4. Run `node docs/learn/check.mjs`. It fails if an excerpt doesn't match the source line for line.

Chapter shape (follow the `explain` approach: problem first, then internals, real code, flow, trade-offs):
eyebrow + title + lede + chips → **You asked** (the user's words) → TOC → **What was built** (+ stats,
live results) → Part 1… (problem, mental model, how it works, code walkthroughs, a flow) → trade-offs
and limits → related concepts → **Check yourself** → decisions → where to read more.

Rules: code excerpts are **real**, copied from the repo with the correct `data-start` line (the checker
enforces it); never include secrets, keys or the user's email; flows describe what the code actually does.

## Components

All are plain HTML; `learn.js` makes them interactive.

**Page shell**: `<main class="content">` inside `<body data-chapter="id">`; load `assets/chapters.js` then
`assets/learn.js` at the end. Sidebar, mobile menu, theme toggle, pager and read-ticks are added automatically.
`<nav class="toc" data-auto></nav>` fills with the page's `h2`s. `<h2><span class="part">Part 1</span>Title</h2>`
adds a small part label.

**Blocks**: `.ask` (the user's request, quoted), `.built > div > b + p` (what was built cards),
`.stats > .stat > b + span`, `.callout` (+ `.warn` `.good` `.bad` `.decision`, title in `<span class="t">`),
`.card`, `pre.plain` (diagram/ASCII), `.table-wrap > table`, `.chip` (+ `.good` `.warn` `.accent`).

**Tabs**: `<div class="tabs"><section data-tab="Before">…</section><section data-tab="After">…</section></div>`

**Check yourself**: `<details class="check"><summary>Question?</summary><div>Answer</div></details>`;
`<details class="more"><summary>Deeper</summary>…</details>` for optional depth.

**Code walkthrough** (click a ● line or “Walk through”):
```html
<figure class="code" data-file="src/modules/x/y.ts" data-start="42" data-lang="ts">
<script type="text/x-code">
  ...the exact source lines 42.. (common indentation is stripped for display)...
</script>
<ol class="notes">
  <li data-line="43">What line 43 does, <b>why</b> it's there, what breaks without it.</li>
</ol>
</figure>
```
`data-lang`: `ts` (default), `sql`, `json`, `text`. Omit `data-file`/`data-start` and set `data-title` for an
illustrative snippet (not checked). Code from another repo (e.g. MailMole) can't be checked: copy it exactly
and set `data-title` to its path and line, e.g. `mailmole-backend/src/…/vortex.client.ts:40`. Code inside `<script type="text/x-code">` needs no HTML escaping.

**Flow** (a step-through sequence diagram; click arrows, ← → keys, Play):
```html
<div class="flow">
<script type="application/json">
{ "title": "…", "subtitle": "…", "intro": "shown before step 1 (mini-markdown)",
  "lanes": [ {"id": "app", "label": "MailMole", "sub": "backend"}, {"id": "vx", "label": "Vortex"} ],
  "steps": [
    {"from": "app", "to": "vx", "label": "short arrow text", "title": "panel title",
     "note": "mini-markdown: `code`, **bold**, *em*, [link](url), blank line = paragraph",
     "payload": {"any": "json"} , "where": "file.ts:123", "kind": "call|return|event|note", "tone": "good|bad"},
    {"divider": "model step 1"},
    {"from": "vx", "to": "vx", "label": "a note on one lane", "span": 1.7}
  ] }
</script>
</div>
```
`kind` defaults to `call` (solid), `note` when `from === to`. `return` is dashed, `event` (streamed) dotted.
Keep `label` short (it's truncated on the arrow); put detail in `title`, `note`, `payload`. 3–6 lanes.

**System map** (click a box to read about it):
```html
<div class="map" data-hint="Click any box.">
  <div class="map-grid">
    <div class="map-label">Apps</div>
    <div class="map-row">
      <button class="node app">MailMole<small>client</small><span class="info"><p>Shown when clicked.</p></span></button>
    </div>
    <div class="map-arrow">▼ HTTPS + key</div>
  </div>
</div>
```
Node colours: `app` (violet), `core` (blue), `store` (teal), `ext` (orange); `new` outlines it green.

**Glossary filter**: `<input class="search" data-filter="#gloss">` + `<dl class="gloss" id="gloss"><dt>…</dt><dd>…</dd></dl>`.

A page can also carry its own small inline `<script>` for a one-off interactive (e.g. the idPath playground
in `11-s4-artifacts.html`).
