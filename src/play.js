import { autoReload } from './autoReload.js';
import './noZoom.js';
import { io } from 'socket.io-client';
import { mountPicker } from './charPicker.js';
import { addBtnIcons, setBtnLabel } from './btnIcons.js';
import { ultNeedsAim } from '../shared/ultAim.js';
import { mountQuizTop, renderQuizTop } from './quizTop.js';
import { dragAim } from './aimDrag.js';
import { BU, startWorld, WORLD_W, WORLD_H } from './world.js';
import { mountSolo } from './soloUi.js';
import { fmtScore, JOYSTICK_DEADZONE, PHASE } from '../shared/constants.js';

const $ = (s) => document.querySelector(s);
addBtnIcons();
const qtop = mountQuizTop();
const SOLO = location.pathname.replace(/\/$/, '') === '/solo'; // 싱글플레이: 나만의 판 (봇과 대결)
const socket = SOLO ? io('/solo') : io();
autoReload(socket);
import { isMuted, setMuted, setMuffled, unlockAudio } from './sfx.js';
import { mountFade } from './fade.js'; mountFade(socket);
const LS = 'quiz_player';
const load = () => { try { return JSON.parse(localStorage.getItem(LS) || 'null'); } catch { return null; } };
const save = (v) => { try { localStorage.setItem(LS, JSON.stringify(v)); } catch { /* 저장 불가 환경 */ } };
let me = null, ME = null, chars = {}; // me: { token, name, charId, skill, ult }
const mine = () => me && { cfg: { skill: { type: me.skill }, ult: me.ult } };

