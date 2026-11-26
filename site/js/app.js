import * as G from './game.js';
import { t, setLang, lang, LANGS, detectLang, formatDate } from './i18n.js';
import { load, save } from './storage.js';
import { drawChart, playerStyle, isAlt } from './chart.js';
import { icon, logo } from './icons.js';

const data = load();
setLang(data.settings.lang || detectLang());
applyTheme();

const $app = document.getElementById('app');
const $dlg = document.getElementById('dlg');
const $toast = document.getElementById('toast');

let draft = null; // setup form state
let chartFocus = null; // highlighted player in the chart
let lastRouteKey = '';
let pendingFocus = null;
let dlg = null; // open dialog spec
let rowEdit = null; // { p, kind: 'bid' | 'cloud' }: inline editor open on a player row while playing

// ---------- helpers ----------

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (n) => new Intl.NumberFormat(lang()).format(n).replace('-', '−');
const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `−${fmt(Math.abs(n))}` : '0');
const sum = (xs) => xs.reduce((a, b) => a + (b ?? 0), 0);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const swatch = (p) => `<span class="swatch${isAlt(p) ? ' alt' : ''}" style="${playerStyle(p)}" aria-hidden="true"></span>`;

let warnedStorage = false;
function persist() {
  if (!save(data) && !warnedStorage) {
    warnedStorage = true;
    toast('Storage unavailable: this game will not be kept after closing.', { error: true });
  }
}

function findGame(id) {
  if (data.current && data.current.id === id) return data.current;
  return data.history.find((g) => g.id === id) || null;
}

function rankMap(scores) {
  const out = [];
  for (const e of G.ranking(scores)) out[e.player] = e.rank;
  return out;
}

function recentPlayers() {
  const seen = new Map();
  for (const g of [data.current, ...data.history]) {
    // While editing a game, its own (possibly misspelt) names are not suggestions.
    if (!g || (draft && draft.editingId === g.id)) continue;
    for (const p of g.players) {
      const k = p.name.toLocaleLowerCase();
      if (!seen.has(k)) seen.set(k, p.name);
    }
  }
  return [...seen.values()];
}

function applyTheme() {
  const th = data.settings.theme;
  const root = document.documentElement;
  if (th === 'light' || th === 'dark') root.dataset.theme = th;
  else delete root.dataset.theme;
}

// ---------- routing ----------

function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'setup') return { name: 'setup' };
  if (parts[0] === 'play') return { name: 'play', tab: parts[1] || 'round' };
  if (parts[0] === 'game' && parts[1]) return { name: 'result', id: parts[1], tab: parts[2] || 'board' };
  return { name: 'home' };
}

function go(path, replace = false) {
  const h = `#/${path}`;
  if (replace) {
    history.replaceState(null, '', h);
    render();
  } else if (location.hash !== h) {
    location.hash = h;
  } else {
    render();
  }
}

function render() {
  const route = parseRoute();
  if (route.name === 'play' && !data.current) return go('', true);
  if (route.name === 'play' && G.isFinished(data.current)) return finishGame(data.current, { silent: true });
  if (route.name === 'result' && !data.history.some((g) => g.id === route.id)) return go('', true);
  if (route.name === 'setup' && !draft) draft = newDraft();

  const views = { home: viewHome, setup: viewSetup, play: viewPlay, result: viewResult };
  const active = document.activeElement;
  const key = pendingFocus || (active && $app.contains(active) ? active.dataset.key : null);
  pendingFocus = null;

  document.body.dataset.view = route.name;
  $app.innerHTML = views[route.name](route);

  const routeKey = `${route.name}/${route.tab || ''}/${route.id || ''}`;
  if (routeKey !== lastRouteKey) {
    window.scrollTo(0, 0);
    if (lastRouteKey) hideToast();
    lastRouteKey = routeKey;
  } else if (key) {
    const el = $app.querySelector(`[data-key="${CSS.escape(key)}"]`);
    if (el && !el.disabled) el.focus({ preventScroll: true });
  }
  drawCharts();
  updateTitle(route);
  updateWakeLock();
}

function drawCharts() {
  $app.querySelectorAll('[data-chart]').forEach((el) => {
    const g = findGame(el.dataset.chart);
    if (g) drawChart(el, g, { focus: chartFocus });
  });
}

function updateTitle(route) {
  let title = 'Wizz · Wizard score keeper';
  if (route.name === 'play' && data.current) {
    title = `${t('roundOfShort', { r: data.current.rounds.length + 1, n: G.totalRounds(data.current) })} · Wizz`;
  } else if (route.name === 'setup') title = `${t('setupTitle')} · Wizz`;
  else if (route.name === 'result') title = `${t('gameOver')} · Wizz`;
  document.title = title;
}

// ---------- shared components ----------

function topbar({ title, sub = '', menu = '', back = '#/' }) {
  return `<header class="topbar">
    <a class="icon-btn" href="${back}" aria-label="${esc(back === '#/' ? t('home') : t('back'))}">${icon('back')}</a>
    <div class="topbar-title"><h1>${esc(title)}</h1>${sub}</div>
    ${menu || '<span class="icon-btn-spacer"></span>'}
  </header>`;
}

function stepper({ action, value, min, max, label, key, display, attrs = '' }) {
  return `<div class="stepper" role="group" aria-label="${esc(label)}">
    <button type="button" class="step-btn" data-action="${action}" data-d="-1" ${attrs} ${value == null || value <= min ? 'disabled' : ''} aria-label="${esc(label)} −1" data-key="${key}-dec">${icon('minus')}</button>
    <output class="step-val">${display ?? (value == null ? '–' : value)}</output>
    <button type="button" class="step-btn" data-action="${action}" data-d="1" ${attrs} ${value != null && value >= max ? 'disabled' : ''} aria-label="${esc(label)} +1" data-key="${key}-inc">${icon('plus')}</button>
  </div>`;
}

/** Number chips 0..max for quick taps; falls back to a stepper for big hands. */
function numberPicker(kind, p, value, max, { forbidden = null, label }) {
  if (max > 12) {
    return stepper({ action: kind, value, min: 0, max, label, key: `${kind}-${p}`, attrs: `data-p="${p}"` });
  }
  let s = `<div class="chips" role="group" aria-label="${esc(label)}">`;
  for (let v = 0; v <= max; v++) {
    const on = value === v;
    const no = forbidden === v;
    s += `<button type="button" class="chip${on ? ' on' : ''}${no ? ' forbidden' : ''}" aria-pressed="${on}" ${no ? 'disabled' : ''} data-action="${kind}" data-p="${p}" data-v="${v}" data-key="${kind}-${p}-${v}">${v}</button>`;
  }
  return `${s}</div>`;
}

function cloudButton(action, p, adj, name, bid) {
  const label = adj ? `${bid}→${bid + adj}` : '±1';
  return `<button type="button" class="cloud-btn${adj ? ' on' : ''}" data-action="${action}" data-p="${p}" aria-pressed="${!!adj}" aria-label="${esc(t('cloudLabel', { name }))}" data-key="${action}-${p}">${icon('cloud')}<span>${label}</span></button>`;
}

// ---------- home ----------

function viewHome() {
  const cur = data.current;
  let resume = '';
  if (cur) {
    const total = G.totalRounds(cur);
    resume = `<section class="card resume">
      <div class="resume-main">
        <p class="eyebrow">${t('inProgress')}</p>
        <p class="resume-title">${t('roundOfShort', { r: Math.min(cur.rounds.length + 1, total), n: total })}</p>
        <p class="muted small clamp">${esc(G.activePlayers(cur).map((p) => cur.players[p].name).join(', '))}</p>
      </div>
      <button class="btn primary" data-action="continue">${t('continueGame')}</button>
    </section>`;
  }
  const hist = data.history.length
    ? `<ul class="hist-list">${data.history.map(histItem).join('')}</ul>`
    : `<p class="empty">${t('noHistory')}</p>`;
  const langOpts = Object.entries(LANGS)
    .map(([code, d]) => `<option value="${code}"${code === lang() ? ' selected' : ''}>${d.langName}</option>`)
    .join('');
  const themeOpts = ['auto', 'light', 'dark']
    .map((v) => `<option value="${v}"${data.settings.theme === v ? ' selected' : ''}>${t(`theme${cap(v)}`)}</option>`)
    .join('');
  return `<div class="page home">
    <header class="hero">
      ${logo}
      <h1 class="brand">Wizz</h1>
      <p class="tagline">${t('appTagline')}</p>
    </header>
    <main class="stack">
      ${resume}
      <button class="btn ${cur ? 'secondary' : 'primary'} big block" data-action="new-game">${icon('plus')}<span>${t('newGame')}</span></button>
      <section class="stack-sm">
        <h2 class="section-title">${t('history')}</h2>
        ${hist}
      </section>
      <section class="card prefs">
        <label class="pref"><span>${t('language')}</span><select class="select" data-setting="lang">${langOpts}</select></label>
        <label class="pref"><span>${t('theme')}</span><select class="select" data-setting="theme">${themeOpts}</select></label>
      </section>
      <p class="foot muted small">${t('offline')}</p>
    </main>
  </div>`;
}

