// Pure game logic for Wizard scoring. No DOM access, so it can be unit tested in Node.
//
// Data model notes
// - Players are addressed by their index in `game.players`; per-round arrays (bids,
//   tricks, adjust) use the same index. Indices never change once a game has started.
// - `game.seats` is the seating order (clockwise) as player indices. It is absent for
//   games where nobody joined later, which means seats follow the player order.
// - A player who joins mid-game has `joinedAt` (the 0-based round they first play) and
//   `startScore`. Rounds played before they joined simply have no entry for them.
// - A player who leaves gets `leftAt` (the first round they no longer play). Their score
//   stays frozen and they keep their seat, but they no longer bid or deal.
// - Every scored round records its `dealer`, so adding a seat later never changes who
//   dealt earlier rounds. Older saved games without it fall back to plain rotation.

export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 10;
export const STANDARD_DECK = 60;

export const DEFAULT_SCORING = Object.freeze({ base: 20, perTrick: 10, penalty: 10 });

export const DEFAULT_RULES = Object.freeze({
  deckSize: STANDARD_DECK,
  rounds: null, // null = play every round the deck allows
  noEvenBids: false, // sum of bids may not equal the number of cards
  bomb: false, // one trick per round may be won by nobody
  cloud: false, // winner of the cloud trick changes their bid by ±1
  scoring: DEFAULT_SCORING,
});

const clampInt = (v, lo, hi, fallback) => {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
};

const sum = (xs) => xs.reduce((a, b) => a + (b ?? 0), 0);

/** Most rounds a deck allows: every player gets `round` cards in round `round`. */
export function maxRounds(playerCount, deckSize = STANDARD_DECK) {
  if (!playerCount || playerCount < 1) return 0;
  return Math.max(0, Math.floor(deckSize / playerCount));
}

export function normalizeRules(rules = {}, playerCount = MIN_PLAYERS) {
  const deckSize = clampInt(rules.deckSize, Math.max(1, playerCount), 999, STANDARD_DECK);
  const max = maxRounds(playerCount, deckSize);
  const rounds = rules.rounds == null || rules.rounds === '' ? null : clampInt(rules.rounds, 1, max, null);
  const s = rules.scoring || {};
  return {
    deckSize,
    rounds: rounds === max ? null : rounds,
    noEvenBids: !!rules.noEvenBids,
    bomb: !!rules.bomb,
    cloud: !!rules.cloud,
    scoring: {
      base: clampInt(s.base, 0, 999, DEFAULT_SCORING.base),
      perTrick: clampInt(s.perTrick, 0, 999, DEFAULT_SCORING.perTrick),
      penalty: clampInt(s.penalty, 0, 999, DEFAULT_SCORING.penalty),
    },
  };
}

export function makeId(now = Date.now()) {
  return now.toString(36) + Math.random().toString(36).slice(2, 7);
}

export function createGame({ names, firstDealer = 0, rules = DEFAULT_RULES, id, now = Date.now() }) {
  if (!Array.isArray(names) || names.length < MIN_PLAYERS || names.length > MAX_PLAYERS) {
    throw new RangeError(`A game needs ${MIN_PLAYERS}–${MAX_PLAYERS} players`);
  }
  const n = names.length;
  return {
    v: 1,
    id: id ?? makeId(now),
    createdAt: now,
    updatedAt: now,
    finishedAt: null,
    players: names.map((name, i) => ({ id: i, name: String(name) })),
    firstDealer: ((Math.round(firstDealer) % n) + n) % n,
    rules: normalizeRules(rules, n),
    rounds: [],
    live: null,
  };
}

export function totalRounds(game) {
  const max = maxRounds(activePlayers(game).length, game.rules.deckSize);
  const r = game.rules.rounds;
  return r ? Math.min(Math.max(1, r), max) : max;
}

/** Round index is 0-based; round 1 deals 1 card, round 2 deals 2 cards, ... */
export const cardsInRound = (roundIndex) => roundIndex + 1;

// ---------- players & seats ----------

export const joinedAt = (game, p) => game.players[p].joinedAt || 0;

export const leftAt = (game, p) => game.players[p].leftAt ?? null;

/** Still in the game (has not left). */
export const isActive = (game, p) => leftAt(game, p) == null;

export function activePlayers(game) {
  return game.players.map((_, p) => p).filter((p) => isActive(game, p));
}

/** Did player `p` take part in round `roundIndex`? */
export const inRound = (game, p, roundIndex) => {
  const left = leftAt(game, p);
  return joinedAt(game, p) <= roundIndex && (left == null || roundIndex < left);
};

