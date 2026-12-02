import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { Game } from './game.js';
import { SoloGame, MODES } from './solo.js';
import { starsOf } from './balance.js';
import { BROADCAST_HZ, TICK_HZ } from '../shared/constants.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 3000;
const HOST_KEY = process.env.HOST_KEY || ''; // 비워두면 누구나 /host 사용 가능 (배포 시 꼭 설정)
const isProd = process.env.NODE_ENV === 'production';

const characters = JSON.parse(readFileSync(path.join(root, 'server/characters.json'), 'utf8'));
// 문제 파일: 기본 server/quizzes.json (QUIZ_FILE로 바꿀 수 있음, 시트는 tools/quiz_csv.mjs로 변환). 테스트는 server/quizzes.test.json을 씀
const quizzes = JSON.parse(readFileSync(path.resolve(root, process.env.QUIZ_FILE || 'server/quizzes.json'), 'utf8'));
const game = new Game(characters, quizzes);

const app = express();
const http = createServer(app);
const io = new Server(http, { perMessageDeflate: { threshold: 1024, zlibDeflateOptions: { level: 1 } } }); // 상태 패킷(약 12KB)을 압축: 전송량이 약 1/10

function lanOrigin() {
  for (const list of Object.values(networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) return `http://${i.address}:${PORT}`;
  }
  return null;
}

const stars = starsOf(characters);
app.get('/api/characters', (_req, res) => {
  res.json(Object.fromEntries(Object.entries(characters).map(([id, c]) => [id, { name: c.name, sprite: c.sprite, type: c.attack.type, skill: c.skill?.type || 'run', role: c.role, atkInfo: c.atkInfo, ultName: c.ult?.name, ultDesc: c.ult?.desc, rec: c.rec, stars: stars[id], sk: c.skill, runGauge: c.runGauge, tint: c.tint || null, scale: c.scale || 1 }])));
});
app.get('/api/info', (_req, res) => res.json({ lanOrigin: lanOrigin(), publicUrl: process.env.PUBLIC_URL || null, hostKeyRequired: !!HOST_KEY }));

// /play → play.html 처럼 확장자 없는 주소 지원
const pages = new Set(['play', 'host', 'screen', 'solo']);
app.use((req, _res, next) => {
  const name = req.path.replace(/^\/|\/$/g, '');
  if (pages.has(name)) req.url = `/${name === 'solo' ? 'play' : name}.html${req.url.slice(req.path.length)}`; // /solo는 참가자 화면을 싱글플레이로
  next();
});

if (isProd) {
  if (!existsSync(path.join(root, 'dist'))) console.warn('dist/ 가 없습니다. 먼저 npm run build 를 실행하세요.');
  app.use(express.static(path.join(root, 'dist')));
} else {
  const { createServer: createVite } = await import('vite');
  const vite = await createVite({ root, server: { middlewareMode: true }, appType: 'mpa' });
  app.use(vite.middlewares);
}