// ---------- 화면 ----------
const { scene } = startWorld('game', { fill: true });
window.__world = scene;
if (location.search.includes('debug')) { // 끊김 진단: ?debug 로 열면 화면 구석에 프레임·해상도·서버 응답 간격을 보여 줌
  const box = document.createElement('div'); box.style.cssText = 'position:fixed;left:6px;bottom:44px;z-index:99;background:#000b;color:#0f0;font:11px monospace;padding:4px 6px;border-radius:6px;white-space:pre;pointer-events:none'; document.body.append(box);
  let gaps = [], lastSt = performance.now(); socket.on('state', () => { const n = performance.now(); gaps.push(n - lastSt); lastSt = n; if (gaps.length > 40) gaps.shift(); });
  setInterval(() => { const g = scene.game.loop, avg = gaps.reduce((a, b) => a + b, 0) / (gaps.length || 1); box.textContent = `fps ${Math.round(g.actualFps)} dpr ${scene.dpr.toFixed(2)}\n서버 ${avg.toFixed(0)}ms (최대 ${Math.max(0, ...gaps).toFixed(0)})`; }, 500);
} // 테스트용 접근
let follow = true;
let spT = 0; // 신발(달리기) 아이템 효과 중이면 0→1: 달리는 시간 동안 줌아웃
let runT = 0; // 0 평소 → 1 달리는 중 (0.4초에 걸쳐 오감)
let deadT = 0; // 쓰러지면 0→1 (0.5초에 걸쳐): 줌인 + 흑백
let deadMs = 0, lastDz = 1; // 죽은 지 지난 시간(ms)과 마지막 줌 배율: 줌인 → 3초간 천천히 1.3배 줌아웃 → 1초간 천천히 다시 줌인
let eggT = 0; // 알이 된 지 지난 시간(ms): 알이 되면 줌인했다가 1초 뒤 줌아웃
const deathMsg = document.getElementById('deathMsg');
// 궁극기 줌인: 만화식 집중선 — 중앙에서 퍼져 나가는 흰 하프톤 도트 광선이 돌고 출렁이며 중앙으로 시선을 모음
const frameCv = document.createElement('canvas'); frameCv.id = 'ultframe'; document.body.append(frameCv);
const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
let frameSz = '';
function drawFrame(now, z) {
  if (z < 0.01) return;
  const CELL = 8, W = innerWidth, H = innerHeight, key = `${W}x${H}`;
  if (key !== frameSz) { frameSz = key; frameCv.width = W; frameCv.height = H; }
  const g = frameCv.getContext('2d'); g.clearRect(0, 0, W, H); g.fillStyle = '#fff';
  const N = 36, step = Math.floor(now / 70), r0 = 0.5 - 0.22 * z, spin = now / 4000; // 70ms마다 광선 배치가 바뀌고 천천히 돎
  for (let y = 0; y < H; y += CELL) for (let x = 0; x < W; x += CELL) {
    const dx = (x - W / 2) / (W / 2), dy = (y - H / 2) / (H / 2), r = Math.hypot(dx, dy) * 0.75;
    if (r < r0) continue;
    const ray = Math.floor(((Math.atan2(dy, dx) + spin + Math.PI) / (2 * Math.PI)) * N);
    if (hash(ray * 7 + step * 13) < 0.5) continue; // 어떤 광선은 비어 있음
    const s = Math.min(1, (r - r0) / (0.95 - r0)) * (0.7 + 0.5 * hash(ray + 3)), d = s * 1.25 * (0.85 + 0.15 * Math.sin(now / 90 + ray)) * CELL; // 바깥일수록 큰 점
    if (d < 1) continue;
    const sz = Math.round(d); g.fillRect(x + (CELL - sz) / 2, y + (CELL - sz) / 2, sz, sz);
  }
}
const PROJ_ULT = ['snipe', 'wave', 'barrage', 'boomerang']; // 멀리 쏘는 궁극기
let ultDir = null;
let ultAt = -1e9; // 내가 궁극기를 쓴 시각 (카메라 줌인용)
const ultZoom = () => { // 0.15초에 확 들어갔다가 0.75초 유지, 0.5초에 걸쳐 돌아옴 → 0~1
  const t = (performance.now() - ultAt) / 1000, e = (x) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
  return t < 0 ? 0 : t < 0.15 ? e(t / 0.15) : t < 0.9 ? 1 : t < 1.4 ? e(1 - (t - 0.9) / 0.5) : 0;
};
scene.onFrame = (sc, dt) => {
  ultAimNow();
  const cam = sc.cameras.main;
  const v = ME && sc.views.get(ME);
  const w = sc.scale.width, h = sc.scale.height;
  if (follow && v) {
    // 세로 화면은 폭 16.5칸, 가로 화면은 폭 24칸이 보이도록 (1칸 = 몸 폭 1개)
    runT = Math.max(0, Math.min(1, runT + (v.p.a === 'run' && me?.skill !== 'dash' ? dt : -dt) / 400)); // 대쉬 캐릭터는 대쉬 때 카메라 줌 변화 없음
    spT = Math.max(0, Math.min(1, spT + (v.p.sp > 0 && !v.p.st ? dt : -dt) / 400));
    const ease = Math.max(runT < 0.5 ? 4 * runT ** 3 : 1 - (-2 * runT + 2) ** 3 / 2, spT < 0.5 ? 4 * spT ** 3 : 1 - (-2 * spT + 2) ** 3 / 2); // 이즈 인/아웃 (달리기 또는 신발 효과 중 줌아웃)
    const dead = !!v.p.st, egg = dead && v.p.s === 'egg'; eggT = egg ? eggT + dt : 0;
    deadT = Math.max(0, Math.min(1, deadT + (dead && (!egg || eggT < 1000) ? dt : -dt) / 500)); // 알은 1초 동안만 줌인, 이후엔 알인 채로 줌아웃
    const de = deadT < 0.5 ? 4 * deadT ** 3 : 1 - (-2 * deadT + 2) ** 3 / 2;
    deadMs = dead ? deadMs + dt : 0; setMuffled(dead || !!v.p.gh); // 죽거나 유령이면 소리가 먹먹하게(문 너머에서 들리는 것처럼)
    if (dead) { // 죽음 줌: 0.5초 줌인(1.45배) → 3초 동안 서서히 1.3배 줌아웃 → 1초 동안 서서히 다시 줌인 (알은 2.5배 줌인 후 위에서 1초 뒤 줌아웃)
      const sec = deadMs / 1000, k = (a, b, u) => { const t = Math.max(0, Math.min(1, u)); return a + (b - a) * t * t * (3 - 2 * t); };
      lastDz = egg ? 2.5 : sec < 0.5 ? 1.45 : sec < 3.5 ? k(1.45, 1.45 / 1.3, (sec - 0.5) / 3) : sec < 4.5 ? k(1.45 / 1.3, 1.45, sec - 3.5) : 1.45;
    }
    { const z = ultZoom(); frameCv.style.opacity = z > 0.01 ? 1 : 0; drawFrame(performance.now(), z); }
    cam.setZoom((w / ((h > w ? 16.5 : 24) * BU * (1 + 0.3 * ease))) * (1 + 0.15 * ultZoom()) * (1 + (lastDz - 1) * de)); // 알이 되면 크게 줌인. 달리면 1.3배 줌 아웃, 궁극기는 1.22배, 쓰러지면 1.45배 줌인
    { const ch = !!v.p.cm; document.body.classList.toggle('charmed', ch); document.getElementById('charmMsg').hidden = !ch; } // 매혹당한 동안 내 화면이 분홍빛 + 안내 문구
    document.body.classList.toggle('dead', dead && v.p.s !== 'egg'); // 알이 된 동안엔 흑백 대신 컬러로(폭발 연출)
    deathMsg.hidden = !dead; if (dead) deathMsg.textContent = `${Math.ceil(v.p.rv)}초 뒤 부활합니다`;
    { const uz = ultDir ? ultZoom() : 0; cam.centerOn(v.x + (ultDir ? ultDir.dx * 2.2 * BU * uz : 0), v.y - 30 + (ultDir ? ultDir.dy * 2.2 * BU * uz : 0)); } // 투사체형 궁극기: 발사 방향으로 살짝 당겨 보여 줌
  } else {
    const mw = lastState?.mp ? lastState.mp[0] * BU : WORLD_W, mh = lastState?.mp ? lastState.mp[1] * BU : WORLD_H; // 관전(토너먼트 대기) 중엔 대난투 맵 전체
    const t = watchTarget(lastState), tv = t && sc.views.get(t.id); // 관전: 고른 선수(없으면 유령 아닌 1등)를 따라감
    const tz = tv ? w / ((h > w ? 16.5 : 24) * BU) : Math.min(w / mw, h / mh), tx = tv ? tv.x : mw / 2, ty = tv ? tv.y - 30 : mh / 2;
    const k = 1 - Math.exp(-(dt / 1000) * 5), m = cam.midPoint, z = cam.zoom + (tz - cam.zoom) * k, hw = w / 2 / z, hh = h / 2 / z;
    const clamp = (c, hf, L) => (L <= 2 * hf ? L / 2 : Math.min(L - hf, Math.max(hf, c)));
    cam.setZoom(z); cam.centerOn(clamp(m.x + (tx - m.x) * k, hw, mw), clamp(m.y + (ty - m.y) * k, hh, mh));
  }
};
// ---------- 관전 카메라: 토너먼트 대기 중이면 경기 중인 선수를 따라감, 이름 버튼으로 전환 ----------
let watchId = null, watchAuto = null;
function watchTarget(s) {
  if (!s || !s.tr || !ME || s.players.some((p) => p.id === ME)) return null; // 내가 경기 중이면 관전 아님
  const fs = s.players.filter((p) => p.ct), pick = fs.find((p) => p.id === watchId);
  if (pick) return pick;
  const alive = fs.filter((p) => !p.gh); if (!alive.length) return fs[0] || null;
  const top = Math.max(...alive.map((p) => p.sc)), cur = alive.find((p) => p.id === watchAuto);
  const t = cur && cur.sc === top ? cur : alive.find((p) => p.sc === top); watchAuto = t.id; return t;
}
const watchBar = document.createElement('div'); watchBar.id = 'watchBar'; watchBar.hidden = true; document.body.append(watchBar);
watchBar.addEventListener('click', (e) => { const b = e.target.closest('[data-w]'); if (!b) return; watchId = b.dataset.w || null; watchKey = ''; renderWatch(lastState); });
let watchKey = '';
function renderWatch(s) {
  const t = watchTarget(s); watchBar.hidden = !t; document.body.classList.toggle('watching', !!t); if (!t) { watchId = null; return; } // 관전 중엔 조작 버튼을 숨김
  const myTm = s.lb?.find((r) => r.id === ME)?.team, fs = s.players.filter((p) => p.ct).sort((a, b) => (a.tm === myTm ? 0 : 1) - (b.tm === myTm ? 0 : 1) || a.n.localeCompare(b.n));
  const key = JSON.stringify([fs.map((p) => [p.id, p.n, p.tm, p.gh]), t.id, watchId]); if (key === watchKey) return; watchKey = key;
  watchBar.innerHTML = `<button data-w="" class="${watchId ? '' : 'on'}">자동</button>` + fs.map((p) => `<button data-w="${p.id}" class="${p.id === t.id ? 'on' : ''} ${p.tm === myTm ? 'ally' : 'foe'}${p.gh ? ' gh' : ''}">${p.n.replace(/[<>&]/g, '')}</button>`).join('');
}