export function playersInRound(game, roundIndex) {
  return game.players.map((_, p) => p).filter((p) => inRound(game, p, roundIndex));
}

/** Seating order (clockwise) as player indices. */
export function seatOrder(game) {
  const s = game.seats;
  return Array.isArray(s) && s.length === game.players.length ? s.slice() : game.players.map((_, p) => p);
}

/** Next seat clockwise after `p`; with a round given, skips players not in that round. */
export function nextSeat(game, p, roundIndex = null) {
  const s = seatOrder(game);
  const i = s.indexOf(p);
  for (let k = 1; k <= s.length; k++) {
    const q = s[(i + k) % s.length];
    if (roundIndex == null || inRound(game, q, roundIndex)) return q;
  }
  return p;
}

/** Dealer of a round: recorded for played rounds, otherwise the seat after the previous dealer. */
export function dealerIndex(game, roundIndex) {
  let stored = null;
  if (roundIndex < game.rounds.length) stored = game.rounds[roundIndex].dealer;
  else if (roundIndex === game.rounds.length && game.live) stored = game.live.dealer;
  if (stored != null) return stored;
  if (roundIndex === 0) return game.firstDealer;
  return nextSeat(game, dealerIndex(game, roundIndex - 1), roundIndex);
}

/** Players in bidding order: starts left of the dealer, the dealer bids last. */
export function biddingOrder(game, roundIndex) {
  const seats = seatOrder(game).filter((p) => inRound(game, p, roundIndex));
  const i = seats.indexOf(dealerIndex(game, roundIndex));
  return [...seats.slice(i + 1), ...seats.slice(0, i + 1)];
}

/** True when every card is dealt, so there is no card left to turn up for trump. */
export function allCardsDealt(game, roundIndex) {
  return cardsInRound(roundIndex) * playersInRound(game, roundIndex).length >= game.rules.deckSize;
}

// ---------- scoring ----------

export function roundScore(bid, tricks, scoring = DEFAULT_SCORING) {
  if (bid === tricks) return scoring.base + scoring.perTrick * tricks;
  return -scoring.penalty * Math.abs(bid - tricks);
}

export function effectiveBid(round, p) {
  return round.bids[p] + ((round.adjust && round.adjust[p]) || 0);
}

export function newLiveRound(playerCount) {
  return {
    phase: 'bid',
    bids: Array(playerCount).fill(null),
    tricks: Array(playerCount).fill(null),
    adjust: Array(playerCount).fill(0),
  };
}

/**
 * With the "bids may not add up" rule the dealer (last bidder) may not bid the value
 * that makes the total equal the cards. Returns that value once all others have bid.
 */
export function forbiddenBid(game, roundIndex, bids) {
  return forbiddenBidFor(game, roundIndex, bids, dealerIndex(game, roundIndex));
}

/** Same check for any player, used when a bid is corrected after everyone has bid. */
export function forbiddenBidFor(game, roundIndex, bids, player) {
  if (!game.rules.noEvenBids) return null;
  const cards = cardsInRound(roundIndex);
  let others = 0;
  for (const p of playersInRound(game, roundIndex)) {
    if (p === player) continue;
    if (bids[p] == null) return null;
    others += bids[p];
  }
  const f = cards - others;
  return f >= 0 && f <= cards ? f : null;
}

/**
 * Rules to check an edit of a scored round against. Optional rules can be switched
 * during a game, so a rule the round already relied on stays allowed for that round.
 */
export function rulesForRound(game, roundIndex, round) {
  const cards = cardsInRound(roundIndex);
  const rules = { ...game.rules };
  if (round.adjust && round.adjust.some((a) => a)) rules.cloud = true;
  if (sum(round.tricks) === cards - 1) rules.bomb = true;
  if (sum(round.bids) === cards) rules.noEvenBids = false;
  return rules;
}

const OK = Object.freeze({ ok: true });
const fail = (code, params = {}) => ({ ok: false, code, params });

export function validateBids(game, roundIndex, bids) {
  const cards = cardsInRound(roundIndex);
  const ps = playersInRound(game, roundIndex);
  if (!bids || ps.some((p) => bids[p] == null)) return fail('errBidsMissing');
  if (ps.some((p) => !Number.isInteger(bids[p]) || bids[p] < 0 || bids[p] > cards)) return fail('errRange', { cards });
  if (game.rules.noEvenBids && sum(ps.map((p) => bids[p])) === cards) {
    const dealer = dealerIndex(game, roundIndex);
    return fail('errBidsEven', { cards, name: game.players[dealer].name });
  }
  return OK;
}

