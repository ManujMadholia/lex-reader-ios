// Lex Reader review deck (MarginNote-style study): cards from the project go into a deck and come back on a
// spaced-repetition schedule. A card in the deck has `review: { due, ivl (days), ease, reps, lapses }` (see PROJECTS.md).
// Front / back: a card with a comment asks the comment and answers with the excerpt; an excerpt alone becomes a cloze
// (its key words blanked); a note alone answers with the cards under it in the outline.

const STOP = new Set('about above after again against because before being below between could doing during further having however itself myself other ought ourselves should their theirs themselves there these those through under until where which while whom would yours yourself yourselves within without whether shall'.split(' '));
const DAY = 864e5;

export function setupReview(ctx) {
  const { $, esc, now } = ctx;
  const el = $('#wsReview');
  const R = { on: false, cur: null, shown: false, done: 0 };
  const proj = () => ctx.project();
  const notes = () => proj()?.notes || [];
  const quoteOf = n => n.links?.find(l => l.quote)?.quote || n.quote || '';
  const deck = () => notes().filter(n => n.review);
  const isDue = n => !n.review.due || n.review.due <= new Date().toISOString();
  const dueList = () => deck().filter(isDue).sort((a, b) => (a.review.due || '').localeCompare(b.review.due || ''));
  const kidsOf = n => notes().filter(x => x.tree?.parent === n.id);
  const pageOf = n => n.links?.[0]?.page;

  function cloze(q) {
    const words = [...new Set(q.match(/[\p{L}][\p{L}'’-]{6,}/gu) || [])].filter(w => !STOP.has(w.toLowerCase()));
    const pick = words.sort((a, b) => b.length - a.length).slice(0, Math.min(3, Math.max(1, Math.round(words.length / 6))));
    let f = esc(q), b = esc(q);
    for (const w of pick) {
      const re = new RegExp(`(^|[^\\p{L}])(${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?![\\p{L}])`, 'u');
      f = f.replace(re, '$1<span class="cloze">［…］</span>'); b = b.replace(re, '$1<mark>$2</mark>');
    }
    return { f, b };
  }
  function faces(n) {
    const q = quoteOf(n), t = n.text || '';
    if (t && q) return { front: `<div class="rq">${ctx.fmtText(t)}</div>`, back: `<div class="rquote">${esc(q)}</div>` };
    if (q) { const c = cloze(q); return { front: `<div class="rquote">${c.f}</div>`, back: `<div class="rquote">${c.b}</div>` }; }
    const ks = kidsOf(n);
    return { front: `<div class="rq">${ctx.fmtText(t || 'Note')}</div>`,
      back: ks.length ? `<ul class="rkids">${ks.map(k => `<li>${esc(k.text || quoteOf(k))}</li>`).join('')}</ul>` : '<div class="muted">Recall what this note says, then rate yourself.</div>' };
  }

  // a small SM-2 style schedule: Again 10 minutes, then days that grow with each good answer
  function next(r, grade) {
    const o = { ...r, ease: r.ease || 2.5, ivl: r.ivl || 0, reps: r.reps || 0, lapses: r.lapses || 0 };
    if (grade === 0) { o.reps = 0; o.lapses++; o.ease = Math.max(1.3, o.ease - 0.2); o.ivl = 0; return { ...o, due: new Date(Date.now() + 10 * 60e3).toISOString() }; }
    if (grade === 1) { o.ivl = Math.max(1, o.ivl * 1.2); o.ease = Math.max(1.3, o.ease - 0.15); }
    if (grade === 2) o.ivl = o.reps === 0 ? 1 : o.reps === 1 ? 3 : o.ivl * o.ease;
    if (grade === 3) { o.ivl = o.reps === 0 ? 3 : Math.max(4, o.ivl * o.ease * 1.3); o.ease += 0.15; }
    o.ivl = Math.round(o.ivl * 10) / 10; o.reps++;
    return { ...o, due: new Date(Date.now() + o.ivl * DAY).toISOString() };
  }
  const span = d => (d < 1 / 24 ? '10 min' : d < 1 ? Math.round(d * 24) + ' h' : d < 30 ? Math.round(d) + ' d' : d < 365 ? Math.round(d / 30) + ' mo' : (d / 365).toFixed(1) + ' y');
  const whenText = iso => { const d = (new Date(iso) - Date.now()) / DAY; return d <= 0 ? 'now' : 'in ' + span(d); };

  function render() {
    if (!R.on) return;
    const p = proj();
    if (!p) { el.innerHTML = '<div class="tEmpty"><b>Review</b><p>Open a PDF or a project first.</p></div>'; return; }
    const all = deck(), due = dueList();
    const head = `<div class="rhead"><b>Review</b><span class="muted small">${due.length} due · ${all.length} in the deck</span><span class="grow"></span>
      <button data-r="addall" title="Put every excerpt and note card of this project in the deck">Add all cards</button>${all.length ? '<button data-r="anki" title="Save the deck as a text file Anki can import">Export for Anki</button>' : ''}</div>`;
    if (!all.length) {
      el.innerHTML = head + `<div class="tEmpty"><b>Your review deck is empty</b><p>Add cards with <b>+ Review</b> on a card, an outline row or a mind-map node, or add them all at once. Cards come back on a schedule: the better you know one, the longer until you see it again.</p></div>`;
      return;
    }
    if (!R.cur || !R.cur.review || !isDue(R.cur)) { R.cur = due[0] || null; R.shown = false; }
    const n = R.cur;
    if (!n) {
      const nextDue = all.map(x => x.review.due).sort()[0];
      el.innerHTML = head + `<div class="tEmpty"><b>All caught up</b><p>${R.done ? `You reviewed ${R.done} card${R.done === 1 ? '' : 's'}. ` : ''}The next card is due ${whenText(nextDue)}.</p></div>`;
      return;
    }
    const f = faces(n), r = n.review;
    const opts = [['Again', 0], ['Hard', 1], ['Good', 2], ['Easy', 3]].map(([l, g]) => `<button class="rg g${g}" data-g="${g}"><b>${l}</b><span>${span((new Date(next(r, g).due) - Date.now()) / DAY)}</span></button>`).join('');
    el.innerHTML = head + `<div class="rcard" style="--c:${n.color || '#fff176'}">
      <div class="rsrc">${pageOf(n) ? `<a data-r="page">p. ${pageOf(n)}</a>` : ''}${ctx.tagsOf(n).map(t => ` <span class="tag">#${esc(t)}</span>`).join('')}</div>
      <div class="rfront">${f.front}</div>
      ${R.shown ? `<div class="rsep"></div><div class="rback">${f.back}</div>` : ''}
    </div>
    <div class="rbtns">${R.shown ? opts : '<button class="accent rshow" data-r="show">Show answer <kbd>Space</kbd></button>'}</div>`;
  }
  el.addEventListener('click', e => {
    const b = e.target.closest('[data-r], [data-g]'); if (!b) return;
    const r = b.dataset.r;
    if (r === 'show') { R.shown = true; render(); return; }
    if (r === 'page' && R.cur) { ctx.goToSource(R.cur); return; }
    if (r === 'addall') {
      let k = 0;
      for (const n of notes()) if (n.card && !n.review && (n.text || quoteOf(n)) && n.card.kind !== 'heading') { n.review = { due: now(), ivl: 0, ease: 2.5, reps: 0, lapses: 0 }; k++; }
      ctx.changed(); ctx.status(k ? `Added ${k} card${k === 1 ? '' : 's'} to the review deck.` : 'Every card is already in the deck.'); badge(); render(); return;
    }
    if (r === 'anki') { exportAnki(); return; }
    if (b.dataset.g != null && R.cur) {
      R.cur.review = next(R.cur.review, +b.dataset.g); R.cur.modified = now(); R.done++;
      R.cur = null; R.shown = false; ctx.changed(); badge(); render();
    }
  });
  addEventListener('keydown', e => {
    if (!R.on || e.target.closest?.('input, textarea')) return;
    if (e.key === ' ' && !R.shown && R.cur) { e.preventDefault(); R.shown = true; render(); }
    else if (R.shown && /^[1-4]$/.test(e.key)) { el.querySelector(`[data-g="${+e.key - 1}"]`)?.click(); }
  });
  async function exportAnki() {
    const p = proj(); const clean = s => String(s || '').replace(/[\t\r\n]+/g, ' ').trim();
    const rows = deck().map(n => {
      const q = quoteOf(n), t = n.text || '';
      const src = pageOf(n) ? ` (p. ${pageOf(n)})` : '';
      if (t && q) return [clean(t), clean(q) + src];
      if (q) { const c = cloze(q); return [clean(c.f.replace(/<[^>]+>/g, '')), clean(q) + src]; }
      return [clean(t), clean(kidsOf(n).map(k => k.text || quoteOf(k)).join(' · '))];
    }).map((r, i) => [...r, ctx.tagsOf(deck()[i]).join(' ')].join('\t'));
    const text = '#separator:tab\n#html:false\n#tags column:3\n' + rows.join('\n') + '\n';
    const name = ctx.bookTitle(p.name).replace(/[\\/:*?"<>|]+/g, ' ').trim() + ' - review deck.txt';
    try { const f = await ctx.api.saveText(ctx.savePath ? ctx.savePath(name) : name, text); if (f) ctx.status('Saved the deck for Anki: in Anki choose File › Import and pick ' + name); }
    catch (e) { ctx.status('Could not save the deck: ' + e.message); }
  }
  function badge() {
    const b = document.querySelector('#wsModes [data-mode="review"]'); if (!b) return;
    const k = proj() ? dueList().length : 0;
    b.innerHTML = 'Review' + (k ? ` <span class="rbadge">${k}</span>` : '');
  }
  return {
    show(on) { R.on = on; el.classList.toggle('hidden', !on); if (on) { R.done = 0; render(); } },
    render, badge,
  };
}
