// 싱글플레이 화면: 모드·난이도 선택 메뉴와 결과 창 (/solo)
const MODES = [['tour', '2:2 토너먼트'], ['survival', '최후의 1인'], ['kills', '킬 경쟁'], ['coin', '동전 모으기'], ['brawl', '5:5 대난투']];
const DIFFS = [['easy', '쉬움'], ['normal', '보통'], ['hard', '어려움']];
const LS = 'solo_cfg', BEST = 'solo_best';
const get = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const put = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 불가 */ } };

const CSS = `
body.solo #qcard,body.solo #qres,body.solo #qwatch{display:none!important}
#smenu,#sres{position:fixed;inset:0;z-index:70;display:grid;place-items:center;padding:16px;background:#2f4a33;overflow-y:auto;touch-action:pan-y}
#sres{background:#14122bb0}
#smenu[hidden],#sres[hidden]{display:none}
#smenu .c,#sres .c{box-sizing:border-box;width:min(420px,100%);display:grid;gap:10px;padding:16px;background:#e8d0a9;border:4px solid #7a4e32;border-radius:16px;box-shadow:0 6px 0 #7a4e32;color:#5a3a24;font:800 15px system-ui,"Noto Sans KR",sans-serif}
#smenu .seg{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
#smenu .modes{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:6px}
#smenu .c{width:min(560px,100%)}
@media (max-height:500px){#smenu .c{gap:7px;padding:10px}#smenu button,#sres button{padding:7px 10px}#smenu .modes button{font-size:15px}#sres .c{gap:6px;padding:10px}}
#smenu button,#sres button{font:inherit;border:3px solid #14122b;border-radius:12px;padding:11px 12px;background:#f6e6c8;color:#5a3a24;cursor:pointer;box-shadow:0 3px 0 #14122b55}
#smenu .modes button{display:flex;justify-content:space-between;align-items:center;font-size:17px}
#smenu .modes small{font-size:13px;color:#8b6a4a}
#smenu button.on{background:#b4d36a;color:#2c3f12}
#smenu .row{display:grid;grid-template-columns:1fr 1fr;gap:6px}
#smenu .go{background:#b4d36a;font-size:19px;font-weight:900}
#sres .c{justify-items:center;text-align:center}
#sres .t{font-size:clamp(40px,12vw,64px);font-weight:900;line-height:1;color:#ffe27a;-webkit-text-stroke:5px #14122b;paint-order:stroke fill}
#sres .t.bad{color:#ff9aa8}
#sres .st{font-size:20px}
#sres .nb{background:#f0a000;color:#fff;border:2px solid #14122b;border-radius:8px;padding:1px 8px}
#sres .nb[hidden]{display:none}
#sres .row{display:grid;grid-template-columns:1fr 1fr;gap:8px;width:100%}
#sres .again{background:#b4d36a}
`;

/** 기록 비교: 등수가 낮을수록, 같으면 값(킬·동전)이 클수록 좋음 */
const better = (a, b) => !b || a.rank < b.rank || (a.rank === b.rank && (a.v ?? 0) > (b.v ?? 0));
const fmtBest = (b, mode) => !b ? '' : mode === 'brawl' ? `🏆 ${b.rank === 1 ? '승' : '패'}` : `🏆 ${b.rank}위${b.v != null ? ` · ${mode === 'coin' ? '🪙' : '🗡'}${b.v}` : ''}`;

export function mountSolo({ onStart, onChar, onMenu }) {
  document.body.classList.add('solo');
  const st = document.createElement('style'); st.textContent = CSS; document.head.append(st);
  const cfg = { mode: 'tour', diff: 'normal', ...get(LS, {}) };

  const menu = document.createElement('div'); menu.id = 'smenu'; menu.hidden = true;
  menu.innerHTML = `<div class="c"><div class="seg">${DIFFS.map(([k, l]) => `<button data-d="${k}">${l}</button>`).join('')}</div><div class="modes">${MODES.map(([k, l]) => `<button data-m="${k}"><span>${l}</span><small></small></button>`).join('')}</div><div class="row"><button class="ch">캐릭터</button><button class="go">시작</button></div></div>`;
  const res = document.createElement('div'); res.id = 'sres'; res.hidden = true;
  res.innerHTML = `<div class="c"><div class="t"></div><span class="nb">최고 기록</span><div class="st"></div><div class="row"><button class="menu">메뉴</button><button class="again">다시</button></div></div>`;
  document.body.append(menu, res);

  const paint = () => {
    const best = get(BEST, {});
    menu.querySelectorAll('[data-d]').forEach((b) => b.classList.toggle('on', b.dataset.d === cfg.diff));
    menu.querySelectorAll('[data-m]').forEach((b) => { b.classList.toggle('on', b.dataset.m === cfg.mode); b.querySelector('small').textContent = fmtBest(best[`${b.dataset.m}:${cfg.diff}`], b.dataset.m); });
  };
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.d) cfg.diff = b.dataset.d;
    if (b.dataset.m) cfg.mode = b.dataset.m;
    put(LS, cfg); paint();
    if (b.classList.contains('ch')) onChar();
    if (b.classList.contains('go')) { menu.hidden = true; onStart({ mode: cfg.mode, diff: cfg.diff }); }
  });
  res.querySelector('.again').addEventListener('click', () => { res.hidden = true; onStart({ mode: cfg.mode, diff: cfg.diff }); });
  res.querySelector('.menu').addEventListener('click', () => { res.hidden = true; onMenu(); showMenu(); });

  function showMenu() { res.hidden = true; paint(); menu.hidden = false; }
  let shown = null;
  function showResult(s) { // s: 서버의 reveal.solo
    const key = JSON.stringify(s); if (shown === key) return; shown = key;
    const t = res.querySelector('.t');
    t.textContent = s.mode === 'brawl' ? (s.win ? '승리' : '패배') : s.mode === 'tour' ? (s.rank === 1 ? '우승' : s.rank === 2 ? '준우승' : '4강') : `${s.rank}위`;
    t.classList.toggle('bad', !s.win);
    res.querySelector('.st').textContent = s.mode === 'coin' ? `🪙 ${s.v}` : `🗡 ${s.k} · 💀 ${s.d}`;
    const all = get(BEST, {}), k = `${s.mode}:${s.diff}`, rec = { rank: s.rank, ...(s.mode === 'coin' || s.mode === 'kills' ? { v: s.v } : {}) }, nb = better(rec, all[k]);
    if (nb) { all[k] = rec; put(BEST, all); }
    res.querySelector('.nb').hidden = !nb;
    res.hidden = false;
  }
  return { showMenu, showResult, reset: () => { shown = null; }, hideAll: () => { menu.hidden = true; res.hidden = true; } };
}
