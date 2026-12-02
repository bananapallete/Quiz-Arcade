// 싱글플레이: 한 사람만 들어가는 독립된 게임. 나머지는 난이도별 봇
import { Game } from './game.js';
import { BRAWL_MAP, pushOut } from '../shared/brawlMap.js';
import { PHASE, READ_SEC } from '../shared/constants.js';

/** 난이도: 체력·공격력은 그대로, 행동만 다름 */
export const LEVELS = {
  easy: { react: 0.6, atk: 0.5, aimErr: 0.6, ult: 0, flee: 0, loot: 0.6 },
  normal: { react: 0.25, atk: 0.8, aimErr: 0.2, ult: 1, flee: 1, loot: 1 },
  hard: { react: 0, atk: 1, aimErr: 0, lead: true, ult: 2, flee: 2, chase: true, focus: true, loot: 1.4 },
};

/** 모드: n = 전체 인원 */
export const MODES = {
  tour: { n: 8, q: { type: 'brawl', tour: true, text: '2:2 토너먼트', time: 90, pts: 5 } },
  survival: { n: 8, q: { type: 'brawl', text: '최후의 1인', time: 180, pts: 5 } },
  kills: { n: 8, q: { type: 'brawl', text: '킬 경쟁', time: 120, pts: 5 } },
  coin: { n: 8, q: { type: 'coin', text: '동전 모으기', time: 60, pts: 5 } },
  brawl: { n: 10, q: { type: 'brawl', text: '5:5 대난투', time: 180, pts: 5 } },
};

const SOLO_PREP = 5; // 시작 뒤 공격 불가 시간 (멀티의 10초보다 짧게)
const ffa = (m) => m === 'survival' || m === 'kills';

export class SoloGame extends Game {
  /** @param me {token, name, charId} */
  constructor(characters, mode, diff, me) {
    super(characters, [{ ...MODES[mode].q, answer: null }]);
    this.mode = mode; this.diff = LEVELS[diff] ? diff : 'normal';
    this.botsCanAttack = true;
    this.deaths = []; // 최후의 1인: 쓰러진 순서
    const ids = Object.keys(characters);
    const p = this.join(me); this.me = p.id;
    for (let i = 1; i < MODES[mode].n; i++) {
      const b = this.addBot('aggro', ids[Math.floor(Math.random() * ids.length)]);
      b.name = `${characters[b.charId].name}`; b.lv = LEVELS[this.diff];
    }
    const all = [...this.players.values()]; // 나는 항상 1팀
    all.forEach((o, i) => {
      o.team = mode === 'brawl' ? (i < 5 ? 1 : 2) : mode === 'tour' ? 1 + Math.floor(i / 2) : 0;
    });
    this.teamCount = mode === 'tour' ? 4 : mode === 'brawl' ? 2 : 0;
    this.ask(1);
  }

  _begin(q) { const r = super._begin(q); this.prepUntil = this.t + READ_SEC + SOLO_PREP; return r; }

  _tourStartMatch(read = true) { super._tourStartMatch(read); if (read) this.prepUntil = this.t + READ_SEC + SOLO_PREP; }

  /** 토너먼트: 내 팀 경기만 직접 하고, 봇끼리 대진은 바로 결과 */
  _tourNextRound() {
    super._tourNextRound();
    const t = this.tour, mine = this.players.get(this.me).team;
    for (;;) {
      t.queue = t.queue.filter((m) => {
        if (m.includes(mine)) return true;
        const w = m[Math.random() < 0.5 ? 0 : 1];
        t.log.push({ r: t.round, a: m[0], b: m[1], w }); t.won.push(w); t.place[w === m[0] ? m[1] : m[0]] = t.round;
        return false;
      });
      if (t.queue.length) return;
      t.alive = [...t.won, ...t.byes];
      if (t.alive.length <= 1) return;
      super._tourNextRound();
    }
  }

  _brawlSetup() {
    if (!ffa(this.mode)) return super._brawlSetup();
    const ps = this.contestants().filter((p) => p.connected);
    if (this.mode === 'kills') { this.gather(); for (const p of ps) p.invUntil = this.t + READ_SEC; return; } // 킬 경쟁: 좁은 기본 맵에서 난전
    this.map = BRAWL_MAP; this.solids = true;
    const off = Math.random() * Math.PI * 2;
    ps.forEach((p, i) => { // 맵 둘레에 고르게
      const a = off + (i / ps.length) * Math.PI * 2;
      const s = pushOut(BRAWL_MAP.w / 2 + Math.cos(a) * 32, BRAWL_MAP.h / 2 + Math.sin(a) * 16, p.cfg.radius + 0.2);
      p.x = s.x; p.y = s.y; p.face = Math.cos(a) > 0 ? -1 : 1; p.kx = p.ky = 0; p.ghost = false; p.invUntil = this.t + READ_SEC;
    });
    if (this.mode === 'survival') this.brawl = { ids: new Set(ps.map((p) => p.id)), pts: 5, groups0: ps.length };
  }

