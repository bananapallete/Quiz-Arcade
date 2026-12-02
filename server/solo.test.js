// 싱글플레이: 모드마다 끝까지 진행되고 결과 요약이 나오는지
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SoloGame, MODES, LEVELS } from './solo.js';
import { PHASE } from '../shared/constants.js';

const chars = JSON.parse(readFileSync(new URL('./characters.json', import.meta.url), 'utf8'));
const finish = (g) => { for (let i = 0; i < 30 * 400 && g.phase !== PHASE.REVEAL; i++) g.update(1 / 30); };

for (const mode of Object.keys(MODES)) {
  test(`싱글 ${mode}: 인원·팀 구성, 끝나면 결과 요약`, () => {
    const g = new SoloGame(chars, mode, 'hard', { token: 'me', name: '나', charId: 'knight' });
    assert.equal(g.players.size, MODES[mode].n);
    const teams = [...g.players.values()].map((p) => p.team);
    if (mode === 'brawl') assert.deepEqual([teams.filter((t) => t === 1).length, teams.filter((t) => t === 2).length], [5, 5]);
    if (mode === 'tour') for (const t of [1, 2, 3, 4]) assert.equal(teams.filter((x) => x === t).length, 2);
    if (mode === 'survival' || mode === 'kills' || mode === 'coin') assert.ok(teams.every((t) => t === 0));
    assert.ok([...g.players.values()].filter((p) => p.isBot).every((p) => p.lv === LEVELS.hard));
    finish(g);
    assert.equal(g.phase, PHASE.REVEAL);
    const s = g.reveal.solo;
    assert.equal(s.mode, mode);
    assert.ok(s.rank >= 1 && s.rank <= s.n, JSON.stringify(s));
  });
}

test('최후의 1인: 내가 쓰러지면 바로 끝나고 부활 없음', () => {
  const g = new SoloGame(chars, 'survival', 'normal', { token: 'me', name: '나', charId: 'knight' });
  for (let i = 0; i < 30 * 9; i++) g.update(1 / 30); // 준비 시간 지남
  const me = g.players.get('me');
  me.hp = 1; g._applyHit(me, [...g.players.values()].find((p) => p.isBot), 50, 0, 1, 0);
  g.update(1 / 30);
  assert.equal(g.phase, PHASE.REVEAL);
  assert.ok(g.reveal.solo.rank > 1);
});

test('토너먼트: 봇끼리 대진은 바로 결과, 내 경기만 진행', () => {
  const g = new SoloGame(chars, 'tour', 'normal', { token: 'me', name: '나', charId: 'knight' });
  const mine = g.players.get('me').team;
  assert.ok(g.tour.cur.includes(mine));
  assert.equal(g.tour.log.length, 1);
});