export function allowedTrickTotals(game, roundIndex) {
  const cards = cardsInRound(roundIndex);
  return game.rules.bomb ? [cards, cards - 1] : [cards];
}

export function validateTricks(game, roundIndex, round) {
  const cards = cardsInRound(roundIndex);
  const ps = playersInRound(game, roundIndex);
  const { tricks } = round;
  if (!tricks || ps.some((p) => tricks[p] == null)) return fail('errTricksMissing');
  if (ps.some((p) => !Number.isInteger(tricks[p]) || tricks[p] < 0 || tricks[p] > cards)) return fail('errRange', { cards });
  if (!allowedTrickTotals(game, roundIndex).includes(sum(ps.map((p) => tricks[p])))) {
    return fail(game.rules.bomb ? 'errTricksSumBomb' : 'errTricksSum', { cards, less: cards - 1 });
  }
  const adjust = round.adjust || [];
  const changed = [];
  for (const p of ps) {
    const a = adjust[p] || 0;
    if (a === 0) continue;
    if (!game.rules.cloud || (a !== 1 && a !== -1)) return fail('errCloud');
    // The new bid may exceed the cards in the round (bid everything, then win the cloud).
    const eb = round.bids[p] + a;
    if (eb < 0 || eb > cards + 1 || tricks[p] < 1) return fail('errCloud');
    changed.push(p);
  }
  if (changed.length > 1) return fail('errCloud');
  return OK;
}

export function validateRound(game, roundIndex, round) {
  const b = validateBids(game, roundIndex, round.bids);
  return b.ok ? validateTricks(game, roundIndex, round) : b;
}

/**
 * Cloud adjustments the given player could make this round, in toggle order. Up is
 * always possible, even past the number of cards; down only from a bid of 1 or more.
 */
export function cloudOptions(game, roundIndex, round, p) {
  if (!game.rules.cloud || round.bids[p] == null) return [0];
  const opts = [0, 1];
  if (round.bids[p] - 1 >= 0) opts.push(-1);
  return opts;
}

/**
 * Per-round points and running totals. Entries are null for rounds a player did not
 * play (before joining). A late joiner's running total starts at their `startScore`.
 */
export function scoreTable(game) {
  const n = game.players.length;
  const run = game.players.map(() => null);
  const hits = Array(n).fill(0);
  const played = Array(n).fill(0);
  const deltas = [];
  const totals = [];
  game.rounds.forEach((round, r) => {
    const d = [];
    for (let p = 0; p < n; p++) {
      if (!inRound(game, p, r)) {
        d.push(null);
        continue;
      }
      if (run[p] == null) run[p] = game.players[p].startScore || 0;
      const eb = effectiveBid(round, p);
      const pts = roundScore(eb, round.tricks[p], game.rules.scoring);
      if (eb === round.tricks[p]) hits[p]++;
      played[p]++;
      run[p] += pts;
      d.push(pts);
    }
    deltas.push(d);
    totals.push(run.slice());
  });
  const final = run.map((v, p) => v ?? (game.players[p].startScore || 0));
  return { deltas, totals, final, hits, played };
}

/** Score of every player after 0, 1, …, R rounds; null before they joined or after they left. */
export function scoreSeries(game) {
  const { totals } = scoreTable(game);
  const R = game.rounds.length;
  return game.players.map((pl, p) => {
    const j = joinedAt(game, p);
    const s = [];
    for (let i = 0; i <= R; i++) {
      const left = leftAt(game, p);
      if (i < j || (left != null && i > left)) s.push(null);
      else if (i === j) s.push(pl.startScore || 0);
      else s.push(totals[i - 1][p]);
    }
    return s;
  });
}

/** Sort players by score; equal scores share a rank (1, 1, 3). */
export function ranking(scores) {
  const rows = scores
    .map((score, player) => ({ player, score, rank: 0 }))
    .sort((a, b) => b.score - a.score || a.player - b.player);
  let prev = null;
  rows.forEach((row, i) => {
    if (row.score !== prev) {
      row.rank = i + 1;
      prev = row.score;
    } else {
      row.rank = rows[i - 1].rank;
    }
  });
  return rows;
}

export function isFinished(game) {
  return game.rounds.length >= totalRounds(game);
}

/** Move the live round into the scored rounds. */
export function commitLiveRound(game, now = Date.now()) {
  const r = game.rounds.length;
  const live = game.live;
  if (!live) throw new Error('No round in progress');
  const check = validateRound(game, r, live);
  if (!check.ok) return check;
  const dealer = dealerIndex(game, r);
  game.rounds.push({ bids: live.bids.slice(), tricks: live.tricks.slice(), adjust: live.adjust.slice(), dealer });
  game.live = null;
  game.updatedAt = now;
  if (isFinished(game)) game.finishedAt = now;
  return OK;
}

