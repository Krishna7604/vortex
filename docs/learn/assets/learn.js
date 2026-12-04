// Vortex Learn: shared behaviour for every chapter. Plain JS, no dependencies, works from file://.
// Components (markup documented in docs/learn/README.md):
//   page shell (sidebar, mobile bar, pager, auto TOC) · .tabs · .flow (sequence stepper)
//   figure.code (line-by-line walkthrough) · .map (clickable system map) · glossary filter
(function () {
  'use strict';

  const CHAPTERS = (window.VORTEX_CHAPTERS || []).filter(Boolean);
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode: ignore */ } },
  };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Tiny markdown for JSON-held text: `code`, **bold**, *em*, [text](url), blank line = new paragraph.
  const md = (s) => String(s || '').split(/\n{2,}/).map((p) => '<p>' + esc(p)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(])\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\n/g, '<br>') + '</p>').join('');
  const el = (tag, attrs, html) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (v !== undefined && v !== null) n.setAttribute(k, v); }
    if (html !== undefined) n.innerHTML = html;
    return n;
  };
  const SVG = 'http://www.w3.org/2000/svg';
  const sv = (tag, attrs, text) => {
    const n = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, v);
    if (text !== undefined) n.textContent = text;
    return n;
  };

  /* ---------------- theme ---------------- */
  const THEMES = ['auto', 'light', 'dark'];
  function applyTheme(t) {
    if (t === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', t);
  }
  applyTheme(store.get('vortex-learn-theme', 'auto'));

  /* ---------------- shell ---------------- */
  function shell() {
    const content = document.querySelector('main.content');
    if (!content) return;
    const current = document.body.dataset.chapter || '';
    const read = new Set(store.get('vortex-learn-read', []));

    const layout = el('div', { class: 'layout' });
    const side = el('aside', { class: 'sidebar', id: 'sidebar', 'aria-label': 'Chapters' });
    side.appendChild(el('a', { class: 'brand', href: 'index.html' },
      '<span class="brand-mark" aria-hidden="true"></span><span><b>Vortex Learn</b><small>what we built, and why</small></span>'));
    for (const c of CHAPTERS) {
      if (c.group) { side.appendChild(el('div', { class: 'nav-group' }, esc(c.group))); continue; }
      const isNext = c.status === 'next' || !c.file;
      const tick = isNext ? 'soon' : read.has(c.id) ? '✓' : '';
      const a = el(isNext ? 'span' : 'a', {
        class: 'nav-item' + (isNext ? ' is-next' : ''), href: isNext ? null : c.file,
        'aria-current': c.id === current ? 'page' : null, title: c.summary || '',
      }, `<span class="n">${esc(c.num || '')}</span><span>${esc(c.title)}</span><span class="tick">${tick}</span>`);
      side.appendChild(a);
    }
    const foot = el('div', { class: 'sidebar-foot' });
    const themeBtn = el('button', { class: 'btn', type: 'button' });
    const label = () => { themeBtn.textContent = 'Theme: ' + store.get('vortex-learn-theme', 'auto'); };
    themeBtn.addEventListener('click', () => {
      const t = THEMES[(THEMES.indexOf(store.get('vortex-learn-theme', 'auto')) + 1) % THEMES.length];
      store.set('vortex-learn-theme', t); applyTheme(t); label();
    });
    label();
    foot.appendChild(themeBtn);
    side.appendChild(foot);

    const main = el('div', { class: 'main' });
    const bar = el('div', { class: 'mobile-bar' });
    const menu = el('button', { class: 'btn', type: 'button', 'aria-controls': 'sidebar', 'aria-expanded': 'false' }, '☰ Chapters');
    menu.addEventListener('click', () => {
      const open = document.body.classList.toggle('nav-open');
      menu.setAttribute('aria-expanded', String(open));
    });
    bar.appendChild(menu);
    bar.appendChild(el('b', {}, 'Vortex Learn'));
    document.addEventListener('click', (e) => {
      if (document.body.classList.contains('nav-open') && !side.contains(e.target) && !menu.contains(e.target)) {
        document.body.classList.remove('nav-open'); menu.setAttribute('aria-expanded', 'false');
      }
    });

    content.parentNode.insertBefore(layout, content);
    layout.appendChild(side);
    layout.appendChild(main);
    main.appendChild(bar);
    main.appendChild(content);

    // auto TOC from h2s
    const toc = content.querySelector('nav.toc[data-auto]');
    const heads = [...content.querySelectorAll('h2')];
    heads.forEach((h, i) => { if (!h.id) h.id = 's' + (i + 1) + '-' + h.textContent.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40); });
    if (toc && heads.length) {
      toc.innerHTML = '<b>On this page</b><ol>' + heads.map((h) => {
        const part = h.querySelector('.part');
        const text = [...h.childNodes].filter((n) => n !== part).map((n) => n.textContent).join('').trim();
        return `<li><a href="#${h.id}">${esc(text)}</a></li>`;
      }).join('') + '</ol>';
    }

    // pager
    const pages = CHAPTERS.filter((c) => !c.group && c.file && c.status !== 'next');
    const idx = pages.findIndex((c) => c.id === current);
    if (idx >= 0 && !content.querySelector('.pager')) {
      const pager = el('nav', { class: 'pager', 'aria-label': 'Previous and next chapter' });
      const prev = pages[idx - 1], next = pages[idx + 1];
      if (prev) pager.appendChild(el('a', { href: prev.file }, `<small>← Previous</small>${esc(prev.title)}`));
      if (next) pager.appendChild(el('a', { href: next.file, class: 'nx' }, `<small>Next →</small>${esc(next.title)}`));
      content.appendChild(pager);
    }

    // mark as read once the reader reaches the end
    if (current) {
      const mark = () => {
        if (window.innerHeight + window.scrollY >= document.body.scrollHeight - 400) {
          read.add(current); store.set('vortex-learn-read', [...read]);
          const t = side.querySelector('[aria-current="page"] .tick'); if (t && !t.textContent) t.textContent = '✓';
          window.removeEventListener('scroll', mark);
        }
      };
      window.addEventListener('scroll', mark, { passive: true });
    }
  }

  /* ---------------- tabs ---------------- */
  function tabs(root, n) {
    const panels = [...root.children].filter((c) => c.matches('[data-tab]'));
    const list = el('div', { class: 'tab-list', role: 'tablist' });
    const btns = panels.map((p, i) => {
      const id = `tabs${n}-${i}`;
      p.id = id + '-p'; p.classList.add('tab-panel'); p.setAttribute('role', 'tabpanel');
      const b = el('button', { class: 'tab-btn', role: 'tab', type: 'button', 'aria-controls': p.id, id }, esc(p.dataset.tab));
      p.setAttribute('aria-labelledby', id);
      b.addEventListener('click', () => select(i));
      b.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          const j = (i + (e.key === 'ArrowRight' ? 1 : -1) + panels.length) % panels.length; select(j); btns[j].focus();
        }
      });
      list.appendChild(b);
      return b;
    });
    function select(i) {
      panels.forEach((p, j) => { p.hidden = j !== i; btns[j].setAttribute('aria-selected', String(j === i)); btns[j].tabIndex = j === i ? 0 : -1; });
    }
    root.insertBefore(list, root.firstChild);
    select(0);
  }

  /* ---------------- flow: a clickable, steppable sequence diagram ---------------- */
  function flow(root) {
    const src = root.querySelector('script[type="application/json"]');
    if (!src) return;
    let data;
    try { data = JSON.parse(src.textContent); } catch (e) { root.innerHTML = '<p class="callout bad">Flow JSON error: ' + esc(e.message) + '</p>'; return; }
    const lanes = data.lanes || [];
    const rows = data.steps || [];
    const steps = rows.filter((r) => !r.divider);
    const laneIx = Object.fromEntries(lanes.map((l, i) => [l.id, i]));
    const LW = data.laneWidth || (lanes.length > 5 ? 148 : 170);
    const LEFT = 40, TOP = 56, ROW = 42, DIV = 30;
    const W = LEFT + lanes.length * LW + 10;
    const cx = (id) => LEFT + LW * ((laneIx[id] ?? 0) + 0.5);
    let H = TOP + 10;
    rows.forEach((r) => { H += r.divider ? DIV : ROW; });
    H += 8;

    root.innerHTML = '';
    const head = el('div', { class: 'flow-head' });
    head.appendChild(el('div', { class: 'flow-title' }, esc(data.title || root.dataset.title || 'Flow') + (data.subtitle ? `<small>${esc(data.subtitle)}</small>` : '')));
    const ctl = el('div', { class: 'flow-ctl' });
    const bFirst = el('button', { class: 'btn', type: 'button', title: 'Back to overview', 'aria-label': 'Back to overview' }, '⟲');
    const bPrev = el('button', { class: 'btn', type: 'button', 'aria-label': 'Previous step' }, '◀');
    const count = el('span', { class: 'flow-count', 'aria-live': 'polite' });
    const bNext = el('button', { class: 'btn primary', type: 'button', 'aria-label': 'Next step' }, 'Next ▶');
    const bPlay = el('button', { class: 'btn', type: 'button', 'aria-label': 'Play all steps' }, '▶▶ Play');
    [bFirst, bPrev, count, bNext, bPlay].forEach((b) => ctl.appendChild(b));
    head.appendChild(ctl);
    root.appendChild(head);

    const canvas = el('div', { class: 'flow-canvas' });
    const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': data.title || 'sequence diagram' });
    // fit the column on desktop; below 80% of natural size, scroll sideways instead of shrinking text
    svg.style.cssText = `width:100%;max-width:${W}px;min-width:${Math.round(W * 0.8)}px;height:auto`;
    canvas.appendChild(svg);
    root.appendChild(canvas);
    const panel = el('div', { class: 'flow-panel', 'aria-live': 'polite' });
    root.appendChild(panel);
    root.appendChild(el('div', { class: 'flow-legend' },
      '<span>request / call</span><span class="l-return">reply</span><span class="l-event">streamed event</span><span style="margin-left:auto">click any arrow · ← → keys</span>'));

    // lanes
    const laneHeads = lanes.map((l) => {
      const x = cx(l.id);
      svg.appendChild(sv('line', { class: 'lane-line', x1: x, x2: x, y1: TOP - 4, y2: H - 4 }));
      const g = sv('g', { class: 'lane-head' });
      g.appendChild(sv('rect', { x: x - LW / 2 + 8, y: 6, width: LW - 16, height: 40, rx: 8 }));
      g.appendChild(sv('text', { x, y: l.sub ? 23 : 30, 'text-anchor': 'middle' }, l.label));
      if (l.sub) g.appendChild(sv('text', { class: 'sub', x, y: 37, 'text-anchor': 'middle' }, l.sub));
      svg.appendChild(g);
      return g;
    });

    const fit = (text, px) => { const max = Math.max(6, Math.floor(px / 6.4)); return text.length > max ? text.slice(0, max - 1) + '…' : text; };
    const groups = [];
    let y = TOP + 10, n = 0;
    rows.forEach((r) => {
      if (r.divider) {
        const g = sv('g', { class: 'divider' });
        const yy = y + DIV / 2;
        g.appendChild(sv('line', { x1: LEFT - 30, x2: W - 6, y1: yy, y2: yy }));
        const label = String(r.divider);
        g.appendChild(sv('rect', { x: W / 2 - label.length * 3.6 - 10, y: yy - 9, width: label.length * 7.2 + 20, height: 18, rx: 9 }));
        g.appendChild(sv('text', { x: W / 2, y: yy + 4, 'text-anchor': 'middle' }, label));
        svg.appendChild(g);
        y += DIV;
        return;
      }
      const i = n++;
      const kind = r.kind || (r.from === r.to ? 'note' : 'call');
      const g = sv('g', { class: `step ${kind} ${r.tone || ''}`, tabindex: '-1', 'data-i': i });
      const yy = y + ROW / 2 + 6;
      const x1 = cx(r.from), x2 = cx(r.to || r.from);
      if (kind === 'note' || x1 === x2) {
        const w = Math.min(LW * (r.span || 1.7) - 18, 380);
        g.appendChild(sv('rect', { class: 'box', x: x1 - w / 2, y: yy - 15, width: w, height: 26, rx: 6 }));
        g.appendChild(sv('text', { x: x1, y: yy + 2, 'text-anchor': 'middle' }, fit(r.label || '', w - 12)));
      } else {
        const dir = x2 > x1 ? 1 : -1;
        g.appendChild(sv('line', { class: 'hit', x1, x2, y1: yy, y2: yy }));
        g.appendChild(sv('line', { x1: x1 + dir * 4, x2: x2 - dir * 8, y1: yy, y2: yy }));
        g.appendChild(sv('path', { class: 'head', d: `M${x2 - dir * 2},${yy} l${-dir * 9},-5 v10 z` }));
        g.appendChild(sv('text', { x: (x1 + x2) / 2, y: yy - 7, 'text-anchor': 'middle' }, fit(r.label || '', Math.abs(x2 - x1) - 10)));
      }
      g.appendChild(sv('circle', { class: 'num', cx: 18, cy: yy - 2, r: 10 }));
      g.appendChild(sv('text', { class: 'numt', x: 18, y: yy + 1.5, 'text-anchor': 'middle' }, String(i + 1)));
      g.appendChild(sv('title', {}, r.title || r.label || ''));
      g.addEventListener('click', () => { stop(); go(i); });
      svg.appendChild(g);
      groups.push(g);
      y += ROW;
    });

    let at = -1, timer = null;
    const laneName = (id) => (lanes[laneIx[id]] || {}).label || id;
    function render() {
      groups.forEach((g, i) => {
        g.classList.toggle('active', i === at);
        g.classList.toggle('past', at >= 0 && i < at);
        g.classList.toggle('future', at >= 0 && i > at);
      });
      const s = steps[at];
      laneHeads.forEach((g, li) => g.classList.toggle('lane-on', !!s && (laneIx[s.from] === li || laneIx[s.to] === li)));
      count.textContent = at < 0 ? `${steps.length} steps` : `${at + 1} / ${steps.length}`;
      bPrev.disabled = at < 0; bFirst.disabled = at < 0; bNext.disabled = at >= steps.length - 1;
      if (!s) {
        panel.innerHTML = '<h5>Overview</h5>' + md(data.intro || 'Press **Next** to walk through it one step at a time, or click any arrow.');
        return;
      }
      const route = s.from === (s.to || s.from) ? laneName(s.from) : `${laneName(s.from)} → ${laneName(s.to)}`;
      const payload = s.payload === undefined ? '' :
        `<pre>${esc(typeof s.payload === 'string' ? s.payload : JSON.stringify(s.payload, null, 2))}</pre>`;
      panel.innerHTML = `<h5>${at + 1}. ${esc(s.title || s.label || '')} <span class="route">${esc(route)}</span></h5>` +
        md(s.note || '') + payload + (s.where ? `<div class="where">${esc(s.where)}</div>` : '');
      const g = groups[at];
      if (g && canvas.scrollWidth > canvas.clientWidth) {
        const box = g.getBBox(); canvas.scrollTo({ left: Math.max(0, box.x - 40), behavior: 'smooth' });
      }
    }
    function go(i) { at = Math.max(-1, Math.min(steps.length - 1, i)); render(); }
    function stop() { if (timer) { clearInterval(timer); timer = null; bPlay.textContent = '▶▶ Play'; } }
    bNext.addEventListener('click', () => { stop(); go(at + 1); });
    bPrev.addEventListener('click', () => { stop(); go(at - 1); });
    bFirst.addEventListener('click', () => { stop(); go(-1); });
    bPlay.addEventListener('click', () => {
      if (timer) return stop();
      if (at >= steps.length - 1) go(-1);
      bPlay.textContent = '❚❚ Pause';
      go(at + 1);
      timer = setInterval(() => { if (at >= steps.length - 1) stop(); else go(at + 1); }, data.speed || 2600);
    });
    root.tabIndex = 0;
    root.addEventListener('keydown', (e) => {
      if (e.target.closest('button') && e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      if (e.key === 'ArrowRight') { e.preventDefault(); stop(); go(at + 1); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); stop(); go(at - 1); }
    });
    render();
  }

  /* ---------------- code: line-by-line walkthrough ---------------- */
  const KW = /\b(const|let|var|function|return|if|else|for|while|of|in|await|async|new|class|extends|implements|interface|type|export|import|from|as|throw|try|catch|finally|private|public|readonly|static|this|null|undefined|true|false|typeof|instanceof|void|break|continue|switch|case|default|enum|SELECT|FROM|WHERE|INSERT|INTO|UPDATE|SET|ALTER|TABLE|ADD|COLUMN|TYPE|VALUE|CREATE|INDEX|PRIMARY|KEY|REFERENCES|NOT|NULL|ON|DELETE|CASCADE)\b/g;
  const escT = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  function highlight(line, lang) {
    if (lang === 'text' || lang === 'json') return escT(line);
    if (/^\s*(\/\*|\*|\*\/)/.test(line) && lang !== 'sql') return `<span class="tok-c">${escT(line)}</span>`;
    // split off a trailing // or -- comment (not inside a string: good enough for short excerpts)
    let code = line, comment = '';
    const m = lang === 'sql' ? line.match(/^(.*?)(--.*)$/) : line.match(/^((?:[^'"`/]|'[^']*'|"[^"]*"|`[^`]*`|\/(?!\/))*?)(\/\/.*)$/);
    if (m) { code = m[1]; comment = m[2]; }
    const parts = code.split(/('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)/);
    const out = parts.map((p, i) => {
      if (i % 2) return `<span class="tok-s">${escT(p)}</span>`;
      return escT(p).replace(KW, '<span class="tok-k">$1</span>').replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="tok-n">$1</span>');
    }).join('');
    return out + (comment ? `<span class="tok-c">${escT(comment)}</span>` : '');
  }
  function code(fig) {
    const src = fig.querySelector('script[type="text/x-code"]');
    if (!src) return;
    let text = src.textContent.replace(/^\n/, '').replace(/\s+$/, '');
    const lines = text.split('\n');
    const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
    const start = Number(fig.dataset.start || 1);
    const lang = fig.dataset.lang || 'ts';
    const notes = new Map([...fig.querySelectorAll('ol.notes > li')].map((li) => [Number(li.dataset.line), li.innerHTML]));
    const order = [...notes.keys()].sort((a, b) => a - b);

    const cap = el('figcaption');
    const file = fig.dataset.file;
    const label = file ? `<a href="../../${esc(file)}">${esc(file)}${fig.dataset.start ? ':' + start : ''}</a>` : esc(fig.dataset.title || 'code');
    cap.appendChild(el('span', {}, label + (fig.dataset.title && file ? ` <span style="color:#8f92a0">· ${esc(fig.dataset.title)}</span>` : '')));
    const walk = el('button', { class: 'btn', type: 'button' }, order.length ? `Walk through ${order.length} note${order.length === 1 ? '' : 's'} ▶` : '');
    if (order.length) cap.appendChild(walk);

    const body = el('div', { class: 'code-body' });
    const table = el('table');
    const rowsBy = new Map();
    lines.forEach((l, i) => {
      const n = start + i;
      const tr = el('tr', { class: notes.has(n) ? 'has-note' : null });
      tr.appendChild(el('td', { class: 'ln' }, String(n)));
      tr.appendChild(el('td', {}, highlight(l.slice(indent), lang) || ' '));
      if (notes.has(n)) tr.addEventListener('click', () => show(n));
      table.appendChild(tr);
      rowsBy.set(n, tr);
    });
    body.appendChild(table);
    const note = el('div', { class: 'code-note', 'aria-live': 'polite' },
      order.length ? '<span class="hint">Click a highlighted line number (●) to see what that line does and why, or press “Walk through”.</span>' : '');

    src.remove();
    fig.insertBefore(cap, fig.firstChild);
    fig.insertBefore(body, cap.nextSibling);
    if (order.length) fig.appendChild(note);

    let cur = -1;
    function show(n) {
      rowsBy.forEach((tr) => tr.classList.remove('on'));
      const tr = rowsBy.get(n); if (tr) tr.classList.add('on');
      cur = order.indexOf(n);
      note.innerHTML = `<b class="ln">line ${n}</b>${notes.get(n)}`;
      walk.textContent = cur < order.length - 1 ? `Next note (${cur + 2}/${order.length}) ▶` : 'Start over ⟲';
    }
    walk.addEventListener('click', () => show(order[(cur + 1) % order.length]));
  }

  /* ---------------- map: clickable components ---------------- */
  function map(root) {
    const info = el('div', { class: 'map-info', 'aria-live': 'polite' }, md(root.dataset.hint || 'Click any box to see what it does.'));
    root.appendChild(info);
    const nodes = [...root.querySelectorAll('.node')];
    nodes.forEach((n) => {
      n.setAttribute('type', 'button');
      n.setAttribute('aria-pressed', 'false');
      n.addEventListener('click', () => {
        nodes.forEach((m) => m.setAttribute('aria-pressed', String(m === n)));
        const title = n.cloneNode(true); title.querySelectorAll('.info, small').forEach((x) => x.remove());
        const body = n.querySelector('.info');
        info.innerHTML = `<h5>${esc(title.textContent.trim())}</h5>` + (body ? body.innerHTML : '');
      });
    });
  }

  /* ---------------- glossary filter ---------------- */
  function filter(input) {
    const dl = document.querySelector(input.dataset.filter);
    if (!dl) return;
    input.addEventListener('input', () => {
      const q = input.value.trim().toLowerCase();
      [...dl.querySelectorAll('dt')].forEach((dt) => {
        const dd = dt.nextElementSibling;
        const hit = !q || (dt.textContent + ' ' + (dd ? dd.textContent : '')).toLowerCase().includes(q);
        dt.classList.toggle('hide', !hit); if (dd) dd.classList.toggle('hide', !hit);
      });
    });
  }

  function init() {
    shell();
    document.querySelectorAll('.tabs').forEach((t, i) => tabs(t, i));
    document.querySelectorAll('.flow').forEach(flow);
    document.querySelectorAll('figure.code').forEach(code);
    document.querySelectorAll('.map').forEach(map);
    document.querySelectorAll('input.search[data-filter]').forEach(filter);
    if (location.hash) { const t = document.getElementById(location.hash.slice(1)); if (t) t.scrollIntoView(); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