// ---------- 소켓 ----------
const BOOT = String(Date.now()); // 서버가 새로 뜰 때마다 바뀜 → 열려 있던 화면이 새 버전으로 새로고침
io.on('connection', (socket) => {
  socket.emit('boot', BOOT);
  socket.on('join', (data, ack) => {
    if (data?.token && game.kicked.has(data.token)) return ack?.({ ok: false, kicked: true }); // 내보낸 사람: 저장된 정보로 자동 입장 못 함
    const token = data?.token && game.players.has(data.token) ? data.token : randomUUID();
    const p = game.join({ token, name: data?.name, charId: data?.charId });
    if (!p) return ack?.({ ok: false, error: '인원이 가득 찼어요' });
    socket.data.pid = p.id; p.sock = socket.id; // 마지막으로 붙은 소켓만 연결 상태를 바꿀 수 있음
    ack?.({ ok: true, token: p.id, name: p.name, charId: p.charId, cfg: p.cfg });
  });

  socket.on('input', (i) => { if (socket.data.pid) game.setInput(socket.data.pid, i); });
  socket.on('attack', (aim) => { if (socket.data.pid) game.attack(socket.data.pid, aim); });
  socket.on('ult', (aim) => { if (socket.data.pid) game.ult(socket.data.pid, aim); });
  socket.on('rename', (name, ack) => { ack?.({ ok: socket.data.pid ? game.rename(socket.data.pid, String(name)) : false }); });
  socket.on('char', (charId, ack) => { ack?.(socket.data.pid ? { ok: game.setChar(socket.data.pid, String(charId)), wait: game.charWait(socket.data.pid) } : { ok: false }); });
  socket.on('aimq', (aim, ack) => { ack?.(socket.data.pid ? game.aimPreview(socket.data.pid, aim) : null); }); // 조준 표시용 (공격은 하지 않음)
  socket.on('skill', () => { if (socket.data.pid) game.skill(socket.data.pid); });

  socket.on('screen:join', () => socket.join('screens'));

  socket.on('host:auth', (key, ack) => {
    if (HOST_KEY && key !== HOST_KEY) return ack?.({ ok: false });
    socket.data.isHost = true;
    socket.join('hosts');
    ack?.({ ok: true, ...game.hostInfo() });
  });
  const host = (name, fn) => socket.on(name, (data, ack) => {
    if (!socket.data.isHost) return;
    const res = fn(data);
    io.to('hosts').emit('host:info', game.hostInfo());
    ack?.(res ?? { ok: true });
  });
  host('host:ask', (d) => ({ ok: game.ask(Number(d?.id)) }));
  host('host:end', () => game.endQuestion());
  host('host:reset', () => game.resetScores());
  host('host:resetCoins', () => ({ ok: game.resetCoins() }));
  host('host:gather', () => { game.gather(); io.emit('gathered'); });
  host('host:previewMap', (d) => { const ok = game.previewMap(Number(d?.id)); if (ok) io.emit('gathered'); return { ok }; });
  host('host:addQuestion', (d) => game.addQuestion(d || {}));
  host('host:addBot', (d) => {
    const n = Math.min(30, Math.max(1, Number(d?.count) || 1));
    for (let i = 0; i < n; i++) game.addBot(d?.mode, d?.charId);
  });
  host('host:calFinish', () => ({ ok: game.calFinish() }));
  host('host:clearBots', () => game.clearBots());
  host('host:adjust', (d) => ({ ok: game.adjust(String(d?.id), d?.delta) }));
  host('host:adjustTeam', (d) => ({ ok: game.adjustTeam(d?.team, d?.delta) }));
  host('host:teams', (d) => ({ ok: game.autoTeams(d?.n) }));
  host('host:setTeam', (d) => ({ ok: game.setTeam(String(d?.id), d?.team) }));
  host('host:rep', (d) => ({ ok: game.toggleRep(String(d?.id)) }));
  host('host:setTime', (d) => ({ ok: game.setQuestionTime(Number(d?.id), d?.sec) })); // 문제 제한시간
  host('host:setMode', (d) => ({ ok: game.setQuestionMode(Number(d?.id), d?.mode) })); // 동전 모으기 개인전 ↔ 팀전
  host('host:realSet', (d) => ({ ok: game.realSet(String(d?.id), d?.pts) }));
  host('host:realTeam', (d) => ({ ok: game.realTeam(d?.team, d?.pts) }));
  host('host:undo', () => ({ ok: game.undoScore() }));
  host('host:pause', (d) => ({ ok: game.pauseTimer(d?.on) }));
  host('host:addTime', (d) => ({ ok: game.addTime(d?.sec) }));
  host('host:noAtk', (d) => ({ ok: game.setNoAtk(d?.on) }));
  host('host:noUlt', (d) => ({ ok: game.setNoUlt(d?.on) }));
  host('host:god', (d) => ({ ok: game.setGod(d?.on) }));
  host('host:hideAns', (d) => ({ ok: game.setHideAns(d?.on) }));
  host('host:qr', (d) => ({ ok: game.setQr(d?.on) }));
  host('host:faces', (d) => ({ ok: game.setFaces(d?.on) })); // 대기실 친구 얼굴 보이기/숨기기
  host('host:reloadAll', () => { io.except('hosts').emit('reload'); return { ok: true }; }); // 진행자 외 모든 화면 새로고침
  host('host:cast', (d) => ({ ok: game.setCast(d?.m, d?.id) }));
  host('host:freeze', (d) => ({ ok: game.setFrozen(d?.on) }));
  host('host:x2', (d) => ({ ok: game.setMultiplier(d?.on ? 2 : 1) }));
  host('host:announce', (d) => ({ ok: game.announce(d?.text, d?.sec) }));
  host('host:screen', (d) => ({ ok: game.setScreen(d?.mode) }));
  host('host:rename', (d) => ({ ok: game.rename(String(d?.id), d?.name) }));
  host('host:kick', (d) => { const id = String(d?.id), ok = game.kick(id); for (const s of io.sockets.sockets.values()) if (s.data.pid === id) { s.emit('kicked'); s.disconnect(true); } return { ok }; });
  host('host:lobby', () => { game.cancelQuestion(); game._dropLobbyCoins(); game.gather(); io.emit('gathered'); return { ok: true }; }); // 대기실로: 문제를 닫고 모두 모음 (점수는 그대로)
  host('host:coinRain', (d) => ({ ok: game.coinRain(Number(d?.n) || 24) }));
  host('host:realConfirm', () => ({ ok: game.realConfirm() }));
  host('host:realReveal', () => ({ ok: game.realReveal() }));
  host('host:botAttack', (d) => { game.botsCanAttack = !!d?.on; });

  socket.on('disconnect', () => { const p = socket.data.pid && game.players.get(socket.data.pid); if (p && p.sock === socket.id) game.setConnected(p.id, false); }); // 폰 재접속: 새 소켓이 먼저 붙고 옛 소켓이 늦게 끊겨도 접속 유지
});