/** Re-open the last scored round so it can be corrected. */
export function undoLastRound(game, now = Date.now()) {
  const r = game.rounds.length - 1;
  if (r < 0) return false;
  const dealer = dealerIndex(game, r);
  const last = game.rounds.pop();
  const adjust = last.adjust ? last.adjust.slice() : Array(game.players.length).fill(0);
  game.live = { phase: 'play', bids: last.bids.slice(), tricks: last.tricks.slice(), adjust, dealer };
  game.finishedAt = null;
  game.updatedAt = now;
  return true;
}

// ---------- players joining mid-game ----------

/** Average score of the players still in the game, rounded down. */
export function averageScore(game) {
  const { final } = scoreTable(game);
  const ps = activePlayers(game);
  return Math.floor(sum(ps.map((p) => final[p])) / ps.length);
}

export function canAddPlayer(game) {
  const n = activePlayers(game).length;
  if (n >= MAX_PLAYERS) return fail('errMaxPlayers', { max: MAX_PLAYERS });
  // The next round deals one card more than the last one to everybody, new player included.
  if (maxRounds(n + 1, game.rules.deckSize) <= game.rounds.length) return fail('errNoRoundsLeft', { players: n + 1 });
  return OK;
}

/**
 * Seat a new player after `after` (a player index; default: the last seat). They play
 * from the current round on, starting at `startScore`. Entries already made for the
 * current round are cleared, since the cards have to be dealt again.
 */
export function addPlayer(game, { name, after = null, startScore = 0, now = Date.now() }) {
  const check = canAddPlayer(game);
  if (!check.ok) return check;
  const r = game.rounds.length;
  // Record every dealer first, so the new seat does not change who dealt earlier rounds.
  for (let i = 0; i < r; i++) if (game.rounds[i].dealer == null) game.rounds[i].dealer = dealerIndex(game, i);
  const liveDealer = dealerIndex(game, r);
  const p = game.players.length;
  const seats = seatOrder(game);
  const pos = after == null || !seats.includes(after) ? seats.length : seats.indexOf(after) + 1;
  seats.splice(pos, 0, p);
  game.players.push({ id: p, name: String(name), joinedAt: r, startScore: Math.round(Number(startScore)) || 0 });
  game.seats = seats;
  game.live = { ...newLiveRound(p + 1), dealer: liveDealer };
  game.updatedAt = now;
  return OK;
}

// ---------- players leaving mid-game ----------

export function canLeave(game, p) {
  if (!game.players[p] || !isActive(game, p)) return fail('errAlreadyLeft');
  if (activePlayers(game).length - 1 < MIN_PLAYERS) return fail('errMinPlayers', { min: MIN_PLAYERS });
  return OK;
}

/** Rounds the game would have if `p` left now and the round count follows the deck. */
export function roundsAfterLeaving(game, p) {
  const n = activePlayers(game).length - (isActive(game, p) ? 1 : 0);
  const max = maxRounds(n, game.rules.deckSize);
  const r = game.rules.rounds;
  return r ? Math.min(Math.max(1, r), max) : max;
}

/**
 * Player `p` leaves before the current round: their score stays as it is, they keep
 * their seat but no longer bid or deal. Fewer players fit more rounds in the deck;
 * `keepRounds` (default) keeps the number of rounds the game had. Entries already
 * made for the current round are cleared, since the cards have to be dealt again.
 */
export function leavePlayer(game, p, { keepRounds = true, now = Date.now() } = {}) {
  const check = canLeave(game, p);
  if (!check.ok) return check;
  const r = game.rounds.length;
  for (let i = 0; i < r; i++) if (game.rounds[i].dealer == null) game.rounds[i].dealer = dealerIndex(game, i);
  const before = totalRounds(game);
  let liveDealer = dealerIndex(game, r);
  game.players[p].leftAt = r;
  if (liveDealer === p) liveDealer = nextSeat(game, p, r); // the next player deals instead
  if (keepRounds && game.rules.rounds == null && totalRounds(game) !== before) game.rules.rounds = before;
  game.live = { ...newLiveRound(game.players.length), dealer: liveDealer };
  game.updatedAt = now;
  return OK;
}

/** Has anything been entered for the round in progress? */
export function liveHasEntries(game) {
  const live = game.live;
  if (!live) return false;
  return live.bids.some((b) => b != null) || live.tricks.some((x) => x != null) || live.adjust.some((a) => a);
}