  _brawlRevive(dt) { if (this.mode !== 'survival') super._brawlRevive(dt); } // 개인전은 부활 없음

  _ko(target) {
    const ghost0 = target.ghost;
    super._ko(target);
    if (this.mode === 'survival' && target.ghost && !ghost0) this.deaths.push(target.id);
  }

  _finishBrawl() {
    if (this.mode !== 'survival') return super._finishBrawl();
    const ps = [...this.brawl.ids].map((id) => this.players.get(id)).filter(Boolean);
    const alive = ps.filter((p) => !p.ghost).sort((a, b) => b.hp - a.hp);
    const order = [...alive, ...[...this.deaths].reverse().map((id) => this.players.get(id)).filter(Boolean)];
    this._ffaReveal(order.map((p) => ({ p, v: p.gs.k })));
    for (const p of ps) { p.ghost = false; p.hp = p.cfg.hp; }
    this.brawl = null; this._endBrawlWorld();
  }

  _killsFinish() {
    const ps = this.contestants().filter((p) => p.connected).sort((a, b) => b.gs.k - a.gs.k || a.gs.d - b.gs.d);
    this._ffaReveal(ps.map((p) => ({ p, v: p.gs.k })));
    this._endBrawlWorld();
  }

  /** 개인전 결과: 같은 값이면 같은 등수(킬 경쟁만) */
  _ffaReveal(rows) {
    let rank = 0, prev = null;
    const results = rows.map((r, i) => {
      if (this.mode === 'survival' || r.v !== prev) { rank = i + 1; prev = r.v; }
      return { id: r.p.id, name: r.p.name, team: 0, correct: rank === 1, gain: 0, rank, got: r.v };
    });
    this.reveal = { answer: null, brawl: true, results, winners: [] };
    this.phase = PHASE.REVEAL;
  }

  update(dt) {
    if (this.mode === 'kills' && this.phase === PHASE.MOVING && this.t + dt >= this.phaseEnd) this._killsFinish();
    super.update(dt);
    if (this.mode === 'survival' && this.brawl && this.phase === PHASE.MOVING && this.players.get(this.me)?.ghost) this._finishBrawl(); // 내가 쓰러지면 바로 끝
    if (this.phase === PHASE.REVEAL && this.reveal && !this.reveal.solo) this.reveal.solo = this._summary();
  }

  /** 결과 요약: rank(1부터) · n(참가 단위 수) · v(킬·동전) */
  _summary() {
    const me = this.players.get(this.me), rv = this.reveal, mine = rv.results.find((r) => r.id === this.me);
    const s = { mode: this.mode, diff: this.diff, k: me.gs?.k || 0, d: me.gs?.d || 0 };
    if (this.mode === 'brawl') return { ...s, rank: mine?.correct ? 1 : 2, n: 2, win: !!mine?.correct };
    if (this.mode === 'tour') {
      const b = rv.bracket || [], champ = rv.winners[0]?.team, lostR = b.find((m) => m.w !== me.team && (m.a === me.team || m.b === me.team))?.r;
      const rank = champ === me.team ? 1 : rv.second === me.team ? 2 : lostR === 1 ? 3 : 2;
      return { ...s, rank, n: 4, win: rank === 1 };
    }
    return { ...s, rank: mine?.rank ?? rv.results.length, n: rv.results.length, win: mine?.rank === 1, v: mine?.got ?? 0 };
  }
}

// 상단 표시: 실시간 상황을 문제 문구 뒤에 붙임 · 순위표는 봇 포함 (킬, 동전 모드는 동전)
const _snap = Game.prototype.snapshot;
SoloGame.prototype.snapshot = function () {
  const s = _snap.call(this);
  if (s.q && this.mode === 'kills') s.q.text += `  🗡 ${this.players.get(this.me)?.gs?.k || 0}`;
  if (s.q && this.mode === 'survival' && this.brawl) s.q.text += `  👤 ${this._brawlAlive().length}`;
  return s;
};
SoloGame.prototype.gameBoard = function () {
  const coin = this.mode === 'coin', got = new Map((this.reveal?.results || []).map((r) => [r.id, r.got]));
  return this.contestants().filter((p) => p.connected).map((p) => ({ id: p.id, name: p.name, score: coin ? (this.coinRun ? this._coinGot(p) : got.get(p.id) ?? 0) : p.gs?.k || 0, coins: p.coins, team: p.team || 0 })).sort((a, b) => b.score - a.score);
};