function histItem(g) {
  const { final } = G.scoreTable(g);
  const winners = G.ranking(final).filter((e) => e.rank === 1);
  const names = winners.map((w) => g.players[w.player].name).join(' & ');
  return `<li><a class="hist" href="#/game/${esc(g.id)}">
    <span class="hist-icon">${icon('trophy')}</span>
    <span class="hist-main">
      <span class="hist-title"><span class="clamp">${esc(names)}</span><span class="hist-score">${fmt(winners[0]?.score ?? 0)}</span></span>
      <span class="hist-sub muted small">${formatDate(g.finishedAt || g.updatedAt)} · ${t('roundsPlayed', { n: g.rounds.length })}</span>
      <span class="hist-sub muted small clamp">${esc(g.players.map((p) => p.name).join(', '))}</span>
    </span>
  </a></li>`;
}

// ---------- setup ----------

/**
 * Setup form state. `from` prefills it from a game: for "play again" (next dealer), or
 * with `edit` to change a game whose first round is not scored yet. `ids` tracks which
 * existing player each row is, so bids already entered survive renames and reordering.
 */
function newDraft(from, { edit = false } = {}) {
  const base = from ? from.rules : data.settings.lastRules || G.DEFAULT_RULES;
  const rules = JSON.parse(JSON.stringify(base));
  if (!from) {
    rules.rounds = null;
    return { names: ['', '', ''], ids: [null, null, null], firstDealer: 0, rules, showScoring: false, editingId: null };
  }
  const order = G.seatOrder(from).filter((p) => G.isActive(from, p));
  const dealerSeat = order.indexOf(edit ? G.dealerIndex(from, 0) : from.firstDealer);
  return {
    names: order.map((p) => from.players[p].name),
    ids: edit ? order : order.map(() => null),
    firstDealer: edit ? dealerSeat : (dealerSeat + 1) % order.length, // a first dealer who left gives -1 → seat 0
    rules,
    showScoring: false,
    editingId: edit ? from.id : null,
  };
}

const draftNames = () => draft.names.map((s, i) => s.trim() || t('playerN', { n: i + 1 }));

function setupProblem() {
  const names = draftNames();
  if (names.length < G.MIN_PLAYERS) return t('needPlayers', { min: G.MIN_PLAYERS });
  const lower = names.map((s) => s.toLocaleLowerCase());
  if (new Set(lower).size !== lower.length) return t('duplicateNames');
  return '';
}

function viewSetup() {
  const d = draft;
  const n = d.names.length;
  const names = draftNames();
  const rules = d.rules;
  const max = G.maxRounds(n, rules.deckSize);
  const rounds = rules.rounds ? Math.min(rules.rounds, max) : max;
  const used = new Set(names.map((s) => s.toLocaleLowerCase()));
  const recent = n < G.MAX_PLAYERS ? recentPlayers().filter((nm) => !used.has(nm.toLocaleLowerCase())).slice(0, 12) : [];
  const problem = setupProblem();
  const sc = rules.scoring;

  const rows = d.names
    .map(
      (name, i) => `<li class="pedit">
      ${swatch(i)}
      <input class="input" type="text" value="${esc(name)}" placeholder="${esc(t('playerN', { n: i + 1 }))}" maxlength="24" autocomplete="off" autocapitalize="words" spellcheck="false" enterkeyhint="${i === n - 1 ? 'done' : 'next'}" data-input="name" data-i="${i}" data-key="name-${i}" aria-label="${esc(t('playerN', { n: i + 1 }))}">
      <button type="button" class="icon-btn sm" data-action="move" data-i="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="${esc(t('moveUp', { name: names[i] }))}" data-key="up-${i}">${icon('up')}</button>
      <button type="button" class="icon-btn sm" data-action="move" data-i="${i}" data-dir="1" ${i === n - 1 ? 'disabled' : ''} aria-label="${esc(t('moveDown', { name: names[i] }))}" data-key="down-${i}">${icon('down')}</button>
      <button type="button" class="icon-btn sm danger" data-action="remove" data-i="${i}" ${n <= G.MIN_PLAYERS ? 'disabled' : ''} aria-label="${esc(t('removePlayer', { name: names[i] }))}" data-key="rm-${i}">${icon('trash')}</button>
    </li>`
    )
    .join('');

  const recentHtml = recent.length
    ? `<div class="recent"><p class="label">${t('recentPlayers')}</p><div class="chip-row">${recent
        .map((nm) => `<button type="button" class="chip wide ghost" data-action="add-recent" data-name="${esc(nm)}">${icon('plus')}<span>${esc(nm)}</span></button>`)
        .join('')}</div></div>`
    : '';

  const dealerChips =
    names
      .map(
        (nm, i) => `<button type="button" class="chip wide${d.firstDealer === i ? ' on' : ''}" aria-pressed="${d.firstDealer === i}" data-action="dealer" data-i="${i}" data-key="dealer-${i}">${swatch(i)}<span data-dealer-label="${i}">${esc(nm)}</span></button>`
      )
      .join('') +
    `<button type="button" class="chip wide ghost" data-action="random-dealer" data-key="random-dealer">${icon('shuffle')}<span>${t('random')}</span></button>`;

  const toggle = (key, title, desc) => `<label class="toggle">
      <span class="toggle-text"><span class="toggle-title">${title}</span><span class="toggle-desc">${desc}</span></span>
      <input type="checkbox" class="switch" data-rule="${key}" ${rules[key] ? 'checked' : ''}>
    </label>`;

  const scoreField = (field, label) => `<div class="field-row"><span>${label}</span>${stepper({ action: 'score', value: sc[field], min: 0, max: 995, label, key: `score-${field}`, attrs: `data-field="${field}"` })}</div>`;

  return `<div class="page setup">
    ${topbar({ title: d.editingId ? t('editGameTitle') : t('setupTitle'), back: d.editingId ? '#/play' : '#/' })}
    <main class="stack">
      ${d.editingId ? `<p class="hint center">${t('editSetupHint')}</p>` : ''}
      <section class="card">
        <div class="card-head"><h2 class="card-title">${t('players')}</h2><span class="count">${t('playerCount', { n, max: G.MAX_PLAYERS })}</span></div>
        <p class="hint">${t('seatingHint')}</p>
        <ol class="plist">${rows}</ol>
        <button type="button" class="btn secondary block" data-action="add-player" ${n >= G.MAX_PLAYERS ? 'disabled' : ''} data-key="add-player">${icon('plus')}<span>${t('addPlayer')}</span></button>
        ${recentHtml}
      </section>

      <section class="card">
        <h2 class="card-title">${t('firstDealer')}</h2>
        <div class="chip-row">${dealerChips}</div>
      </section>

      <section class="card">
        <h2 class="card-title">${t('rounds')}</h2>
        <div class="field-row">
          <span>${t('deck')}</span>
          ${stepper({ action: 'deck', value: rules.deckSize, min: n, max: 200, label: t('deck'), key: 'deck' })}
        </div>
        <div class="chip-row end">
          <button type="button" class="chip wide${rules.deckSize === 60 ? ' on' : ''}" aria-pressed="${rules.deckSize === 60}" data-action="deck-set" data-v="60">60 · ${t('deckStandard')}</button>
          <button type="button" class="chip wide${rules.deckSize === 120 ? ' on' : ''}" aria-pressed="${rules.deckSize === 120}" data-action="deck-set" data-v="120">120 · ${t('deckDouble')}</button>
        </div>
        <div class="field-row">
          <span>${t('rounds')}</span>
          ${stepper({ action: 'rounds', value: rounds, min: 1, max, label: t('rounds'), key: 'rounds' })}
        </div>
        <p class="hint">${t('roundsHint', { players: n, deck: rules.deckSize, max })}${rounds < max ? ` <button type="button" class="link" data-action="rounds-all">${t('roundsAll')}: ${max}</button>` : ''}</p>
      </section>

      <section class="card">
        <h2 class="card-title">${t('rules')}</h2>
        <div class="toggles">
          ${toggle('noEvenBids', t('ruleNoEven'), t('ruleNoEvenDesc'))}
          ${toggle('bomb', t('ruleBomb'), t('ruleBombDesc'))}
          ${toggle('cloud', t('ruleCloud'), t('ruleCloudDesc'))}
        </div>
      </section>

      <section class="card">
        <button type="button" class="collapse" data-action="toggle-scoring" aria-expanded="${d.showScoring}">
          <span><span class="card-title">${t('scoring')}</span><span class="hint block">${t('scoringSummary', sc)}</span></span>
          ${icon(d.showScoring ? 'up' : 'down')}
        </button>
        ${
          d.showScoring
            ? `<div class="collapse-body">
            ${scoreField('base', t('scoreBase'))}
            ${scoreField('perTrick', t('scorePerTrick'))}
            ${scoreField('penalty', t('scorePenalty'))}
            <button type="button" class="link" data-action="score-reset">${t('resetDefaults')}</button>
          </div>`
            : ''
        }
      </section>

      <div class="actionbar solo">
        <p class="error" id="setup-error" role="alert">${esc(problem)}</p>
        <button type="button" class="btn primary big block" data-action="start" ${problem ? 'disabled' : ''}>${d.editingId ? t('saveChanges') : t('startGame')}</button>
      </div>
    </main>
  </div>`;
}