const phaseText = { [PHASE.LOBBY]: '', [PHASE.READING]: '읽기', [PHASE.MOVING]: '이동', [PHASE.REVEAL]: '정답' };
let lastState = null;
socket.on('state', (s) => {
  if (!ME) return;
  lastState = s;
  const bl = s.pl > 0; // 준비 시간: 공격·궁극기 불가 (전투 모드는 달리기도)
  document.body.classList.toggle('noatk', !!s.ca || bl); document.body.classList.toggle('noult', !!s.cu || bl); document.body.classList.toggle('norun', bl && !!s.pc); // 진행자가 공격·궁극기를 막으면 버튼을 어둡게
  scene.applyState(s);
  { const e = s.ev?.find((e) => e.e === 'ult' && e.id === ME); if (e) { ultAt = performance.now(); ultDir = PROJ_ULT.includes(e.t) ? { dx: e.dx, dy: e.dy } : null; } }
  hud(s); renderWatch(s);
  if (SOLO && s.phase === PHASE.REVEAL && s.reveal?.solo) solo.showResult(s.reveal.solo);
});
// 조준 표시: 사거리·대상은 서버에 물어서(0.1초마다), 방향은 손가락을 따라 매 프레임 화면에서 바로 그림
let aimBusy = false;
setInterval(() => {
  if (!ME || aimBusy) return;
  const dragLen = Math.hypot(atkVec.x, atkVec.y), dragging = atkId !== null && dragLen > 16;
  aimBusy = true; const to = setTimeout(() => { aimBusy = false; }, 300); // 응답이 안 오면(끊김·재접속) 다음 틱에 다시 물어봄 — 안 그러면 조준 표시가 그 자리에 굳음
  socket.emit('aimq', dragging ? { x: atkVec.x / dragLen, y: atkVec.y / dragLen, m: Math.min(1, dragLen / 70) } : null, (info) => {
    clearTimeout(to); aimBusy = false; scene.setAim(info && { id: ME, ...info, dragging });
  });
}, 100);
const ultAimNow = () => { // 궁극기를 끌어 조준 중이면 방향·거리 표시 (매 프레임)
  const ul = Math.hypot(ultDrag.vec.x, ultDrag.vec.y), cu = me?.ult;
  scene.setUltAim(ME && ultDrag.active && ul > 16 && cu ? { id: ME, dx: ultDrag.vec.x / ul, dy: ultDrag.vec.y / ul, len: (cu.range ?? cu.dist ?? 6) * Math.min(1, ul / 70), u: cu } : null);
};