// 기본 봇: 서로 공격하는 15마리 (호스트 화면에서 제거 가능)
const charIds = Object.keys(characters);
game.botsCanAttack = true;
game.syncFaces(); // 대기실 가장자리에 출제자 얼굴 (때려서 투표)

// ---------- 싱글플레이: 소켓마다 독립된 게임 (/solo 네임스페이스) ----------
const solos = new Map(); // 소켓 → SoloGame
io.of('/solo').on('connection', (socket) => {
  socket.emit('boot', BOOT);
  const g = () => solos.get(socket);
  socket.on('solo:start', (d, ack) => {
    const mode = String(d?.mode), charId = characters[d?.charId] ? d.charId : Object.keys(characters)[0];
    if (!MODES[mode]) return ack?.({ ok: false });
    const sg = new SoloGame(characters, mode, String(d?.diff), { token: 'me', name: String(d?.name || '나').slice(0, 10), charId });
    solos.set(socket, sg);
    const p = sg.players.get(sg.me);
    ack?.({ ok: true, token: p.id, name: p.name, charId: p.charId, cfg: p.cfg });
  });
  socket.on('solo:quit', () => solos.delete(socket));
  socket.on('input', (i) => g()?.setInput('me', i));
  socket.on('attack', (aim) => g()?.attack('me', aim));
  socket.on('ult', (aim) => g()?.ult('me', aim));
  socket.on('skill', () => g()?.skill('me'));
  socket.on('aimq', (aim, ack) => { ack?.(g()?.aimPreview('me', aim) ?? null); });
  socket.on('disconnect', () => solos.delete(socket));
});

// ---------- 루프 ----------
let last = performance.now();
setInterval(() => {
  const now = performance.now();
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  game.update(dt);
  for (const sg of solos.values()) sg.update(dt);
}, 1000 / TICK_HZ);

let roundsSeen = 0, histSeen = 0;
setInterval(() => {
  io.emit('state', { ...game.snapshot(), lb: game.leaderboard(), glb: game.gameBoard() }); // glb: 이번 게임 점수 (폰 좌측 상단)
  for (const [sock, sg] of solos) sock.emit('state', { ...sg.snapshot(), lb: sg.leaderboard(), glb: sg.gameBoard() });
  if (game.rounds.length !== roundsSeen || game.histSeq !== histSeen) { roundsSeen = game.rounds.length; histSeen = game.histSeq; io.to('hosts').emit('host:info', game.hostInfo()); } // 시간이 다 돼서 끝난 경기도 진행자 화면 기록에 바로 반영
}, 1000 / BROADCAST_HZ);

http.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  퀴즈 게임 서버: http://localhost:${PORT}`);
  const lan = lanOrigin();
  if (lan) console.log(`  같은 와이파이의 폰: ${lan}/play`);
  console.log(`  화면(빔프로젝터): /screen   호스트: /host${HOST_KEY ? ' (키 필요)' : ''}\n`);
});