function refreshSetupStatus() {
  const problem = setupProblem();
  const err = document.getElementById('setup-error');
  if (err) err.textContent = problem;
  const btn = $app.querySelector('[data-action="start"]');
  if (btn) btn.disabled = !!problem;
  draftNames().forEach((nm, i) => {
    const el = $app.querySelector(`[data-dealer-label="${i}"]`);
    if (el) el.textContent = nm;
  });
}

async function startGame() {
  const problem = setupProblem();
  if (problem) return toast(problem, { error: true });
  const old = data.current;
  const editing = !!(draft.editingId && old && old.id === draft.editingId);
  if (editing && old.rounds.length) {
    draft = null;
    go('play', true);
    return toast(t('errEditStarted'), { error: true });
  }
  if (old && !editing && !(await confirmDialog(t('replaceGameConfirm'), { okLabel: t('startGame'), danger: true }))) return;
  const names = draftNames();
  const game = G.createGame({ names, firstDealer: draft.firstDealer, rules: draft.rules, id: editing ? old.id : undefined });
  game.live = G.newLiveRound(names.length);
  if (editing) {
    // Same game, corrected: keep what was already entered for players who stayed.
    game.createdAt = old.createdAt;
    if (old.live) {
      draft.ids.forEach((o, i) => {
        if (o == null) return;
        game.live.bids[i] = old.live.bids[o] ?? null;
        game.live.tricks[i] = old.live.tricks[o] ?? null;
        game.live.adjust[i] = game.rules.cloud ? old.live.adjust[o] || 0 : 0;
      });
      if (old.live.phase === 'play' && game.live.bids.every((b) => b != null)) game.live.phase = 'play';
    }
  }
  data.current = game;
  data.settings.lastRules = { ...game.rules, rounds: null };
  persist();
  draft = null;
  chartFocus = null;
  rowEdit = null;
  go('play', true);
  if (editing) toast(t('gameUpdated'));
}

// ---------- play ----------

function viewPlay(route) {
  const game = data.current;
  const total = G.totalRounds(game);
  const r = game.rounds.length;
  const tab = ['round', 'board', 'chart'].includes(route.tab) ? route.tab : 'round';
  const body = tab === 'board' ? viewBoardSection(game, true) : tab === 'chart' ? viewChartSection(game) : viewRound(game);
  const pct = Math.round((r / total) * 100);
  const sub = `<div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${r}"><span style="width:${pct}%"></span></div>`;
  const menu = `<button type="button" class="icon-btn" data-action="menu" aria-label="${esc(t('menu'))}">${icon('more')}</button>`;
  const tabBtn = (id, path, ic, label) =>
    `<button type="button" class="tab${tab === id ? ' on' : ''}" data-action="tab" data-to="${path}" ${tab === id ? 'aria-current="page"' : ''}>${icon(ic)}<span>${label}</span></button>`;
  return `<div class="page play">
    ${topbar({ title: t('roundOf', { r: r + 1, n: total }), sub, menu })}
    <main class="stack">${body}</main>
    <nav class="tabbar">
      ${tabBtn('round', 'play', 'cards', t('tabRound'))}
      ${tabBtn('board', 'play/board', 'table', t('tabBoard'))}
      ${tabBtn('chart', 'play/chart', 'chart', t('tabChart'))}
    </nav>
  </div>`;
}