function hud(s) {
  renderQuizTop(qtop, s, s.glb || s.lb || [], ME); // 좌측 상단 1~3등: 이번 게임 점수
  const p = s.players.find((x) => x.id === ME);
  if (p) {
    showAmmo(p);
    $('#hp').style.width = `${(p.hp / p.mhp) * 100}%`;
    $('#rg').style.width = `${(p.rg / p.mrg) * 100}%`;
    $('#score').textContent = `🪙${p.cn} ${fmtScore(p.sc)}`;
    $('#flag').textContent = p.gh ? '유령' : p.st ? '기절' : p.inv || s.gd ? '무적' : '';
  }
  const counting = s.phase === PHASE.READING || s.phase === PHASE.MOVING;
  $('#phase').textContent = ((phaseText[s.phase] || '') + (counting ? ` ${Math.ceil(s.left)}` : '')).trim();

  const banner = $('#banner');
  if (s.q && s.phase !== PHASE.LOBBY) {
    banner.hidden = false;
    $('#qn').textContent = `문제 ${s.q.id}`;
    $('#qt').textContent = s.q.text;
  } else banner.hidden = true;

  const rv = $('#reveal');
  if (s.phase === PHASE.REVEAL && s.reveal) {
    const mine = s.reveal.results.find((r) => r.id === ME);
    const ans = s.q.type === 'choice' ? `${s.reveal.answer}번` : s.reveal.answer;
    rv.hidden = false;
    if (s.reveal.cal) rv.textContent = mine ? (mine.correct ? `생존 +${fmtScore(mine.gain)}` : '탈락') : '달력 종료'; else if (s.reveal.brawl) rv.textContent = mine ? (mine.correct ? `우승 +${mine.gain}` : mine.out ? '탈락' : '패배') : '대난투 종료'; else
    rv.textContent = `정답 ${ans}` + (mine ? ` ${mine.correct ? `+${mine.gain}${mine.rank ? ` ${mine.rank}등` : ''}` : (mine.zone == null ? '무응답' : '오답') + (mine.dropped ? ` 🪙-${mine.dropped}` : '')}` : '');
    rv.className = mine?.correct ? 'ok' : 'bad';
  } else rv.hidden = true;
}