function viewRound(game) {
  const n = game.players.length;
  const r = game.rounds.length;
  const cards = G.cardsInRound(r);
  if (!game.live) game.live = G.newLiveRound(n);
  const live = game.live;
  const bidPhase = live.phase !== 'play';
  const order = G.biddingOrder(game, r);
  const dealer = G.dealerIndex(game, r);
  const { final } = G.scoreTable(game);
  const ranks = rankMap(final);
  const forbidden = bidPhase ? G.forbiddenBid(game, r, live.bids) : null;

  const meta = `<div class="round-meta">
      <span class="pill">${icon('cards')}${t('cards', { n: cards })}</span>
      <span class="pill">${swatch(dealer)}${esc(t('dealerIs', { name: game.players[dealer].name }))}</span>
      ${G.allCardsDealt(game, r) ? `<span class="pill warn">${t('noTrump')}</span>` : ''}
      ${r === 0 ? `<button type="button" class="pill pill-btn" data-action="edit-setup">${icon('edit')}${t('editSetup')}</button>` : ''}
    </div>
    <ol class="steps">
      <li class="${bidPhase ? 'on' : 'done'}"><span class="step-n">${bidPhase ? '1' : icon('check')}</span>${t('stepBids')}</li>
      <li class="${bidPhase ? '' : 'on'}"><span class="step-n">2</span>${t('stepTricks')}</li>
    </ol>
    ${bidPhase && game.rules.cloud ? `<p class="hint center cloud-hint">${icon('cloud')}<span>${t('cloudBidHint')}</span></p>` : ''}`;

  const rows = order
    .map((p) => {
      const name = game.players[p].name;
      const bid = live.bids[p];
      const tr = live.tricks[p];
      const adj = live.adjust[p] || 0;
      const eb = bid == null ? null : bid + adj;
      let mid = '';
      let panel = '';
      if (!bidPhase) {
        const open = rowEdit && rowEdit.p === p ? rowEdit.kind : null;
        const preview = tr == null ? '' : `<span class="delta ${eb === tr ? 'pos' : 'neg'}">${signed(G.roundScore(eb, tr, game.rules.scoring))}</span>`;
        // The bid stays editable while playing: tap it to correct it.
        mid = `<button type="button" class="bid-pill edit${open === 'bid' ? ' on' : ''}" data-action="edit-bid" data-p="${p}" aria-expanded="${open === 'bid'}" aria-label="${esc(t('editBidLabel', { name }))}" data-key="edit-bid-${p}">${t('bidN', { n: adj ? `${bid}→${eb}` : bid })}${adj ? icon('cloud') : ''}${icon('edit')}</button>${preview}`;
        if (game.rules.cloud) {
          mid += `<button type="button" class="cloud-btn${adj ? ' on' : ''}${open === 'cloud' ? ' open' : ''}" data-action="cloud-open" data-p="${p}" aria-expanded="${open === 'cloud'}" aria-label="${esc(t('cloudLabel', { name }))}" data-key="cloud-${p}">${icon('cloud')}<span>${adj > 0 ? '+1' : adj < 0 ? '−1' : t('cloud')}</span></button>`;
        }
        if (open === 'bid') panel = bidEditPanel(game, r, live, p, cards);
        else if (open === 'cloud' && game.rules.cloud) panel = cloudPanel(game, r, live, p);
      }
      const picker = bidPhase
        ? numberPicker('bid', p, bid, cards, { forbidden: p === dealer ? forbidden : null, label: t('bidLabel', { name }) })
        : numberPicker('tricks', p, tr, cards, { label: t('tricksLabel', { name }) });
      return `<li class="prow">
        <div class="prow-head">
          ${swatch(p)}
          <span class="pname">${esc(name)}</span>
          ${p === dealer ? `<span class="tag">${t('dealer')}</span>` : ''}
          <span class="grow"></span>
          <span class="ptotal">${r ? `<span class="rank">#${ranks[p]}</span>` : ''}${fmt(final[p])}</span>
        </div>
        ${mid ? `<div class="prow-mid">${mid}</div>` : ''}
        ${panel}
        <div class="prow-pick">${picker}</div>
      </li>`;
    })
    .join('');

  let status;
  let note = '';
  let actions;
  if (bidPhase) {
    const s = sum(live.bids);
    const diff = s - cards;
    status = `${t('bidsSum', { sum: s, cards })} · ${diff > 0 ? t('over', { n: diff }) : diff < 0 ? t('under', { n: -diff }) : t('even')}`;
    const v = G.validateBids(game, r, live.bids);
    if (!v.ok && v.code !== 'errBidsMissing') note = `<p class="error" role="alert">${esc(t(v.code, v.params))}</p>`;
    else if (forbidden != null && live.bids[dealer] == null) note = `<p class="note">${esc(t('forbiddenHint', { name: game.players[dealer].name, n: forbidden }))}</p>`;
    actions = `<button type="button" class="btn primary" data-action="play-round" ${v.ok ? '' : 'disabled'}>${t('playRound')}</button>`;
  } else {
    status = t('tricksSum', { sum: sum(live.tricks), cards });
    const v = G.validateTricks(game, r, live);
    if (!v.ok && v.code !== 'errTricksMissing') note = `<p class="error" role="alert">${esc(t(v.code, v.params))}</p>`;
    actions = `<button type="button" class="btn ghost" data-action="back-bids">${t('backToBids')}</button>
      <button type="button" class="btn primary" data-action="score-round" ${v.ok ? '' : 'disabled'}>${t('scoreRound')}</button>`;
  }

  return `${meta}
    <ul class="plist-play">${rows}</ul>
    <div class="actionbar">
      <div class="actionbar-info"><p class="status">${status}</p>${note}</div>
      <div class="actionbar-btns">${actions}</div>
    </div>`;
}

function bidEditPanel(game, r, live, p, cards) {
  const name = game.players[p].name;
  const forbidden = G.forbiddenBidFor(game, r, live.bids, p);
  return `<div class="row-panel">
    <div class="panel-head"><p class="panel-label">${icon('edit')}${esc(t('editBidLabel', { name }))}</p>
      <button type="button" class="link" data-action="panel-close">${t('done')}</button></div>
    ${numberPicker('fix-bid', p, live.bids[p], cards, { forbidden, label: t('editBidLabel', { name }) })}
    ${forbidden != null ? `<p class="hint">${esc(t('forbiddenHint', { name, n: forbidden }))}</p>` : ''}
    ${
      game.rules.cloud
        ? `<div class="panel-sub"><p class="panel-label">${icon('cloud')}${esc(t('cloudAsk', { name }))}</p>${cloudChoices(game, r, live, p)}</div>`
        : ''
    }
  </div>`;
}

/** Buttons for the cloud bid change of player `p` (+1 / −1, and removing it). */
function cloudChoices(game, r, live, p) {
  const cur = live.adjust[p] || 0;
  const btns = G.cloudOptions(game, r, live, p)
    .filter((o) => o !== 0)
    .map(
      (o) => `<button type="button" class="chip wide${cur === o ? ' on' : ''}" aria-pressed="${cur === o}" data-action="set-cloud" data-p="${p}" data-adj="${o}" data-key="set-cloud-${p}-${o}">${o > 0 ? '+1' : '−1'} → ${live.bids[p] + o}</button>`
    )
    .join('');
  const remove = cur
    ? `<button type="button" class="chip wide ghost" data-action="set-cloud" data-p="${p}" data-adj="0" data-key="set-cloud-${p}-0">${t('cloudRemove')}</button>`
    : '';
  const holder = live.adjust.findIndex((a, q) => a && q !== p);
  return `<div class="chip-row">${btns}${remove}</div>
    ${holder >= 0 ? `<p class="hint">${esc(t('cloudMoves', { name: game.players[holder].name }))}</p>` : ''}`;
}

/** Cloud card: the player who wins the cloud trick picks a new bid, one up or one down. */
function cloudPanel(game, r, live, p) {
  const name = game.players[p].name;
  return `<div class="row-panel">
    <div class="panel-head"><p class="panel-label">${icon('cloud')}${esc(t('cloudPrompt', { name }))}</p>
      <button type="button" class="link" data-action="panel-close">${t('cancel')}</button></div>
    ${cloudChoices(game, r, live, p)}
  </div>`;
}

function fixBid(el) {
  const game = data.current;
  const live = game.live;
  const r = game.rounds.length;
  const cards = G.cardsInRound(r);
  const p = Number(el.dataset.p);
  const forbidden = G.forbiddenBidFor(game, r, live.bids, p);
  let v;
  if (el.dataset.v != null) v = Number(el.dataset.v);
  else {
    const d = Number(el.dataset.d);
    v = live.bids[p] + d;
    if (v === forbidden) v += d;
  }
  if (v < 0 || v > cards || v === forbidden) return;
  live.bids[p] = v;
  // A cloud change that no longer fits the corrected bid is dropped.
  if (!G.cloudOptions(game, r, live, p).includes(live.adjust[p] || 0)) live.adjust[p] = 0;
  if (el.dataset.v != null) rowEdit = null;
  persist();
  render();
}

function setLiveValue(kind, el) {
  const game = data.current;
  const live = game.live;
  const r = game.rounds.length;
  const cards = G.cardsInRound(r);
  const p = Number(el.dataset.p);
  const arr = kind === 'bid' ? live.bids : live.tricks;
  let v;
  if (el.dataset.v != null) v = Number(el.dataset.v);
  else {
    const d = Number(el.dataset.d);
    v = arr[p] == null ? (d > 0 ? 0 : null) : arr[p] + d;
    if (v == null) return;
    if (kind === 'bid' && p === G.dealerIndex(game, r) && v === G.forbiddenBid(game, r, live.bids)) v += d;
    if (v < 0 || v > cards) return;
  }
  arr[p] = v;
  persist();
  render();
}

function scoreRound() {
  const game = data.current;
  const r = game.rounds.length;
  const res = G.commitLiveRound(game);
  if (!res.ok) return toast(t(res.code, res.params), { error: true });
  rowEdit = null;
  if (G.isFinished(game)) return finishGame(game);
  game.live = G.newLiveRound(game.players.length);
  persist();
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  toast(t('roundScored', { r: r + 1 }), {
    action: {
      label: t('undo'),
      fn: () => {
        if (data.current !== game || game.rounds.length !== r + 1) return;
        G.undoLastRound(game);
        persist();
        render();
      },
    },
  });
}

function finishGame(game, { silent = false, undoRound = true } = {}) {
  game.finishedAt = game.finishedAt || Date.now();
  game.live = null;
  data.history = [game, ...data.history.filter((g) => g.id !== game.id)];
  if (data.current && data.current.id === game.id) data.current = null;
  chartFocus = null;
  persist();
  go(`game/${game.id}`, true);
  if (!silent) {
    toast(t('gameOver'), { action: { label: t('undo'), fn: () => reopenGame(game.id, undoRound) } });
  }
}

function reopenGame(id, undoRound) {
  const g = data.history.find((x) => x.id === id);
  if (!g || data.current) return;
  data.history = data.history.filter((x) => x.id !== id);
  if (undoRound) G.undoLastRound(g);
  else g.finishedAt = null;
  if (!g.live) g.live = G.newLiveRound(g.players.length);
  data.current = g;
  persist();
  go('play', true);
}

// ---------- scoreboard & chart ----------

function viewStandings(game) {
  const { final, hits, played } = G.scoreTable(game);
  const R = game.rounds.length;
  const sub = (p) => {
    const pl = game.players[p];
    const parts = [];
    if (played[p]) parts.push(t('hits', { hits: hits[p], rounds: played[p] }));
    if (pl.joinedAt) parts.push(t('joinedNote', { r: pl.joinedAt + 1, n: fmt(pl.startScore || 0) }));
    if (pl.leftAt != null) parts.push(t('leftNote', { r: pl.leftAt }));
    return parts.length ? `<span class="muted small">${esc(parts.join(' · '))}</span>` : '';
  };
  const rows = G.ranking(final)
    .map(
      (e) => `<li class="stand">
      <span class="stand-rank${R && e.rank <= 3 ? ` r${e.rank}` : ''}">${e.rank}</span>
      ${swatch(e.player)}
      <span class="stand-name"><span class="clamp">${esc(game.players[e.player].name)}</span>${sub(e.player)}</span>
      <span class="stand-score">${fmt(e.score)}</span>
    </li>`
    )
    .join('');
  return `<section class="card"><h2 class="card-title">${t('standings')}</h2><ol class="standings">${rows}</ol></section>`;
}

function boardTable(game, isLive) {
  const R = game.rounds.length;
  const total = G.totalRounds(game);
  const { deltas, totals, final } = G.scoreTable(game);
  const best = R ? Math.max(...final) : null;
  const head = game.players
    .map((pl, p) => {
      const left = !G.isActive(game, p);
      return `<th scope="col"${left ? ` class="left" title="${esc(t('leftNote', { r: pl.leftAt }))}"` : ''}><span class="th-inner">${swatch(p)}<span class="th-name">${esc(pl.name)}</span></span></th>`;
    })
    .join('');
  let body = '';
  for (let r = 0; r < R; r++) {
    const round = game.rounds[r];
    const cells = game.players
      .map((_, p) => {
        if (!G.inRound(game, p, r)) {
          // The row before a late joiner's first round shows the score they start with.
          if (r === G.joinedAt(game, p) - 1) {
            return `<td class="na start"><span class="cum">${fmt(game.players[p].startScore || 0)}</span><span class="meta">${t('startShort')}</span></td>`;
          }
          return `<td class="na" title="${esc(t('notPlayed'))}">–</td>`;
        }
        const eb = G.effectiveBid(round, p);
        const tr = round.tricks[p];
        const adj = (round.adjust && round.adjust[p]) || 0;
        return `<td class="${eb === tr ? 'hit' : 'miss'}"><span class="cum">${fmt(totals[r][p])}</span><span class="meta"><span class="bt" title="${esc(`${t('bid')} ${eb} · ${t('won')} ${tr}`)}">${eb}${adj ? icon('cloud') : ''}/${tr}</span><span class="d">${signed(deltas[r][p])}</span></span></td>`;
      })
      .join('');
    body += `<tr><th scope="row" class="rc"><button type="button" class="rbtn" data-action="edit-round" data-g="${esc(game.id)}" data-r="${r}" aria-label="${esc(t('editRound', { r: r + 1 }))}"><span>${r + 1}</span>${icon('edit')}</button></th>${cells}</tr>`;
  }
  if (isLive && R < total) {
    const live = game.live;
    const cells = game.players
      .map((_, p) => {
        if (!G.inRound(game, p, R)) return '<td class="pending na">–</td>';
        if (!live || live.bids[p] == null) return '<td class="pending"></td>';
        const adj = (live.adjust && live.adjust[p]) || 0;
        const n = adj ? `${live.bids[p]}→${live.bids[p] + adj}` : live.bids[p];
        return `<td class="pending"><span class="meta"><span class="bt">${esc(t('bidN', { n }))}${adj ? icon('cloud') : ''}</span></span></td>`;
      })
      .join('');
    body += `<tr class="current"><th scope="row" class="rc"><span class="rnum">${R + 1}</span></th>${cells}</tr>`;
    for (let r = R + 1; r < total; r++) {
      const cells = game.players.map((_, p) => (G.isActive(game, p) ? '<td></td>' : '<td class="na">–</td>')).join('');
      body += `<tr class="future"><th scope="row" class="rc"><span class="rnum">${r + 1}</span></th>${cells}</tr>`;
    }
  }
  const foot = final
    .map((s, p) => {
      const lead = R && s === best;
      return `<td class="${lead ? 'lead' : ''}">${lead ? icon('crown') : ''}${fmt(s)}</td>`;
    })
    .join('');
  return `<table class="board">
    <thead><tr><th scope="col" class="rc">#</th>${head}</tr></thead>
    <tbody>${body}</tbody>
    <tfoot><tr><th scope="row" class="rc" aria-label="${esc(t('total'))}">Σ</th>${foot}</tr></tfoot>
  </table>`;
}

function viewBoardSection(game, isLive) {
  return `${viewStandings(game)}
    <section class="card board-card">
      <div class="board-scroll">${boardTable(game, isLive)}</div>
      ${game.rounds.length ? `<p class="hint">${t('editHint')}</p>` : ''}
    </section>`;
}

function viewChartSection(game) {
  return `<section class="card">
    <h2 class="card-title">${t('chartLabel')}</h2>
    <div class="chart" data-chart="${esc(game.id)}"></div>
  </section>`;
}

// ---------- result ----------

function viewResult(route) {
  const game = findGame(route.id);
  const tab = route.tab === 'chart' ? 'chart' : 'board';
  const R = game.rounds.length;
  const { final } = G.scoreTable(game);
  const winners = G.ranking(final).filter((e) => e.rank === 1);
  const tie = winners.length > 1;
  const title = tie ? t('tieWin') : t('wins', { name: game.players[winners[0].player].name });
  const sub = `<p class="sub">${formatDate(game.finishedAt || game.updatedAt)} · ${t('roundsPlayed', { n: R })}</p>`;
  const segBtn = (id, path, ic, label) =>
    `<button type="button" class="seg-btn${tab === id ? ' on' : ''}" aria-pressed="${tab === id}" data-action="tab" data-to="${path}">${icon(ic)}<span>${label}</span></button>`;
  return `<div class="page result">
    ${topbar({ title: t('gameOver'), sub })}
    <main class="stack">
      <section class="card winner">
        <div class="winner-icon">${icon('trophy')}</div>
        <p class="winner-title">${esc(title)}</p>
        ${tie ? `<p class="winner-names">${esc(winners.map((w) => game.players[w.player].name).join(' & '))}</p>` : ''}
        <p class="winner-score">${t('points', { n: fmt(winners[0].score) })}</p>
      </section>
      ${viewStandings(game)}
      <div class="seg">
        ${segBtn('board', `game/${game.id}`, 'table', t('tabBoard'))}
        ${segBtn('chart', `game/${game.id}/chart`, 'chart', t('tabChart'))}
      </div>
      ${
        tab === 'chart'
          ? viewChartSection(game)
          : `<section class="card board-card"><div class="board-scroll">${boardTable(game, false)}</div><p class="hint">${t('editHint')}</p></section>`
      }
      <div class="row-actions">
        <button type="button" class="btn primary" data-action="play-again" data-g="${esc(game.id)}">${t('playAgain')}</button>
        <button type="button" class="btn ghost danger" data-action="delete-game" data-g="${esc(game.id)}">${icon('trash')}<span>${t('deleteGame')}</span></button>
      </div>
    </main>
  </div>`;
}

// ---------- dialogs ----------

function openDialog(spec) {
  dlg = spec;
  renderDialog();
  if (!$dlg.open) $dlg.showModal();
}

function renderDialog() {
  if (!dlg) return;
  const active = document.activeElement;
  const key = active && $dlg.contains(active) ? active.dataset.key : null;
  $dlg.className = dlg.className || '';
  $dlg.innerHTML = `<div class="dlg-inner">
    ${dlg.title ? `<h2 class="dlg-title">${esc(dlg.title)}</h2>` : ''}
    <div class="dlg-body">${dlg.body()}</div>
    ${dlg.footer ? `<div class="dlg-foot">${dlg.footer()}</div>` : ''}
  </div>`;
  if (key) $dlg.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus();
}

function closeDialog() {
  if (!dlg) return;
  const d = dlg;
  dlg = null;
  if ($dlg.open) $dlg.close();
  $dlg.innerHTML = '';
  d.onClose?.();
}

$dlg.addEventListener('close', () => {
  // Fired after Escape, or late after a programmatic close (ignore if reopened meanwhile).
  if (dlg && !$dlg.open) {
    const d = dlg;
    dlg = null;
    $dlg.innerHTML = '';
    d.onClose?.();
  }
});
$dlg.addEventListener('click', (e) => {
  if (e.target === $dlg) closeDialog(); // backdrop
});

const dlgButtons = (okLabel, { danger = false } = {}) =>
  `<button type="button" class="btn ghost" data-action="dlg-cancel">${t('cancel')}</button>
   <button type="button" class="btn ${danger ? 'danger-solid' : 'primary'}" data-action="dlg-ok">${esc(okLabel)}</button>`;

function confirmDialog(message, { okLabel = t('confirm'), danger = false } = {}) {
  return new Promise((resolve) => {
    let result = false;
    openDialog({
      className: 'narrow',
      body: () => `<p class="dlg-msg">${esc(message)}</p>`,
      footer: () => dlgButtons(okLabel, { danger }),
      onAction(a) {
        if (a === 'dlg-ok') {
          result = true;
          closeDialog();
        }
      },
      onClose: () => resolve(result),
    });
  });
}

function openMenu() {
  const game = data.current;
  const R = game.rounds.length;
  openDialog({
    className: 'sheet',
    title: t('menu'),
    body: () => `<div class="menu">
      ${
        R
          ? `<button type="button" class="menu-item" data-action="m-add">${icon('plus')}<span>${t('addPlayer')}</span></button>
             <button type="button" class="menu-item" data-action="m-leave">${icon('leave')}<span>${t('leavePlayer')}</span></button>
             <button type="button" class="menu-item" data-action="m-rename">${icon('user')}<span>${t('renamePlayers')}</span></button>`
          : `<button type="button" class="menu-item" data-action="m-edit-setup">${icon('edit')}<span>${t('editSetup')}</span></button>`
      }
      ${R ? `<button type="button" class="menu-item" data-action="m-undo">${icon('undo')}<span>${t('undoLastRound')}</span></button>` : ''}
      <button type="button" class="menu-item" data-action="m-rules">${icon('rules')}<span>${t('activeRules')}</span></button>
      ${
        'wakeLock' in navigator
          ? `<label class="menu-item">${icon('sun')}<span class="grow">${t('keepAwake')}</span><input type="checkbox" class="switch" data-dlg-setting="keepAwake" ${data.settings.keepAwake ? 'checked' : ''}></label>`
          : ''
      }
      ${R ? `<button type="button" class="menu-item" data-action="m-finish">${icon('flag')}<span>${t('finishNow')}</span></button>` : ''}
      <button type="button" class="menu-item danger" data-action="m-abandon">${icon('trash')}<span>${t('abandon')}</span></button>
    </div>`,
    footer: () => `<button type="button" class="btn ghost block" data-action="dlg-cancel">${t('close')}</button>`,
    async onAction(a) {
      if (a === 'm-rename') {
        closeDialog();
        openRename(game);
      } else if (a === 'm-add') {
        closeDialog();
        openAddPlayer(game);
      } else if (a === 'm-leave') {
        closeDialog();
        openLeavePlayer(game);
      } else if (a === 'm-edit-setup') {
        closeDialog();
        actions['edit-setup']();
      } else if (a === 'm-undo') {
        closeDialog();
        G.undoLastRound(game);
        persist();
        go('play', true);
      } else if (a === 'm-rules') {
        closeDialog();
        openRules(game);
      } else if (a === 'm-finish') {
        closeDialog();
        if (await confirmDialog(t('finishNowConfirm', { r: R }), { okLabel: t('finishNow') })) {
          game.finishedAt = Date.now();
          finishGame(game, { undoRound: false });
        }
      } else if (a === 'm-abandon') {
        closeDialog();
        if (await confirmDialog(t('abandonConfirm'), { okLabel: t('abandon'), danger: true })) {
          data.current = null;
          persist();
          go('', true);
        }
      }
    },
  });
}

function openRename(game) {
  let error = '';
  const values = game.players.map((pl) => pl.name);
  openDialog({
    title: t('renamePlayers'),
    body: () =>
      G.seatOrder(game)
        .map((p) => `<label class="field">${swatch(p)}<input class="input" type="text" data-rename="${p}" value="${esc(values[p])}" maxlength="24" autocomplete="off" aria-label="${esc(t('playerN', { n: p + 1 }))}" data-key="rename-${p}"></label>`)
        .join('') + `<p class="error" role="alert">${esc(error)}</p>`,
    footer: () => dlgButtons(t('save')),
    onInput(el) {
      if (el.dataset.rename != null) values[Number(el.dataset.rename)] = el.value;
    },
    onAction(a) {
      if (a !== 'dlg-ok') return;
      const names = values.map((v, p) => v.trim() || game.players[p].name);
      const lower = names.map((s) => s.toLocaleLowerCase());
      if (new Set(lower).size !== lower.length) {
        error = t('duplicateNames');
        renderDialog();
        return;
      }
      names.forEach((nm, p) => (game.players[p].name = nm));
      game.updatedAt = Date.now();
      persist();
      closeDialog();
      render();
    },
  });
}

/** A radio-style choice row used in dialogs. */
function optionButton({ action, value, on, title, desc = '', valueText = '' }) {
  return `<button type="button" class="option${on ? ' on' : ''}" aria-pressed="${on}" data-action="${action}" data-v="${value}" data-key="${action}-${value}">
      <span class="option-radio" aria-hidden="true"></span>
      <span class="option-text"><span class="option-title">${title}</span>${desc ? `<span class="option-desc">${desc}</span>` : ''}</span>
      ${valueText !== '' ? `<span class="option-value">${valueText}</span>` : ''}
    </button>`;
}

/** Confirm a change to the players with an Undo that restores the game as it was. */
function undoablePlayerToast(message, snapshot) {
  toast(message, {
    action: {
      label: t('undo'),
      fn: () => {
        const cur = data.current;
        if (!cur || cur.id !== snapshot.id || cur.rounds.length !== snapshot.rounds.length) return;
        data.current = snapshot;
        rowEdit = null;
        persist();
        render();
      },
    },
  });
}

/** A player joins a game in progress: name, seat, and a start score of 0 or the average. */
function openAddPlayer(game) {
  const can = G.canAddPlayer(game);
  if (!can.ok) return toast(t(can.code, can.params), { error: true });
  const n = G.activePlayers(game).length;
  const r = game.rounds.length;
  const seats = G.seatOrder(game).filter((p) => G.isActive(game, p));
  const avg = G.averageScore(game);
  const from = G.totalRounds(game);
  const to = G.totalRounds({ ...game, players: [...game.players, { name: '' }] });
  const placeholder = t('playerN', { n: game.players.length + 1 });
  const st = { name: '', after: seats[seats.length - 1], start: null, error: '' };
  openDialog({
    title: t('addPlayer'),
    body: () => {
      const seatChips = seats
        .map(
          (p) => `<button type="button" class="chip wide${st.after === p ? ' on' : ''}" aria-pressed="${st.after === p}" data-action="ap-after" data-p="${p}" data-key="ap-after-${p}">${swatch(p)}<span>${esc(game.players[p].name)}</span></button>`
        )
        .join('');
      const option = (key, title, desc) =>
        optionButton({ action: 'ap-start', value: key, on: st.start === key, title, desc, valueText: fmt(key === 'avg' ? avg : 0) });
      const notes = [t('joinsFrom', { r: r + 1 })];
      if (to !== from) notes.push(t('roundsChange', { players: n + 1, from, to }));
      if (G.liveHasEntries(game)) notes.push(t('liveCleared', { players: n + 1 }));
      return `<label class="field-col"><span class="label">${t('playerName')}</span>
          <input class="input" type="text" data-ap-name value="${esc(st.name)}" placeholder="${esc(placeholder)}" maxlength="24" autocomplete="off" autocapitalize="words" spellcheck="false" data-key="ap-name"></label>
        <div><p class="label">${t('sitsAfter')}</p><div class="chip-row">${seatChips}</div></div>
        <div><p class="label">${t('startScore')}</p><div class="options">
          ${option('zero', t('startZero'), '')}
          ${option('avg', t('startAverage'), t('startAverageHint'))}
        </div></div>
        <ul class="notes">${notes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
        <p class="error" role="alert">${esc(st.error)}</p>`;
    },
    footer: () => `<button type="button" class="btn ghost" data-action="dlg-cancel">${t('cancel')}</button>
      <button type="button" class="btn primary" data-action="dlg-ok" ${st.start ? '' : 'disabled'}>${t('addPlayer')}</button>`,
    onInput(el) {
      if (el.dataset.apName != null) st.name = el.value;
    },
    onAction(a, el) {
      if (a === 'ap-after') {
        st.after = Number(el.dataset.p);
        renderDialog();
      } else if (a === 'ap-start') {
        st.start = el.dataset.v;
        st.error = '';
        renderDialog();
      } else if (a === 'dlg-ok') {
        const name = st.name.trim() || placeholder;
        if (game.players.some((pl) => pl.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
          st.error = t('duplicateNames');
          renderDialog();
          return;
        }
        const startScore = st.start === 'avg' ? avg : 0;
        const snapshot = JSON.parse(JSON.stringify(game));
        const res = G.addPlayer(game, { name, after: st.after, startScore });
        if (!res.ok) {
          st.error = t(res.code, res.params);
          renderDialog();
          return;
        }
        rowEdit = null;
        persist();
        closeDialog();
        go('play', true);
        undoablePlayerToast(t('playerAdded', { name, n: fmt(startScore) }), snapshot);
      }
    },
  });
}

/** A player leaves: their score stays, and they no longer bid or deal. */
function openLeavePlayer(game) {
  const r = game.rounds.length;
  const active = G.seatOrder(game).filter((p) => G.isActive(game, p));
  if (active.length <= G.MIN_PLAYERS) return toast(t('errMinPlayers', { min: G.MIN_PLAYERS }), { error: true });
  const { final } = G.scoreTable(game);
  const st = { p: null, keep: true };
  const roundsNow = G.totalRounds(game);
  openDialog({
    title: t('leavePlayer'),
    body: () => {
      const chips = active
        .map(
          (p) => `<button type="button" class="chip wide${st.p === p ? ' on' : ''}" aria-pressed="${st.p === p}" data-action="lv-who" data-p="${p}" data-key="lv-who-${p}">${swatch(p)}<span>${esc(game.players[p].name)}</span></button>`
        )
        .join('');
      let details = '';
      if (st.p != null) {
        const name = game.players[st.p].name;
        const notes = [t('leaveNote', { name, n: fmt(final[st.p]), r: r + 1 })];
        if (G.dealerIndex(game, r) === st.p) notes.push(t('leaveDealer', { name: game.players[G.nextSeat(game, st.p, r)].name }));
        if (G.liveHasEntries(game)) notes.push(t('liveCleared', { players: active.length - 1 }));
        const roundsAll = G.roundsAfterLeaving(game, st.p);
        const choice =
          roundsAll !== roundsNow
            ? `<div><p class="label">${t('rounds')}</p><div class="options">
                ${optionButton({ action: 'lv-rounds', value: 'keep', on: st.keep, title: t('leaveKeepRounds', { n: roundsNow }) })}
                ${optionButton({ action: 'lv-rounds', value: 'all', on: !st.keep, title: t('leaveAllRounds', { n: roundsAll }), desc: t('leaveAllRoundsHint') })}
              </div></div>`
            : '';
        details = `${choice}<ul class="notes">${notes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
      }
      return `<div><p class="label">${t('leaveWho')}</p><div class="chip-row">${chips}</div></div>${details}`;
    },
    footer: () => `<button type="button" class="btn ghost" data-action="dlg-cancel">${t('cancel')}</button>
      <button type="button" class="btn danger-solid" data-action="dlg-ok" ${st.p == null ? 'disabled' : ''}>${t('leaveConfirm')}</button>`,
    onAction(a, el) {
      if (a === 'lv-who') {
        st.p = Number(el.dataset.p);
        renderDialog();
      } else if (a === 'lv-rounds') {
        st.keep = el.dataset.v === 'keep';
        renderDialog();
      } else if (a === 'dlg-ok') {
        const name = game.players[st.p].name;
        const score = final[st.p];
        const snapshot = JSON.parse(JSON.stringify(game));
        const res = G.leavePlayer(game, st.p, { keepRounds: st.keep });
        if (!res.ok) return toast(t(res.code, res.params), { error: true });
        rowEdit = null;
        persist();
        closeDialog();
        go('play', true);
        undoablePlayerToast(t('playerLeft', { name, n: fmt(score) }), snapshot);
      }
    },
  });
}

function openRules(game) {
  const r = game.rules;
  const line = (on, label, desc) =>
    `<li class="rule${on ? ' on' : ''}"><span class="rule-mark">${on ? icon('check') : icon('minus')}</span><span><strong>${label}</strong><span class="muted small block">${desc}</span></span></li>`;
  const toggle = (key, title, desc) => `<label class="toggle">
      <span class="toggle-text"><span class="toggle-title">${title}</span><span class="toggle-desc">${desc}</span></span>
      <input type="checkbox" class="switch" data-dlg-rule="${key}" ${r[key] ? 'checked' : ''}>
    </label>`;
  openDialog({
    title: t('activeRules'),
    body: () => `<ul class="rule-list">
      ${line(true, t('rounds'), `${G.totalRounds(game)} · ${t('deck')}: ${r.deckSize}`)}
      ${line(true, t('scoring'), t('scoringSummary', r.scoring))}
    </ul>
    <div class="toggles rules-edit">
      ${toggle('noEvenBids', t('ruleNoEven'), t('ruleNoEvenDesc'))}
      ${toggle('bomb', t('ruleBomb'), t('ruleBombDesc'))}
      ${toggle('cloud', t('ruleCloud'), t('ruleCloudDesc'))}
    </div>
    <p class="hint">${t('rulesEditHint')}</p>`,
    footer: () => `<button type="button" class="btn ghost block" data-action="dlg-cancel">${t('close')}</button>`,
  });
}