// 공격 버튼은 탄이 없으면 흐리게 (탄창 게이지는 머리 위 내 바에만)
function showAmmo(p) {
  const ub = document.getElementById('btnUlt'); ub.style.setProperty('--f', p.ul); ub.classList.toggle('ready', !!p.ur);
  document.getElementById('btnAtk').style.opacity = p.am >= 1 ? 0.7 : 0.3;
}

// ---------- 조작 ----------
const input = { mx: 0, my: 0, run: false };
let dirty = false;
const sendInput = () => { dirty = true; };
setInterval(() => { if (dirty) { dirty = false; socket.volatile.emit('input', { ...input }); } }, 50); // volatile: 끊긴 동안 쌓였다가 재접속 때 한꺼번에 쏟아지지 않게

// 조이스틱: 화면 왼쪽 절반 어디든 터치하면 그 지점이 중심이 된다 (플로팅 조이스틱)
const zone = $('#lzone'), pad = $('#pad'), stick = $('#stick'), hint = $('#padHint');
let padId = null, padC = { x: 0, y: 0 }, padR = 66;
function moveStick(e) {
  let dx = e.clientX - padC.x, dy = e.clientY - padC.y;
  const d = Math.hypot(dx, dy), k = d > padR ? padR / d : 1;
  dx *= k; dy *= k;
  stick.style.transform = `translate(${dx}px, ${dy}px)`;
  // 데드존 안쪽은 정지, 바깥은 거리와 상관없이 방향만 전달 (속도는 항상 일정)
  const dist = Math.hypot(dx, dy);
  if (dist < padR * JOYSTICK_DEADZONE) { input.mx = 0; input.my = 0; }
  else { input.mx = dx / dist; input.my = dy / dist; }
  sendInput();
}
zone.addEventListener('pointerdown', (e) => {
  if (padId !== null) return; // 손가락 하나만 조이스틱으로
  zone.setPointerCapture(e.pointerId); padId = e.pointerId;
  padC = { x: e.clientX, y: e.clientY }; padR = pad.offsetWidth / 2;
  pad.style.left = `${padC.x}px`; pad.style.top = `${padC.y}px`;
  pad.classList.add('on'); hint.classList.add('off');
  moveStick(e);
});
zone.addEventListener('pointermove', (e) => { if (e.pointerId === padId) moveStick(e); });
const padEnd = (e) => {
  if (e.pointerId !== padId) return;
  padId = null; stick.style.transform = ''; pad.classList.remove('on'); hint.classList.remove('off');
  input.mx = 0; input.my = 0; sendInput();
};
zone.addEventListener('pointerup', padEnd);
zone.addEventListener('pointercancel', padEnd);