function openEditRound(game, r) {
  const n = game.players.length;
  const src = game.rounds[r];
  const work = { bids: src.bids.slice(), tricks: src.tricks.slice(), adjust: src.adjust ? src.adjust.slice() : Array(n).fill(0) };
  const cards = G.cardsInRound(r);
  const ctx = { ...game, rules: G.rulesForRound(game, r, src) };
  let error = '';
  openDialog({
    title: t('editRound', { r: r + 1 }),
    body: () => {
      const rows = G.biddingOrder(game, r)
        .map((p) => {
          const name = game.players[p].name;
          return `<li class="edit-row">
          <div class="edit-name">${swatch(p)}<span class="clamp">${esc(name)}</span>${ctx.rules.cloud ? cloudButton('e-cloud', p, work.adjust[p] || 0, name, work.bids[p]) : ''}</div>
          <div class="edit-fields">
            <div class="edit-field"><span class="edit-label">${t('bid')}</span>${stepper({ action: 'e-bid', value: work.bids[p], min: 0, max: cards, label: t('bidLabel', { name }), key: `e-bid-${p}`, attrs: `data-p="${p}"` })}</div>
            <div class="edit-field"><span class="edit-label">${t('won')}</span>${stepper({ action: 'e-tricks', value: work.tricks[p], min: 0, max: cards, label: t('tricksLabel', { name }), key: `e-tricks-${p}`, attrs: `data-p="${p}"` })}</div>
          </div>
        </li>`;
        })
        .join('');
      const dealer = game.players[G.dealerIndex(game, r)].name;
      return `<p class="muted small">${t('cards', { n: cards })} · ${esc(t('dealerIs', { name: dealer }))}</p>
        <ul class="edit-list">${rows}</ul>
        <p class="error" role="alert">${esc(error)}</p>`;
    },
    footer: () => dlgButtons(t('save')),
    onAction(a, el) {
      const p = Number(el.dataset.p);
      if (a === 'e-bid' || a === 'e-tricks') {
        const arr = a === 'e-bid' ? work.bids : work.tricks;
        arr[p] = clamp(arr[p] + Number(el.dataset.d), 0, cards);
        if (!G.cloudOptions(ctx, r, work, p).includes(work.adjust[p] || 0)) work.adjust[p] = 0;
        error = '';
        renderDialog();
      } else if (a === 'e-cloud') {
        const opts = G.cloudOptions(ctx, r, work, p);
        const next = opts[(opts.indexOf(work.adjust[p] || 0) + 1) % opts.length];
        work.adjust = work.adjust.map(() => 0);
        work.adjust[p] = next;
        error = '';
        renderDialog();
      } else if (a === 'dlg-ok') {
        const v = G.validateRound(ctx, r, work);
        if (!v.ok) {
          error = t(v.code, v.params);
          renderDialog();
          return;
        }
        game.rounds[r] = work;
        game.updatedAt = Date.now();
        persist();
        closeDialog();
        render();
      }
    },
  });
}

// ---------- toast ----------

let toastTimer;
function toast(msg, { action, error = false } = {}) {
  clearTimeout(toastTimer);
  $toast.className = `toast${error ? ' error' : ''}`;
  $toast.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button" class="toast-btn">${esc(action.label)}</button>` : ''}`;
  $toast.hidden = false;
  if (action) {
    $toast.querySelector('button').addEventListener('click', () => {
      hideToast();
      action.fn();
    });
  }
  toastTimer = setTimeout(hideToast, action ? 6000 : 3500);
}
function hideToast() {
  clearTimeout(toastTimer);
  $toast.hidden = true;
}

// ---------- wake lock ----------

let wakeLock = null;
let wakePending = false;
async function updateWakeLock() {
  if (!('wakeLock' in navigator)) return;
  const want = data.settings.keepAwake && parseRoute().name === 'play' && document.visibilityState === 'visible';
  if (want && !wakeLock && !wakePending) {
    wakePending = true;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => (wakeLock = null));
    } catch {
      wakeLock = null;
    }
    wakePending = false;
  } else if (!want && wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}

// ---------- events ----------

function toggleRowEdit(p, kind) {
  rowEdit = rowEdit && rowEdit.p === p && rowEdit.kind === kind ? null : { p, kind };
  pendingFocus = kind === 'bid' ? `edit-bid-${p}` : `cloud-${p}`;
  render();
}