const runBtn = $('#btnRun');
const skillType = () => me?.skill || 'run';
const syncSkill = () => { setBtnLabel(runBtn, skillType() === 'dash' ? '대쉬' : '달리기'); };
const setRun = (v) => { input.run = v; runBtn.classList.toggle('on', v); sendInput(); };
// 스킬 버튼: 달리기는 누르고 있는 동안, 대쉬는 탭하면 한 번
runBtn.addEventListener('pointerdown', (e) => {
  runBtn.setPointerCapture(e.pointerId);
  if (skillType() === 'dash') { socket.volatile.emit('skill'); runBtn.classList.add('on'); } else setRun(true);
});
runBtn.addEventListener('pointerup', () => setRun(false));
runBtn.addEventListener('pointercancel', () => setRun(false));

// 궁극기: 충전되면 탭 (키보드 K)
const ultBtn = $('#btnUlt');
const ultDrag = dragAim(ultBtn, $('#aimU'), (a) => socket.volatile.emit('ult', a), () => ultNeedsAim(me?.ult)); // 탭 = 자동, 드래그 후 놓기 = 직접 조준

// 공격: 탭 = 자동 조준, 드래그 후 놓기 = 그 방향으로 직접 조준
const atk = $('#btnAtk'), aim = $('#aim');
let atkId = null, atkStart = null, atkVec = { x: 0, y: 0 };
atk.addEventListener('pointerdown', (e) => { atk.setPointerCapture(e.pointerId); atkId = e.pointerId; atkStart = { x: e.clientX, y: e.clientY }; atkVec = { x: 0, y: 0 }; });
atk.addEventListener('pointermove', (e) => {
  if (e.pointerId !== atkId) return;
  atkVec = { x: e.clientX - atkStart.x, y: e.clientY - atkStart.y };
  const d = Math.hypot(atkVec.x, atkVec.y);
  aim.style.opacity = d > 16 ? 1 : 0;
  aim.style.width = `${Math.min(70, d)}px`;
  aim.style.transform = `rotate(${Math.atan2(atkVec.y, atkVec.x)}rad)`;
  scene.setAimLocal(d > 16 ? { dx: atkVec.x / d, dy: atkVec.y / d, m: Math.min(1, d / 70) } : null);
});
const atkEnd = (e, cancel) => {
  if (e.pointerId !== atkId) return;
  atkId = null; aim.style.opacity = 0; scene.setAimLocal(null);
  if (cancel) return;
  const d = Math.hypot(atkVec.x, atkVec.y);
  socket.volatile.emit('attack', d > 16 ? { x: atkVec.x / d, y: atkVec.y / d, m: Math.min(1, d / 70) } : null);
};
atk.addEventListener('pointerup', (e) => atkEnd(e, false));
atk.addEventListener('pointercancel', (e) => atkEnd(e, true));