const actions = {
  'new-game': () => {
    draft = newDraft();
    go('setup');
  },
  'edit-setup': () => {
    draft = newDraft(data.current, { edit: true });
    go('setup');
  },
  continue: () => go('play'),
  tab: (el) => go(el.dataset.to, true),
  menu: () => openMenu(),

  // setup
  'add-player': () => {
    if (draft.names.length >= G.MAX_PLAYERS) return;
    draft.names.push('');
    draft.ids.push(null);
    pendingFocus = `name-${draft.names.length - 1}`;
    render();
  },
  'add-recent': (el) => {
    const empty = draft.names.findIndex((s) => !s.trim());
    if (empty >= 0) draft.names[empty] = el.dataset.name;
    else if (draft.names.length < G.MAX_PLAYERS) {
      draft.names.push(el.dataset.name);
      draft.ids.push(null);
    }
    render();
  },
  remove: (el) => {
    const i = Number(el.dataset.i);
    if (draft.names.length <= G.MIN_PLAYERS) return;
    draft.names.splice(i, 1);
    draft.ids.splice(i, 1);
    if (draft.firstDealer === i) draft.firstDealer = 0;
    else if (draft.firstDealer > i) draft.firstDealer--;
    render();
  },
  move: (el) => {
    const i = Number(el.dataset.i);
    const j = i + Number(el.dataset.dir);
    if (j < 0 || j >= draft.names.length) return;
    [draft.names[i], draft.names[j]] = [draft.names[j], draft.names[i]];
    [draft.ids[i], draft.ids[j]] = [draft.ids[j], draft.ids[i]];
    if (draft.firstDealer === i) draft.firstDealer = j;
    else if (draft.firstDealer === j) draft.firstDealer = i;
    pendingFocus = `${Number(el.dataset.dir) < 0 ? 'up' : 'down'}-${j}`;
    render();
  },
  dealer: (el) => {
    draft.firstDealer = Number(el.dataset.i);
    render();
  },
  'random-dealer': () => {
    draft.firstDealer = Math.floor(Math.random() * draft.names.length);
    render();
    toast(`${t('firstDealer')}: ${draftNames()[draft.firstDealer]}`);
  },
  deck: (el) => {
    draft.rules.deckSize = clamp(draft.rules.deckSize + Number(el.dataset.d), draft.names.length, 200);
    render();
  },
  'deck-set': (el) => {
    draft.rules.deckSize = Math.max(Number(el.dataset.v), draft.names.length);
    render();
  },
  rounds: (el) => {
    const max = G.maxRounds(draft.names.length, draft.rules.deckSize);
    const cur = draft.rules.rounds ? Math.min(draft.rules.rounds, max) : max;
    const next = clamp(cur + Number(el.dataset.d), 1, max);
    draft.rules.rounds = next === max ? null : next;
    render();
  },
  'rounds-all': () => {
    draft.rules.rounds = null;
    render();
  },
  'toggle-scoring': () => {
    draft.showScoring = !draft.showScoring;
    render();
  },
  score: (el) => {
    const f = el.dataset.field;
    draft.rules.scoring = { ...draft.rules.scoring, [f]: clamp(draft.rules.scoring[f] + Number(el.dataset.d) * 5, 0, 995) };
    render();
  },
  'score-reset': () => {
    draft.rules.scoring = { ...G.DEFAULT_SCORING };
    render();
  },
  start: () => startGame(),

  // play
  bid: (el) => setLiveValue('bid', el),
  tricks: (el) => setLiveValue('tricks', el),
  'edit-bid': (el) => toggleRowEdit(Number(el.dataset.p), 'bid'),
  'cloud-open': (el) => toggleRowEdit(Number(el.dataset.p), 'cloud'),
  'panel-close': () => {
    rowEdit = null;
    render();
  },
  'fix-bid': (el) => fixBid(el),
  'set-cloud': (el) => {
    const live = data.current.live;
    const p = Number(el.dataset.p);
    live.adjust = live.adjust.map(() => 0); // only one cloud per round
    live.adjust[p] = Number(el.dataset.adj);
    rowEdit = null;
    persist();
    render();
  },
  'play-round': () => {
    const game = data.current;
    const v = G.validateBids(game, game.rounds.length, game.live.bids);
    if (!v.ok) return toast(t(v.code, v.params), { error: true });
    game.live.phase = 'play';
    rowEdit = null;
    persist();
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },
  'back-bids': () => {
    data.current.live.phase = 'bid';
    rowEdit = null;
    persist();
    render();
  },
  'score-round': () => scoreRound(),

  // scoreboard / result
  'edit-round': (el) => {
    const g = findGame(el.dataset.g);
    if (g) openEditRound(g, Number(el.dataset.r));
  },
  'chart-focus': (el) => {
    const p = Number(el.dataset.p);
    chartFocus = chartFocus === p ? null : p;
    drawCharts();
    $app.querySelector(`[data-action="chart-focus"][data-p="${p}"]`)?.focus({ preventScroll: true });
  },
  'play-again': (el) => {
    const g = findGame(el.dataset.g);
    draft = newDraft(g);
    go('setup');
  },
  'delete-game': async (el) => {
    const id = el.dataset.g;
    if (!(await confirmDialog(t('deleteConfirm'), { okLabel: t('deleteGame'), danger: true }))) return;
    data.history = data.history.filter((g) => g.id !== id);
    persist();
    go('', true);
  },
};

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const a = el.dataset.action;
  if (dlg && $dlg.contains(el)) {
    e.preventDefault();
    if (a === 'dlg-cancel') closeDialog();
    else if (dlg.onAction) await dlg.onAction(a, el);
    // Shared actions inside dialogs (none needed beyond onAction).
    return;
  }
  const fn = actions[a];
  if (fn) {
    e.preventDefault();
    await fn(el, e);
  }
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (dlg && dlg.onInput && $dlg.contains(el)) return dlg.onInput(el);
  if (el.dataset.input === 'name' && draft) {
    draft.names[Number(el.dataset.i)] = el.value;
    refreshSetupStatus();
  }
});

document.addEventListener('keydown', (e) => {
  const el = e.target;
  if (e.key === 'Enter' && el.dataset && el.dataset.input === 'name') {
    e.preventDefault();
    const next = $app.querySelector(`[data-key="name-${Number(el.dataset.i) + 1}"]`);
    if (next) next.focus();
    else el.blur();
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.setting === 'lang') {
    data.settings.lang = el.value;
    setLang(el.value);
    persist();
    render();
  } else if (el.dataset.setting === 'theme') {
    data.settings.theme = el.value;
    applyTheme();
    persist();
  } else if (el.dataset.rule && draft) {
    draft.rules[el.dataset.rule] = el.checked;
  } else if (el.dataset.dlgRule && data.current) {
    const game = data.current;
    game.rules[el.dataset.dlgRule] = el.checked;
    if (el.dataset.dlgRule === 'cloud' && !el.checked && game.live) game.live.adjust = game.live.adjust.map(() => 0);
    game.updatedAt = Date.now();
    rowEdit = null;
    persist();
    render();
  } else if (el.dataset.dlgSetting === 'keepAwake') {
    data.settings.keepAwake = el.checked;
    persist();
    updateWakeLock();
  }
});

window.addEventListener('hashchange', render);
document.addEventListener('visibilitychange', updateWakeLock);

let resizeTimer;
let lastWidth = window.innerWidth;
window.addEventListener('resize', () => {
  if (window.innerWidth === lastWidth) return; // ignore mobile URL-bar height changes
  lastWidth = window.innerWidth;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(drawCharts, 150);
});

// Keep tabs in sync if the game is changed in another tab.
window.addEventListener('storage', (e) => {
  if (e.key !== 'wizz:v1') return;
  const fresh = load();
  data.current = fresh.current;
  data.history = fresh.history;
  data.settings = fresh.settings;
  render();
});

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

render();