// 키보드 (PC): WASD/방향키, Shift, Space/J
const keys = new Set();
function keyMove() {
  const mx = (keys.has('d') || keys.has('arrowright') ? 1 : 0) - (keys.has('a') || keys.has('arrowleft') ? 1 : 0);
  const my = (keys.has('s') || keys.has('arrowdown') ? 1 : 0) - (keys.has('w') || keys.has('arrowup') ? 1 : 0);
  const l = Math.hypot(mx, my) || 1;
  input.mx = mx / l; input.my = my / l; input.run = keys.has('shift'); sendInput();
}
addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (k === 'shift' && !e.repeat && skillType() === 'dash') socket.volatile.emit('skill');
  if ((k === ' ' || k === 'j') && !e.repeat) { socket.volatile.emit('attack', null); e.preventDefault(); return; }
  if (k === 'k' && !e.repeat) { socket.volatile.emit('ult', null); return; }
  if (!keys.has(k)) { keys.add(k); keyMove(); }
});
addEventListener('keyup', (e) => { keys.delete(e.key.toLowerCase()); keyMove(); });

// ---------- 입장 · 캐릭터 선택 ----------
$('#uiToggle').addEventListener('click', () => document.body.classList.toggle('hideui'));
{ const b = $('#snd'), paint = () => { b.textContent = isMuted() ? '🔇' : '🔊'; }; paint(); b.addEventListener('click', () => { unlockAudio(); setMuted(!isMuted()); paint(); }); } // 소리 켜기/끄기
const NAME_KEY = 'quiz_player_name', nickIn = $('#nickin');
const savedName = () => { try { return localStorage.getItem(NAME_KEY) || ''; } catch { return ''; } };
let picker = null, pickMode = 'join'; // join: 처음 입장 · change: 접속 중 캐릭터 변경

function applyJoin(res) {
  me = { token: res.token, name: res.name, charId: res.charId, skill: res.cfg?.skill?.type || 'run', ult: res.cfg?.ult };
  ME = me.token; scene.focusId = ME; if (!SOLO) save(me);
  syncSkill(); $('#mename').textContent = res.name; $('#conn').hidden = true;
  $('#pick').hidden = true; $('#nick').hidden = true;
}
function join(data) {
  socket.emit('join', data, (res) => {
    if (res?.kicked) return resetMe(); // 내보내진 사람: 처음부터 (닉네임 입력)
    if (!res?.ok) { $('#conn').hidden = false; $('#conn').textContent = res?.error || '입장 실패'; return; }
    applyJoin(res);
  });
}
async function ensurePicker() {
  if (picker) return;
  chars = await (await fetch('/api/characters')).json();
  picker = mountPicker($('#pickroot'), chars, { spriteUrl: (sprite, m) => `/characters/${sprite}/${m}.png`, ultUrl: (id) => `/ult/${id}.mp4`, selected: SOLO ? soloChar() : me?.charId });
}
async function openPicker(mode) {
  pickMode = mode; await ensurePicker(); $('#pickname').value = me?.name || savedName();
  { const cur = SOLO ? soloChar() : me?.charId; if (cur) picker.setValue(cur); }
  $('#pickgo').textContent = mode === 'join' && !SOLO ? '시작' : '선택'; $('#pick').hidden = false;
}
function nickDone() {
  const nm = nickIn.value.trim();
  if (!nm) { nickIn.classList.remove('bad'); void nickIn.offsetWidth; nickIn.classList.add('bad'); return; }
  try { localStorage.setItem(NAME_KEY, nm); } catch { /* 저장 불가 */ }
  nickIn.blur(); $('#nick').hidden = true; openPicker('join'); // blur: 모바일 키보드·확대 해제
}
$('#nickgo').addEventListener('click', nickDone);
nickIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') nickDone(); });
$('#charbtn').addEventListener('click', () => { if (!SOLO) return openPicker('change'); socket.emit('solo:quit'); me = null; ME = null; resetControls(); solo.showMenu(); });
$('#pickgo').addEventListener('click', () => {
  const id = picker.value(), nm = $('#pickname').value.trim();
  if (!nm) { $('#pickname').focus(); return; }
  if (nm !== savedName()) { try { localStorage.setItem(NAME_KEY, nm); } catch { /* 저장 불가 */ } if (me) socket.emit('rename', nm, () => { me.name = nm; $('#mename').textContent = nm; save(me); }); }
  if (SOLO) { soloChar(id); $('#pick').hidden = true; solo.showMenu(); return; }
  if (pickMode === 'join') join({ name: savedName(), charId: id });
  else socket.emit('char', id, (r) => { if (!r?.ok) { $('#conn').hidden = false; $('#conn').textContent = r?.wait ? `${r.wait}초 후 변경` : '변경 실패'; setTimeout(() => { $('#conn').hidden = true; }, 1800); return; } if (r?.ok) { me.charId = id; me.skill = chars[id].skill || 'run'; me.ult = null; join({ token: me.token, name: me.name, charId: id }); } });
  $('#pick').hidden = true;
});

// 연결(재연결 포함)될 때마다 저장된 정보로 자동 입장 → 외형과 점수 복원
// 조작 상태 비우기: 끊김·재접속·앱 전환 때 손가락 상태가 남아 조이스틱·조준이 굳는 것을 막는다
function resetControls() {
  input.mx = 0; input.my = 0; input.run = false; runBtn.classList.remove('on'); dirty = true;
  padId = null; stick.style.transform = ''; pad.classList.remove('on'); hint.classList.remove('off');
  atkId = null; atkVec = { x: 0, y: 0 }; aim.style.opacity = 0; ultDrag.cancel(); aimBusy = false; scene.setAim(null); scene.setAimLocal(null); scene.setUltAim(null);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) resetControls(); });
addEventListener('blur', resetControls);
atk.addEventListener('lostpointercapture', () => { atkId = null; atkVec = { x: 0, y: 0 }; aim.style.opacity = 0; scene.setAimLocal(null); });
socket.on('connect', () => {
  resetControls(); $('#conn').hidden = true;
  if (SOLO) { me = null; ME = null; solo.hideAll(); if (savedName()) solo.showMenu(); else { $('#nick').hidden = false; setTimeout(() => nickIn.focus(), 50); } return; }
  const saved = me || load();
  if (saved?.token) join({ token: saved.token, name: saved.name, charId: saved.charId });
  else if (savedName()) { $('#nick').hidden = true; openPicker('join'); }
  else { $('#pick').hidden = true; $('#nick').hidden = false; setTimeout(() => nickIn.focus(), 50); }
});
function resetMe() { save(null); try { localStorage.removeItem(NAME_KEY); } catch { /* 저장 불가 */ } me = null; ME = null; $('#conn').hidden = false; $('#conn').textContent = '진행자가 내보냈어요'; setTimeout(() => location.reload(), 1800); } // 저장된 정보를 지우고 새로고침 → 닉네임 입력부터
socket.on('kicked', resetMe);
socket.on('disconnect', () => { resetControls(); $('#conn').hidden = false; $('#conn').textContent = '연결 끊김 · 다시 연결 중…'; });
window.__world = scene;

// ---------- 싱글플레이 ----------
const SOLO_CHAR = 'solo_char';
function soloChar(id) { if (id) { try { localStorage.setItem(SOLO_CHAR, id); } catch { /* 저장 불가 */ } return id; } try { return localStorage.getItem(SOLO_CHAR) || load()?.charId; } catch { return undefined; } }
const solo = SOLO ? mountSolo({
  onStart: ({ mode, diff }) => socket.emit('solo:start', { mode, diff, name: savedName(), charId: soloChar() }, (res) => { if (res?.ok) { solo.reset(); applyJoin(res); } else solo.showMenu(); }),
  onChar: () => { solo.hideAll(); me = null; openPicker('change'); },
  onMenu: () => { socket.emit('solo:quit'); me = null; ME = null; resetControls(); },
}) : null;
if (SOLO) setBtnLabel($('#charbtn'), '메뉴');
