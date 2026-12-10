import * as THREE from 'three';
import { TEAMS, FORMATION, SKIN } from './data.js';
import { COUNTRIES, findClub, buildTeam, clubRating } from './clubs.js';
import { buildWorld, makeBall, makePlayerMesh, makeHead, makeMarker, netHit, netDepthAt, HALF_L, HALF_W, GOAL_W, GOAL_H, BALL_R } from './world.js';
import { initAudio, sfx } from './audio.js';
import { loadMannequin, makeMannequin, animateMannequin, attachHead, afterPose, armsUp } from './mannequin.js';

// versiunea codului: trebuie sa fie aceeasi cu "versiunea N" din meniu (index.html). Daca telefonul a luat
// un meniu nou dar cod vechi (salvat), se reincarca singur o data.
const BUILD = 78;
{
  const m = /versiunea (\d+)/.exec(document.body.textContent);
  try {
    if (m && +m[1] !== BUILD && sessionStorage.getItem('fotbal_reload') !== m[1]) { sessionStorage.setItem('fotbal_reload', m[1]); setTimeout(() => location.reload(), 400); }
  } catch (_) {}
}
let HALF_SECONDS = 240;           // durata reala a unei reprize (se alege din meniu)
// lungimea reala a reprizei curente, cu tot cu minutele de prelungire (+X) date de arbitru
const periodMin = () => (game.half <= 2 ? 45 : 15);
const halfSecs = () => (game.rank === 'vs' ? 45 : HALF_SECONDS);   // Versus: tot meciul dureaza 1 min 30 s
const periodLen = () => (game.half <= 2 ? halfSecs() : halfSecs() / 3) * (periodMin() + (game.added || 0)) / periodMin();
function newPeriod() {                                   // arbitrul decide cate minute se adauga la final
  const r = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
  game.added = game.half === 1 ? r(1, 3) : game.half === 2 ? r(2, 7) : r(0, 2);
  game.addShown = false;
}
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rnd = (a = 1) => (Math.random() - 0.5) * 2 * a;

// ---------- scena ----------
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
document.body.prepend(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, 1, 1, 500);
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h; camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize); resize();
if (window.visualViewport) window.visualViewport.addEventListener('resize', resize);   // telefon: cand apare/dispare bara browserului
document.addEventListener('fullscreenchange', () => setTimeout(resize, 50));
const world = buildWorld(scene, renderer, matchMedia('(pointer: coarse)').matches ? 1024 : 2048);
const ballGfx = makeBall(scene);

// ---------- stare ----------
const players = [];
const ball = { x: 0, y: BALL_R, z: 0, vx: 0, vy: 0, vz: 0, owner: null, lastTouch: 0, lastPlayer: null,
  noPick: null, noPickT: 0, passTarget: null, protectT: 0, offside: null, throwIn: null, cornerK: null };
const game = { state: 'menu', diff: 0, paused: false, mode: 0, half: 1, time: 0, score: [0, 0], freeze: 0, timer: 0, msgT: 0 };
const humans = [];
const cam = { x: 0, z: 0, zoom: 1, lz: 0 };

TEAMS.forEach((t, ti) => {
  const sign = ti === 0 ? 1 : -1;
  t.players.forEach((d, i) => {
    const f = FORMATION[i], gk = i === 0;
    const m = makePlayerMesh(scene, { shirt: gk ? t.gk : t.color, shorts: gk ? t.gk : t.shorts, socks: gk ? t.gk : t.socks, skinTone: d.t, hair: d.h, num: d.num, style: d.s, beard: d.b });
    players.push({ ...m, team: ti, sign, d, role: f.role, isGK: gk, hx: f.x, hz: f.z,
      x: f.x * sign, z: f.z * sign, vx: 0, vz: 0, fx: sign, fz: 0, stamina: 1, phase: Math.random() * 6,
      kickT: 0, lungeT: 0, lungeHit: false, stunT: 0, tackleCd: 0, aiT: 0, holdT: 0, diveT: 0, diveDir: 0, human: null, yellow: 0, jumpT: 0 });
  });
});
const teamOf = (t) => players.filter((p) => p.team === t);
const allPlayers = players.slice(), squad = [players.slice(0, 11), players.slice(11)];
const gkOf = (t) => squad[t][0];
const attackingTeam = (side) => (squad[0][0].sign === side ? 0 : 1);     // echipa care ataca spre partea aceea
const firstActive = (t, order) => order.map((i) => squad[t][i]).find((p) => players.includes(p));
const stats = { own: [0, 0], shots: [0, 0], fouls: [0, 0], offs: [0, 0] };
// dificultate: se aplica doar echipei conduse de calculator cand joci singur
const DIFF = [
  { spd: 0.86, tackle: 0.45, gk: 0.65, shot: 1.7 },      // usor
  { spd: 0.95, tackle: 0.9, gk: 0.95, shot: 1.1 },       // normal
  { spd: 1.0, tackle: 1.35, gk: 1.12, shot: 0.8 },       // greu
];
const DIFF_BASE = { spd: 1, tackle: 1, gk: 1, shot: 1 };
const dk = (p) => (game.mode === 1 && humans.length && p.team !== humans[0].team ? DIFF[game.rank || game.rom ? game.rankDiff : game.diff] : DIFF_BASE);   // dificultatea se aplica echipei calculatorului
const rec = [];                                                         // ultimele secunde, pentru reluare
const TGT = [0, 1].map(() => {                                          // inel alb: cui ii merge pasa
  const m = new THREE.Mesh(new THREE.RingGeometry(0.72, 0.9, 24), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.position.y = 0.035; m.visible = false; scene.add(m); return m;
});
function setShadows(on) {                                               // umbre reale sau, pe telefoane lente, pete simple
  renderer.shadowMap.enabled = on; world.sun.castShadow = on;
  for (const p of allPlayers) p.blob.visible = !on;
  ballGfx.shadow.visible = !on;
  scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; });
}
setShadows(true);
// confetti la gol
const CONF_N = 240, confPos = new Float32Array(CONF_N * 3), confVel = new Float32Array(CONF_N * 3), confCol = new Float32Array(CONF_N * 3);
const confGeo = new THREE.BufferGeometry();
confGeo.setAttribute('position', new THREE.BufferAttribute(confPos, 3)); confGeo.setAttribute('color', new THREE.BufferAttribute(confCol, 3));
const conf = new THREE.Points(confGeo, new THREE.PointsMaterial({ size: 0.38, vertexColors: true, transparent: true, depthWrite: false }));
conf.visible = false; conf.frustumCulled = false; scene.add(conf);
let confT = 0;
function confetti(x, z) {
  if (net.role === 'host') netEv.push(['c', x, z]);
  confT = 4.5; conf.visible = true;
  const c = new THREE.Color();
  for (let i = 0; i < CONF_N; i++) {
    confPos[i * 3] = x + rnd(7); confPos[i * 3 + 1] = 2 + Math.random() * 8; confPos[i * 3 + 2] = z + rnd(7);
    confVel[i * 3] = rnd(2.5); confVel[i * 3 + 1] = Math.random() * 5; confVel[i * 3 + 2] = rnd(2.5);
    c.setHSL(Math.random(), 0.95, 0.6); confCol[i * 3] = c.r; confCol[i * 3 + 1] = c.g; confCol[i * 3 + 2] = c.b;
  }
  confGeo.attributes.color.needsUpdate = true;
}
function updateConfetti(dt) {
  if (confT <= 0) return;
  confT -= dt;
  for (let i = 0; i < CONF_N; i++) {
    const j = i * 3;
    if (confPos[j + 1] <= 0.06) continue;
    confVel[j + 1] -= 5 * dt; confVel[j] += rnd(6) * dt; confVel[j + 2] += rnd(6) * dt;
    confPos[j] += confVel[j] * dt; confPos[j + 1] = Math.max(0.06, confPos[j + 1] + Math.max(confVel[j + 1], -3.5) * dt); confPos[j + 2] += confVel[j + 2] * dt;
  }
  confGeo.attributes.position.needsUpdate = true;
  if (confT <= 0) conf.visible = false;
}
// dara in urma suturilor puternice
const trail = [0, 1, 2, 3, 4, 5].map((i) => {
  const m = new THREE.Mesh(new THREE.SphereGeometry(0.15 - i * 0.018, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.34 - i * 0.05, depthWrite: false }));
  m.visible = false; scene.add(m); return m;
});
const hist = [];
const offLine = [0, 0];                                                 // linia de ofsaid (in cadrul propriu al echipei care ataca)
const TEAM_CSS = TEAMS.map((t) => '#' + t.color.toString(16).padStart(6, '0'));

const KEYMAPS = [
  { up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD', pass: ['KeyF'], through: ['KeyR'], shoot: ['KeyG', 'Space'], sprint: 'ShiftLeft' },
  { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', pass: ['KeyK'], through: ['KeyO'], shoot: ['KeyL'], sprint: 'ShiftRight' },
];
const MARKERS = [makeMarker(scene, '#ffd84a'), makeMarker(scene, '#4ae3ff')];
MARKERS.forEach((m) => m.setVisible(false));

// ---------- tastatura ----------
// comenzile: cele locale (tastatura / ecran) si, la jocul online, cele venite de pe celalalt telefon
let keys = new Set(), pressed = new Set(), released = new Set();
window.addEventListener('keydown', (e) => {
  if (game.state === 'intro') { endIntro(); return; }
  if (e.target && e.target.tagName === 'INPUT') { if (e.code === 'Enter' || e.code === 'NumpadEnter') netJoin(e.target.value.trim()); return; }   // scrii codul jocului online
  if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
  if (!LOCAL.keys.has(e.code)) LOCAL.pressed.add(e.code);
  LOCAL.keys.add(e.code);
  initAudio();
  if (game.state === 'menu') { if (e.code === 'Digit1') startMatch(1); if (e.code === 'Digit2') startMatch(2); }
  else if (game.state === 'end' && e.code === 'Enter') toMenu();
});
window.addEventListener('keyup', (e) => { LOCAL.keys.delete(e.code); LOCAL.released.add(e.code); });
window.addEventListener('blur', () => LOCAL.keys.clear());
// pe telefon jocul porneste pe tot ecranul (fara barele browserului jos/sus)
function goFullscreen() {
  if (!matchMedia('(pointer: coarse)').matches || document.fullscreenElement) return;
  const el = document.documentElement, req = el.requestFullscreen || el.webkitRequestFullscreen;
  try { const pr = req && req.call(el, { navigationUI: 'hide' }); if (pr && pr.then) pr.then(() => { try { screen.orientation.lock('landscape').catch(() => {}); } catch (_) {} }).catch(() => {}); } catch (_) {}
}
document.querySelectorAll('.opt[data-mode]').forEach((el) => el.addEventListener('click', () => { initAudio(); goFullscreen(); if (+el.dataset.mode === 1) openTrain(); else startMatch(+el.dataset.mode); }));

// ---------- comenzi tactile (telefon / tableta) ----------
const isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window || new URLSearchParams(location.search).has('touch');
const CZ = isTouch ? 0.8 : 1;                          // pe telefon camera sta mai aproape
let stick = { id: null, ox: 0, oy: 0, x: 0, z: 0, mag: 0 };
const LOCAL = { keys, pressed, released, stick };
const REMOTE = { keys: new Set(), pressed: new Set(), released: new Set(), stick: { x: 0, z: 0, mag: 0 } };
function useInput(inp) { keys = inp.keys; pressed = inp.pressed; released = inp.released; stick = inp.stick; }
const inputOf = (h) => (h && h.remote ? REMOTE : LOCAL);
let endAt = 0;
if (isTouch) {
  document.body.classList.add('touch');
  const zone = $('stickZone'), base = $('stick'), knob = base.firstElementChild, R = 52;
  const reset = () => { stick.id = null; stick.mag = 0; base.classList.add('idle'); base.style.left = base.style.top = base.style.bottom = ''; knob.style.transform = ''; };
  zone.addEventListener('pointerdown', (e) => {
    e.preventDefault(); initAudio();
    if (stick.id !== null) return;
    stick.id = e.pointerId; stick.ox = e.clientX; stick.oy = e.clientY; stick.mag = 0;
    try { zone.setPointerCapture(e.pointerId); } catch (_) {}
    base.classList.remove('idle'); base.style.left = e.clientX + 'px'; base.style.top = e.clientY + 'px'; base.style.bottom = 'auto';
  });
  zone.addEventListener('pointermove', (e) => {
    if (e.pointerId !== stick.id) return;
    const dx = e.clientX - stick.ox, dy = e.clientY - stick.oy, l = Math.hypot(dx, dy) || 1, m = Math.min(1, l / R);
    stick.x = dx / l; stick.z = dy / l; stick.mag = m;
    knob.style.transform = `translate(${stick.x * m * R}px, ${stick.z * m * R}px)`;
  });
  const up = (e) => { if (e.pointerId === stick.id) reset(); };
  zone.addEventListener('pointerup', up); zone.addEventListener('pointercancel', up);
  const button = (id, code, swipe) => {
    const el = $(id); let sx = 0, sy = 0, sw = false;
    const off = (e) => {
      e.preventDefault(); el.classList.remove('on', 'swipe');
      if (swipe === 'pass') {                              // PASA: la ridicarea degetului; trasa in sus = centrare
        if (!LOCAL.keys.has(code)) return; LOCAL.keys.delete(code); LOCAL.pressed.add(sw ? 'CrossPass' : code); LOCAL.released.add(code); return;
      }
      if (swipe === 'shoot' && sw) LOCAL.pressed.add('PowerShot');   // SUT tras la dreapta = sut puternic
      if (LOCAL.keys.has(code)) { LOCAL.keys.delete(code); LOCAL.released.add(code); }
    };
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); initAudio(); sx = e.clientX; sy = e.clientY; sw = false;
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
      if (!LOCAL.keys.has(code) && swipe !== 'pass') LOCAL.pressed.add(code); LOCAL.keys.add(code); el.classList.add('on');
    });
    el.addEventListener('pointermove', (e) => {
      if (!swipe || !LOCAL.keys.has(code)) return;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if ((swipe === 'shoot' && dx > 40) || (swipe === 'pass' && dy < -40)) { sw = true; el.classList.add('swipe'); }
    });
    el.addEventListener('pointerup', off); el.addEventListener('pointercancel', off);
  };
  button('bPass', 'KeyF', 'pass'); button('bShoot', 'KeyG', 'shoot'); button('bThrough', 'KeyR'); button('bSprint', 'ShiftLeft'); button('bTrick', 'KeyE'); button('bKeeper', 'KeyV');
  window.addEventListener('pointerdown', () => { if (game.state === 'end' && performance.now() - endAt > 1500) toMenu(); });
  window.addEventListener('contextmenu', (e) => e.preventDefault());
}
try { const d = +localStorage.getItem('fotbal_diff'); if (d >= 0 && d <= 2) game.diff = d; } catch (_) {}
function setDiff(d) {
  game.diff = clamp(d, 0, 2);
  document.querySelectorAll('.dif').forEach((el) => el.classList.toggle('sel', +el.dataset.d === game.diff));
  try { localStorage.setItem('fotbal_diff', game.diff); } catch (_) {}
}
document.querySelectorAll('.dif').forEach((el) => el.addEventListener('click', () => setDiff(+el.dataset.d)));
setDiff(game.diff);
function setDur(m) {                                     // durata reprizei, in minute reale
  if (![2, 4, 6].includes(m)) m = 4;
  HALF_SECONDS = m * 60;
  document.querySelectorAll('.dur').forEach((el) => el.classList.toggle('sel', +el.dataset.m === m));
  try { localStorage.setItem('fotbal_dur', m); } catch (_) {}
}
document.querySelectorAll('.dur').forEach((el) => el.addEventListener('click', () => setDur(+el.dataset.m)));
try { setDur(+localStorage.getItem('fotbal_dur')); } catch (_) { setDur(4); }
let myTeam = 0, homeReady = false;                                          // cu ce echipa joci cand esti singur (0 = Albastrii, 1 = Rosiii)
function setMyTeam(t) {
  myTeam = t === 1 ? 1 : 0;
  document.querySelectorAll('.myt').forEach((el) => el.classList.toggle('sel', +el.dataset.t === myTeam));
  try { localStorage.setItem('fotbal_team', myTeam); } catch (_) {}
  if (homeReady) renderHome();
}
document.querySelectorAll('.myt').forEach((el) => el.addEventListener('click', () => setMyTeam(+el.dataset.t)));
try { setMyTeam(+localStorage.getItem('fotbal_team')); } catch (_) { setMyTeam(0); }
let camTV = true;
const closeup = +new URLSearchParams(location.search).get('closeup') || 0;
const camShot = new URLSearchParams(location.search).get('shot');
let radarHidden = false;
const bcam = { pos: new THREE.Vector3(0, 20, 40), look: new THREE.Vector3() };
// 5 camere: alegi din meniu, din pauza sau cu butonul 🎥 din meci (tasta C)
const CAMS = [
  { n: 'TV', h: 12, d: 27, follow: 1, xl: 46, k: 5, look: 7 },   // jos, aproape, ca la televizor
  { n: 'Largă', h: 16, d: 38, follow: 0.6, xl: 36, k: 3.5, look: 11 },   // ca la televizor/FC Mobile: se vede si tribuna de vizavi
  { n: 'Sus', h: 56, d: 48, follow: 0.5, xl: 30, k: 3.5 },       // de sus, vezi mult din teren
  { n: 'Stadion', h: 40, d: 84, follow: 0.4, xl: 26, k: 3 },    // din tribuna, aproape tot terenul
  { n: 'Din spate', behind: true, follow: 1, xl: 46, k: 4 },     // in spatele jucatorului tau, spre poarta adversa
];
let camMode = 2;
function setCam(i) {
  camMode = ((i % CAMS.length) + CAMS.length) % CAMS.length; camTV = camMode === 0;
  document.querySelectorAll('.cam').forEach((el) => el.classList.toggle('sel', +el.dataset.c === camMode));
  const lbl = $('camLbl'); if (lbl) lbl.textContent = (camMode + 1) + ' · ' + CAMS[camMode].n;
  try { localStorage.setItem('fotbal_cam3', camMode); } catch (_) {}
}
function nextCam() { setCam(camMode + 1); toast('🎥 Camera ' + (camMode + 1) + ': ' + CAMS[camMode].n, 1.6); }
document.querySelectorAll('.cam').forEach((el) => el.addEventListener('click', () => setCam(+el.dataset.c)));
try { const s = new URLSearchParams(location.search).get('cam') ?? localStorage.getItem('fotbal_cam3'); setCam(s === null ? 1 : +s); } catch (_) { setCam(1); }
const behindCam = () => CAMS[camMode].behind && game.state === 'play' && !game.drill && humans.length && !game.penView && !game.fkAim;
// meci de zi sau de seara (cu nocturne)
function setNight(on) {
  world.setNight(on);
  document.querySelectorAll('.tod').forEach((el) => el.classList.toggle('sel', (el.dataset.n === '1') === on));
  try { localStorage.setItem('fotbal_night', on ? '1' : '0'); } catch (_) {}
}
document.querySelectorAll('.tod').forEach((el) => el.addEventListener('click', () => setNight(el.dataset.n === '1')));
try { setNight(localStorage.getItem('fotbal_night') === '1' || new URLSearchParams(location.search).has('night')); } catch (_) { setNight(false); }
// la gol: plasa se umfla, fumigene in tribuna din spatele portii (si la prieten, in jocul online)
function goalFx(side, z, y, speed, color) {
  netHit(side, z, y, speed / 22); world.flare(color, side);
  if (net.role === 'host') netEv.push(['g', side, z, y, speed, color]);
}
window.addEventListener('keydown', (e) => { if (e.code === 'KeyC' && game.state !== 'menu' && game.state !== 'intro') nextCam(); });
$('camBtn').addEventListener('click', () => nextCam());
$('camPause').addEventListener('click', () => nextCam());
function setPaused(v) {
  if (game.state === 'menu' || game.state === 'end' || game.state === 'intro') v = false;
  game.paused = v; $('pause').classList.toggle('hidden', !v);
  if (!v) { $('teamPanel').classList.add('hidden'); $('fkPanel').classList.add('hidden'); }
}
$('pauseBtn').addEventListener('click', () => setPaused(true));
// ---------- manechin cu miscari filmate (se poate alege din meniu: Manechin / Clasic) ----------
let manReady = false, useMan = true;
try { useMan = localStorage.getItem('fotbal_model') !== 'clasic'; } catch (_) {}
function attachMannequin(p) {
  if (!manReady) return;
  if (p.man) { p.group.remove(p.man.root); if (p.man.head) p.group.remove(p.man.head); }
  const t = TEAMS[p.team], d = p.d, BOOTS = [0x111111, 0xffffff, 0xff4fa3, 0x29e3ff, 0xc6ff2e, 0xff7a1a, 0xffd400, 0x111111];
  // manechin imbracat ca un fotbalist (tricou, sort, jambiere, ghete) + capul jucatorului (fata, par, barba)
  p.man = makeMannequin({ shirt: p.isGK ? t.gk : t.color, shorts: p.isGK ? t.gk : t.shorts, socks: p.isGK ? t.gk : t.socks, skin: SKIN[d.t] ?? SKIN[0], boot: BOOTS[(d.num * 7 + (d.t || 0)) % BOOTS.length], num: d.num });
  const BIG = 1.1;                                       // jucatori putin mai mari, ca in jocurile video (se vad mai bine)
  p.man.root.scale.setScalar(p.man.scale * BIG / p.group.scale.x);
  p.group.add(p.man.root);
  const hd = makeHead({ skinTone: d.t, hair: d.h, num: d.num, style: d.s, beard: d.b }); hd.scale.setScalar(BIG);
  attachHead(p.man, hd, p.group);
  p.man.root.visible = p.man.head.visible = useMan; p.body.visible = !useMan;
}
function setModel(man) {
  useMan = man;
  document.querySelectorAll('.mdl').forEach((el) => el.classList.toggle('sel', (el.dataset.m === 'man') === man));
  try { localStorage.setItem('fotbal_model', man ? 'man' : 'clasic'); } catch (_) {}
  for (const p of allPlayers) { if (p.man) p.man.root.visible = p.man.head.visible = man; p.body.visible = !(man && p.man); }
}
document.querySelectorAll('.mdl').forEach((el) => el.addEventListener('click', () => setModel(el.dataset.m === 'man')));
setModel(useMan);
loadMannequin().then((g) => { if (!g) return; manReady = true; for (const p of allPlayers) attachMannequin(p); setModel(useMan); });

// ---------- echipa si schimbari de jucatori ----------
const origD = allPlayers.map((p) => p.d);               // primul 11, ca sa-l punem la loc la meci nou
const bench = [[], []], subsUsed = [0, 0], MAX_SUBS = 5;
let tpTeam = 0, tpSel = null;                             // tpSel: { kind: 'field'|'bench', i }
function resetSquads() {
  allPlayers.forEach((p, i) => { if (p.d !== origD[i]) substitute(p, origD[i]); });
  for (let t = 0; t < 2; t++) { bench[t] = (TEAMS[t].bench || []).map((d) => ({ d, out: false })); subsUsed[t] = 0; }
}
function substitute(p, d) {                              // schimba omul (si aspectul), pastreaza postul
  const t = TEAMS[p.team];
  scene.remove(p.group);
  const m = makePlayerMesh(scene, { shirt: p.isGK ? t.gk : t.color, shorts: p.isGK ? t.gk : t.shorts, socks: p.isGK ? t.gk : t.socks, skinTone: d.t, hair: d.h, num: d.num, style: d.s, beard: d.b });
  Object.assign(p, m);
  p.d = d; p.stamina = 1; p.yellow = 0; p.lastAng = undefined;
  p.blob.visible = !renderer.shadowMap.enabled; p.group.visible = players.includes(p);
  p.man = null; attachMannequin(p);
}
const POS = { G: 'POR', D: 'FUN', M: 'MIJ', A: 'ATA' };
function renderTeam() {
  const t = tpTeam, enBar = (v) => `<span class="tp-en"><i style="width:${(v * 100) | 0}%;background:${v > 0.5 ? '#4cd964' : v > 0.25 ? '#ffd84a' : '#ff5a36'}"></i></span>`;
  $('tpTitle').textContent = 'Echipa ' + TEAMS[t].name;
  $('tpSubs').textContent = 'Schimbări: ' + subsUsed[t] + ' / ' + MAX_SUBS;
  $('tpTabs').innerHTML = game.mode === 2 ? [0, 1].map((i) => `<span class="tp-tab${i === t ? ' sel' : ''}" data-t="${i}">${TEAMS[i].short}</span>`).join('') : '';
  $('tpField').innerHTML = squad[t].map((p, i) => {
    const on = players.includes(p), sel = tpSel && tpSel.kind === 'field' && tpSel.i === i;
    return `<div class="tp-row${sel ? ' sel' : ''}${on ? '' : ' off'}" data-k="field" data-i="${i}"><span class="tp-num">${p.d.num}</span><span class="tp-pos">${POS[p.role]}</span><span class="tp-name">${p.d.name}${p.yellow ? ' 🟨' : ''}${on ? '' : ' 🟥'}</span>${enBar(p.stamina)}</div>`;
  }).join('');
  $('tpBench').innerHTML = bench[t].map((b, i) => {
    const sel = tpSel && tpSel.kind === 'bench' && tpSel.i === i;
    return `<div class="tp-row${sel ? ' sel' : ''}${b.out ? ' off' : ''}" data-k="bench" data-i="${i}"><span class="tp-num">${b.d.num}</span><span class="tp-pos">${b.d.gk ? 'POR' : ''}</span><span class="tp-name">${b.d.name}${b.out ? ' (a ieșit)' : ''}</span>${b.out ? '' : enBar(1)}</div>`;
  }).join('');
}
function trySub(fi, bi) {
  const t = tpTeam, p = squad[t][fi], b = bench[t][bi];
  if (!players.includes(p)) return toast('Jucătorul eliminat nu poate fi schimbat');
  if (b.out) return toast('Jucătorul a ieșit deja, nu mai poate intra');
  if (subsUsed[t] >= MAX_SUBS) return toast('Ai făcut deja toate cele ' + MAX_SUBS + ' schimbări');
  if (!!p.isGK !== !!b.d.gk) return toast(p.isGK ? 'Portarul se schimbă doar cu un portar' : 'Un portar intră doar în locul portarului');
  const old = p.d;
  substitute(p, b.d);
  bench[t][bi] = { d: old, out: true };
  subsUsed[t]++;
  stats.subs = (stats.subs || 0) + 1;
  toast('🔁 Iese ' + old.name + ', intră ' + p.d.name, 3);
  tpSel = null;
}
function openTeam(v) {
  if (game.state === 'menu' || game.state === 'end') v = false;
  if (v) { tpSel = null; tpTeam = humans.length ? humans[0].team : 0; renderTeam(); $('pause').classList.add('hidden'); }
  $('teamPanel').classList.toggle('hidden', !v);
  game.paused = v;
}
$('teamBtn').addEventListener('click', () => openTeam(true));
$('teamOpen').addEventListener('click', () => openTeam(true));
$('tpClose').addEventListener('click', () => openTeam(false));
$('teamPanel').addEventListener('click', (e) => {
  const tab = e.target.closest('.tp-tab');
  if (tab) { tpTeam = +tab.dataset.t; tpSel = null; return renderTeam(); }
  const row = e.target.closest('.tp-row'); if (!row || row.classList.contains('off')) return;
  const k = row.dataset.k, i = +row.dataset.i;
  if (tpSel && tpSel.kind !== k) { k === 'bench' ? trySub(tpSel.i, i) : trySub(i, tpSel.i); }
  else tpSel = tpSel && tpSel.kind === k && tpSel.i === i ? null : { kind: k, i };
  renderTeam();
});
window.addEventListener('keydown', (e) => { if (e.code === 'KeyT' && game.state !== 'menu' && game.state !== 'end') openTeam($('teamPanel').classList.contains('hidden')); });
$('resume').addEventListener('click', () => setPaused(false));
$('quit').addEventListener('click', () => { setPaused(false); toMenu(); });
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyP' || e.code === 'Escape') setPaused(!game.paused);
  if (game.state === 'menu') { if (e.code === 'ArrowLeft') setDiff(game.diff - 1); if (e.code === 'ArrowRight') setDiff(game.diff + 1); }
});
document.addEventListener('visibilitychange', () => { if (document.hidden && game.state !== 'menu') setPaused(true); });
let toastT = 0;
function toast(text, secs = 1.6) { if (net.role === 'host') netEv.push(['t', text, secs]); const t = $('toast'); t.textContent = text; t.classList.toggle('on', !!text); toastT = secs; }
const anyDown = (list) => list.some((k) => keys.has(k));
const anyPressed = (list) => list.some((k) => pressed.has(k));
const anyReleased = (list) => list.some((k) => released.has(k));

// ---------- HUD ----------
$('t0').textContent = TEAMS[0].name; $('t1').textContent = TEAMS[1].name;
const log = [];
function showMsg(text, secs = 2) { if (net.role === 'host') netEv.push(['m', text, secs]); $('msg').classList.toggle('long', text.length > 60); log.push(Math.round(game.time) + 's ' + text.replace(/\n/g, ' ')); const m = $('msg'); m.textContent = text; m.classList.add('on'); game.msgT = secs; }
let lastClock = '';
function updateHud() {
  if (game.drill) {                                       // antrenament: in loc de ceas, timpul sau incercarea
    const d = game.drill;
    const s = d.type === 'sprint' ? (d.phase === 'run' ? d.t.toFixed(1) + ' s' : '🏃 ' + (d.n + 1) + '/' + d.runs) : d.type === 'pass' ? (d.phase === 'done' ? d.final.toFixed(1) : d.t.toFixed(1)) + ' s' : d.type === 'slalom' ? '⛄ ' + (d.phase === 'done' ? d.final : d.t).toFixed(1) + ' s' : '🎯 ' + Math.min(d.n + 1, d.total) + '/' + d.total;
    if (d.type === 'pass') $('sc').textContent = '👟 ' + d.score + '/' + d.total;
    if (s !== lastClock) { $('clock').textContent = s; lastClock = s; }
    if (d.type === 'fk') $('sc').textContent = '⚽ ' + d.score;
  }
  else {
  const len = periodMin(), base = [0, 45, 90, 105][game.half - 1] || 0, add = game.added || 0;
  const ms = Math.min(game.time, periodLen()) / periodLen() * (len + add) * 60 + base * 60;
  if (game.state === 'play' && !game.addShown && add > 0 && ms >= (base + len) * 60) {
    game.addShown = true; toast('⏱ Arbitrul de rezervă arată: +' + add + (add === 1 ? ' minut' : ' minute'), 3.5);
  }
  const s = game.state === 'shootout' ? 'PEN' : String(Math.floor(ms / 60)).padStart(2, '0') + ':' + String(Math.floor(ms % 60)).padStart(2, '0');
  if (s !== lastClock) { $('clock').textContent = s; lastClock = s; }
  }
  humans.forEach((h, i) => {
    const n = i + 1;
    $('p' + n + 'n').textContent = h.ctrl.d.num + ' · ' + h.ctrl.d.name;
    $('p' + n + 's').style.width = (h.ctrl.stamina * 100).toFixed(0) + '%';
    $('p' + n + 'p').style.width = (h.charge * 100).toFixed(0) + '%';
  });
}
let defUi = null;
let crossUi = false;
function updateTouchUi() {
  if (!isTouch || !humans.length) return;
  const hc = humans[0].ctrl, cr = !!hc && ball.owner === hc && canCross(hc);            // ADANCIME devine CENTRA pe margine, langa careu
  if (cr !== crossUi) { crossUi = cr; $('bPass').classList.toggle('can-cross', cr); }   // pe margine: sageata pe PASA (trage in sus = centrare)
  const def = game.state === 'shootout' ? !!SO.taker && SO.taker.team !== humans[0].team : !(ball.owner && ball.owner.team === humans[0].team);
  if (def !== defUi) { defUi = def; document.body.classList.toggle('def', def); }
}
const radar = $('radar').getContext('2d');
let radarN = 0;
function drawRadar() {
  if (radarN++ % 3) return;
  const W = 150, H = 97, g = radar;
  g.clearRect(0, 0, W, H); g.fillStyle = 'rgba(18,64,24,0.85)'; g.fillRect(0, 0, W, H);
  g.strokeStyle = 'rgba(255,255,255,0.5)'; g.lineWidth = 1; g.strokeRect(0.5, 0.5, W - 1, H - 1);
  g.beginPath(); g.moveTo(W / 2, 0); g.lineTo(W / 2, H); g.stroke();
  for (const p of players) {
    g.fillStyle = TEAM_CSS[p.team]; g.beginPath(); g.arc((p.x + 52.5) / 105 * W, (p.z + 34) / 68 * H, 2.6, 0, 6.3); g.fill();
    if (humans.some((h) => h.ctrl === p)) { g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.stroke(); }
  }
  g.fillStyle = '#ffe94a'; g.beginPath(); g.arc((ball.x + 52.5) / 105 * W, (ball.z + 34) / 68 * H, 2, 0, 6.3); g.fill();
}
function updateScore() {
  const p = game.pens ? '  (' + game.pens[0] + ' - ' + game.pens[1] + ')' : '';
  $('sc').textContent = game.score[0] + ' - ' + game.score[1] + p;
}

// ---------- flux meci ----------
function startMatch(mode, online) {
  game.rank = rankPending; rankPending = null; game.rom = romPending; romPending = false;              // meci din JOACĂ (Versus / Head-to-Head) sau meci obisnuit
  game.mode = mode; game.half = 1; game.time = 0; game.score = [0, 0]; game.next = null; game.pens = null; newPeriod(); updateScore();
  humans.length = 0;
  for (let i = 0; i < mode; i++) {
    // online: eu (telefonul care a creat jocul) + prietenul, care trimite comenzile prin internet
    const tm = mode === 1 || online ? (i === 0 ? myTeam : 1 - myTeam) : i;
    humans.push({ team: tm, keys: online ? KEYMAPS[0] : KEYMAPS[i], remote: !!online && i === 1, ctrl: squad[tm][9], charge: 0, charging: false, marker: MARKERS[i], tgt: TGT[i], passTo: null, swT: 0 });
  }
  MARKERS.forEach((m, i) => m.setVisible(i < mode));
  $('p1').classList.toggle('hidden', mode < 1); $('p2').classList.toggle('hidden', mode < 2 || !!online);
  $('menu').classList.add('hidden'); $('home').classList.add('hidden'); $('touch').classList.toggle('hidden', !isTouch); $('pauseBtn').classList.remove('hidden'); $('teamBtn').classList.remove('hidden'); $('camBtn').classList.remove('hidden');
  players.length = 0; players.push(...allPlayers);
  resetSquads();
  players.forEach((p) => { p.stamina = 1; p.yellow = 0; p.sign = p.team === 0 ? 1 : -1; p.group.visible = true; });
  for (const k in stats) stats[k] = [0, 0];
  game.state = 'play';
  kickoff(0);
}
function toMenu() { netClose(); drillCleanup(); $('trainPanel').classList.add('hidden'); $('camBtn').classList.add('hidden'); game.state = 'menu'; $('touch').classList.add('hidden'); $('pauseBtn').classList.add('hidden'); $('teamBtn').classList.add('hidden'); $('teamPanel').classList.add('hidden'); TGT.forEach((m) => { m.visible = false; }); toast('', 0); showHome(); $('msg').classList.remove('on'); }

function setOwner(p) {
  const off = ball.offside === p; ball.offside = null;
  if (off) {                                             // primeste mingea din pozitie de ofsaid
    stats.offs[p.team]++;
    showOffLine(p);
    restart(1 - p.team, clamp(p.x, -HALF_L + 2, HALF_L - 2), clamp(p.z, -HALF_W + 2, HALF_W - 2), 'OFSAID! 🚩\n' + p.d.name);
    return;
  }
  ball.owner = p; ball.passTarget = null; ball.lastTouch = p.team; ball.lastPlayer = p;
  if (p.isGK) p.holdT = 1.3;
}

// linia galbena de ofsaid (ca la VAR): arata unde era ultimul aparator cand s-a dat pasa
const offMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.18, HALF_W * 2), new THREE.MeshBasicMaterial({ color: 0xffe14a, transparent: true, opacity: 0.9, depthWrite: false }));
offMesh.rotation.x = -Math.PI / 2; offMesh.position.y = 0.045; offMesh.visible = false; scene.add(offMesh);
let offT = 0;
function showOffLine(p) {
  const s = squad[p.team][0].sign;
  offMesh.position.x = (ball.offLineX ?? offLine[p.team]) * s;
  offMesh.visible = true; offT = 3;
}

function kickoff(team) {
  game.penView = null;
  for (const p of players) {
    let x = Math.min(p.hx, p.team === team ? -1.5 : -9.5);
    p.x = x * p.sign; p.z = p.hz * p.sign; p.vx = p.vz = 0; p.fx = p.sign; p.fz = 0;
    p.lungeT = p.stunT = p.kickT = p.tackleCd = p.diveT = 0;
  }
  const taker = firstActive(team, [9, 8, 10, 6, 5, 7, 1]);
  ball.offside = ball.throwIn = ball.cornerK = ball.freeKick = null; game.scorer = null; rec.length = 0;
  taker.x = -0.6 * taker.sign; taker.z = 0;
  ball.vx = ball.vy = ball.vz = 0; ball.noPickT = 0;
  setOwner(taker); ball.protectT = 1.5;
  ball.freeKick = taker; game.fkT = 1.4;                 // lovitura de inceput: nu poti fugi cu mingea, trebuie data o pasa
  if (humans.some((h) => h.team === team)) toast('Lovitura de început: dă o PASĂ', 2.5);
  for (const h of humans) { h.ctrl = h.team === team ? taker : firstActive(h.team, [6, 5, 7, 9, 8, 10, 1]); h.charge = 0; h.charging = false; }
  game.freeze = 1.2; sfx.whistle();
}

// lovitura libera: jocul sta pe loc pana o bate executantul (zid daca e aproape de poarta)
function setFreeKick(taker, direct) {
  ball.freeKick = taker; game.fkT = 0;
  const def = 1 - taker.team, gx = -HALF_L * squad[def][0].sign;          // poarta pe care o apara adversarii
  const dx = gx - ball.x, dz = -ball.z, d = Math.hypot(dx, dz);
  if (d < 32 && d > 11) {
    const ux = dx / d, uz = dz / d, cx = ball.x + ux * 9.15, cz = ball.z + uz * 9.15;
    const n = d < 22 ? 4 : 3;
    const wall = players.filter((q) => q.team === def && !q.isGK).sort((a, b) => Math.hypot(a.x - cx, a.z - cz) - Math.hypot(b.x - cx, b.z - cz)).slice(0, n);
    wall.forEach((q, i) => { const o = (i - (n - 1) / 2) * 0.62; q.x = cx - uz * o; q.z = cz + ux * o; q.vx = q.vz = 0; q.fx = -ux; q.fz = -uz; });
  }
  const hum = humans.find((h) => h.team === taker.team);
  if (hum && !hum.remote && direct && d < 32 && d > 13) openFkPick(taker);   // lovitura libera directa: alegi cine bate, apoi tintesti cu efect
  else if (hum) toast('Lovitură liberă: țintește, apoi PASĂ sau ȘUT', 3.5);
}

// ---------- lovitura libera directa (langa careu): alegi executantul, tintesti cu efect, elan, sut ----------
const FK_STARS = { Messi: 96, Ronaldo: 93, 'De Bruyne': 91, Kimmich: 89, Kane: 88, Modrić: 86, Valverde: 86, Foden: 85, Bellingham: 84, Salah: 84, Saka: 84, Lewandowski: 84, Pedri: 82, Musiala: 82, Mbappé: 82, Vinícius: 80, Haaland: 78 };
const fkSkill = (d) => FK_STARS[d.name] ?? Math.round(d.sho * 0.5 + d.pas * 0.35 + d.dri * 0.15 - 8);
const fkDots = new THREE.InstancedMesh(new THREE.SphereGeometry(0.13, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffe14a, transparent: true, opacity: 0.85, depthWrite: false }), 48);
fkDots.visible = false; fkDots.frustumCulled = false; scene.add(fkDots);
const fkTmp = new THREE.Object3D();
function openFkPick(taker) {
  const list = players.filter((q) => q.team === taker.team && !q.isGK).sort((a, b) => fkSkill(b.d) - fkSkill(a.d));
  $('fkList').innerHTML = list.map((q, i) => `<div class="tp-row${i === 0 ? ' fk-best' : ''}" data-n="${allPlayers.indexOf(q)}"><span class="tp-num">${q.d.num}</span><span class="tp-name">${i === 0 ? '⭐ ' : ''}${q.d.name}${i === 0 ? ' — cel mai bun' : ''}</span><span class="fk-skill">${fkSkill(q.d)}</span></div>`).join('');
  $('fkPanel').classList.remove('hidden'); game.paused = true;
}
$('fkList').addEventListener('click', (e) => {
  const row = e.target.closest('.tp-row'); if (!row) return;
  const p = allPlayers[+row.dataset.n], old = ball.freeKick;
  $('fkPanel').classList.add('hidden'); game.paused = false;
  if (old && old !== p) { old.x = ball.x - 3 * (old.sign); old.z = ball.z + 2.5; old.vx = old.vz = 0; }   // celalalt se da la o parte
  ball.owner = p; ball.freeKick = p; ball.lastTouch = p.team; ball.lastPlayer = p; ball.protectT = 3;
  for (const h of humans) if (h.team === p.team) { if (h.ctrl) h.ctrl.human = null; h.ctrl = p; h.charge = 0; h.charging = false; }
  const gx = -HALF_L * squad[1 - p.team][0].sign;
  game.fkAim = { taker: p, gx, aimZ: 0, curve: 0, phase: 'aim', run: 0, power: 0.55 };
  placeFkTaker();
  toast(isTouch ? 'Joystick sus/jos = ținta · stânga/dreapta = efectul · ține ȘUT' : 'W/S = ținta · A/D = efectul · ține ȘUT (G) pentru putere', 5);
});
function fkLaunch(a, power) {                            // viteza si efectul pentru tinta/efect/putere alese
  const p = a.taker, dx0 = a.gx - ball.x, dz0 = a.aimZ - ball.z, dist = Math.hypot(dx0, dz0) || 1;
  const sp = (19 + 11 * power) * (0.85 + p.d.sho * 0.0015) * (0.9 + fkSkill(p.d) / 1000);
  const th = clamp(0.5 * a.curve * dist / sp, -0.4, 0.4), c = Math.cos(-th), s = Math.sin(-th);
  const ux = dx0 / dist, uz = dz0 / dist;
  return { vx: (ux * c - uz * s) * sp, vz: (ux * s + uz * c) * sp, vy: 2.6 + power * 4.6, curve: a.curve };
}
function placeFkTaker() {                                 // executantul sta 2.5 m in spatele mingii, pe directia sutului
  const a = game.fkAim, p = a.taker, L = fkLaunch(a, a.power), l = Math.hypot(L.vx, L.vz) || 1;
  const back = a.phase === 'run' ? 2.5 * (1 - a.run) + 0.55 : 2.5;
  p.fx = L.vx / l; p.fz = L.vz / l; p.x = ball.x - p.fx * back; p.z = ball.z - p.fz * back;
}
function drawFkPath() {                                  // linia curba: unde va zbura mingea (aceeasi fizica ca updateBall)
  const a = game.fkAim, L = fkLaunch(a, a.power);
  let x = ball.x, y = BALL_R, z = ball.z, vx = L.vx, vy = L.vy, vz = L.vz, cv = L.curve, n = 0;
  for (let i = 0; i < 150 && n < 48; i++) {
    const dt = 1 / 60; vy -= 9.81 * dt;
    if (cv && Math.hypot(vx, vz) > 3) { const ax = -vz * cv, az = vx * cv; vx += ax * dt; vz += az * dt; cv *= 1 - 0.4 * dt; }
    x += vx * dt; y += vy * dt; z += vz * dt; if (y < BALL_R) { y = BALL_R; vy = -vy * 0.55; }
    const k = 1 - 0.12 * dt; vx *= k; vz *= k;
    if (i % 3 === 0) { fkTmp.position.set(x, y, z); fkTmp.updateMatrix(); fkDots.setMatrixAt(n++, fkTmp.matrix); }
    if (Math.abs(x) > HALF_L + 0.5) break;
  }
  fkDots.count = n; fkDots.instanceMatrix.needsUpdate = true; fkDots.visible = true;
}
function fkAimStep(h, dt) {
  const a = game.fkAim, p = a.taker, K = h.keys;
  p.human = h;
  if (a.phase === 'aim') {
    let ix = (keys.has(K.right) ? 1 : 0) - (keys.has(K.left) ? 1 : 0), iz = (keys.has(K.down) ? 1 : 0) - (keys.has(K.up) ? 1 : 0);
    if ((h === humans[0] || h.remote) && stick.mag > 0.2) { ix = stick.x * stick.mag; iz = stick.z * stick.mag; }
    a.aimZ = clamp(a.aimZ + iz * 3.2 * dt, -6, 6);
    a.curve = clamp(a.curve + ix * 0.5 * dt * (a.gx > 0 ? 1 : -1), -0.55, 0.55);
    if (anyPressed(K.shoot)) h.charging = true;
    if (h.charging) {
      h.charge = Math.min(1, h.charge + dt / 1.1); a.power = Math.max(0.15, h.charge);
      if (anyReleased(K.shoot) || !anyDown(K.shoot) || h.charge >= 1) { a.phase = 'run'; a.run = 0; h.charging = false; h.charge = 0; }
    }
    p.vx = p.vz = 0; placeFkTaker(); drawFkPath();
    return;
  }
  // elanul: cativa pasi spre minge, apoi sutul
  a.run = Math.min(1, a.run + dt / 0.6);
  const L = fkLaunch(a, a.power), l = Math.hypot(L.vx, L.vz) || 1;
  p.vx = L.vx / l * 5.5; p.vz = L.vz / l * 5.5; placeFkTaker();
  if (a.run >= 1) {
    fkDots.visible = false; game.fkAim = null;
    kick(p, L.vx, L.vy, L.vz); ball.curve = L.curve; stats.shots[p.team]++;
  }
}

function restart(team, x, z, text, useGK, forced) {
  if (game.drill) return game.drill.type === 'pass' ? passReset('Mingea a ieșit! +2 secunde') : game.drill.type === 'slalom' ? slalomReset('Mingea a ieșit! +2 secunde') : drillOutcome(false, 'Pe lângă!');   // antrenament: mingea a iesit
  ball.offside = ball.throwIn = ball.cornerK = ball.freeKick = null;
  let taker = forced && players.includes(forced) && !forced.isGK ? forced : null, best = 1e9;
  if (useGK) taker = gkOf(team);
  else if (!taker) for (const p of teamOf(team)) { if (p.isGK) continue; const d = Math.hypot(p.x - x, p.z - z); if (d < best) { best = d; taker = p; } }
  taker.x = x; taker.z = z; taker.vx = taker.vz = 0; taker.stunT = taker.lungeT = 0;
  const l = Math.hypot(x, z) || 1; taker.fx = -x / l; taker.fz = -z / l;
  if (useGK) { taker.fx = taker.sign; taker.fz = 0; }
  for (const q of players) {                       // adversarii se dau la 9 metri
    if (q.team === team || q.isGK) continue;
    const dx = q.x - x, dz = q.z - z, d = Math.hypot(dx, dz);
    if (d < 9.15) { const k = 9.15 / (d || 1); q.x = clamp(x + (dx || -taker.fx) * k, -HALF_L, HALF_L); q.z = clamp(z + (dz || 1) * k, -HALF_W, HALF_W); q.vx = q.vz = 0; }
  }
  ball.vx = ball.vy = ball.vz = 0; ball.noPickT = 0;
  setOwner(taker); ball.protectT = 2.5;
  if (!taker.isGK) taker.holdT = 0.9;
  if (text.startsWith('Fault') || text.startsWith('OFSAID')) setFreeKick(taker, text.startsWith('Fault'));
  else { ball.freeKick = taker; game.fkT = 0; }          // aut, corner, lovitura de poarta: toti asteapta pana se executa
  const secs = text.includes('\n') ? 2.4 : 1.2;
  game.freeze = secs - 0.3; showMsg(text, secs); sfx.whistle();
}

function penalty(team, card) {
  const side = squad[team][0].sign;
  game.penView = { side, t: 99 };                       // camera trece in spatele executantului
  ball.offside = ball.throwIn = ball.cornerK = ball.freeKick = null;
  let taker = null;
  for (const p of players) if (p.team === team && !p.isGK && (!taker || p.d.sho > taker.d.sho)) taker = p;
  for (const p of players) {
    p.vx = p.vz = 0; p.stunT = p.lungeT = 0;
    if (p.isGK) { if (p.team !== team) { p.x = side * (HALF_L - 0.6); p.z = 0; p.fx = -side; p.fz = 0; } continue; }
    if (p !== taker && p.x * side > HALF_L - 19 && Math.abs(p.z) < 22) p.x = side * (HALF_L - 19.5 - Math.random() * 4);
  }
  taker.x = side * (HALF_L - 11.9); taker.z = 0; taker.fx = side; taker.fz = 0;
  ball.vx = ball.vy = ball.vz = 0; ball.noPickT = 0;
  setOwner(taker); ball.protectT = 4; ball.freeKick = taker; game.fkT = 0;
  if (humans.some((h) => h.team === taker.team)) toast('Penalty: țintește, apoi ȘUT', 3.5);
  game.freeze = 1.9; showMsg('PENALTY!' + card, 2.2); sfx.whistle();
}

function sendOff(p) {
  const i = players.indexOf(p); if (i >= 0) players.splice(i, 1);
  p.group.visible = false; p.human = null;
  if (ball.passTarget === p) ball.passTarget = null;
  for (const h of humans) if (h.ctrl === p) h.ctrl = firstActive(h.team, [6, 5, 7, 9, 8, 10, 1, 2, 3, 4]);
}

function foul(p, o, behind) {
  const x = clamp(ball.x, -HALF_L + 1, HALF_L - 1), z = clamp(ball.z, -HALF_W + 1, HALF_W - 1);
  const pen = inOwnBox({ x, z, sign: p.sign });
  stats.fouls[p.team]++;
  let card = '';
  if (behind && Math.random() < 0.12) {                    // cartonas galben: doar la faulturi urate, din spate
    p.yellow++;
    if (p.yellow >= 2) { card = '\n🟥 ' + p.d.name + ' eliminat'; sendOff(p); } else card = '\n🟨 ' + p.d.name;
  }
  if (pen) penalty(o.team, card); else restart(o.team, x, z, 'Fault' + card, false, o);
}

function header(p) {
  const s = p.sign, gx = HALF_L * s, dg = Math.hypot(gx - p.x, p.z);
  let dx, dz, sp, vy;
  if (dg < 17) { dx = gx - p.x; dz = rnd(3.2) - p.z; sp = 12.5 + p.d.sho * 0.05; vy = -1 + Math.random() * 2.5; stats.shots[p.team]++; }
  else {
    const m = p.x * s > -28 ? bestPass(p, true) : null;
    if (m) { dx = m.x - p.x; dz = m.z - p.z; sp = Math.min(14, 6 + Math.hypot(dx, dz) * 0.5); vy = 2; }
    else { dx = s; dz = rnd(0.6); sp = 13; vy = 5; }       // degajare cu capul
  }
  const l = Math.hypot(dx, dz) || 1, e = rnd(0.12), c = Math.cos(e), sn = Math.sin(e);
  dx /= l; dz /= l; [dx, dz] = [dx * c - dz * sn, dx * sn + dz * c];
  p.fx = dx; p.fz = dz; p.jumpT = 0.4;
  ball.vx = dx * sp; ball.vz = dz * sp; ball.vy = vy;
  ball.lastTouch = p.team; ball.lastPlayer = p; ball.noPick = p; ball.noPickT = 0.5; ball.passTarget = null; ball.offside = null;
  sfx.kick(0.4);
}

function statLine() {
  const t = stats.own[0] + stats.own[1] || 1, a = Math.round(stats.own[0] / t * 100);
  return 'Posesie ' + a + '% - ' + (100 - a) + '%   ·   Șuturi ' + stats.shots[0] + ' - ' + stats.shots[1] + '   ·   Faulturi ' + stats.fouls[0] + ' - ' + stats.fouls[1];
}

function goal(team) {
  if (game.drill) return game.drill.type === 'pass' ? passReset('Mingea a ieșit! +2 secunde') : game.drill.type === 'slalom' ? slalomReset('Mingea a intrat în poartă! +2 secunde') : drillOutcome(true);
  game.score[team]++; updateScore();
  if (!game.drill && ((game.mode === 1 && humans[0] && humans[0].team === team) || (net.role === 'host' && team === myTeam))) dailyAdd('goals');
  const sc = ball.lastPlayer;
  const who = sc ? (sc.team === team ? sc.d.name : 'autogol ' + sc.d.name) : '';
  showMsg('GOOOL!\n' + who, 3); sfx.goal();
  if (sc && sc.team === team) showGoalCard(sc);           // cardul celui care a marcat
  goalFx(Math.sign(ball.x) || 1, ball.z, ball.y, Math.hypot(ball.vx, ball.vz), TEAMS[team].color);
  try { navigator.vibrate && navigator.vibrate(250); } catch (_) {}
  confetti(clamp(ball.x, -HALF_L + 4, HALF_L - 4), ball.z);
  game.state = 'goal'; game.timer = 4; game.kick = 1 - team;
  game.scorer = sc && sc.team === team && players.includes(sc) ? sc : null;
  ball.owner = null; ball.offside = null;
}

// ---------- miscare ----------
function topSpeed(p, sprint, dt) {
  const top = (5 + p.d.spd * 0.035) * dk(p).spd;
  const moving = Math.hypot(p.vx, p.vz) > 2;
  // energia: se consuma mai incet la sprint (~20 s de sprint) si revine mai repede (~11 s)
  if (sprint && p.stamina > 0.03) { if (moving) p.stamina = Math.max(0, p.stamina - 0.05 * dt); return top * (0.95 + 0.25 * p.stamina); }   // sprint rapid: pana la ~10 m/s la cei mai rapizi
  p.stamina = Math.min(1, p.stamina + 0.09 * dt);
  return top * 0.74;
}

function move(p, dx, dz, speed, dt) {
  if (ball.owner === p) speed *= 0.93;
  if (ball.throwIn === p || ball.freeKick === p) speed = 0;
  let ax = dx * speed - p.vx, az = dz * speed - p.vz;
  const cur = Math.hypot(p.vx, p.vz), want = Math.hypot(dx, dz) * speed;
  // ca un om: accelereaza treptat, franeaza mai repede, iar din fuga mare schimba greu directia
  const mine = p.human && p.human.ctrl === p;                // jucatorul tau asculta imediat de joystick
  const turnPen = !mine && cur > 4 && want > 0.5 ? (1 - Math.max(0, (dx * p.vx + dz * p.vz) / (cur * Math.hypot(dx, dz)))) * 0.35 : 0;
  const al = Math.hypot(ax, az), mx = (mine ? (want < cur ? 30 : 24) : (want < cur ? 15 : 9.5) * (1 - turnPen)) * dt;
  if (al > mx) { ax *= mx / al; az *= mx / al; }
  p.vx += ax; p.vz += az;
  p.x = clamp(p.x + p.vx * dt, -HALF_L - 3, HALF_L + 3); p.z = clamp(p.z + p.vz * dt, -HALF_W - 2.5, HALF_W + 2.5);
  const sp = Math.hypot(p.vx, p.vz);
  if (mine && want > 0.5) face(p, dx, dz, Math.min(1, 22 * dt));   // se uita unde impingi, nu unde inca aluneca
  else if (sp > 0.8) face(p, p.vx / sp, p.vz / sp, Math.min(1, 11 * dt));
}
function face(p, dx, dz, k = 1) {
  let fx = p.fx + (dx - p.fx) * k, fz = p.fz + (dz - p.fz) * k;
  const l = Math.hypot(fx, fz);
  if (l < 0.05) { fx = dx; fz = dz; } else { fx /= l; fz /= l; }
  p.fx = fx; p.fz = fz;
}
function goTo(p, tx, tz, sprint, dt) {
  const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
  if (d < 0.35) {
    move(p, 0, 0, 0, dt); topSpeed(p, false, dt);
    const bx = ball.x - p.x, bz = ball.z - p.z, bl = Math.hypot(bx, bz) || 1; face(p, bx / bl, bz / bl, Math.min(1, 5 * dt));
    return;
  }
  move(p, dx / d, dz / d, topSpeed(p, sprint && p.stamina > 0.2, dt) * Math.min(1, d / 1.5 + 0.2), dt);
}

// ---------- actiuni cu mingea ----------
function kick(p, vx, vy, vz) {
  const gkHold = p.isGK && ball.owner === p, thr = ball.throwIn === p;
  if (thr) { const sp = Math.hypot(vx, vz) || 1, k = Math.min(1, 13 / sp); vx *= k; vz *= k; vy = clamp(vy, 3, 5); }   // aruncare cu mana
  ball.owner = null; ball.passTarget = null; ball.offside = ball.throwIn = ball.cornerK = ball.freeKick = null;
  ball.x = p.x + p.fx * 0.7; ball.z = p.z + p.fz * 0.7; ball.y = thr ? 2 : gkHold ? 0.5 : BALL_R;
  ball.vx = vx; ball.vy = vy; ball.vz = vz; ball.curve = 0;
  ball.noPick = p; ball.noPickT = 0.4; ball.lastTouch = p.team; ball.lastPlayer = p;
  p.kickT = 0.35;
  sfx.kick(Math.min(1, Math.hypot(vx, vz) / 30));
}

function doPass(p, m, dx, dz, through) {
  let sp = 21, vy = 0;
  if (m) {
    const d0 = Math.hypot(m.x - p.x, m.z - p.z), lead = Math.min(0.9, d0 / Math.sqrt(170 + 15 * d0) * 0.85);   // trimisa acolo unde ajunge colegul
    if (through) { dx = clamp(m.x + p.sign * (7 + d0 * 0.25), -HALF_L + 3, HALF_L - 3) - p.x; dz = clamp(m.z + m.vz * 0.8, -HALF_W + 2, HALF_W - 2) - p.z; }
    else { dx = m.x + m.vx * lead - p.x; dz = m.z + m.vz * lead - p.z; }
    const d = Math.hypot(dx, dz) || 1; dx /= d; dz /= d;
    if (d > 30 || ball.cornerK === p) { vy = d > 30 ? 7 : 6; sp = d / (2 * vy / 9.81) * 0.9; } else sp = Math.sqrt(170 + 15 * d);  // pase pe jos: ferme, sa nu fie taiate usor
  }
  const e = rnd((1 - p.d.pas / 100) * 0.16), c = Math.cos(e), s = Math.sin(e);
  [dx, dz] = [dx * c - dz * s, dx * s + dz * c];
  p.fx = dx; p.fz = dz;
  const off = !game.drill && m && ball.protectT <= 0 && m.x * p.sign > offLine[p.team] + 0.3;   // la antrenament nu e ofsaid
  const lineAtPass = offLine[p.team];
  kick(p, dx * sp, vy, dz * sp);
  ball.passTarget = m || null; ball.offside = off ? m : null; ball.offLineX = lineAtPass; ball.passProtT = m ? 0.22 : 0;   // prima clipa dupa pasa: adversarul de langa tine nu o poate opri din picior
}

function shoot(p, power, aimZ, ps) {                     // ps = sut puternic (mai rapid, mai jos)
  stats.shots[p.team]++;
  const s = p.sign, gx = HALF_L * s;
  if (aimZ == null && p.fx * s > 0.25 && Math.abs(gx - p.x) < 42) {
    aimZ = clamp(p.fz * 5.5, -3.2, 3.2);
    if (Math.abs(aimZ) < 1.4) { const k = gkOf(1 - p.team); aimZ = (k.z - p.z * 0.05 > 0 ? -1 : 1) * 2.7; }   // ajutor la tinta: coltul liber
  }
  let dx = p.fx, dz = p.fz;
  if (aimZ != null) { dx = gx - p.x; dz = aimZ - p.z; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l; }
  const sp = (23 + 17 * power) * (0.85 + p.d.sho * 0.0015) * (ps ? 1.15 : 1);   // suturi tari: pana la ~40 m/s (~140 km/h)
  // sut cu efect: pleaca putin pe langa si se curbeaza spre tinta (cu cat e mai bland, cu atat are mai mult efect)
  const dist = Math.hypot(gx - p.x, (aimZ ?? p.z) - p.z);
  let curve = 0;
  if (dist < 38 && Math.random() < 0.8) {
    curve = (Math.random() < 0.5 ? -1 : 1) * (0.12 + (1 - power) * 0.22) * (0.6 + p.d.sho / 250);
    const th = clamp(0.5 * curve * dist / sp, -0.25, 0.25);
    const cc = Math.cos(-th), ss = Math.sin(-th); [dx, dz] = [dx * cc - dz * ss, dx * ss + dz * cc];
  }
  const e = rnd((0.02 + (1 - p.d.sho / 100) * 0.22 + power * 0.04) * (p.human ? 0.6 : dk(p).shot)), c = Math.cos(e), sn = Math.sin(e);
  [dx, dz] = [dx * c - dz * sn, dx * sn + dz * c];
  p.fx = dx; p.fz = dz;
  kick(p, dx * sp, ps ? 1.2 + Math.random() * 1.6 : 1.2 + power * power * 7.5 + Math.random() * 1.5, dz * sp);
  ball.curve = curve;
}

// "braziliana" (rainbow flick): mingea e ridicata cu calcaiul pe la spate, peste cap, si cade in fata jucatorului
function rainbow(p) {
  const f = Math.max(Math.hypot(p.vx, p.vz), 4) + 1.4;
  kick(p, p.fx * f, 6.3, p.fz * f);
  ball.y = 0.35; ball.noPickT = 0.6; ball.passTarget = p; ball.trickT = 1.3;
  p.kickT = 0; p.trickT = 0.45;
  toast('Braziliana! 🌈', 1.2);
}

// centrarea: de pe margine, langa careul advers, mingea zboara sus la un coleg din careu (sau la punctul de 11 m)
const canCross = (p) => p.x * p.sign > HALF_L - 36 && Math.abs(p.z) > 12;
function doCross(p) {
  const s = p.sign, gx = s * HALF_L;
  let m = null, bd = 1e9;
  for (const q of players) {
    if (q.team !== p.team || q === p || q.isGK || q.x * s < HALF_L - 22 || Math.abs(q.z) > 15) continue;
    const d = Math.hypot(q.x - (gx - s * 9), q.z); if (d < bd) { bd = d; m = q; }
  }
  const tx = m ? m.x + m.vx * 0.8 : gx - s * (8 + Math.random() * 4), tz = m ? m.z + m.vz * 0.8 : rnd(4);
  const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz) || 1, vy = 7.5, sp = d / (2 * vy / 9.81) * 0.98;
  p.fx = dx / d; p.fz = dz / d;
  kick(p, p.fx * sp, vy, p.fz * sp);
  ball.passTarget = m; ball.offside = null;
  toast('Centrare! 🎯', 1);
  return m;
}

function startLunge(p) {
  if (p.lungeT > 0 || p.stunT > 0 || p.tackleCd > 0) return;
  p.lungeT = 0.32; p.lungeHit = false; p.tackleCd = 1.1;
}

// ---------- ajutoare AI ----------
function nearestOpp(p) {
  let best = null, bd = 1e9;
  for (const q of players) { if (q.team === p.team) continue; const d = Math.hypot(q.x - p.x, q.z - p.z); if (d < bd) { bd = d; best = q; } }
  return { q: best, d: bd };
}
function laneClear(p, m) {
  const dx = m.x - p.x, dz = m.z - p.z, l2 = dx * dx + dz * dz || 1;
  for (const q of players) {
    if (q.team === p.team) continue;
    const t = clamp(((q.x - p.x) * dx + (q.z - p.z) * dz) / l2, 0, 1);
    if (Math.hypot(p.x + dx * t - q.x, p.z + dz * t - q.z) < 1.8) return false;
  }
  return true;
}
function bestPass(p, allowBack) {
  let best = null, bs = allowBack ? -1e9 : 0.6;
  for (const m of players) {
    if (m.team !== p.team || m === p || m.isGK) continue;
    const d = Math.hypot(m.x - p.x, m.z - p.z); if (d < 5 || d > 42) continue;
    const prog = (m.x - p.x) * p.sign; if (prog < -15 && !allowBack) continue;
    if (ball.protectT <= 0 && m.x * p.sign > offLine[p.team] + 0.3 && Math.random() > 0.3) continue;      // e in ofsaid (dar uneori calculatorul nu observa)
    if (!laneClear(p, m)) continue;
    const sc = prog * 0.08 + Math.min(nearestOpp(m).d, 10) * 0.15 + Math.random() * 0.5 - (d > 30 ? 1 : 0);
    if (sc > bs) { bs = sc; best = m; }
  }
  return best;
}
function humanPassTarget(p, dx, dz) {
  let best = null, bs = -1e9;
  for (const m of players) {
    if (m.team !== p.team || m === p) continue;
    const vx = m.x - p.x, vz = m.z - p.z, d = Math.hypot(vx, vz);
    if (d < 3 || d > 50 || (m.isGK && d > 25)) continue;
    const cos = (vx * dx + vz * dz) / d; if (cos < 0.45) continue;
    const sc = cos * 2 - d / 50 + (laneClear(p, m) ? 0.6 : 0) - (nearestOpp(m).d < 2 ? 0.4 : 0);   // colegul liber, nu cel acoperit
    if (sc > bs) { bs = sc; best = m; }
  }
  return best;
}

function formationTarget(p) {
  const s = p.sign, bx = ball.x * s, bz = ball.z * s;
  const has = ball.owner ? ball.owner.team === p.team : ball.lastTouch === p.team;
  let x;
  if (p.role === 'D') x = clamp(p.hx + (bx + HALF_L) * 0.45 + (has ? 4 : -2), -46, 5);
  else if (p.role === 'M') x = clamp(p.hx + bx * 0.6 + (has ? 8 : -4), -40, 38);
  else x = clamp(p.hx + bx * 0.6 + (has ? 12 : -2), -20, 46);
  // nu sta in ofsaid... de obicei: atacantii mai scapa din cand in cand cu un pas prea mult, ca in realitate
  if (p.role === 'A' && Math.random() < 0.004) p.greedy = Math.random() < 0.35 ? 3.5 : 0;
  if (p.role !== 'D' && has) x = Math.min(x, offLine[p.team] - 0.7 + (p.greedy || 0));
  const z = clamp(p.hz * (has ? 1 : 0.75) + bz * 0.25, -32, 32);
  return [x * s, z * s];
}

// ---------- AI ----------
function carrierAI(p, dt) {
  const s = p.sign, gx = HALF_L * s, dg = Math.hypot(gx - p.x, p.z);
  const opp = nearestOpp(p);
  if (ball.freeKick === p && ball.throwIn !== p && ball.cornerK !== p) {   // lovitura libera / penalty batut de calculator
    move(p, 0, 0, 0, dt);
    const gdx = gx - p.x, gdz = -p.z, gl = Math.hypot(gdx, gdz) || 1; face(p, gdx / gl, gdz / gl, Math.min(1, 6 * dt));
    if (game.fkT > 2) {
      const k = gkOf(1 - p.team);
      if (dg < 30) shoot(p, 0.55 + Math.random() * 0.35, (k.z > 0 ? -1 : 1) * (1.8 + Math.random() * 1.4));
      else {                                               // pasa scurta, sigura, la cel mai apropiat coleg liber
        let m = null, md = 1e9;
        for (const q of players) {
          if (q.team !== p.team || q === p || q.isGK) continue;
          const d = Math.hypot(q.x - p.x, q.z - p.z);
          if (d > 4 && d < 28 && d < md && laneClear(p, q)) { md = d; m = q; }
        }
        doPass(p, m || bestPass(p, true), p.fx, p.fz);
      }
    }
    return;
  }
  if (ball.throwIn === p || ball.cornerK === p) {         // aut sau corner executat de calculator
    move(p, 0, 0, 0, dt); p.holdT -= dt;
    if (p.holdT <= 0) {
      if (ball.cornerK === p) {
        const tx = gx - s * (8 + Math.random() * 5), tz = rnd(5), d = Math.hypot(tx - p.x, tz - p.z), vy = 8.5, sp = d / (2 * vy / 9.81) * 0.97;
        p.fx = (tx - p.x) / d; p.fz = (tz - p.z) / d; kick(p, p.fx * sp, vy, p.fz * sp);
      } else doPass(p, bestPass(p, true), p.fx, p.fz);
    }
    return;
  }
  p.aiT -= dt;
  if (p.aiT <= 0) {
    p.aiT = 0.2 + Math.random() * 0.15;
    if ((dg < 23 && Math.abs(p.z) < 16) || (dg < 30 && Math.random() < 0.04)) {
      const k = gkOf(1 - p.team);
      shoot(p, 0.55 + Math.random() * 0.4, (k.z > 0 ? -1 : 1) * (2 + Math.random() * 1.1));
      return;
    }
    if (opp.d < 3.5 || Math.random() < 0.06) { const m = bestPass(p, false); if (m) { doPass(p, m); return; } }
  }
  let dx = gx - p.x, dz = -p.z * 0.5, l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
  if (opp.d < 6) {
    const ox = opp.q.x - p.x, oz = opp.q.z - p.z;
    if (ox * dx + oz * dz > 0) { const px = -dz, pz = dx, side = Math.sign(px * ox + pz * oz) || 1; dx -= px * side * 0.9; dz -= pz * side * 0.9; }
  }
  if (Math.abs(p.z) > 30) dz -= Math.sign(p.z) * 0.8;
  l = Math.hypot(dx, dz) || 1;
  move(p, dx / l, dz / l, topSpeed(p, p.stamina > 0.3, dt), dt);
}

function gkAI(p, dt) {
  const s = p.sign, gx = -HALF_L * s;
  if (ball.owner === p) {
    move(p, 0, 0, 0, dt); face(p, s, 0, Math.min(1, 6 * dt));
    p.holdT -= dt;
    if (p.holdT <= 0) {
      const m = bestPass(p, true);
      if (m && Math.random() < 0.75) doPass(p, m);
      else { p.fx = s; p.fz = 0; kick(p, s * 25, 11, rnd(7)); }
    }
    return;
  }
  if (p.rushT > 0 && !ball.owner && ball.vx * -s > 6) p.rushT = 0;     // vine sut: renunta si apara
  if (p.rushT > 0) {                                      // iesirea portarului: alearga la minge si incearca deposedarea
    p.rushT -= dt;
    const d = chaseBall(p, dt), o = ball.owner;
    if (o && o.team !== p.team && d < 1.7 && p.tackleCd <= 0) { face(p, (ball.x - p.x) / (d || 1), (ball.z - p.z) / (d || 1)); startLunge(p); p.rushT = 0; }
    if (Math.abs(p.x - gx) > 30) p.rushT = 0;
    return;
  }
  const bdx = ball.x - gx, bdz = ball.z, bd = Math.hypot(bdx, bdz) || 1;
  // sut spre poarta -> plonjon spre punctul in care mingea trece linia
  if (!ball.owner && ball.vx * -s > 6) {
    const t = (gx + s * 1.0 - ball.x) / ball.vx;
    if (t > 0 && t < 1.6) {
      const zc = ball.z + ball.vz * t;
      if (Math.abs(zc) < 5) {
        const tz = clamp(zc, -3.9, 3.9), dx = gx + s * 1.0 - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
        if (d > 0.15) {
          const sp = Math.min((5.2 + p.d.def * 0.024) * (0.75 + 0.25 * dk(p).gk), d / Math.max(dt, t * 0.5));
          p.vx = dx / d * sp; p.vz = dz / d * sp; p.x += p.vx * dt; p.z += p.vz * dt;
          if (Math.abs(dz) > 0.45 && p.diveT <= 0) { p.diveT = 0.9; p.diveDir = Math.sign(dz * p.fx - dx * p.fz) || 1; }   // plonjon
        } else { p.vx = p.vz = 0; }
        return;
      }
    }
  }
  // minge libera aproape de poarta -> iese la ea
  if (!ball.owner && bd < 13 && Math.hypot(ball.vx, ball.vz) < 9) {
    let nearest = true; const dme = Math.hypot(p.x - ball.x, p.z - ball.z);
    for (const q of players) if (q !== p && Math.hypot(q.x - ball.x, q.z - ball.z) < dme - 1) { nearest = false; break; }
    if (nearest) { goTo(p, ball.x, ball.z, true, dt); return; }
  }
  const out = clamp(bd * 0.11, 0.8, 5);
  goTo(p, gx + bdx / bd * out, clamp(bdz / bd * out, -3.3, 3.3), false, dt);
  face(p, bdx / bd, bdz / bd, Math.min(1, 8 * dt));
}

const chasers = [null, null];
function computeChasers() {
  for (let t = 0; t < 2; t++) {
    const s = squad[t][0].sign; let a = -1e9, b = -1e9;
    for (const q of players) { if (q.team === t) continue; const v = q.x * s; if (v > a) { b = a; a = v; } else if (v > b) b = v; }
    offLine[t] = Math.max(b, ball.x * s, 0);
    chasers[t] = null;
    if (ball.owner && (ball.owner.team === t || ball.owner.isGK)) continue;
    if (!ball.owner && ball.passTarget && ball.passTarget.team === t) { chasers[t] = ball.passTarget; continue; }
    let bd = 1e9;
    const px = ball.x + (ball.owner ? 0 : ball.vx * 0.4), pz = ball.z + (ball.owner ? 0 : ball.vz * 0.4);
    for (const p of players) {
      if (p.team !== t || p.isGK || p.stunT > 0) continue;
      const d = Math.hypot(p.x - px, p.z - pz); if (d < bd) { bd = d; chasers[t] = p; }
    }
  }
}

function chaseBall(p, dt) {
  const d = Math.hypot(p.x - ball.x, p.z - ball.z), t = ball.owner ? 0.15 : Math.min(1, d / 9);
  goTo(p, ball.x + ball.vx * t, ball.z + ball.vz * t, true, dt);
  return d;
}

// ---------- cornere: atacantii intra in careu, fundasii ii marcheaza, apoi toti sar la minge ----------
function setupCorner(team, x, z, taker) {
  const s = Math.sign(x) || 1, gx = s * HALF_L, zs = Math.sign(z) || 1;
  const atk = players.filter((q) => q.team === team && !q.isGK && q !== taker).sort((a, b) => (b.d.sho + b.d.def * 0.3) - (a.d.sho + a.d.def * 0.3));
  const def = players.filter((q) => q.team !== team && !q.isGK);
  const spots = [[5.5, zs * 2.5], [6.5, -zs * 3.5], [11, 0.5], [9, -zs * 7], [15, zs * 6], [17, -zs * 3]];   // prima bara, a doua bara, punctul de 11 m, marginea careului
  const placed = [];
  atk.forEach((q, i) => {
    const sp = spots[i];
    if (sp) { q.cornerSpot = [gx - s * sp[0], sp[1]]; placed.push(q); }
    else q.cornerSpot = [gx - s * (34 + (i % 2) * 8), (i % 2 ? 1 : -1) * 10];        // 2-3 raman in spate, pentru contraatac
  });
  def.forEach((q, i) => {
    const m = placed[i];
    if (m) q.cornerSpot = [m.cornerSpot[0] + s * 0.9, m.cornerSpot[1] * 0.85];          // marcaj: intre atacant si poarta
    else if (i === placed.length) q.cornerSpot = [gx - s * 1, zs * 3.2];                  // la prima bara
    else q.cornerSpot = [gx - s * (20 + (i % 3) * 6), (i % 2 ? 1 : -1) * 6];
  });
  for (const q of players) if (q.cornerSpot) { q.x = q.cornerSpot[0] + rnd(0.6); q.z = q.cornerSpot[1] + rnd(0.6); q.vx = q.vz = 0; }
  game.cornerSet = taker; game.cornerAir = 0;
}
function cornerAI(p, dt) {                                 // true = jucatorul e ocupat cu cornerul
  if (game.cornerSet && ball.owner === game.cornerSet) { if (p.cornerSpot) { goTo(p, p.cornerSpot[0], p.cornerSpot[1], false, dt); return true; } return false; }
  if (game.cornerAir > 0 && !ball.owner && ball.y > 0.4 && p.cornerSpot) {             // mingea zboara: cei din careu alearga unde cade
    const y0 = ball.y - 1.8, t = (ball.vy + Math.sqrt(Math.max(0, ball.vy * ball.vy + 19.6 * y0))) / 9.8;
    const lx = ball.x + ball.vx * t, lz = ball.z + ball.vz * t, dl = Math.hypot(p.x - lx, p.z - lz);
    if (dl < 9) { goTo(p, lx, lz, true, dt); return true; }
  }
  return false;
}function updateAI(p, dt) {
  if (ball.owner === p) return carrierAI(p, dt);
  if (cornerAI(p, dt)) return;
  if (chasers[p.team] === p) {
    const d = chaseBall(p, dt), o = ball.owner;
    if (o && o.team !== p.team && !o.isGK && d < 1.6 && ball.protectT <= 0 && p.tackleCd <= 0 && Math.random() < dt * 2.2 * dk(p).tackle) {
      face(p, (ball.x - p.x) / (d || 1), (ball.z - p.z) / (d || 1)); startLunge(p);
    }
    return;
  }
  let [tx, tz] = formationTarget(p);
  const has = ball.owner ? ball.owner.team === p.team : ball.lastTouch === p.team;
  if (!has && p.role !== 'A') {                          // marcaj: sta intre adversar si poarta proprie
    let mk = null, md = 10;
    for (const q of players) {
      if (q.team === p.team || q.isGK || q === ball.owner || q.x * p.sign > 5) continue;
      const d = Math.hypot(q.x - tx, q.z - tz); if (d < md) { md = d; mk = q; }
    }
    if (mk) { const dx = -HALF_L * p.sign - mk.x, dz = -mk.z, l = Math.hypot(dx, dz) || 1; tx = mk.x + dx / l * 2.2; tz = mk.z + dz / l * 2.2; }
  }
  goTo(p, tx, tz, Math.hypot(tx - p.x, tz - p.z) > 12, dt);
}

// ---------- jucator uman ----------
function updateHuman(h, dt) {
  const K = h.keys;
  if (ball.owner && ball.owner.team === h.team && !ball.owner.isGK) h.ctrl = ball.owner;
  const p = h.ctrl; p.human = h; h.passTo = null;
  let ix = (keys.has(K.right) ? 1 : 0) - (keys.has(K.left) ? 1 : 0), iz = (keys.has(K.down) ? 1 : 0) - (keys.has(K.up) ? 1 : 0);
  let sprint = keys.has(K.sprint);
  if ((h === humans[0] || h.remote) && stick.mag > 0.2) { ix = stick.x; iz = stick.z; }
  if (game.penView && game.state === 'play') { const s = game.penView.side; [ix, iz] = [-iz * s, ix * s]; }   // camera din spate: sus = spre poarta
  else if (behindCam() && h === humans[0]) { const s = p.sign; [ix, iz] = [-iz * s, ix * s]; }               // camera 5 (din spate): sus = spre poarta adversa
  const il = Math.hypot(ix, iz); if (il) { ix /= il; iz /= il; }
  const owns = ball.owner === p;
  if (p.stunT > 0 || p.lungeT > 0) { h.charging = false; h.charge = 0; return; }

  h.tapT = (h.tapT || 0) - dt;
  if (owns) {
    const trickKey = h === humans[0] || h.remote ? 'KeyE' : 'KeyU';      // butonul TRUC (tasta E / U) sau SPRINT de 2 ori = braziliana
    if (pressed.has(trickKey) && ball.throwIn !== p && ball.freeKick !== p) { if (il) face(p, ix, iz); rainbow(p); h.charging = false; h.charge = 0; return; }
    if (pressed.has(K.sprint) && ball.throwIn !== p && ball.freeKick !== p) {
      if (h.tapT > 0) { h.tapT = 0; if (il) face(p, ix, iz); rainbow(p); h.charging = false; h.charge = 0; return; }
      h.tapT = 0.5;                                       // ai o jumatate de secunda pentru a doua apasare
    }
    h.passTo = humanPassTarget(p, il ? ix : p.fx, il ? iz : p.fz);
    const thr = anyPressed(K.through);
    const me1 = h === humans[0] || h.remote, setP = ball.throwIn === p || ball.freeKick === p;
    if (!setP && (pressed.has('PowerShot') || (me1 && pressed.has('KeyQ')))) {   // sut puternic: tare si jos
      if (il) face(p, ix, iz); shoot(p, 1, undefined, true); h.charging = false; h.charge = 0; return;
    }
    const crossKey = ball.throwIn !== p && (pressed.has('CrossPass') || (me1 && pressed.has('KeyX')));
    if (anyPressed(K.pass) || thr || crossKey) {
      const dx = il ? ix : p.fx, dz = il ? iz : p.fz, m = humanPassTarget(p, dx, dz);
      if (crossKey) {                                     // centrare inalta in careu (PASA trasa in sus / tasta X)
        const mc = doCross(p); h.charging = false; h.charge = 0; h.recvT = 2.2;
        if (mc && !mc.isGK) { h.ctrl.human = null; h.ctrl = mc; mc.human = h; }
        return;
      }
      doPass(p, m, dx, dz, thr); h.charging = false; h.charge = 0; h.recvT = 1.6;
      if (m && !m.isGK) { h.ctrl.human = null; h.ctrl = m; m.human = h; }
      return;
    }
    if (anyPressed(K.shoot) && ball.throwIn !== p) h.charging = true;
    if (h.charging) {
      if (anyDown(K.shoot) && h.charge < 1) h.charge = Math.min(1, h.charge + dt / 0.9);
      if (anyReleased(K.shoot) || !anyDown(K.shoot) || h.charge >= 1) {
        if (il) face(p, ix, iz);
        shoot(p, Math.max(0.15, h.charge)); h.charging = false; h.charge = 0; return;
      }
    }
  } else {
    h.charging = false; h.charge = 0;
    h.recvT = (h.recvT || 0) - dt;                       // dupa pasa ta, colegul alearga singur spre minge (nu trece pe langa el)
    if (!ball.owner && ball.passTarget === p && h.recvT > 0) { chaseBall(p, dt); return; }
    h.swT -= dt;                                       // schimbare automata pe aparatorul cel mai apropiat de minge
    if (h.swT <= 0 && !(ball.owner && ball.owner.team === h.team) && ball.passTarget !== p) {
      h.swT = 0.5;
      const myD = Math.hypot(p.x - ball.x, p.z - ball.z);
      // cand tii joystick-ul, nu-ti schimbam jucatorul decat daca e foarte departe de minge (altfel ai misca pe altcineva)
      let near = null, nd = il ? (myD > 18 ? myD - 12 : -1) : myD - 5;
      for (const q of players) {
        if (q.team !== h.team || q.isGK || q === p || q.stunT > 0) continue;
        const d = Math.hypot(q.x - ball.x, q.z - ball.z); if (d < nd) { nd = d; near = q; }
      }
      if (near) { p.human = null; h.ctrl = near; near.human = h; return; }
    }
    if (anyPressed(K.pass)) {                         // schimba jucatorul: cel mai apropiat de minge
      h.swT = 1.5;
      let best = null, bd = 1e9;
      for (const q of players) {
        if (q.team !== h.team || q.isGK || q === p) continue;
        const d = Math.hypot(q.x - ball.x, q.z - ball.z); if (d < bd) { bd = d; best = q; }
      }
      if (best) { p.human = null; h.ctrl = best; best.human = h; return; }
    }
    if (anyPressed(K.shoot)) { if (il) face(p, ix, iz); startLunge(p); return; }
    if (pressed.has('KeyV') && (h === humans[0] || h.remote) && gkOf(h.team) && !ball.owner?.isGK) { const g = gkOf(h.team); g.rushT = 2.2; toast('🧤 Portarul iese!', 1.2); }
  }
  const sp = topSpeed(p, sprint && il > 0, dt);
  if (il) { if (ball.throwIn === p || ball.freeKick === p) face(p, ix, iz, Math.min(1, 8 * dt)); move(p, ix, iz, sp, dt); }
  else if (!ball.owner && ball.passTarget === p) chaseBall(p, dt);   // ajutor la primirea pasei
  else move(p, 0, 0, 0, dt);
}

// ---------- minge ----------
function updateBall(dt) {
  ball.noPickT -= dt; ball.protectT -= dt; ball.trickT = (ball.trickT || 0) - dt; ball.passProtT = (ball.passProtT || 0) - dt;
  const px = ball.x;
  if (ball.owner && game.fkAim && game.fkAim.taker === ball.owner) {   // lovitura libera directa: mingea sta pe loc, executantul isi ia elan
    ball.vx = ball.vy = ball.vz = 0; ball.y = BALL_R; return px;
  }
  if (ball.owner) {
    const o = ball.owner, hold = o.isGK, thr = ball.throwIn === o;
    // mingea e condusa din atingeri: se departeaza putin de picior la fiecare pas
    const k = thr ? 0 : hold ? 0.35 : 0.5 + 0.32 * Math.abs(Math.sin(o.phase)) * Math.min(1, Math.hypot(o.vx, o.vz) / 5);
    ball.x = o.x + o.fx * k; ball.z = o.z + o.fz * k;
    if (hold) ball.x = clamp(ball.x, -HALF_L + 0.25, HALF_L - 0.25);   // portarul cu mingea in brate nu intra cu ea in poarta
    ball.y = thr ? 2.05 : hold ? 1.05 : BALL_R; ball.vx = o.vx; ball.vz = o.vz; ball.vy = 0;
    if (thr) ball.protectT = Math.max(ball.protectT, 0.3); else if (ball.protectT <= 0) ball.cornerK = null;
    spinBall(dt);
    return px;
  }
  ball.vy -= 9.81 * dt;
  const hs = Math.hypot(ball.vx, ball.vz);
  if (ball.curve && hs > 3) {                            // efect: mingea se curbeaza in aer (efectul Magnus)
    const ax = -ball.vz * ball.curve, az = ball.vx * ball.curve;
    ball.vx += ax * dt; ball.vz += az * dt;
    ball.curve *= ball.y <= BALL_R + 0.01 ? 1 - 3 * dt : 1 - 0.4 * dt;
  }
  ball.x += ball.vx * dt; ball.y += ball.vy * dt; ball.z += ball.vz * dt;
  const sp = Math.hypot(ball.vx, ball.vz);
  if (ball.y <= BALL_R) {
    ball.y = BALL_R;
    if (ball.vy < -1.5) { ball.vy = -ball.vy * 0.55; ball.vx *= 0.82; ball.vz *= 0.82; }
    else {
      ball.vy = 0;
      if (sp > 0) { const k = Math.max(0, sp - (2.5 + 0.2 * sp) * dt) / sp; ball.vx *= k; ball.vz *= k; }
    }
  } else { const k = 1 - 0.12 * dt; ball.vx *= k; ball.vz *= k; }
  spinBall(dt);
  return px;
}
const spinAxis = new THREE.Vector3();
function spinBall(dt) {
  const sp = Math.hypot(ball.vx, ball.vz);
  if (sp > 0.05) { spinAxis.set(ball.vz / sp, 0, -ball.vx / sp); ballGfx.mesh.rotateOnWorldAxis(spinAxis, sp * dt / 0.16); }
}

function inOwnBox(p) { return p.x * p.sign < -HALF_L + 16.5 && Math.abs(p.z) < 20.16; }

function pickups() {
  if (ball.owner || Math.abs(ball.x) > HALF_L || Math.abs(ball.z) > HALF_W) return;   // mingea iesita din teren nu mai poate fi jucata
  let best = null, bd = 1e9;
  for (const p of players) {
    if (p.stunT > 0 && p.lungeT <= 0) continue;
    if (ball.noPick === p && ball.noPickT > 0) continue;
    const hands = p.isGK && inOwnBox(p);
    // cat de departe ajunge un jucator la minge (picior intins): mai mare = pasele sunt oprite/interceptate mai usor
    const pass = ball.passTarget && ball.passTarget.team !== p.team && Math.hypot(ball.vx, ball.vz) > 12;   // o pasa buna si rapida e mai greu de taiat
    if (pass && ball.passProtT > 0 && !(p.lungeT > 0) && !hands) continue;
    const reach = hands ? (p.diveT > 0 ? 1.9 : 1.4) : p.lungeT > 0 ? 1.5 : ball.passTarget === p ? 1.9 : pass ? 0.72 : 1.15;   // cine primeste pasa ajunge mai usor la minge
    const d = Math.hypot(p.x - ball.x, p.z - ball.z);
    if (d < reach && ball.y < (hands ? 2.6 : 1.4) && d < bd) { bd = d; best = p; }
  }
  if (!best) {                                           // minge inalta -> lovitura de cap
    if (ball.y >= (game.cornerAir > 0 ? 1.2 : 1.4) && ball.y < 2.6 && ball.vy < 2 && !(ball.trickT > 0)) {   // la braziliana nimeni nu da cu capul
      let hp = null, hd = game.cornerAir > 0 ? 1.5 : 1.0;    // la corner sar mai multi la minge
      for (const p of players) {
        if (p.isGK || p.stunT > 0 || (ball.noPick === p && ball.noPickT > 0)) continue;
        const d = Math.hypot(p.x - ball.x, p.z - ball.z); if (d < hd) { hd = d; hp = p; }
      }
      if (hp) header(hp);
    }
    return;
  }
  const p = best, rel = Math.hypot(ball.vx - p.vx, ball.vz - p.vz);
  if (p.isGK && inOwnBox(p)) {
    const gs = dk(p).gk;
    if (rel > 10 && p.diveT <= 0 && Math.abs(ball.z - p.z) > 0.3) { const dx = ball.x - p.x, dz = ball.z - p.z; p.diveT = 0.9; p.diveDir = Math.sign(dz * p.fx - dx * p.fz) || 1; }   // se arunca dupa minge
    if (rel < 12 || Math.random() < (0.16 + p.d.def * 0.002) * gs) { setOwner(p); return; }
    if (Math.random() < p.d.def * 0.0058 * gs) {         // respinge
      ball.vx = -ball.vx * 0.35 + rnd(2); ball.vz = ball.vz * 0.5 + rnd(7); ball.vy = 2 + Math.random() * 3;
      ball.lastTouch = p.team; sfx.kick(0.3); toast('Ce paradă!');          // golul ramane al celui care a sutat
    }
    ball.noPick = p; ball.noPickT = 0.6; ball.offside = null; sfx.ooh();
    return;
  }
  if (rel > 13 + p.d.dri * 0.12 && ball.passTarget !== p) {   // minge prea tare: ricoseaza
    ball.vx = -ball.vx * 0.25 + rnd(2); ball.vz = ball.vz * 0.4 + rnd(3); ball.vy = Math.abs(ball.vy) * 0.3 + 1;
    ball.lastTouch = p.team; ball.lastPlayer = p; ball.noPick = p; ball.noPickT = 0.4; ball.passTarget = null; ball.offside = null; sfx.kick(0.3);
    return;
  }
  setOwner(p);
}

function checkBounds(prevX) {
  if (Math.abs(ball.x) > HALF_L) {
    const side = Math.sign(ball.x), az = Math.abs(ball.z);
    if (az < GOAL_W && ball.y < GOAL_H) return goal(attackingTeam(side));
    if (!ball.owner && Math.abs(prevX) <= HALF_L && az < GOAL_W + 0.25 && ball.y < GOAL_H + 0.25) {   // bara!
      ball.x = side * (HALF_L - 0.1); ball.vx *= -0.6; ball.vz += rnd(2); sfx.post(); sfx.ooh(); toast('Bară!'); return;
    }
    const def = 1 - attackingTeam(side), zs = Math.sign(ball.z) || 1;
    if (ball.lastTouch === def) { restart(1 - def, side * (HALF_L - 0.5), zs * (HALF_W - 0.5), 'Corner'); ball.cornerK = ball.owner; setupCorner(1 - def, side * (HALF_L - 0.5), zs * (HALF_W - 0.5), ball.owner); }
    else restart(def, side * (HALF_L - 6), 0, 'Lovitură de poartă', true);
  } else if (Math.abs(ball.z) > HALF_W) {
    restart(1 - ball.lastTouch, clamp(ball.x, -HALF_L + 1, HALF_L - 1), Math.sign(ball.z) * (HALF_W - 0.4), 'Aut'); ball.throwIn = ball.owner;
  }
}

// ---------- simulare ----------
function step(dt) {
  for (const p of players) {
    p.human = null;
    p.kickT -= dt; p.tackleCd -= dt; p.diveT -= dt; p.jumpT -= dt; p.trickT = (p.trickT || 0) - dt;
    if (p.stunT > 0) p.stunT -= dt;
  }
  if (game.cornerSet && ball.owner !== game.cornerSet) { game.cornerSet = null; game.cornerAir = ball.owner ? 0 : 3; }   // cornerul a fost batut
  if (game.cornerAir > 0) { game.cornerAir -= dt; if (ball.owner || ball.y < 0.3) game.cornerAir = Math.min(game.cornerAir, 0.3); if (game.cornerAir <= 0) for (const q of players) q.cornerSpot = null; }
  computeChasers();
  const fk = ball.freeKick && ball.owner === ball.freeKick ? ball.freeKick : null;   // la lovitura libera toti asteapta
  if (fk) game.fkT += dt; else ball.freeKick = null;
  if (game.penView && !fk) { if (game.penView.t > 50) game.penView.t = 2.2; game.penView.t -= dt; if (game.penView.t <= 0) game.penView = null; }   // dupa sut, camera revine
  if (game.fkAim && fk !== game.fkAim.taker) { game.fkAim = null; fkDots.visible = false; }
  for (const h of humans) {
    if (fk && h.team !== fk.team) continue;
    useInput(inputOf(h));
    if (game.fkAim && h.team === game.fkAim.taker.team) fkAimStep(h, dt); else updateHuman(h, dt);
    useInput(LOCAL);
  }
  for (const p of players) {
    if (p.lungeT > 0) {                                // alunecare / deposedare
      p.lungeT -= dt; p.vx = p.fx * 9; p.vz = p.fz * 9; p.x += p.vx * dt; p.z += p.vz * dt;
      const o = ball.owner;
      if (!p.lungeHit && o && o.team !== p.team && !o.isGK && ball.protectT <= 0 && Math.hypot(p.x - ball.x, p.z - ball.z) < 1.15) {
        p.lungeHit = true;
        const behind = p.fx * o.fx + p.fz * o.fz > 0.5;    // atac din spate: mai greu si mai periculos
        if (Math.random() < clamp(0.55 + (p.d.def - o.d.dri) / 150, 0.3, 0.85) - (behind ? 0.2 : 0)) { setOwner(p); o.stunT = 0.5; p.lungeT = 0; }
        else { p.stunT = 0.7; if (Math.random() < (behind ? 0.14 : 0.016)) { p.lungeT = 0; foul(p, o, behind); return; } }   // faulturi: din cand in cand, nu foarte des
      }
      if (p.lungeT <= 0 && ball.owner !== p) p.stunT = Math.max(p.stunT, 0.3);
      continue;
    }
    if (p.stunT > 0) { move(p, 0, 0, 0, dt); continue; }
    if (fk && p !== fk) { move(p, 0, 0, 0, dt); if (!p.human) { const bx = ball.x - p.x, bz = ball.z - p.z, bl = Math.hypot(bx, bz) || 1; face(p, bx / bl, bz / bl, Math.min(1, 5 * dt)); } continue; }
    if (p.human) continue;
    if (game.drill && game.drill.type === 'pass' && chasers[p.team] !== p) { move(p, 0, 0, 0, dt); const bx = ball.x - p.x, bz = ball.z - p.z, bl = Math.hypot(bx, bz) || 1; face(p, bx / bl, bz / bl, Math.min(1, 6 * dt)); continue; }   // la pase colegii stau pe loc
    if (p.isGK) gkAI(p, dt); else updateAI(p, dt);
  }
  // jucatorii nu trec unii prin altii
  for (let i = 0; i < players.length; i++) for (let j = i + 1; j < players.length; j++) {
    const a = players[i], b = players[j], dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz);
    if (d < 0.6 && d > 0.001) { const k = (0.6 - d) / 2 / d; a.x -= dx * k; a.z -= dz * k; b.x += dx * k; b.z += dz * k; }
  }
  const prevX = updateBall(dt);
  if (ball.owner) stats.own[ball.owner.team]++;
  pickups();
  checkBounds(prevX);

  game.time += dt;
  if (game.drill) drillWatch(dt);
  if (game.state === 'play' && !game.drill && game.time >= periodLen()) {
    const [a, b] = game.score, sc = a + ' - ' + b, draw = a === b;
    const brk = (text, next) => { game.state = 'break'; game.timer = 5; game.next = next || null; showMsg(text, 5); };
    if (game.half === 1) { sfx.whistle(2); brk('Pauză  ' + sc + '\n' + statLine() + '\nEchipele schimbă terenul'); }
    else if (game.half === 2 && draw) { sfx.whistle(2); brk('Egal după 90 de minute: ' + sc + '\nUrmează PRELUNGIRILE\n2 reprize a câte 15 minute'); }
    else if (game.half === 3) { sfx.whistle(2); brk('Pauză în prelungiri  ' + sc + '\nEchipele schimbă terenul'); }
    else if (game.half === 4 && draw) { sfx.whistle(3); brk('Egal și după prelungiri: ' + sc + '\nUrmează LOVITURILE DE LA 11 METRI!', 'shootout'); }
    else { sfx.whistle(3); endMatch(); }
  }
}

function endMatch() {
  game.state = 'end'; endAt = performance.now();
  TGT.forEach((m) => { m.visible = false; });
  const [a, b] = game.score, pens = game.pens;
  let w = a === b ? 'Egal' : 'Câștigă ' + TEAMS[a > b ? 0 : 1].name;
  if (pens) w = 'Câștigă ' + TEAMS[pens[0] > pens[1] ? 0 : 1].name + ' la penalty-uri (' + pens[0] + ' - ' + pens[1] + ')';
  const extra = game.half > 2 ? ' (după prelungiri)' : '';
  let prize = '';
  if (game.mode === 1 && !net.role && humans.length && humans[0].team === 0) {   // victorie contra calculatorului: o numaram pentru deblocari
    const won = pens ? pens[0] > pens[1] : a > b;
    if (won) { addYouth(3); prize += '\n🏋 +3 jucători de antrenament (pentru Training)'; }
    if (won && game.diff >= 1) { prize += addOrbs(ORB_WIN[game.diff], 'match', 'victorie vs AI') ? '\n🔵 +' + ORB_WIN[game.diff] + ' biluțe' : ''; prize += recordWin(); prog.session.win = true; prog.session.hard = prog.session.hard || game.diff === 2; checkSession(); }
    else if (won) prize += '\n(Pe Ușor victoriile nu se numără la deblocări — joacă pe Normal)';
  }
  w += prize;
  let rk = '';
  if (game.mode === 1 || net.role === 'host') {
    const t = myTeam, won = pens ? pens[t] > pens[1 - t] : game.score[t] > game.score[1 - t];
    if (game.rank) rk = rankResult(game.rank, won);
    const cn = won ? (game.rank === 'h2h' ? 700 : game.rank ? 400 : 200) : game.rank ? 100 : 0;   // bani pentru meci
    if (won) { dailyAdd('win'); rk += formWin(); }
    if (game.rom && game.mode === 1) { if (won) { prog.romEv.wins++; saveProg(); } rk += won ? '\n🇷🇴 Ai învins Echipa României! (' + prog.romEv.wins + ' victorii) · vezi premiile la Ziua României' : '\n🇷🇴 România a câștigat de data asta. Mai încearcă!'; }
    if (cn) { prog.coins += cn; saveProg(); rk += '\n🪙 +' + cn + ' bani'; }
  }
  showMsg('Final: ' + a + ' - ' + b + extra + '\n' + w + '\n' + statLine() + (isTouch ? '\nAtinge ecranul = meniu' : '\nEnter = meniu'), 1e9);
  if (rk) { const m = $('msg'); m.textContent += '\n' + rk.trim(); m.classList.add('long'); }   // doar pe telefonul meu
}

// ---------- lovituri de la 11 metri (dupa prelungiri) ----------
// Toate se bat la poarta din dreapta (x = +HALF_L). Echipele bat pe rand, cate 5; daca e tot egal, continua una-una.
const SO = { kicks: [[], []], turn: 0, order: [[], []], idx: [0, 0], taker: null, keeper: null, phase: 'set', t: 0, diveZ: 0, saved: false, aim: 0 };
function startShootout() {
  game.state = 'shootout'; game.pens = [0, 0]; updateScore();
  SO.kicks = [[], []]; SO.turn = game.drill ? myTeam : 0; SO.idx = [0, 0];
  for (let t = 0; t < 2; t++) SO.order[t] = players.filter((p) => p.team === t && !p.isGK).sort((x, y) => y.d.sho - x.d.sho);
  ball.offside = ball.throwIn = ball.cornerK = ball.passTarget = null;
  for (const p of players) { p.vx = p.vz = 0; p.stunT = p.lungeT = p.kickT = p.diveT = p.jumpT = 0; }
  TGT.forEach((m) => { m.visible = false; });
  nextPenalty();
}
function nextPenalty() {
  const t = SO.turn, list = SO.order[t];
  const p = list[SO.idx[t] % list.length]; SO.idx[t]++;
  const k = gkOf(1 - t);
  SO.taker = p; SO.keeper = k; SO.phase = 'set'; SO.t = 0; SO.saved = false; SO.aim = 0;
  let i = 0;
  for (const q of players) {                             // ceilalti asteapta in cercul de la centru
    if (q === p || q === k) continue;
    const a = (i++ / (players.length - 2)) * Math.PI - Math.PI / 2;
    q.x = 2 + Math.cos(a) * 6 * (q.team ? 1 : 0.6); q.z = Math.sin(a) * 7; q.vx = q.vz = 0; q.fx = 1; q.fz = 0; q.diveT = 0;
  }
  p.sign = 1; k.sign = -1;
  p.x = HALF_L - 12; p.z = 0; p.fx = 1; p.fz = 0; p.vx = p.vz = 0;
  k.x = HALF_L - 0.5; k.z = 0; k.fx = -1; k.fz = 0; k.vx = k.vz = 0; k.diveT = 0;
  ball.owner = null; ball.x = HALF_L - 11; ball.z = 0; ball.y = BALL_R; ball.vx = ball.vy = ball.vz = 0;
  ball.lastPlayer = p; ball.lastTouch = p.team;
  for (const h of humans) { h.ctrl = h.team === p.team ? p : k; h.charge = 0; h.charging = false; }
  const me = humans.find((h) => h.team === p.team), meK = humans.find((h) => h.team === k.team);
  if (me) toast('Țintește ' + (isTouch ? 'cu joystick-ul' : 'cu stânga/dreapta') + ', ține ȘUT și dă drumul', 4);
  else if (meK) toast('Ești portar: ține ' + (isTouch ? 'joystick-ul' : 'stânga sau dreapta') + ' ca să plonjezi', 4);
  sfx.whistle();
}
function soInput(h) {                                    // -1 sus, 1 jos, 0 la mijloc
  // camera e in spatele jucatorului: stanga/dreapta pe ecran = stanga/dreapta portii (z)
  const K = h.keys, I = inputOf(h);
  let iz = (I.keys.has(K.right) ? 1 : 0) - (I.keys.has(K.left) ? 1 : 0);
  if ((h === humans[0] || h.remote) && I.stick.mag > 0.3) iz = Math.abs(I.stick.x) > 0.35 ? Math.sign(I.stick.x) : 0;
  return iz;
}
function soDecided() {
  const g = SO.kicks.map((k) => k.filter(Boolean).length), n = SO.kicks.map((k) => k.length);
  if (n[0] <= 5 && n[1] <= 5) {
    if (g[0] + (5 - n[0]) < g[1]) return 1;
    if (g[1] + (5 - n[1]) < g[0]) return 0;
    return -1;
  }
  if (n[0] === n[1] && g[0] !== g[1]) return g[0] > g[1] ? 0 : 1;
  return -1;
}
function soResult(scored, text) {
  SO.phase = 'result'; SO.t = 0;
  SO.kicks[SO.taker.team].push(scored);
  if (scored) { game.pens[SO.taker.team]++; sfx.goal(); goalFx(1, ball.z, ball.y, Math.hypot(ball.vx, ball.vz), TEAMS[SO.taker.team].color); } else sfx.ooh();
  updateScore();
  const row = (t) => TEAMS[t].short + '  ' + SO.kicks[t].map((x) => (x ? '⚽' : '❌')).join(' ');
  showMsg(text + '\n' + row(0) + '\n' + row(1), 2.2);
}
function shootoutStep(dt) {
  SO.t += dt;
  const p = SO.taker, k = SO.keeper;
  for (const q of players) { q.kickT -= dt; q.diveT -= dt; if (q !== p && q !== k) { q.vx = q.vz = 0; } }
  if (SO.phase === 'set') {
    k.z = Math.sin(SO.t * 2.2) * 0.35;                  // portarul se misca pe linie
    const h = humans.find((x) => x.team === p.team);
    if (SO.t < 1.2) return;
    let power = -1;
    if (h) {
      p.human = h; const iz = soInput(h);
      SO.aim += (iz * 3.3 - SO.aim) * Math.min(1, 6 * dt);
      p.fz = SO.aim / 11; p.fx = 1;
      useInput(inputOf(h));
      if (anyPressed(h.keys.shoot)) h.charging = true;
      if (h.charging) {
        if (anyDown(h.keys.shoot)) h.charge = Math.min(1, h.charge + dt / 0.9);
        if (anyReleased(h.keys.shoot) || !anyDown(h.keys.shoot) || h.charge >= 1) { power = Math.max(0.2, h.charge); h.charging = false; h.charge = 0; }
      }
      useInput(LOCAL);
    } else if (SO.t > 2.2) {
      power = 0.45 + Math.random() * 0.35;
      SO.aim = Math.random() < 0.15 ? rnd(0.6) : (Math.random() < 0.5 ? -1 : 1) * (1.6 + Math.random() * 1.6);
    }
    if (power < 0) return;
    p.x = ball.x - 0.7;
    shoot(p, power, SO.aim); stats.shots[p.team]--;
    // portarul alege unde plonjeaza
    const t = (HALF_L - 0.5 - ball.x) / (ball.vx || 1), zc = ball.z + ball.vz * t;
    const hk = humans.find((x) => x.team === k.team);
    if (hk) SO.diveZ = soInput(hk) * 2.8;
    else SO.diveZ = Math.random() < (game.drill && game.drill.snow ? 0.62 : 0.38 * dk(k).gk) ? clamp(zc, -3.2, 3.2) : [-2.8, 0, 2.8][Math.floor(Math.random() * 3)];
    SO.phase = 'flight'; SO.t = 0;
    return;
  }
  if (SO.phase === 'flight') {
    if (SO.t > 0.08) {                                   // plonjonul
      const dz = SO.diveZ - k.z;
      if (Math.abs(dz) > 0.05) { k.z += Math.sign(dz) * Math.min(Math.abs(dz), 7.5 * dt); if (k.diveT <= 0 && Math.abs(SO.diveZ) > 1) { k.diveT = 0.9; k.diveDir = Math.sign(SO.diveZ * k.fx) || 1; } }
    }
    const prevX = ball.x;
    updateBall(dt);
    if (!SO.saved && Math.abs(ball.x - k.x) < 0.6 && Math.abs(ball.z - k.z) < (k.diveT > 0 ? 1.5 : 0.9) && ball.y < 2.3) {
      SO.saved = true;
      ball.vx = -Math.abs(ball.vx) * 0.3; ball.vz = rnd(6); ball.vy = 2 + Math.random() * 2;
      sfx.kick(0.3); return soResult(false, 'APĂRAT! ' + k.d.name);
    }
    if (!SO.saved && ball.x > HALF_L) {
      const az = Math.abs(ball.z);
      if (az < GOAL_W && ball.y < GOAL_H) return soResult(true, 'GOL! ' + p.d.name);
      if (prevX <= HALF_L && az < GOAL_W + 0.25 && ball.y < GOAL_H + 0.25) { ball.vx *= -0.5; sfx.post(); return soResult(false, 'BARĂ! ' + p.d.name); }
      return soResult(false, (ball.y >= GOAL_H ? 'Peste poartă! ' : 'Pe lângă! ') + p.d.name);
    }
    if (SO.t > 3) return soResult(false, 'Ratat! ' + p.d.name);
    return;
  }
  // rezultat: mingea se opreste in plasa, apoi urmeaza urmatorul
  updateBall(dt);
  if (ball.x > HALF_L) { const kk = 1 - Math.min(1, 5 * dt); ball.vx *= kk; ball.vz *= kk; ball.y = Math.min(ball.y, GOAL_H - 0.2); ball.x = Math.min(ball.x, HALF_L + netDepthAt(ball.y) - 0.2); ball.z = clamp(ball.z, -GOAL_W + 0.2, GOAL_W - 0.2); }
  if (SO.t > 2.4) {
    if (game.drill) { const d = game.drill; d.n++; d.score = game.pens[myTeam]; if (d.n >= d.total) endDrill(); else nextPenalty(); return; }
    const w = soDecided();
    if (w >= 0) { confetti(HALF_L - 10, 0); sfx.goal(); endMatch(); return; }
    SO.turn = 1 - SO.turn; nextPenalty();
  }
}

function idleStep(dt) {                                 // dupa gol / la pauza: mingea se opreste in plasa
  const sc = game.state === 'goal' ? game.scorer : null;
  for (const p of players) {
    p.kickT -= dt; p.lungeT = 0; p.stunT = 0;
    if (sc === p) goTo(p, p.sign * (HALF_L - 7), (Math.sign(p.z) || 1) * (HALF_W - 6), true, dt);          // bucuria dupa gol
    else if (sc && p.team === sc.team && !p.isGK && Math.hypot(p.x - sc.x, p.z - sc.z) > 2.5) goTo(p, sc.x, sc.z, true, dt);
    else move(p, 0, 0, 0, dt);
  }
  if (ball.owner) return;
  updateBall(dt);
  if (Math.abs(ball.x) > HALF_L) {
    const k = 1 - Math.min(1, 5 * dt); ball.vx *= k; ball.vz *= k;
    ball.y = Math.min(ball.y, GOAL_H - 0.2); ball.z = clamp(ball.z, -GOAL_W + 0.2, GOAL_W - 0.2);
    const mx = HALF_L + netDepthAt(ball.y) - 0.2; ball.x = clamp(ball.x, -mx, mx);   // mingea ramane in plasa (poarta e mai putin adanca sus)
  }
}

// ---------- desenare ----------
function syncGfx(dt) {
  for (const p of players) {
    p.group.position.set(p.x, 0, p.z);
    // intoarcere lina + aplecare in curba (ca un om care schimba directia din fuga)
    const ang = Math.atan2(p.fx, p.fz);
    let dAng = ang - (p.lastAng ?? ang); dAng = Math.atan2(Math.sin(dAng), Math.cos(dAng)); p.lastAng = ang;
    p.turn = (p.turn || 0) + ((dt > 0 ? dAng / dt : 0) - (p.turn || 0)) * Math.min(1, 8 * dt);
    // corpul se roteste lin spre directia dorita (nu se intoarce dintr-o data, ca un robot)
    if (p.visAng == null) p.visAng = ang;
    const dv = Math.atan2(Math.sin(ang - p.visAng), Math.cos(ang - p.visAng)), tr = p.kickT > 0 || p.diveT > 0 || (p.human && p.human.ctrl === p) ? 22 : 9 + Math.hypot(p.vx, p.vz) * 0.4;
    p.visAng += dv * Math.min(1, tr * dt);
    p.group.rotation.y = p.visAng;
    const sp = Math.hypot(p.vx, p.vz), run = Math.min(1, sp / 7);
    // pasi in ritmul real al alergarii (~1.5 pasi duble pe secunda), nu proportionali cu viteza
    if (sp > 0.25) p.phase += dt * (5 + sp * 0.8);
    // ciclul de alergare al unui om (unghi pozitiv = piciorul/bratul in spate, negativ = in fata):
    //  - coapsa urca mult in fata (genunchi sus) si merge mai putin in spate
    //  - cand piciorul revine din spate spre fata, genunchiul se indoaie mult (calcaiul urca spre fund)
    //  - cand piciorul e pe pamant, genunchiul e aproape drept
    const mv = sp > 0.25 ? 1 : 0;
    const thigh = (s) => (s > 0 ? s * (0.25 + 0.4 * run) : s * (0.3 + 0.75 * run)) * mv;
    const knee = (ph) => 0.12 + Math.max(0, Math.sin(ph - Math.PI / 4)) * (0.5 + 1.6 * run) * mv;
    const s1 = Math.sin(p.phase), s2 = -s1;
    p.legL.rotation.x = thigh(s1); p.legR.rotation.x = thigh(s2);
    p.kneeL.rotation.x = knee(p.phase); p.kneeR.rotation.x = knee(p.phase + Math.PI);
    // bratele: invers fata de picioare, cot indoit ~90 de grade, mana vine in fata pana la piept
    const t = performance.now() / 1000, breathe = Math.sin(t * 2.2 + p.phase) * 0.03 * (1 - run);
    // s = piciorul de pe aceeasi parte: cand piciorul e in spate, bratul e in fata (si invers)
    const arm = (s) => (s > 0 ? -s * (0.2 + 0.7 * run) : -s * (0.15 + 0.45 * run)) * mv;
    p.armL.rotation.x = arm(s1) + breathe; p.armR.rotation.x = arm(s2) + breathe;
    p.armL.rotation.z = -0.1 - 0.05 * run; p.armR.rotation.z = 0.1 + 0.05 * run;
    const elb = -0.3 - 1.15 * run * mv;
    p.elbowL.rotation.x = elb - Math.max(0, s1) * 0.25 * run; p.elbowR.rotation.x = elb - Math.max(0, s2) * 0.25 * run;
    // corpul: aplecat in fata cand fuge, aplecat in curbe, sare usor la fiecare pas (de doua ori pe ciclu), respira cand sta
    let rx = 0.03 + run * 0.22, rz = clamp(-p.turn * 0.06 * run, -0.3, 0.3);
    let y = (Math.abs(s1) * 0.07 - 0.02) * run + breathe * 0.2;   // sus cand picioarele sunt departate (in zbor), jos cand se incruciseaza
    p.body.rotation.y = -s1 * 0.08 * run;                 // umerii se rasucesc invers fata de solduri
    if (p.kickT > 0) {                                   // sut: piciorul merge mult in fata, bratele se deschid pentru echilibru
      const kt = 1 - p.kickT / 0.35;
      p.legR.rotation.x = -1.6 * Math.sin(Math.PI * (0.3 + 0.7 * kt)); p.kneeR.rotation.x = kt < 0.15 ? 0.6 : 0.05;
      p.legL.rotation.x = 0.15; p.kneeL.rotation.x = 0.25;
      p.armL.rotation.z = -0.9; p.armR.rotation.z = 0.6; p.armL.rotation.x = -0.4; rx = -0.22;
    }
    if (p.trickT > 0) {                                  // braziliana: calcaiul urca pe la spate si arunca mingea peste cap
      const tt = Math.sin(Math.PI * (1 - p.trickT / 0.45));
      p.legR.rotation.x = 0.55 * tt; p.kneeR.rotation.x = 0.2 + 2.2 * tt; p.legL.rotation.x = -0.1; p.kneeL.rotation.x = 0.3;
      p.armL.rotation.z = -0.7; p.armR.rotation.z = 0.7; rx = 0.25; y += 0.08 * tt;
    }
    if (p.lungeT > 0) { rx = -1.2; y = 0.12; p.legL.rotation.x = -0.2; p.legR.rotation.x = -0.5; p.kneeL.rotation.x = 0.9; p.kneeR.rotation.x = 0; }
    else if (p.stunT > 0) { rx = -0.5; }
    if (p.isGK) {
      if (p.diveT > 0) { rz = -p.diveDir * 1.15 * Math.min(1, p.diveT / 0.25); p.armL.rotation.z = -2.6; p.armR.rotation.z = 2.6; y = 0.25; }
      else if (ball.owner === p) { p.armL.rotation.x = p.armR.rotation.x = -1.3; }
    }
    if ((game.state === 'goal' && p === game.scorer) || ball.throwIn === p) { p.armL.rotation.z = -2.7; p.armR.rotation.z = 2.7; p.armL.rotation.x = p.armR.rotation.x = 0; }
    if (p.jumpT > 0) y += Math.sin(Math.PI * (1 - p.jumpT / 0.4)) * 0.45;
    p.body.rotation.x += (rx - p.body.rotation.x) * Math.min(1, 14 * dt);
    p.body.rotation.z += (rz - p.body.rotation.z) * Math.min(1, 14 * dt);
    p.body.position.y = y;
    if (p.man && useMan) {                               // manechinul: miscari filmate + aplecari pentru alunecare, plonjon, sarituri
      const diving = p.isGK && p.diveT > 0;
      animateMannequin(p.man, diving ? 0 : sp, dt);
      const r = p.man.root, special = p.lungeT > 0 || p.stunT > 0 || (p.isGK && p.diveT > 0);
      r.rotation.x = special ? p.body.rotation.x : 0; r.rotation.z = p.body.rotation.z;
      r.position.y = p.jumpT > 0 || special || p.trickT > 0 ? p.body.position.y : 0;
      const b = p.man.bones;
      if (p.kickT > 0 && b.rUpLeg) {                     // sut: piciorul drept merge in fata peste animatie
        const kt = 1 - p.kickT / 0.35, k = Math.sin(Math.PI * (0.3 + 0.7 * kt));
        b.rUpLeg.rotation.x -= 1.4 * k; if (b.rLeg) b.rLeg.rotation.x += kt < 0.15 ? 0.6 : 0.05;
      }
      if (p.trickT > 0 && b.rLeg) { const tt = Math.sin(Math.PI * (1 - p.trickT / 0.45)); b.rLeg.rotation.x += 2.0 * tt; if (b.rUpLeg) b.rUpLeg.rotation.x += 0.5 * tt; }
      if (game.state === 'goal' && p === game.scorer && sp < 2.5) r.position.y = Math.abs(Math.sin(performance.now() / 160)) * 0.4;   // bucurie: sare de fericire (fara brate "rupte")
      if (diving) {                                       // plonjonul portarului: zboara culcat in lateral, cu bratele peste cap, apoi cade pe iarba
        const pr = 1 - p.diveT / 0.9, roll = Math.min(1, pr * 3.2), fly = Math.min(1, pr / 0.65);
        r.rotation.x = 0; r.rotation.z = -p.diveDir * 1.42 * roll;
        r.position.y = pr < 0.65 ? Math.sin(Math.PI * fly) * 0.6 + 0.18 * roll : 0.16;
        armsUp(p.man, Math.min(1, pr * 4));
      }
      afterPose(p.man);
    }
  }
  ballGfx.mesh.position.set(ball.x, ball.y + 0.05, ball.z);
  ballGfx.shadow.position.set(ball.x, 0.025, ball.z);
  const sc = 1 / (1 + ball.y * 0.25); ballGfx.shadow.scale.setScalar(sc); ballGfx.shadow.material.opacity = 0.42 * sc;
  for (const h of humans) {
    const p = h.ctrl;
    h.marker.ring.position.set(p.x, 0.04, p.z);
    h.marker.sprite.position.set(p.x, 2.9, p.z);
    h.marker.setText(p.d.name);
    const pt = ball.owner === p && game.state === 'play' ? h.passTo : null;
    h.tgt.visible = !!pt; if (pt) h.tgt.position.set(pt.x, 0.035, pt.z);
  }
  if (game.drill && game.drill.type === 'slalom' && SLALOM[game.drill.gate]) {   // urmatoarea poarta de slalom
    const g = SLALOM[game.drill.gate], mk = MARKERS[1]; mk.ring.position.set(g.x, 0.04, g.z); mk.sprite.position.set(g.x, 2.2, g.z); mk.setText('POARTA ' + (game.drill.gate + 1));
  }
  if (game.drill && game.drill.type === 'pass' && game.drill.target && game.drill.phase !== 'done') {   // colegul caruia trebuie sa-i dai pasa
    const q = game.drill.target, mk = MARKERS[1];
    mk.ring.position.set(q.x, 0.04, q.z); mk.sprite.position.set(q.x, 3.1, q.z); mk.setText('PASĂ AICI');
    mk.ring.scale.setScalar(1 + 0.15 * Math.sin(performance.now() / 120));
  }
  if (dt > 0) { hist.unshift([ball.x, ball.y, ball.z]); if (hist.length > 13) hist.pop(); }
  const fast = !ball.owner && game.state !== 'replay' && Math.hypot(ball.vx, ball.vz) > 17;
  trail.forEach((m, i) => { const h = hist[(i + 1) * 2]; m.visible = fast && !!h; if (m.visible) m.position.set(h[0], h[1] + 0.05, h[2]); });
  updateConfetti(dt);
  if (offT > 0) { offT -= dt; offMesh.material.opacity = Math.min(0.9, offT); if (offT <= 0) offMesh.visible = false; }
  world.update(dt, performance.now() / 1000, game.state === 'goal');      // public, steaguri, fumigene, plasa portii
  for (const t of world.ledTex) t.offset.x = (t.offset.x + dt * 0.03) % 1;   // reclamele de pe panouri curg
  const CM = CAMS[camMode];
  const k = Math.min(1, CM.k * dt), celeb = game.state === 'goal' && game.scorer;
  const so = game.state === 'shootout' || (game.state === 'end' && game.pens);
  // camerele apropiate trebuie sa urmareasca mingea si spre margini si spre porti
  const rp = game.state === 'replay';                    // la reluare: camera urmareste mingea pana in poarta si arata mult din teren
  const xl = rp ? 47 : CM.xl, follow = rp ? 0.75 : CM.follow;
  const fa = game.fkAim;                                  // la lovitura libera camera arata si mingea si poarta
  const tx = celeb ? clamp(celeb.x, -44, 44) : so ? HALF_L - 6 : fa ? clamp((ball.x + fa.gx) / 2, -46, 46) : clamp(ball.x, -xl, xl), tz = celeb ? celeb.z : so ? 0 : fa ? ball.z / 2 : ball.z;
  cam.x += (tx - cam.x) * k; cam.z += (tz - cam.z) * k;
  cam.lz += ((celeb ? tz : tz * follow) - cam.lz) * k;
  cam.zoom += ((celeb ? 0.55 : fa ? (camTV ? 1.35 : 0.85) : so ? 0.45 : rp ? 1.15 : 1) - cam.zoom) * Math.min(1, 2 * dt);
  const [ch, cd] = CM.behind ? [13, 27] : [CM.h, CM.d];
  camera.position.set(cam.x, ch * CZ * cam.zoom, cam.lz + (cd * CZ - cam.z * 0.15) * cam.zoom);
  camera.lookAt(cam.x, celeb ? 1 : 0, cam.lz - (celeb ? 0 : (CM.look || 0) * cam.zoom));
  if (behindCam() && !celeb) {                            // camera 5: in spatele jucatorului tau, cu fata spre poarta adversa
    const q = humans[0].ctrl, s = q.sign, bx = (q.x + ball.x) / 2, bz = (q.z + ball.z) / 2;
    const want = new THREE.Vector3(bx - s * 13 * CZ, 7.5 * CZ, bz * 0.85);
    bcam.pos.lerp(want, Math.min(1, 4 * dt)); bcam.look.lerp(new THREE.Vector3(bx + s * 9, 0.5, bz * 0.9), Math.min(1, 5 * dt));
    camera.position.copy(bcam.pos); camera.lookAt(bcam.look);
  } else { bcam.pos.copy(camera.position); bcam.look.set(cam.x, 0, cam.lz); }
  const pv = game.state === 'shootout' ? { side: 1 } : (game.penView && game.state === 'play' ? game.penView : null);
  if (pv) { camera.position.set(pv.side * (HALF_L - 20.5), 3.3, 0); camera.lookAt(pv.side * HALF_L, 1.0, 0); }   // penalty: vezi din spatele jucatorului, poarta in fata
  if (!!pv !== radarHidden) { radarHidden = !!pv; $('radar').classList.toggle('hidden', radarHidden); }        // radarul ar acoperi mingea
  else if (game.drill && game.drill.type === 'sprint') { const q = game.drill.p; camera.position.set(q.x - 2, 9 * CZ, q.z + 20 * CZ); camera.lookAt(q.x + 4, 0.8, q.z); }
  if (game.state === 'divetest') {                        // test: poza cu portarul in plonjon
    const k = squad[1][0]; k.diveT = +(new URLSearchParams(location.search).get('divetest') || 0.5); k.diveDir = 1; k.x = HALF_L - 1; k.z = 0; k.fx = -1; k.fz = 0;
    camera.position.set(HALF_L - 9, 1.6, 0.5); camera.lookAt(HALF_L - 1, 1.0, 0);
  }
  if (game.state === 'iconshot') {                        // poza pentru iconita: mingea pe iarba, poarta si nocturnele in spate
    ballGfx.mesh.position.set(HALF_L - 11, 0.16, 0); ballGfx.mesh.rotation.set(0.5, 0.9, 0.2); ballGfx.shadow.position.set(HALF_L - 11, 0.025, 0);
    camera.position.set(HALF_L - 12.75, 0.42, 0.5); camera.lookAt(HALF_L - 10.6, 0.5, -0.1);
  }
  if (game.state === 'intro') {                           // introducere: zbor lent in jurul stadionului
    const t = performance.now() / 1000, a = Math.sin(t * 0.13) * 0.85;   // leagan lent, mereu cu tribunele pline in fata
    camera.position.set(Math.sin(a) * 72, 20 + Math.sin(t * 0.35) * 6, Math.cos(a) * 52);
    camera.lookAt(Math.sin(a + 0.6) * 8, 2, 0);
  }
  if (camShot === 'goal') { camera.position.set(HALF_L - 9, 3.2, 7); camera.lookAt(HALF_L, 1.1, 0); }   // test: poza cu poarta
  else if (closeup) { const q = squad[0][closeup], bk = new URLSearchParams(location.search).has('back') ? -1 : 1; camera.position.set(q.x + bk * q.fx * 2.6 + 0.6, 1.9, q.z + bk * q.fz * 2.6 + 0.6); camera.lookAt(q.x, 1.4, q.z); }   // test: vezi un jucator de aproape
  world.sun.position.set(cam.x - 40, 80, 50); world.sun.target.position.set(cam.x, 0, 0);
}

// ---------- antrenamente inainte de meci: sprint, lovituri libere, penalty-uri ----------
const TRAIN_BEST = { sprint: null, fk: null, pen: null, pass: null };
try { Object.assign(TRAIN_BEST, JSON.parse(localStorage.getItem('fotbal_train') || '{}')); } catch (_) {}
const saveBest = () => { try { localStorage.setItem('fotbal_train', JSON.stringify(TRAIN_BEST)); } catch (_) {} };
const sprintLines = [-1, 1].map((s) => {                 // linia verde de start si linia rosie de sosire
  const m = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 16), new THREE.MeshBasicMaterial({ color: s < 0 ? 0x4cd964 : 0xff4a3a, transparent: true, opacity: 0.9, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.position.set(s * 30, 0.045, 0); m.visible = false; scene.add(m); return m;
});
function openTrain(result) {
  drillCleanup();
  game.state = 'menu';
  players.length = 0; players.push(...allPlayers); allPlayers.forEach((p) => { p.group.visible = true; });
  $('menu').classList.add('hidden'); $('home').classList.add('hidden'); $('touch').classList.add('hidden'); $('pauseBtn').classList.add('hidden'); $('teamBtn').classList.add('hidden'); $('camBtn').classList.add('hidden');
  $('p1').classList.add('hidden'); MARKERS.forEach((m) => m.setVisible(false));
  renderHub();
  const b = TRAIN_BEST;
  $('trBest').innerHTML = 'Recorduri: 🏃 ' + (b.sprint ? b.sprint.toFixed(2) + ' s' : '–') + ' · 🎯 ' + (b.fk ?? '–') + '/5 · ⚽ ' + (b.pen ?? '–') + '/5 · 👟 pase ' + (b.pass ? b.pass.toFixed(1) + ' s' : '–');
  $('trResult').textContent = result || '';
  $('trainPanel').classList.remove('hidden');
}
function drillCleanup() {
  MARKERS[1].setVisible(false); MARKERS[1].ring.scale.setScalar(1);
  iceTargets.forEach((t) => { t.visible = false; }); cones.forEach((c) => { c.visible = false; }); sprintLines[1].position.x = 30;
  if (!game.drill && !sprintLines[0].visible) return;
  game.drill = null; game.fkAim = null; game.penView = null; fkDots.visible = false;
  sprintLines.forEach((m) => { m.visible = false; });
}
function drillSetup(list) {                               // pe teren raman doar jucatorii din exercitiu
  game.mode = 1; game.paused = false; game.score = [0, 0]; game.pens = null; game.half = 1; game.time = 0; game.added = 0; game.freeze = 0; updateScore();
  humans.length = 0;
  humans.push({ team: myTeam, keys: KEYMAPS[0], ctrl: list[0], charge: 0, charging: false, marker: MARKERS[0], tgt: TGT[0], passTo: null, swT: 999 });
  MARKERS.forEach((m, i) => m.setVisible(i === 0));
  allPlayers.forEach((p) => { p.sign = p.team === 0 ? 1 : -1; p.group.visible = list.includes(p); p.stamina = 1; p.vx = p.vz = 0; p.kickT = p.lungeT = p.stunT = p.diveT = p.jumpT = 0; p.human = null; });
  players.length = 0; players.push(...list);
  ball.owner = ball.freeKick = ball.throwIn = ball.cornerK = ball.offside = ball.passTarget = null; ball.curve = 0;
  game.fkAim = null; fkDots.visible = false; game.penView = null;
  $('trainPanel').classList.add('hidden'); $('menu').classList.add('hidden'); $('home').classList.add('hidden');
  $('touch').classList.toggle('hidden', !isTouch); $('pauseBtn').classList.remove('hidden'); $('teamBtn').classList.add('hidden'); $('camBtn').classList.remove('hidden');
  $('p1').classList.remove('hidden'); $('p2').classList.add('hidden');
}
// sprint: 60 m contra cronometru, de 3 ori
function startSprint() {
  const p = squad[myTeam].filter((q) => !q.isGK).sort((a, b) => b.d.spd - a.d.spd)[0];
  drillSetup([p]);
  game.drill = { type: 'sprint', n: 0, runs: 3, best: null, phase: 'ready', t: 0, p };
  sprintLines.forEach((m) => { m.visible = true; });
  ball.x = 0; ball.y = BALL_R; ball.z = HALF_W + 40; ball.vx = ball.vy = ball.vz = 0;       // mingea nu se foloseste
  sprintReady();
}
function sprintReady() {
  const d = game.drill, p = d.p;
  p.x = -31.5; p.z = 0; p.vx = p.vz = 0; p.fx = 1; p.fz = 0; p.stamina = 1;
  d.phase = 'ready'; d.t = 0; game.state = 'train';
  showMsg('🏃 Sprint ' + (d.n + 1) + ' din ' + d.runs + '\nȚine ' + (isTouch ? 'joystick-ul spre dreapta + SPRINT' : 'D + SHIFT') + ' până la linia roșie!', 2.6);
}
// lovituri libere: 5 incercari cu zid si portar, cu tintirea cu linie curba
function startFkDrill(mode) {
  const opp = 1 - myTeam;
  const taker = squad[myTeam].filter((q) => !q.isGK).sort((a, b) => fkSkill(b.d) - fkSkill(a.d))[0];
  drillSetup([taker, gkOf(opp), ...squad[opp].filter((q) => !q.isGK).slice(1, 5)]);
  game.drill = { type: 'fk', n: 0, total: 5, score: 0, phase: 'aim', t: 0, taker, ice: mode === 'ice' };
  if (mode === 'ice') { const side = -squad[opp][0].sign; iceTargets.forEach((t) => { t.position.x = side * (HALF_L + 0.05); t.visible = true; }); }   // tintele de gheata
  nextDrillShot();
}
// penalty-uri: 5 penalty-uri contra portarului, cu camera din spate
function startPenDrill(mode) {
  const opp = 1 - myTeam;
  drillSetup([...squad[myTeam].filter((q) => !q.isGK).sort((a, b) => b.d.sho - a.d.sho).slice(0, 5), gkOf(opp)]);
  game.drill = { type: 'pen', n: 0, total: 5, score: 0, phase: 'aim', t: 0, snow: mode === 'snow' };
  startShootout();
}
// pase: 4 colegi pe teren, unul e marcat "PASA AICI"; 10 pase corecte cat mai repede
const PASS_SPOTS = [[-20, 0], [0, -14], [0, 14], [18, -7], [18, 8]];
function startPassDrill() {
  const mates = squad[myTeam].filter((q) => !q.isGK).sort((a, b) => b.d.pas - a.d.pas).slice(0, 5);
  drillSetup(mates);
  mates.forEach((p, i) => { p.x = PASS_SPOTS[i][0]; p.z = PASS_SPOTS[i][1]; p.fx = 1; p.fz = 0; });
  game.drill = { type: 'pass', n: 0, total: 10, score: 0, phase: 'ready', t: 0, target: null, done: false };
  ball.x = mates[0].x + 0.6; ball.z = mates[0].z; ball.y = BALL_R; ball.vx = ball.vy = ball.vz = 0;
  setOwner(mates[0]); ball.protectT = 0;
  passNewTarget();
  game.state = 'play'; game.freeze = 1.5;
  showMsg('👟 Pase · 30 de secunde\nDă pase colegului marcat cu galben!', 2.4);
  toast(isTouch ? 'Joystick spre coleg + PASĂ' : 'Direcția spre coleg (W A S D) + PASĂ (F)', 4);
  MARKERS[1].setVisible(true);
}
function passNewTarget() {
  const d = game.drill, own = ball.owner;
  const opts = players.filter((q) => q !== own && q !== d.target);
  d.target = opts[Math.floor(Math.random() * opts.length)];
}
function passWatch(dt) {
  const d = game.drill;
  if (d.phase === 'ready') { d.phase = 'run'; d.t = 0; }
  if (d.phase !== 'run') return;
  d.t += dt;
  if (d.t >= 30) {                                        // timpul s-a terminat
    showMsg('⏱ Timpul a expirat!\n' + d.score + ' pase corecte', 2.4);
    d.final = d.t; d.t = 0; d.phase = 'done'; game.state = 'train'; MARKERS[1].setVisible(false);
    return;
  }
  if (ball.owner && ball.owner === d.target) {           // pasa a ajuns la cine trebuia
    d.score++; sfx.kick(0.25);
    if (d.score >= d.total) {
      d.done = true; d.rec = !TRAIN_BEST.pass || d.t < TRAIN_BEST.pass;   // d.t = timpul pentru toate pasele
      if (d.rec) { TRAIN_BEST.pass = d.t; saveBest(); sfx.goal(); }
      showMsg('✅ 10 pase în ' + d.t.toFixed(1) + ' secunde' + (d.rec ? '\n🏆 Record nou!' : ''), 2.6);
      d.final = d.t; d.t = 0; d.phase = 'done'; d.n = d.total; game.state = 'train'; MARKERS[1].setVisible(false);
      return;
    }
    toast('✔ ' + d.score + ' / ' + d.total, 0.9);
    passNewTarget();
  }
}
function passReset(text) {                               // mingea a iesit: o primeste colegul cel mai apropiat
  const d = game.drill; let best = null, bd = 1e9;
  for (const q of players) { const dd = Math.hypot(q.x - ball.x, q.z - ball.z); if (dd < bd) { bd = dd; best = q; } }
  best.x = clamp(best.x, -HALF_L + 3, HALF_L - 3); best.z = clamp(best.z, -HALF_W + 3, HALF_W - 3);
  ball.vx = ball.vy = ball.vz = 0; ball.offside = ball.throwIn = ball.cornerK = ball.freeKick = null;
  setOwner(best); d.t += 2; if (d.target === best) passNewTarget();
  toast(text, 1.6); sfx.whistle();
}
function nextDrillShot() {
  const d = game.drill; d.phase = 'aim'; d.t = 0;
  const opp = 1 - myTeam, side = -squad[opp][0].sign, p = d.taker, k = gkOf(opp);
  ball.x = side * (HALF_L - 19 - Math.random() * 9); ball.z = rnd(13); ball.y = BALL_R; ball.vx = ball.vy = ball.vz = 0; ball.curve = 0;
  k.x = side * (HALF_L - 0.6); k.z = 0; k.vx = k.vz = 0; k.fx = -side; k.fz = 0; k.diveT = 0;
  for (const q of players) { q.stunT = q.lungeT = q.kickT = 0; }
  p.x = ball.x - side; p.z = ball.z;
  setOwner(p); ball.protectT = 3;
  setFreeKick(p, false);                                  // zidul se aseaza singur
  game.fkAim = { taker: p, gx: side * HALF_L, aimZ: 0, curve: 0, phase: 'aim', run: 0, power: 0.55 };
  placeFkTaker();
  game.state = 'play'; game.freeze = 0.4;
  showMsg('🎯 Lovitura liberă ' + (d.n + 1) + ' din ' + d.total, 1.6);
  toast(isTouch ? 'Joystick sus/jos = ținta · stânga/dreapta = efectul · ține ȘUT' : 'W/S = ținta · A/D = efectul · ține ȘUT (G)', 4);
}
function drillWatch(dt) {                                 // in timpul jocului: a intrat mingea? a aparat portarul?
  const d = game.drill;
  if (d.type === 'pass') return passWatch(dt);
  if (d.type === 'slalom') return slalomWatch(dt);
  if (d.type !== 'fk') return;
  if (d.phase === 'aim' && !game.fkAim && !ball.freeKick) { d.phase = 'shot'; d.t = 0; }
  if (d.phase !== 'shot') return;
  d.t += dt;
  if (ball.owner) return drillOutcome(false, ball.owner.isGK ? 'Apărat de ' + ball.owner.d.name + '!' : 'În zid!');
  if (d.t > 4) drillOutcome(false, 'Ratat!');
}
function drillOutcome(scored, text) {
  const d = game.drill; if (!d || d.phase === 'wait') return;
  if (scored && d.ice && !isIceTarget()) { scored = false; text = 'Gol, dar nu în țintă 🎯'; }   // la Tinte de gheata conteaza doar colturile
  else if (scored && d.ice) text = '🎯 Țintă de gheață!';
  if (scored) { d.score++; sfx.goal(); goalFx(Math.sign(ball.x) || 1, ball.z, ball.y, Math.hypot(ball.vx, ball.vz), TEAMS[myTeam].color); } else sfx.ooh();
  d.n++; d.phase = 'wait'; d.t = 0; game.state = 'train'; if (!(ball.owner && ball.owner.isGK)) ball.owner = null; ball.vx = ball.vz = 0; ball.freeKick = null; game.fkAim = null; fkDots.visible = false;
  showMsg((scored ? (text || 'GOOOL! 🎉') : text || 'Ratat!') + '\n' + d.score + ' din ' + d.n, 1.8);
}
function drillStep(dt) {
  const d = game.drill; if (!d) return;
  d.t += dt;
  if (d.type === 'sprint') {
    const p = d.p, h = humans[0];
    if (d.phase === 'ready') { p.vx = p.vz = 0; if (d.t > 2.7) { d.phase = 'run'; d.t = 0; sfx.whistle(); toast('START! 🏃', 1.2); } return; }
    if (d.phase === 'run') {
      p.lungeT -= dt; p.stunT -= dt; p.tackleCd -= dt; p.kickT -= dt;
      p.human = null; useInput(LOCAL); updateHuman(h, dt);
      if (p.x >= 30) {
        const t = d.t, rec = !TRAIN_BEST.sprint || t < TRAIN_BEST.sprint;
        d.best = d.best ? Math.min(d.best, t) : t; if (rec) { TRAIN_BEST.sprint = t; saveBest(); }
        sfx.whistle(); if (rec) sfx.goal();
        showMsg('⏱ ' + t.toFixed(2) + ' secunde' + (rec ? '\n🏆 Record nou!' : ''), 2.4);
        d.phase = 'done'; d.t = 0;
      } else if (d.t > 30) { showMsg('Prea încet! Mai încearcă.', 2); d.phase = 'done'; d.t = 0; }
      return;
    }
    p.vx *= 0.9; p.vz *= 0.9;
    if (d.phase === 'done' && d.t > 2.6) { d.n++; if (d.n >= d.runs) endDrill(); else sprintReady(); }
    return;
  }
  if (d.type === 'pass' || d.type === 'slalom') { idleStep(dt); if (d.t > 2.8) endDrill(); return; }   // dupa ultimele pase / slalom
  idleStep(dt);                                           // intre incercari: mingea se opreste
  if (d.phase === 'wait' && d.t > 2) { if (d.n >= d.total) endDrill(); else nextDrillShot(); }
}
function endDrill() {
  const d = game.drill;
  let res;
  if (d.type === 'slalom') { const ok = d.final <= 30; openTrain(); $('trainPanel').classList.add('hidden'); openWinter(); toast(d.final < 99 ? '⛄ ' + S.games[1] + ': ' + d.final.toFixed(1) + ' secunde' + completeWinter('slalom', ok).replace(/\n/g, ' ') : '⛄ ' + S.games[1] + ' neterminat', 5); renderWinter(); return; }
  if (d.ice || d.snow) { const r = d.ice ? '🎯 ' + S.games[0] + ': ' + d.score + ' din 5' + completeWinter('ice', d.score >= 2) : '🥅 ' + S.games[2] + ': ' + d.score + ' din 5' + completeWinter('snowpen', d.score >= 3); openTrain(); $('trainPanel').classList.add('hidden'); openWinter(); toast(r.replace(/\n/g, ' '), 5); renderWinter(); return; }
  if (d.type === 'sprint') res = '🏃 Sprint: cel mai bun timp ' + (d.best ? d.best.toFixed(2) + ' s' : '–') + completeChallenge('sprint', d.best && d.best <= 7.6);
  else if (d.type === 'pass') res = (d.done ? '👟 Pase: 10 pase în ' + d.final.toFixed(1) + ' secunde' + (d.rec ? ' · 🏆 Record nou!' : '') : '👟 Pase: ' + d.score + ' pase corecte') + completeChallenge('pass', d.score >= 6);
  else {
    const key = d.type; if (TRAIN_BEST[key] == null || d.score > TRAIN_BEST[key]) { TRAIN_BEST[key] = d.score; saveBest(); }
    if (d.ice) res = '🎯 Ținte de gheață: ' + d.score + ' ținte din ' + d.total + completeWinter('ice', d.score >= 2);
    else if (d.snow) res = '🥅 Penalty pe zăpadă: ' + d.score + ' goluri din ' + d.total + completeWinter('snowpen', d.score >= 3);
    else res = (d.type === 'fk' ? '🎯 Lovituri libere: ' : '⚽ Penalty-uri: ') + d.score + ' goluri din ' + d.total + completeChallenge(d.type, d.type === 'fk' ? d.score >= 2 : d.score >= 3);
  }
  openTrain(res);
}
$('trOpen').addEventListener('click', () => { initAudio(); goFullscreen(); openTrain(); });
$('trSprint').addEventListener('click', () => { initAudio(); startSprint(); });
$('trFk').addEventListener('click', () => { initAudio(); startFkDrill(); });
$('trPen').addEventListener('click', () => { initAudio(); startPenDrill(); });
$('trPass').addEventListener('click', () => { initAudio(); startPassDrill(); });
$('trPlay').addEventListener('click', () => { initAudio(); drillCleanup(); $('trainPanel').classList.add('hidden'); startMatch(1); });
$('trBack').addEventListener('click', () => { $('trainPanel').classList.add('hidden'); toMenu(); });

// ---------- joc online pe doua telefoane ----------
// Telefonul care creeaza jocul ("gazda") ruleaza meciul. Prietenul ("client") trimite doar comenzile lui
// si primeste de 20 de ori pe secunda pozitiile tuturor. Legatura e directa intre telefoane (WebRTC, prin PeerJS);
// serverul gratuit PeerJS ajuta doar la gasirea celuilalt telefon dupa cod.
const net = { role: null, peer: null, conn: null, frame: 0, pend: { p: [], r: [] }, snap: null, team: 1, names: null };
const netEv = [];
for (const k of Object.keys(sfx)) { const orig = sfx[k]; sfx[k] = (...a) => { orig(...a); if (net.role === 'host') netEv.push(['s', k, a]); }; }
const r2 = (v) => Math.round((v || 0) * 100) / 100;
function setNetStatus(t) { $('netStatus').textContent = t; }
function loadPeer() {
  if (window.Peer) return Promise.resolve();
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js'; s.onload = res; s.onerror = rej; document.head.append(s); });
}
function netClose() {
  const c = net.conn, pr = net.peer;
  try { net.peer2 && net.peer2.destroy(); } catch (_) {} net.peer2 = null;
  net.role = null; net.conn = null; net.peer = null; net.snap = null; net.names = null;
  REMOTE.keys.clear(); REMOTE.pressed.clear(); REMOTE.released.clear(); REMOTE.stick.mag = 0;
  try { c && c.close(); } catch (_) {}
  try { pr && pr.destroy(); } catch (_) {}
}
function netLost() {
  if (!net.role && !net.peer) return;
  const wasGame = game.state !== 'menu';
  netClose();
  if (wasGame) { toMenu(); toast('Legătura cu celălalt telefon s-a pierdut', 4); }
  else setNetStatus('Legătura s-a pierdut. Încearcă din nou.');
}
function showNetPanel(v) {
  $('netPanel').classList.toggle('hidden', !v);
  if (v) { $('netChoose').classList.remove('hidden'); $('netCodeBox').classList.add('hidden'); $('netJoinBox').classList.add('hidden'); setNetStatus('Unul dintre voi creează jocul, celălalt intră cu codul. Fiți pe internet amândoi.'); }
}
// porecla: din ea se face un "nume de gasit" pe internet (fara diacritice, doar litere si cifre)
const slug = (s) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16);
function showQR(code) {                                  // cod QR cu link-ul de intrare: prietenul il scaneaza si intra direct
  const box = $('netQR'); box.innerHTML = '';
  const url = GAME_URL + '?join=' + code;
  const draw = () => { try { new window.QRCode(box, { text: url, width: 150, height: 150 }); } catch (_) {} };
  if (window.QRCode) return draw();
  const s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js'; s.onload = draw; document.head.append(s);
}
async function netHost(forced) {
  $('netChoose').classList.add('hidden'); setNetStatus('Se pregătește jocul...');
  try { await loadPeer(); } catch (_) { return setNetStatus('Nu am putut porni jocul online. Verifică internetul.'); }
  const code = forced || String(1000 + Math.floor(Math.random() * 9000));
  const onConn = (conn) => {
    if (net.conn) { conn.close(); return; }
    net.conn = conn;
    conn.on('open', () => {
      net.role = 'host'; net.frame = 0;
      conn.send({ t: 'start', team: 1 - myTeam, clubs: clubIds, name: prog.name || '', rk: rankPending });   // prietenul primeste aceleasi echipe
      showNetPanel(false); goFullscreen(); startMatch(2, true);
      toast('Prietenul a intrat! Tu ești ' + TEAMS[myTeam].name, 3);
    });
    conn.on('data', (m) => {
      if (m && m.t === 'hi') return toast('🤝 ' + (m.name || 'Prietenul') + ' joacă cu tine!', 3);
      if (!m || m.t !== 'i') return;
      REMOTE.keys = new Set(m.k);
      for (const c of m.p) REMOTE.pressed.add(c);
      for (const c of m.r) REMOTE.released.add(c);
      REMOTE.stick.x = m.s[0]; REMOTE.stick.z = m.s[1]; REMOTE.stick.mag = m.s[2];
    });
    conn.on('close', netLost); conn.on('error', netLost);
  };
  const peer = new Peer('fotbal3d-' + code); net.peer = peer;
  peer.on('open', () => { $('netCode').textContent = code; $('netCodeBox').classList.remove('hidden'); showQR(code); setNetStatus('Prietenul te găsește în 3 feluri: după poreclă, după cod sau scanând codul QR. Așteptăm...'); });
  peer.on('error', (e) => { if (e.type === 'unavailable-id') { peer.destroy(); net.peer = null; netHost(); } else setNetStatus('Eroare: ' + e.type + '. Încearcă din nou.'); });
  peer.on('connection', onConn);
  $('netNameLine').textContent = prog.name ? 'Porecla ta: ' + prog.name : '';
  if (prog.name && slug(prog.name)) {                      // a doua "adresa": dupa porecla
    const np = new Peer('fotbal3d-n-' + slug(prog.name)); net.peer2 = np;
    np.on('connection', onConn);
    np.on('open', () => { $('netNameLine').textContent = '👤 sau caută-mă după poreclă: ' + prog.name; });
    np.on('error', (e) => { if (e.type === 'unavailable-id') $('netNameLine').textContent = '(porecla „' + prog.name + '” e folosită acum de altcineva · folosește codul)'; });
  }
}
async function netJoin(input) {
  input = (input || '').trim();
  const isCode = /^\d{4}$/.test(input);
  if (!isCode && !slug(input)) return setNetStatus('Scrie porecla prietenului sau codul de 4 cifre.');
  const id = isCode ? 'fotbal3d-' + input : 'fotbal3d-n-' + slug(input);
  setNetStatus(isCode ? 'Caut jocul ' + input + '...' : 'Îl caut pe ' + input + '...');
  try { await loadPeer(); } catch (_) { return setNetStatus('Nu am putut porni jocul online. Verifică internetul.'); }
  const peer = new Peer(); net.peer = peer;
  peer.on('open', () => {
    const conn = peer.connect(id, { reliable: true }); net.conn = conn;
    conn.on('open', () => { setNetStatus('Conectat! Pornește meciul...'); try { conn.send({ t: 'hi', name: prog.name || '' }); } catch (_) {} });
    conn.on('data', onClientData);
    conn.on('close', netLost); conn.on('error', netLost);
  });
  peer.on('error', (e) => setNetStatus(e.type === 'peer-unavailable' ? (isCode ? 'Nu există joc cu codul ' + input : 'Nu am găsit pe „' + input + '”. A apăsat „Creează joc”?') : 'Eroare: ' + e.type + '. Încearcă din nou.'));
}
// scanarea codului QR cu camera, direct din joc (unde telefonul stie); altfel cu aplicatia camerei
let scanStream = null;
async function startScan() {
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices) return toast('Deschide aplicația Cameră a telefonului și îndreapt-o spre codul QR al prietenului 📷', 5);
  try {
    const det = new window.BarcodeDetector({ formats: ['qr_code'] });
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    const v = $('scanVideo'); v.srcObject = scanStream; await v.play(); $('scanBox').classList.remove('hidden');
    const loop = async () => {
      if (!scanStream) return;
      try { const r = await det.detect(v); const m = r[0] && /join=(\d{4})/.exec(r[0].rawValue || ''); if (m) { stopScan(); $('netInput').value = m[1]; return netJoin(m[1]); } } catch (_) {}
      requestAnimationFrame(loop);
    };
    loop();
  } catch (_) { stopScan(); toast('Nu pot porni camera. Folosește aplicația Cameră a telefonului 📷', 4); }
}
function stopScan() { if (scanStream) scanStream.getTracks().forEach((t) => t.stop()); scanStream = null; $('scanBox').classList.add('hidden'); }function onClientData(m) {
  if (!m) return;
  if (m.t === 'start') {                                 // incepe meciul la prieten
    net.role = 'client'; net.team = m.team; net.frame = 0; game.rank = m.rk || null;
    if (m.clubs) { applyClubs(m.clubs); myTeam = 0; }
    if (m.name) setTimeout(() => toast('🤝 Joci cu ' + m.name + '!', 3), 3200);
    showNetPanel(false); goFullscreen();
    game.mode = 2; game.score = [0, 0]; game.pens = null; game.half = 1; game.time = 0; updateScore();
    players.length = 0; players.push(...allPlayers);
    allPlayers.forEach((p) => { p.group.visible = true; });
    resetSquads();
    humans.length = 0;
    [net.team, 1 - net.team].forEach((t, i) => humans.push({ team: t, keys: KEYMAPS[0], ctrl: squad[t][9], charge: 0, charging: false, marker: MARKERS[i], tgt: TGT[i], passTo: null, swT: 0 }));
    MARKERS.forEach((mk) => mk.setVisible(true));
    $('p1').classList.remove('hidden'); $('p2').classList.add('hidden');
    $('menu').classList.add('hidden'); $('home').classList.add('hidden'); $('touch').classList.toggle('hidden', !isTouch); $('pauseBtn').classList.add('hidden'); $('teamBtn').classList.add('hidden'); $('camBtn').classList.remove('hidden');
    game.state = 'play';
    toast('Ai intrat! Tu ești ' + TEAMS[net.team].name, 3);
    return;
  }
  if (m.t !== 's') return;
  net.snap = m;
  for (const ev of m.ev || []) {                         // mesaje, sunete, confetti de la gazda
    if (ev[0] === 'm') showMsg(ev[1], ev[2]);
    else if (ev[0] === 't') toast(ev[1], ev[2]);
    else if (ev[0] === 's' && sfx[ev[1]]) sfx[ev[1]](...ev[2]);
    else if (ev[0] === 'c') confetti(ev[1], ev[2]);
    else if (ev[0] === 'g') goalFx(...ev.slice(1));
  }
  if (m.r && (!net.names || m.r.join() !== net.names.join())) {   // schimbari de jucatori facute la gazda
    const all = TEAMS.flatMap((t) => t.players.concat(t.bench || []));
    m.r.forEach((name, i) => { const p = allPlayers[i]; if (p.d.name !== name) { const d = all.find((x) => x.name === name); if (d) substitute(p, d); } });
    net.names = m.r;
  }
  if (m.st === 'end' && game.state !== 'end') {
    endAt = performance.now();
    const t = net.team, pn = game.pens, won = pn ? pn[t] > pn[1 - t] : game.score[t] > game.score[1 - t];
    if (won) { dailyAdd('win'); const fw = formWin(); if (fw) setTimeout(() => toast(fw.trim(), 4), 9500); }
    const cn = won ? (game.rank === 'h2h' ? 700 : game.rank ? 400 : 200) : game.rank ? 100 : 0; if (cn) { prog.coins += cn; saveProg(); }
    if (game.rank) { const rk = rankResult(game.rank, won) + (cn ? '\n🪙 +' + cn + ' bani' : ''); setTimeout(() => toast(rk.trim().replace(/\n/g, ' · '), 9), 300); }
  }
}
function netSendSnap() {
  if (!net.conn || !net.conn.open || (net.frame++ % 3)) return;
  const m = {
    t: 's', b: [r2(ball.x), r2(ball.y), r2(ball.z)], o: ball.owner ? allPlayers.indexOf(ball.owner) : -1,
    P: allPlayers.map((p) => [r2(p.x), r2(p.z), r2(p.fx), r2(p.fz), r2(p.vx), r2(p.vz), r2(p.kickT), r2(p.lungeT), r2(p.diveT), p.diveDir || 0, r2(p.jumpT), r2(p.trickT), r2(p.stunT), players.includes(p) ? 1 : 0, r2(p.stamina)]),
    st: game.state, h: game.half, tm: r2(game.time), ad: game.added || 0, sc: game.score, pn: game.pens,
    hc: humans.map((h) => allPlayers.indexOf(h.ctrl)), ch: humans.map((h) => r2(h.charge)), gs: game.scorer ? allPlayers.indexOf(game.scorer) : -1,
    ev: netEv.splice(0),
  };
  if (net.frame % 60 < 3) m.r = allPlayers.map((p) => p.d.name);
  try { net.conn.send(m); } catch (_) {}
}
function clientTick(dt) {
  const m = net.snap;
  if (m) {
    const k = Math.min(1, 14 * dt), kb = Math.min(1, 22 * dt);
    allPlayers.forEach((p, i) => {
      const a = m.P[i]; if (!a) return;
      const far = Math.hypot(a[0] - p.x, a[1] - p.z) > 5;            // dupa gol / fault jucatorii sunt mutati dintr-odata
      p.x = far ? a[0] : p.x + (a[0] - p.x) * k; p.z = far ? a[1] : p.z + (a[1] - p.z) * k;
      [p.fx, p.fz, p.vx, p.vz, p.kickT, p.lungeT, p.diveT, p.diveDir, p.jumpT, p.trickT, p.stunT] = a.slice(2, 13);
      p.stamina = a[14];
      const on = a[13] === 1, isOn = players.includes(p);
      if (on !== isOn) { if (on) players.push(p); else players.splice(players.indexOf(p), 1); p.group.visible = on; }
    });
    const far = Math.hypot(m.b[0] - ball.x, m.b[2] - ball.z) > 6;
    ball.x = far ? m.b[0] : ball.x + (m.b[0] - ball.x) * kb; ball.y = far ? m.b[1] : ball.y + (m.b[1] - ball.y) * kb; ball.z = far ? m.b[2] : ball.z + (m.b[2] - ball.z) * kb;
    ball.owner = m.o >= 0 ? allPlayers[m.o] : null;
    game.state = m.st; game.half = m.h; game.time = m.tm; game.added = m.ad;
    if (game.score.join() !== m.sc.join() || JSON.stringify(game.pens) !== JSON.stringify(m.pn)) { game.score = m.sc; game.pens = m.pn; updateScore(); }
    if (m.hc.length > 1) {                                // la gazda: [gazda, prieten]; aici: [eu, gazda]
      humans[0].ctrl = allPlayers[m.hc[1]] || humans[0].ctrl; humans[1].ctrl = allPlayers[m.hc[0]] || humans[1].ctrl;
      humans[0].charge = m.ch[1]; humans[1].charge = m.ch[0];
    }
    const sc2 = m.gs >= 0 ? allPlayers[m.gs] : null;
    if (sc2 && m.st === 'goal' && game.scorer !== sc2) showGoalCard(sc2);   // si la prieten, in jocul online
    game.scorer = sc2;
  }
  // trimitem comenzile mele (tastatura / joystick / butoane) catre gazda
  net.pend.p.push(...LOCAL.pressed); net.pend.r.push(...LOCAL.released);
  if (net.conn && net.conn.open && (net.frame++ % 2 === 0)) {
    try { net.conn.send({ t: 'i', k: [...LOCAL.keys], p: net.pend.p, r: net.pend.r, s: [r2(LOCAL.stick.x), r2(LOCAL.stick.z), r2(LOCAL.stick.mag)] }); } catch (_) {}
    net.pend = { p: [], r: [] };
  }
}
$('netOpen').addEventListener('click', () => { initAudio(); showNetPanel(true); });
$('netScan').addEventListener('click', () => startScan());
$('scanClose').addEventListener('click', () => stopScan());
// porecla jucatorului (o alegi la prima pornire; o poti schimba din ecranul principal)
let nameCb = null;
const LOCK_DAYS = 90;                                     // porecla si echipa ta se pot schimba o data la 3 luni
const lockLeft = (t) => (t ? Math.ceil((t + LOCK_DAYS * 864e5 - Date.now()) / 864e5) : 0);
function openName(cb) {
  if (!cb && prog.name && lockLeft(prog.nameAt) > 0) return toast('👤 Porecla o poți schimba din nou peste ' + lockLeft(prog.nameAt) + ' zile (o dată la 3 luni)', 3.5);
  nameCb = cb || null; $('nameInput').value = prog.name || '';
  $('nameModal').classList.remove('hidden'); setTimeout(() => $('nameInput').focus(), 100);
}
function saveName() {
  const v = $('nameInput').value.trim().slice(0, 16);
  if (!slug(v)) return toast('Scrie o poreclă (litere sau cifre)', 2);
  prog.name = v; prog.nameAt = Date.now(); saveProg(); $('nameModal').classList.add('hidden'); renderName();
  toast('👤 Salut, ' + v + '!', 2.5); const cb = nameCb; nameCb = null; if (cb) cb();
}
function renderName() { $('hmName').textContent = '👤 ' + (prog.name || 'Alege o poreclă'); }
$('nameOk').addEventListener('click', saveName);
$('nameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveName(); e.stopPropagation(); });
$('hmName').addEventListener('click', () => openName());
{                                                         // link din codul QR: ?join=1234 -> intra direct in jocul prietenului
  const j = new URLSearchParams(location.search).get('join');
  if (/^\d{4}$/.test(j || '')) setTimeout(() => { showNetPanel(true); $('netChoose').classList.add('hidden'); $('netJoinBox').classList.remove('hidden'); $('netInput').value = j; netJoin(j); }, 1200);
}
{                                                       // test: ?nettest=host|join&code=NNNN (doua browsere)
  const q = new URLSearchParams(location.search), nt = q.get('nettest');
  if (nt) {
    const pre = document.createElement('pre'); pre.id = 'simout'; document.body.append(pre); let sent = false;
    setInterval(() => {
      if (nt === 'join' && net.role === 'client' && !sent) { LOCAL.keys.add('KeyD'); sent = true; }
      pre.textContent = JSON.stringify({ role: net.role, state: game.state, frame: net.frame, status: $('netStatus').textContent, remote: [...REMOTE.keys], snap: !!net.snap, ctrl: humans.map((h) => h.ctrl && h.ctrl.d.name), ball: [r2(ball.x), r2(ball.z)] });
    }, 300);
    setTimeout(() => { if (q.get('name')) prog.name = q.get('name'); showNetPanel(true); if (nt === 'host') netHost(q.get('code')); else netJoin(q.get('code')); }, 0);
  }
}
$('netHost').addEventListener('click', () => netHost());
$('netJoin').addEventListener('click', () => { $('netChoose').classList.add('hidden'); $('netJoinBox').classList.remove('hidden'); setNetStatus('Scrie porecla prietenului sau codul lui de 4 cifre, sau scanează codul QR.'); $('netInput').focus(); });
$('netGo').addEventListener('click', () => netJoin($('netInput').value.trim()));
$('netBack').addEventListener('click', () => { netClose(); showNetPanel(false); });

// ---------- ecranul principal: echipa ta pe teren, din carduri, si butonul mare JOACA ----------
const POS_RO = { G: 'GK', D: 'CB', M: 'CM', A: 'ST' };                    // pozitiile in engleza
const SLOT_EN = ['GK', 'RB', 'CB', 'CB', 'LB', 'CM', 'CDM', 'CM', 'RW', 'ST', 'LW'];   // pe fiecare loc din formatie
const POS_FULL = { GK: 'Goalkeeper', RB: 'Right Back', CB: 'Centre Back', LB: 'Left Back', CDM: 'Defensive Midfielder', CM: 'Central Midfielder', RW: 'Right Winger', ST: 'Striker', LW: 'Left Winger', LM: 'Left Midfielder', RM: 'Right Midfielder', CAM: 'Attacking Midfielder', LWB: 'Left Wing Back', RWB: 'Right Wing Back', CF: 'Centre Forward' };
function cardOvr(d, role) {                               // nota jucatorului, dupa post
  const r = (x) => Math.round(x);
  if (role === 'G') return r(d.def * 0.85 + d.pas * 0.15);
  if (role === 'D') return r(d.def * 0.5 + d.spd * 0.2 + d.pas * 0.15 + d.dri * 0.15);
  if (role === 'M') return r(d.pas * 0.35 + d.dri * 0.25 + d.sho * 0.2 + d.def * 0.1 + d.spd * 0.1);
  return r(d.sho * 0.35 + d.spd * 0.25 + d.dri * 0.25 + d.pas * 0.15);
}
const cardTier = (o) => (o >= 88 ? 'special' : o >= 80 ? 'gold' : o >= 70 ? 'silver' : 'bronze');
const hex = (n) => '#' + n.toString(16).padStart(6, '0');
// portretul de pe card: capul 3D al jucatorului (frizura, barba, piele) randat o data intr-o imagine mica
const PORTRAITS = new Map();
let portraitRig = null;
// portretul de pe card: desenat ca o ilustratie (fata, par, ochi, barba, tricoul echipei)
const shade = (hexv, k) => { const c = new THREE.Color(hexv); if (k > 0) c.lerp(new THREE.Color(0xffffff), k); else c.multiplyScalar(1 + k); return '#' + c.getHexString(); };
function portrait(d) {
  const team = TEAMS.find((t) => t.players.concat(t.bench || []).includes(d));
  const kit = team ? team.color : 0x334455, kit2 = team ? (team.shorts !== team.color ? team.shorts : 0xffffff) : 0xffffff;
  const key = (d.from || '') + ':' + d.name + ':' + (d.s || '') + (d.b ? 'b' : '') + (d.h || '') + (d.t || 0) + ':' + kit;
  if (PORTRAITS.has(key)) return PORTRAITS.get(key);
  try {
    const S0 = 256, cv = document.createElement('canvas'); cv.width = cv.height = S0; const g = cv.getContext('2d');
    let hs = 2166136261; for (const ch of d.name) hs = Math.imul(hs ^ ch.charCodeAt(0), 16777619) >>> 0;   // fiecare jucator are fata lui (din nume)
    const R = (i) => ((hs >>> (i * 3)) % 97) / 96;
    const skin = new THREE.Color(SKIN[d.t] ?? SKIN[0]).multiplyScalar(0.94 + R(1) * 0.12).getHex(), hair = d.h ?? 0x18120e, st = d.s || 'short', seed = (d.num || 7) + d.name.length;
    const FW = 0.9 + R(2) * 0.18, JW = 0.82 + R(3) * 0.3, CH = R(4) * 10 - 4, ES = 0.9 + R(5) * 0.2, EZ = 0.85 + R(6) * 0.3, NW = 0.8 + R(7) * 0.45, NL = R(8) * 8 - 3, MW = 0.8 + R(9) * 0.35, BA = R(10) * 5 - 2, HV = hs % 4, BV = (hs >>> 5) % 3;
    const sk = (k) => shade(skin, k), hr = (k) => shade(hair, k);
const W = 55 * FW, J = 32 * JW, CY = 177 + CH;                           // latimea fetei, a falcii, lungimea barbiei
    const cx = 128;
    // tricoul si umerii
    let gr = g.createLinearGradient(0, 180, 0, 256); gr.addColorStop(0, shade(kit, 0.18)); gr.addColorStop(1, shade(kit, -0.35));
    g.fillStyle = gr; g.beginPath(); g.moveTo(8, 256); g.bezierCurveTo(14, 214, 50, 196, 96, 190); g.lineTo(160, 190); g.bezierCurveTo(206, 196, 242, 214, 248, 256); g.closePath(); g.fill();
    g.strokeStyle = shade(kit, -0.25); g.lineWidth = 2; g.beginPath(); g.moveTo(60, 206); g.quadraticCurveTo(56, 230, 58, 256); g.moveTo(196, 206); g.quadraticCurveTo(200, 230, 198, 256); g.stroke();
    // gatul
    gr = g.createLinearGradient(0, 150, 0, 200); gr.addColorStop(0, sk(-0.35)); gr.addColorStop(1, sk(-0.12));
    g.fillStyle = gr; g.beginPath(); g.moveTo(cx - 24, 148); g.lineTo(cx - 27, 196); g.quadraticCurveTo(cx, 208, cx + 27, 196); g.lineTo(cx + 24, 148); g.closePath(); g.fill();
    // guler
    g.strokeStyle = shade(kit2, 0); g.lineWidth = 7; g.lineCap = 'round'; g.beginPath(); g.moveTo(cx - 34, 192); g.quadraticCurveTo(cx, 214, cx + 34, 192); g.stroke();
    // par lung / afro in spatele capului
    if (st === 'long') { g.fillStyle = hr(-0.1); g.beginPath(); g.moveTo(cx - 60, 80); g.quadraticCurveTo(cx - 72, 150, cx - 52, 182); g.lineTo(cx + 52, 182); g.quadraticCurveTo(cx + 72, 150, cx + 60, 80); g.closePath(); g.fill(); }
    if (st === 'afro') { gr = g.createRadialGradient(cx - 20, 50, 10, cx, 78, 86); gr.addColorStop(0, hr(0.15)); gr.addColorStop(1, hr(-0.2)); g.fillStyle = gr; g.beginPath(); g.ellipse(cx, 78, 82, 70, 0, 0, Math.PI * 2); g.fill(); }
    // urechile
    for (const s of [-1, 1]) {
      g.fillStyle = sk(-0.12); g.beginPath(); g.ellipse(cx + s * (W - 1), 114, 10, 16 + R(11) * 5, s * 0.15, 0, Math.PI * 2); g.fill();
      g.fillStyle = sk(-0.32); g.beginPath(); g.ellipse(cx + s * W, 115, 4.5, 10, s * 0.15, 0, Math.PI * 2); g.fill();
    }
    // fata: frunte lata, pometi, falca patrata, barbie
    const face = () => { g.beginPath(); g.moveTo(cx, 34); g.bezierCurveTo(cx + W * 0.73, 34, cx + W * 1.02, 60, cx + W, 100); g.bezierCurveTo(cx + W * 0.98, 130, cx + J * 1.44, 150, cx + J, CY - 13); g.quadraticCurveTo(cx + 18, CY - 1, cx, CY); g.quadraticCurveTo(cx - 18, CY - 1, cx - J, CY - 13); g.bezierCurveTo(cx - J * 1.44, 150, cx - W * 0.98, 130, cx - W, 100); g.bezierCurveTo(cx - W * 1.02, 60, cx - W * 0.73, 34, cx, 34); g.closePath(); };
    gr = g.createRadialGradient(cx - 14, 90, 8, cx, 110, 80); gr.addColorStop(0, sk(0.12)); gr.addColorStop(0.65, sk(0)); gr.addColorStop(1, sk(-0.28));
    g.fillStyle = gr; face(); g.fill();
    g.save(); face(); g.clip();
    // umbre: sub pometi, pe laterale, sub barbie
    for (const s of [-1, 1]) { gr = g.createRadialGradient(cx + s * 42, 130, 2, cx + s * 42, 130, 26); gr.addColorStop(0, 'rgba(60,25,10,0.20)'); gr.addColorStop(1, 'rgba(60,25,10,0)'); g.fillStyle = gr; g.fillRect(cx + s * 42 - 30, 100, 60, 60); }
    gr = g.createRadialGradient(cx, 128, 2, cx, 128, 12); gr.addColorStop(0, 'rgba(255,255,255,0.18)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(cx - 14, 112, 28, 28);
    // barba nerasa la toti + barba adevarata
    const jaw = (a) => { g.fillStyle = a; g.beginPath(); g.moveTo(cx - 54, 112); g.bezierCurveTo(cx - 50, 150, cx - 30, 176, cx, 178); g.bezierCurveTo(cx + 30, 176, cx + 50, 150, cx + 54, 112); g.lineTo(cx + 44, 120); g.bezierCurveTo(cx + 38, 150, cx + 20, 160, cx, 160); g.bezierCurveTo(cx - 20, 160, cx - 38, 150, cx - 44, 120); g.closePath(); g.fill(); };
    g.filter = 'blur(3px)'; jaw('rgba(40,28,20,0.12)');
    if (d.b && BV === 0) { jaw(hr(0) + 'd8'); g.beginPath(); g.ellipse(cx, CY - 11, 22, 13, 0, 0, Math.PI * 2); g.fill(); g.beginPath(); g.ellipse(cx, 139, 17, 5, 0, 0, Math.PI * 2); g.fill(); }   // barba plina
    if (d.b && BV === 1) { g.fillStyle = hr(0) + 'e0'; g.beginPath(); g.ellipse(cx, CY - 9, 14, 12, 0, 0, Math.PI * 2); g.fill(); g.beginPath(); g.ellipse(cx, 139, 16, 5, 0, 0, Math.PI * 2); g.fill(); }   // cioc + mustata
    if (d.b && BV === 2) jaw(hr(0) + '70');                                                                                                     // barba scurta
    g.filter = 'none';
    // parul de pe cap
    const hairTop = (alpha) => {
      gr = g.createLinearGradient(0, 30, 0, 90); gr.addColorStop(0, hr(0.18)); gr.addColorStop(1, hr(-0.15)); g.fillStyle = gr; g.globalAlpha = alpha;
      g.beginPath(); g.moveTo(cx - 58, 100); g.bezierCurveTo(cx - 62, 50, cx - 34, 28, cx, 28); g.bezierCurveTo(cx + 34, 28, cx + 62, 50, cx + 58, 100);
      g.lineTo(cx + 50, 96); g.bezierCurveTo(cx + 48, 76, cx + 40, 66, cx + 22, 64); g.quadraticCurveTo(cx, 60 + (seed % 3) * 2, cx - 22, 64); g.bezierCurveTo(cx - 40, 66, cx - 48, 76, cx - 50, 96); g.closePath(); g.fill();
      g.globalAlpha = 1;
      g.strokeStyle = hr(0.3) + '30'; g.lineWidth = 1;                               // fire de par
      for (let i = 0; i < 26; i++) { const x = cx - 46 + i * 3.6, y = 38 + Math.abs(i - 13) * 1.6; g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + 4, y + 10, x + 2, y + 22); g.stroke(); }
    };
    g.restore();
    if (st === 'short' || st === 'long' || st === 'bun') hairTop(1);
    if (st === 'short' && HV === 1) { g.fillStyle = hr(0.05); g.beginPath(); g.moveTo(cx - 30, 52); g.quadraticCurveTo(cx - 4, 8, cx + 34, 40); g.quadraticCurveTo(cx + 8, 34, cx - 30, 52); g.fill(); }   // freza ridicata in fata
    if (st === 'short' && HV === 2) { g.strokeStyle = sk(-0.05); g.lineWidth = 2.5; g.beginPath(); g.moveTo(cx - 22, 34); g.lineTo(cx - 26, 62); g.stroke(); }                     // carare
    if (st === 'short' && HV === 3) { g.fillStyle = hr(0.25); for (let i = 0; i < 70; i++) { const a = Math.PI + (i / 70) * Math.PI, rr = 40 + (i % 3) * 6; g.beginPath(); g.arc(cx + Math.cos(a) * rr * 1.05, 72 + Math.sin(a) * rr * 0.9, 3.2, 0, 7); g.fill(); } }   // par cret
    if (st === 'buzz') hairTop(0.72);
    if (st === 'bun') { g.fillStyle = hr(0); g.beginPath(); g.arc(cx, 26, 15, 0, Math.PI * 2); g.fill(); }
    if (st === 'afro') { g.fillStyle = hr(-0.05); g.beginPath(); g.moveTo(cx - 60, 96); g.bezierCurveTo(cx - 66, 40, cx - 30, 22, cx, 22); g.bezierCurveTo(cx + 30, 22, cx + 66, 40, cx + 60, 96); g.lineTo(cx + 50, 84); g.quadraticCurveTo(cx, 54, cx - 50, 84); g.closePath(); g.fill(); }
    if (st === 'bald') { g.save(); face(); g.clip(); gr = g.createRadialGradient(cx - 16, 50, 2, cx - 16, 50, 26); gr.addColorStop(0, 'rgba(255,255,255,0.22)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(cx - 50, 20, 70, 60); g.restore(); }
    // sprancenele
    g.strokeStyle = hr(-0.05); g.lineCap = 'round';
    for (const s of [-1, 1]) { g.lineWidth = 4 + R(12) * 3.5; g.beginPath(); g.moveTo(cx + s * 9 * ES, 93 + BA); g.quadraticCurveTo(cx + s * 22 * ES, 86 - BA, cx + s * 36 * ES, 91 + BA * 0.5); g.stroke(); }
    // ochii
    const iris = ['#5a3a22', '#3b2414', '#3f6d8f', '#5c7a3c', '#2d1c10'][seed % 5];
    for (const s of [-1, 1]) {
      const ex = cx + s * 21 * ES, ey = 106;
      g.fillStyle = sk(-0.18); g.beginPath(); g.ellipse(ex, ey - 2, 13, 7, 0, 0, Math.PI * 2); g.fill();          // umbra orbitei
      g.fillStyle = '#f6f3ec'; g.beginPath(); g.moveTo(ex - 10 * EZ, ey); g.quadraticCurveTo(ex, ey - 7 * EZ, ex + 10 * EZ, ey); g.quadraticCurveTo(ex, ey + 5 * EZ, ex - 10 * EZ, ey); g.fill();
      g.save(); g.clip(); g.fillStyle = iris; g.beginPath(); g.arc(ex + s * 0.5, ey - 0.5, 5, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#0a0a0a'; g.beginPath(); g.arc(ex + s * 0.5, ey - 0.5, 2.3, 0, Math.PI * 2); g.fill();
      g.fillStyle = 'rgba(255,255,255,0.9)'; g.beginPath(); g.arc(ex + 1.8, ey - 2.3, 1.3, 0, Math.PI * 2); g.fill(); g.restore();
      g.strokeStyle = 'rgba(25,12,6,0.9)'; g.lineWidth = 2.2; g.beginPath(); g.moveTo(ex - 10.5, ey + 0.5); g.quadraticCurveTo(ex, ey - 7.5, ex + 10.5, ey + 0.5); g.stroke();   // pleoapa de sus
      g.strokeStyle = 'rgba(60,30,15,0.35)'; g.lineWidth = 1; g.beginPath(); g.moveTo(ex - 8, ey + 3); g.quadraticCurveTo(ex, ey + 6, ex + 8, ey + 3); g.stroke();
    }
    // nasul
    g.strokeStyle = sk(-0.3); g.lineWidth = 2.2; g.beginPath(); g.moveTo(cx - 5, 104); g.quadraticCurveTo(cx - 8, 120, cx - 9, 128); g.stroke();
    gr = g.createLinearGradient(cx - 4, 0, cx + 6, 0); gr.addColorStop(0, 'rgba(255,255,255,0.0)'); gr.addColorStop(1, 'rgba(255,255,255,0.22)'); g.fillStyle = gr; g.fillRect(cx - 2, 104, 7, 24);
    g.fillStyle = sk(-0.22); g.beginPath(); g.ellipse(cx, 131 + NL, 12 * NW, 5, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = sk(-0.5); for (const s of [-1, 1]) { g.beginPath(); g.ellipse(cx + s * 5 * NW, 132 + NL, 3, 1.8, 0, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = sk(0.08); g.beginPath(); g.ellipse(cx, 127 + NL, 6 * NW, 4, 0, 0, Math.PI * 2); g.fill();
    // gura
    const mw = 15 * MW, smile = R(13) > 0.6 ? 3 : 0;
    g.fillStyle = shade(skin, -0.3); g.beginPath(); g.moveTo(cx - mw, 147); g.quadraticCurveTo(cx, 143, cx + mw, 147); g.quadraticCurveTo(cx, 156 + smile, cx - mw, 147); g.fill();
    g.strokeStyle = 'rgba(55,20,15,0.85)'; g.lineWidth = 2; g.beginPath(); g.moveTo(cx - mw, 147 - smile * 0.4); g.quadraticCurveTo(cx, 150 + smile, cx + mw, 147 - smile * 0.4); g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.12)'; g.beginPath(); g.ellipse(cx, 152, 8, 2, 0, 0, Math.PI * 2); g.fill();
    if (d.b) { g.filter = 'blur(1.5px)'; g.fillStyle = hr(0) + 'e0'; g.beginPath(); g.moveTo(cx - 18, 145); g.quadraticCurveTo(cx, 134, cx + 18, 145); g.quadraticCurveTo(cx, 140, cx - 18, 145); g.fill(); g.filter = 'none'; }
    const url = cv.toDataURL('image/png'); PORTRAITS.set(key, url); return url;
  } catch (e) { window.__perr = String(e.stack || e); PORTRAITS.set(key, ''); return ''; }
}function cardMeta(d) {                                    // steagul tarii si culorile clubului, sub nota (ca pe cardurile adevarate)
  const f = d.from && findClub(d.from); if (!f) return '';
  const k = f.club.kit;
  return `<span class="c-meta"><b>${f.country.flag}</b><i style="background:linear-gradient(135deg, ${hex(k[0])} 0 50%, ${hex(k[1] === k[0] ? k[3] : k[1])} 50% 100%)"></i></span>`;
}
function cardHTML(d, role, big, slot) {
  const o = cardOvr(d, role), skin = hex(SKIN[d.t] ?? SKIN[0]), hair = d.s === 'bald' ? 'transparent' : hex(d.h ?? 0x18120e);
  const stats = big ? `<div class="c-stats"><span><b>${d.spd}</b>PAC</span><span><b>${d.dri}</b>DRI</span><span><b>${d.sho}</b>SHO</span><span><b>${d.def}</b>${role === 'G' ? 'REF' : 'DEF'}</span><span><b>${d.pas}</b>PAS</span><span><b>${Math.round((d.spd + d.def) / 2)}</b>PHY</span></div>` : '';
  return `<div class="card ${d.winter ? 'sc-' + d.winter : cardTier(o)}">${d.lvl ? `<span class="c-lvl dl${d.lvl}">◆${d.lvl}</span>` : ''}${d.train ? `<span class="c-tr">🏋${d.train}</span>` : ''}<span class="c-ovr">${o}</span><span class="c-pos">${slot != null ? curForm().s[slot].pos : POS_RO[role]}</span>${cardMeta(d)}${(() => { const ph = portrait(d); return ph ? `<span class="c-av ph" style="background-image:url(${ph})"></span>` : `<span class="c-av" style="background:${skin}"><i style="background:${hair}"></i></span>`; })()}${stats}<span class="c-name">${d.name}</span></div>`;
}
function renderHome() {
  const team = squad[myTeam], pitch = $('hmPitch'); let sum = 0;
  pitch.innerHTML = team.map((p, i) => {
    const f = curForm().s[i], top = 86 - (f.x + 50) / 66 * 72, left = 50 + f.z / 30 * 38;
    sum += cardOvr(p.d, p.role);
    return cardHTML(p.d, p.role, false, i).replace('class="card ', `data-i="${i}" style="left:${left}%;top:${top}%" class="card `);
  }).join('') + `<div class="hm-form">📋 ${prog.form} · Schimbă formația</div><div class="hm-bench">🪑 Rezerve</div>`;
  const mine = TEAMS[0].id === prog.myClub;
  $('hmOvr').innerHTML = (mine ? '⭐ Echipa mea ' : '👕 Echipă ') + '<b>OVR ' + Math.round(sum / team.length) + '</b> · 🪑 Rezerve';
  $('hmMyTeam').classList.toggle('hidden', mine); $('hmMyTeam').textContent = '⭐ Înapoi la echipa mea: ' + myTeamName();
}
// adversarul se schimba in fiecare zi: o echipa la intamplare din toate tarile
function dailyOpponent() {
  if (!homeReady || (prog.oppDay === today() && clubIds[1] !== 'rou') || [...new URLSearchParams(location.search).keys()].some((k) => k !== 'touch')) return;
  let s = 7; for (const ch of today()) s = (s * 31 + ch.charCodeAt(0)) >>> 0;
  const all = COUNTRIES.flatMap((c) => c.clubs).filter((k) => k.id !== 'legch' && k.id !== clubIds[0] && k.id !== prog.myClub);
  prog.oppDay = today(); saveProg(); applyClubs([clubIds[0], all[s % all.length].id]);
}
function showHome() {
  game.state = 'menu'; $('menu').classList.add('hidden'); $('hmCard').classList.add('hidden');
  dailyOpponent(); renderHome(); updateGems(); renderName(); $('home').classList.remove('hidden'); if (homeReady) setTimeout(checkMonthGift, 400);
  rankPending = null; romPending = false; if (prog.champGift > 0) setTimeout(giveChampGift, 700);
  $('hmRom').classList.toggle('hidden', !ROM_EVENT); if (ROM_EVENT) $('hmRomSub').textContent = 'încă ' + romDaysLeft() + ' zile · 🏆 ' + prog.romEv.wins + ' · ▶';
  $('hmSeason').classList.remove('hidden'); $('hmSeasonT').textContent = S.ic + ' ' + S.name.toUpperCase(); $('hmSeasonSub').textContent = SEASON_END + ' · ' + S.tok + ' ' + prog.snow + ' · ▶';
  $('hmSeason').style.background = 'linear-gradient(135deg, ' + S.bg[0] + ', ' + S.bg[1] + ')';
}
function showCardBig(i) {                                 // cardul mare, cu nivel si butonul de imbunatatire
  const p = squad[myTeam][i], d = p.d, lv = d.lvl || 0, max = lv >= UPG_COST.length;
  const pips = UPG_COST.map((_, k) => `<i class="${k < lv ? 'on' : ''}"></i>`).join('');
  $('hmCard').innerHTML = `<div class="up-wrap">${cardHTML(d, p.role, true, i)}<div class="up-side"><b>${d.name}</b><small class="up-pos">${POS_FULL[curForm().s[i].pos]}</small><div class="up-pips">${pips}</div><span>Nivel ${lv} / ${UPG_COST.length}</span>
    ${max ? '<div class="up-max">⭐ Nivel maxim</div>' : `<div class="up-btn" data-i="${i}">⬆ Îmbunătățește<br><small><i class="orb"></i> ${UPG_COST[lv]} · ai ${prog.orbs}</small></div>`}
    <small class="up-hint">Fiecare nivel: +${UPG_STEP} la toate statisticile</small>
    <div class="up-row"><div class="up-btn2 tr-btn" data-i="${i}">🏋 Training ${d.train || 0}/${TRAIN_MAX}<br><small>${(d.train || 0) >= TRAIN_MAX ? 'maxim' : 'costă ' + trainCost(d.train || 0) + ' · ai ' + youthCount()}</small></div><div class="up-btn2 rp-btn" data-i="${i}">🔄 Înlocuiește<br><small>din colecție</small></div></div></div></div><p class="up-close">Atinge în afară ca să închizi</p>`;
  $('hmCard').classList.remove('hidden');
}
$('hmPitch').addEventListener('click', (e) => {          // atingi un card: il vezi mare, cu toate statisticile
  if (e.target.closest('.hm-form')) return openForm();
  if (e.target.closest('.hm-bench')) return openBench();
  const el = e.target.closest('.card'); if (!el) return;
  showCardBig(+el.dataset.i);
});
$('hmCard').addEventListener('click', (e) => {
  const b = e.target.closest('.up-btn'); if (b) { upgradePlayer(+b.dataset.i); return; }
  const tb = e.target.closest('.tr-btn'); if (tb) { trainPlayer(+tb.dataset.i); return; }
  const rb = e.target.closest('.rp-btn'); if (rb) { if (TEAMS[0].id !== prog.myClub) return toast('Jucătorii din colecție intră doar în echipa ta: ' + myTeamName() + ' ⭐', 3); $('hmCard').classList.add('hidden'); openCollection(+rb.dataset.i); return; }
  if (e.target.closest('.up-side') || e.target.closest('.card')) return;
  $('hmCard').classList.add('hidden');
});
$('hmPlay').addEventListener('click', () => openPlay());                                       // JOACĂ: Versus / Head-to-Head cu ligi
$('hmDaily').addEventListener('click', () => openDaily());
$('hmOvr').addEventListener('click', () => openBench());
$('hmMyTeam').addEventListener('click', () => { applyClubs([prog.myClub, clubIds[1] !== prog.myClub ? clubIds[1] : clubIds[0]]); renderHome(); toast('⭐ Joci cu echipa ta!', 2); });
$('hmTrain').addEventListener('click', () => { initAudio(); goFullscreen(); openTrain(); });   // antrenament: provocari + meci amical
$('hmPacks').addEventListener('click', () => openShop());
$('hmGems').addEventListener('click', () => openShop());
$('hmOnline').addEventListener('click', () => { initAudio(); showNetPanel(true); });
$('hm2p').addEventListener('click', () => { initAudio(); startMatch(2); });
$('hmSet').addEventListener('click', () => { $('home').classList.add('hidden'); $('menu').classList.remove('hidden'); });
$('setBack').addEventListener('click', () => showHome());
// prietenii pot instala jocul ca aplicatie (buton "Instaleaza") si il poti trimite cu un link
const GAME_URL = 'https://paulduna.github.io/joc-fotbal/';
const isApp = matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone;
let installEvt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; $('hmInstall').classList.remove('hidden'); });
window.addEventListener('appinstalled', () => { $('hmInstall').classList.add('hidden'); toast('📲 Aplicația Fotbal 3D e instalată! O găsești pe ecranul telefonului', 4); });
if (!isApp && /iPhone|iPad/.test(navigator.userAgent)) $('hmInstall').classList.remove('hidden');
$('hmInstall').addEventListener('click', async () => {
  if (installEvt) { installEvt.prompt(); try { await installEvt.userChoice; } catch (_) {} installEvt = null; $('hmInstall').classList.add('hidden'); }
  else toast('Pe iPhone: apasă butonul Partajează (pătratul cu săgeată), apoi „Adaugă pe ecranul principal”', 6);
});
$('hmShare').addEventListener('click', async () => {
  const data = { title: 'Fotbal 3D', text: 'Hai să jucăm Fotbal 3D! ⚽ Deschide link-ul și apasă „Instalează”:', url: GAME_URL };
  try { if (navigator.share) { await navigator.share(data); return; } } catch (_) { return; }
  try { await navigator.clipboard.writeText(GAME_URL); toast('🔗 Link copiat! Lipește-l prietenilor pe WhatsApp: ' + GAME_URL, 5); }
  catch (_) { toast('Trimite prietenilor link-ul: ' + GAME_URL, 6); }
});
// la gol: cardul marcatorului intra din dreapta, sta 3 secunde, apoi iese
let goalCardT = 0;
function showGoalCard(p) {
  const el = $('goalCard');
  el.innerHTML = '<div class="gc-t">⚽ GOOOL!</div>' + cardHTML(p.d, p.role, true);
  el.classList.remove('hidden', 'out'); void el.offsetWidth;
  clearTimeout(goalCardT);
  goalCardT = setTimeout(() => { el.classList.add('out'); goalCardT = setTimeout(() => el.classList.add('hidden'), 520); }, 3200);
}

// ---------- deblocarea echipelor: 5 victorii pe Normal/Greu cu o echipa dintr-o tara = urmatoarea echipa din tara ----------
// + gemuri 💎 (din provocari si meciuri vs AI) cu care cumperi pachete care deblocheaza echipe
const WINS_PER_UNLOCK = 5, WINS_PER_LEGEND = 10, PACK_PRICE = 3500, LEGEND_PACK_PRICE = 3500;
let prog = { wins: {}, total: 0, packs: [], gems: 500, session: {} };
try { const s = JSON.parse(localStorage.getItem('fotbal_prog') || 'null'); if (s && s.wins) prog = Object.assign(prog, s); } catch (_) {}
prog.packs = prog.packs || []; prog.session = prog.session || {}; if (typeof prog.gems !== 'number') prog.gems = 500;
const saveProg = () => { try { localStorage.setItem('fotbal_prog', JSON.stringify(prog)); } catch (_) {} };
const isLegends = (c) => c.id === 'leg';
const baseUnlocked = (c) => (isLegends(c) ? 0 : Math.min(3, c.clubs.length));   // la inceput: primele 3 echipe din fiecare tara
// pentru o tara: care echipe sunt deblocate (din victorii, in ordine, sau din pachete) si cate victorii mai trebuie
function lockInfo(c) {
  const fromWins = isLegends(c) ? Math.floor(prog.total / WINS_PER_LEGEND) : baseUnlocked(c) + Math.floor((prog.wins[c.id] || 0) / WINS_PER_UNLOCK);
  const info = {}; let rank = 0;
  for (const k of c.clubs) {
    if (prog.packs.includes(k.id)) { info[k.id] = { open: true }; continue; }
    const open = rank < fromWins;
    let need = 0;
    if (!open) need = isLegends(c) ? (rank + 1) * WINS_PER_LEGEND - prog.total : (rank - baseUnlocked(c) + 1) * WINS_PER_UNLOCK - (prog.wins[c.id] || 0);
    info[k.id] = { open, need }; rank++;
  }
  return info;
}
function isUnlocked(id) { const f = findClub(id); return !!f && lockInfo(f.country)[id].open; }
function winsNeeded(id) { const f = findClub(id); return f ? lockInfo(f.country)[id].need : 0; }
const lockedIn = (c) => c.clubs.filter((k) => !isUnlocked(k.id));
function recordWin() {                                    // apelat la victorie: numara si spune ce s-a deblocat
  const f = findClub(clubIds[0]); if (!f) return '';
  const leg = COUNTRIES.find(isLegends), before = new Set([...f.country.clubs, ...leg.clubs].filter((k) => isUnlocked(k.id)).map((k) => k.id));
  if (!isLegends(f.country)) prog.wins[f.country.id] = (prog.wins[f.country.id] || 0) + 1;
  prog.total++; saveProg();
  const news = [...f.country.clubs, ...leg.clubs].filter((k) => isUnlocked(k.id) && !before.has(k.id)).map((k) => k.name);
  if (news.length) { setTimeout(() => toast('🔓 Ai deblocat: ' + news.join(', ') + '!', 5), 2500); sfx.goal(); return '\n🔓 Echipă nouă deblocată: ' + news.join(', ') + '!'; }
  const nextLocked = f.country.clubs.find((k) => !isUnlocked(k.id));
  return nextLocked && !isLegends(f.country) ? '\n🏆 Încă ' + winsNeeded(nextLocked.id) + ' victorii pentru ' + nextLocked.name : '\n🏆 Victorie numărată!';
}
// gemuri
// ---------- bani 🪙: din meciuri, obiective zilnice, sezoane si vanzarea jucatorilor; se cheltuie in magazinul cu bani ----------
prog.coins = prog.coins || 0;
function addCoins(n, why) {
  prog.coins += n; saveProg(); updateGems();
  setTimeout(() => toast('🪙 +' + n.toLocaleString('ro-RO') + ' bani · ' + why, 3), 900);
}
const DAILY = [
  { k: 'win', n: 1, ic: '⚽', t: 'Câștigă un meci', rw: 800 },
  { k: 'goals', n: 5, ic: '🥅', t: 'Marchează 5 goluri', rw: 1000 },
  { k: 'win', n: 3, ic: '🏆', t: 'Câștigă 3 meciuri', rw: 2000 },
  { k: 'season', n: 1, ic: '🎟', t: 'Reușește un joc de sezon', rw: 600 },
  { k: 'train', n: 2, ic: '🏋', t: 'Reușește 2 provocări la Antrenament', rw: 500 },
];
function daily() { if (!prog.obj || prog.obj.date !== today()) prog.obj = { date: today(), got: [] }; return prog.obj; }
function dailyAdd(k, n = 1) {
  const d = daily(); d[k] = (d[k] || 0) + n; saveProg();
  if (DAILY.some((o, i) => o.k === k && !d.got.includes(i) && d[k] >= o.n && d[k] - n < o.n)) setTimeout(() => toast('🎯 Obiectiv reușit! Ia-ți banii din 🎯 Obiective', 3), 2000);
}
function openDaily() { renderDaily(); $('dailyPanel').classList.remove('hidden'); }
function renderDaily() {
  const d = daily();
  $('dyCoins').textContent = '🪙 ' + prog.coins.toLocaleString('ro-RO');
  $('dyList').innerHTML = DAILY.map((o, i) => {
    const v = Math.min(o.n, d[o.k] || 0), got = d.got.includes(i), ready = !got && v >= o.n;
    return `<div class="dy-item${got ? ' got' : ''}${ready ? ' ready' : ''}"><span class="ic">${o.k === 'season' ? S.ic : o.ic}</span><div class="dy-t"><b>${o.t}</b><div class="bar"><i style="width:${v / o.n * 100}%"></i></div><small>${v} / ${o.n}</small></div>
      ${got ? '<span class="dy-rw">✅</span>' : ready ? `<span class="dy-rw claim" data-i="${i}">🪙 Ia ${o.rw}</span>` : `<span class="dy-rw">🪙 ${o.rw}</span>`}</div>`;
  }).join('');
}
$('dyList').addEventListener('click', (e) => {
  const b = e.target.closest('.claim'); if (!b) return; const i = +b.dataset.i, d = daily(), o = DAILY[i];
  if (d.got.includes(i) || (d[o.k] || 0) < o.n) return;
  d.got.push(i); saveProg(); addCoins(o.rw, o.t); sfx.goal(); renderDaily();
});
$('dyBack').addEventListener('click', () => { $('dailyPanel').classList.add('hidden'); showHome(); });
// magazinul cu bani
const COIN_SHOP = {
  csPlayer: { price: 15000, buy: () => { const p = pickWeighted(80, packCap()), c = addToCollection(p); openPlayerReveal(p.country, p.club, cardD(c), p.role); } },
  csChamp: { price: 60000, buy: () => champCard() },
  csAcad: { price: 2500, buy: () => { addYouth(5); toast('🏋 +5 jucători de antrenament · ai ' + youthCount(), 3); } },
};
for (const id in COIN_SHOP) $(id).addEventListener('click', () => {
  const it = COIN_SHOP[id];
  if (prog.coins < it.price) return toast('Îți mai trebuie ' + (it.price - prog.coins).toLocaleString('ro-RO') + ' 🪙 · câștigă-i din meciuri și 🎯 Obiective', 3);
  prog.coins -= it.price; saveProg(); updateGems(); sfx.kick(0.4); it.buy();
});function updateGems() {
  document.querySelectorAll('.coins').forEach((el) => { el.textContent = '🪙 ' + (prog.coins || 0).toLocaleString('ro-RO'); });
  document.querySelectorAll('.gems').forEach((el) => { el.textContent = '💎 ' + prog.gems.toLocaleString('ro-RO'); });
  document.querySelectorAll('.orbs').forEach((el) => { el.innerHTML = '<i class="orb"></i> ' + (prog.orbs || 0).toLocaleString('ro-RO'); });
}
function addGems(n, why) {
  prog.gems += n; saveProg(); updateGems();
  setTimeout(() => toast('💎 +' + n + ' gemuri · ' + why, 3.2), 600);
}
// provocarile Versus AI: fiecare antrenament are o tinta; toate + o victorie = bonus
// recompensa: doar cand faci TOATE 4 provocarile + castigi meciul (Normal/Greu): 500 💎, +500 bonus pe Greu; de maxim 2 ori pe zi
const CHALLENGES = {
  sprint: { label: '🏃 Sprint', goal: 'sub 7,6 secunde' },
  fk: { label: '🎯 Lovituri libere', goal: 'minim 2 goluri din 5' },
  pen: { label: '⚽ Penalty-uri', goal: 'minim 3 goluri din 5' },
  pass: { label: '👟 Pase', goal: 'minim 6 pase corecte în 30 s' },
};
const SESSION_REWARD = 300, HARD_BONUS = 200, REWARDS_PER_DAY = 2;   // gemurile se castiga mai greu
const today = () => new Date().toLocaleDateString('sv');
function rewardsLeft() { if (!prog.daily || prog.daily.date !== today()) prog.daily = { date: today(), count: 0 }; return REWARDS_PER_DAY - prog.daily.count; }
function completeChallenge(key, ok) {
  if (!ok) return '\n❌ Ținta: ' + CHALLENGES[key].goal + ' · mai încearcă!';
  prog.session[key] = true; dailyAdd('train');
  const o = addOrbs(ORB_REWARD, key, CHALLENGES[key].label + ' reușit');
  checkSession();
  return '\n✅ Provocare reușită!' + o;
}
function checkSession() {
  const s = prog.session;
  if (Object.keys(CHALLENGES).every((k) => s[k]) && s.win) {
    const hard = !!s.hard; prog.session = {};
    if (rewardsLeft() > 0) {
      prog.daily.count++; saveProg();
      const n = SESSION_REWARD + (hard ? HARD_BONUS : 0);
      setTimeout(() => { addGems(n, 'toate provocările + victorie' + (hard ? ' pe Greu (bonus!)' : '') + ' 🏆'); sfx.goal(); }, 3000);
    } else { saveProg(); setTimeout(() => toast('Ai luat deja cele ' + REWARDS_PER_DAY + ' recompense de azi. Revino mâine! 🌙', 4), 3000); }
  } else saveProg();
}

// ---------- biluțe albastre 🔵 si imbunatatirea jucatorilor (6 niveluri, +2 la toate statisticile pe nivel) ----------
const UPG_COST = [100, 200, 300, 400, 500, 600], UPG_STEP = 2, ORB_REWARD = 25, ORB_WIN = [0, 50, 80], ORB_PER_DAY = 2;
prog.orbs = prog.orbs || 0; prog.upg = prog.upg || {};
const upgKey = (clubId, d) => (d.from || clubId) + ':' + d.name;   // nivelurile tin de jucator (clubul lui de origine)
function orbDayLeft(kind) { if (!prog.orbDay || prog.orbDay.date !== today()) prog.orbDay = { date: today() }; return ORB_PER_DAY - (prog.orbDay[kind] || 0); }
function addOrbs(n, kind, why) {                          // de maxim 2 ori pe zi pentru fiecare provocare / pentru meci
  if (orbDayLeft(kind) <= 0) return '';
  prog.orbDay[kind] = (prog.orbDay[kind] || 0) + 1; prog.orbs += n; saveProg(); updateGems();
  setTimeout(() => toast('🔵 +' + n + ' biluțe · ' + why, 3), 1400);
  return ' +' + n + ' 🔵';
}
function applyUpgrades(team) {                            // pune nivelurile salvate peste statisticile jucatorilor
  for (const d of [...team.players, ...team.bench]) {
    const lv = prog.upg[upgKey(team.id, d)] || 0; d.lvl = lv;
    if (lv) for (const s of ['spd', 'sho', 'pas', 'dri', 'def']) d[s] = Math.min(99, d[s] + lv * UPG_STEP);
    const tr = prog.train ? prog.train[upgKey(team.id, d)] || 0 : 0; d.train = tr;          // training: +1 la tot la fiecare 3 niveluri (max 30)
    if (tr) for (const s of ['spd', 'sho', 'pas', 'dri', 'def']) d[s] = Math.min(99, d[s] + Math.floor(tr / 3));
    const scd = (prog.sCards || []).find((x) => x.club === (d.from || team.id) && x.name === d.name);
    if (scd) { d.winter = scd.s; for (const s of ['spd', 'sho', 'pas', 'dri', 'def']) d[s] = Math.min(99, d[s] + 4); }
  }
  return team;
}
function upgradePlayer(i) {
  const team = TEAMS[0], d = team.players[i], key = upgKey(team.id, d), lv = prog.upg[key] || 0;
  if (lv >= UPG_COST.length) return toast('Jucătorul e deja la nivelul maxim ⭐', 2);
  const cost = UPG_COST[lv];
  if (prog.orbs < cost) return toast('Îți mai trebuie ' + (cost - prog.orbs) + ' 🔵 · câștigă-le la Antrenament!', 3);
  prog.orbs -= cost; prog.upg[key] = lv + 1; saveProg(); updateGems();
  applyClubs(clubIds); sfx.goal();
  toast('⬆ ' + d.name + ' a ajuns la nivelul ' + (lv + 1) + '! +' + UPG_STEP + ' la toate', 3);
  showCardBig(i);
}

// ---------- colectia de carduri: pachete de jucatori (80-95), cadou lunar, pachete de antrenament (50-70) si training (max 30) ----------
const PLAYER_PACK_PRICE = 3500, MONTH_GIFT = 10000, TRAIN_MAX = 30, GOLD_FROM = 93;
// nota maxima din pachete: 95 acum (decembrie 2026) si creste cu 3 la fiecare 3 luni (98 din martie 2027...)
function packCap() { const n = new Date(), months = (n.getFullYear() - 2026) * 12 + n.getMonth() - 11; return 95 + 3 * Math.floor(Math.max(0, months) / 3); }
// ---------- rezervele echipei tale: atingi o rezerva, apoi titularul pe care il inlocuieste ----------
let bnPick = null;
function teamOvr(t) { return Math.round(t.players.reduce((s, d, i) => s + cardOvr(d, curForm().s[i].r), 0) / 11); }
function openBench() {
  if (TEAMS[0].id !== prog.myClub) return toast('Rezervele le schimbi la echipa ta: ' + myTeamName() + ' ⭐', 3);
  bnPick = null; renderBench(); $('benchPanel').classList.remove('hidden');
}
function renderBench() {
  const t = TEAMS[0];
  $('bnOvr').innerHTML = 'OVR echipă <b>' + teamOvr(t) + '</b>';
  $('bnXI').innerHTML = t.players.map((d, i) => `<div class="bn-it${bnPick && bnPick.k === 'x' && bnPick.i === i ? ' sel' : ''}" data-k="x" data-i="${i}">${cardHTML(d, curForm().s[i].r, false, i).replace('class="card ', 'class="card cl-card ')}</div>`).join('');
  $('bnBench').innerHTML = t.bench.map((d, i) => { const r = d.gk ? 'G' : roleOf(d); return `<div class="bn-it${bnPick && bnPick.k === 'b' && bnPick.i === i ? ' sel' : ''}" data-k="b" data-i="${i}">${cardHTML(d, r).replace('class="card ', 'class="card cl-card ')}</div>`; }).join('');
}
$('benchPanel').addEventListener('click', (e) => {
  if (e.target.closest('#bnBack')) { $('benchPanel').classList.add('hidden'); showHome(); return; }
  const it = e.target.closest('.bn-it'); if (!it) return;
  const k = it.dataset.k, i = +it.dataset.i;
  if (!bnPick || bnPick.k === k) { bnPick = { k, i }; renderBench(); return toast(k === 'b' ? 'Acum atinge titularul pe care îl scoți' : 'Acum atinge rezerva care intră', 2); }
  const xi = k === 'x' ? i : bnPick.i, bi = k === 'b' ? i : bnPick.i, t = TEAMS[0], inD = t.bench[bi], outD = t.players[xi];
  if ((xi === 0) !== !!inD.gk) { bnPick = null; renderBench(); return toast('Portarul se schimbă doar cu un portar 🧤', 2.5); }
  const base = buildTeam(findClub(t.id).club), all = base.players.concat(base.bench);
  const lu = (prog.lineup && prog.lineup[t.id]) || [...Array(11).keys()];
  const idx = all.findIndex((d) => d.name === inD.name);
  if (idx < 0) { bnPick = null; return renderBench(); }
  lu[xi] = idx; prog.lineup = prog.lineup || {}; prog.lineup[t.id] = lu;
  if (prog.squad[t.id]) prog.squad[t.id][xi] = 0;            // cardul din colectie de pe acel loc iese
  saveProg(); applyClubs(clubIds); bnPick = null; renderBench(); sfx.kick(0.3);
  toast('🔄 ' + inD.name + ' intră în locul lui ' + outD.name, 2.5);
});// ---------- formatii: o formatie noua la fiecare 10 victorii (sau 10.000 💎); fiecare da un bonus echipei tale ----------
const FS = (r, pos, x, z) => ({ r, pos, x, z });
const FORMS = {
  '4-3-3': { n: 'Echilibrată', bonus: { spd: 1, sho: 1, pas: 1, dri: 1, def: 1 }, bt: '+1 la toate', s: [FS('G', 'GK', -50, 0), FS('D', 'RB', -30, 22), FS('D', 'CB', -34, 8), FS('D', 'CB', -34, -8), FS('D', 'LB', -30, -22), FS('M', 'CM', -8, 14), FS('M', 'CDM', -14, 0), FS('M', 'CM', -8, -14), FS('A', 'RW', 12, 24), FS('A', 'ST', 16, 0), FS('A', 'LW', 12, -24)] },
  '4-4-2': { n: 'Clasică', bonus: { pas: 3, def: 2 }, bt: '+3 PAS · +2 DEF', s: [FS('G', 'GK', -50, 0), FS('D', 'RB', -30, 22), FS('D', 'CB', -34, 8), FS('D', 'CB', -34, -8), FS('D', 'LB', -30, -22), FS('M', 'CM', -12, 8), FS('M', 'CM', -12, -8), FS('M', 'LM', -6, -23), FS('M', 'RM', -6, 23), FS('A', 'ST', 14, 5), FS('A', 'ST', 14, -6)] },
  '4-2-3-1': { n: 'Creativă', bonus: { sho: 2, dri: 3 }, bt: '+2 SHO · +3 DRI', s: [FS('G', 'GK', -50, 0), FS('D', 'RB', -30, 22), FS('D', 'CB', -34, 8), FS('D', 'CB', -34, -8), FS('D', 'LB', -30, -22), FS('M', 'CDM', -16, 7), FS('M', 'CDM', -16, -7), FS('M', 'CAM', 0, 0), FS('A', 'RW', 8, 22), FS('A', 'ST', 16, 0), FS('A', 'LW', 8, -22)] },
  '3-5-2': { n: 'Mijloc puternic', bonus: { pas: 3, dri: 3 }, bt: '+3 PAS · +3 DRI', s: [FS('G', 'GK', -50, 0), FS('D', 'CB', -34, 12), FS('D', 'CB', -36, 0), FS('D', 'CB', -34, -12), FS('M', 'LWB', -14, -26), FS('M', 'CM', -10, 9), FS('M', 'CDM', -18, 0), FS('M', 'CM', -10, -9), FS('M', 'RWB', -14, 26), FS('A', 'ST', 14, 5), FS('A', 'ST', 14, -6)] },
  '3-4-3': { n: 'Atac total', bonus: { spd: 3, sho: 4 }, bt: '+3 PAC · +4 SHO', s: [FS('G', 'GK', -50, 0), FS('D', 'CB', -34, 12), FS('D', 'CB', -36, 0), FS('D', 'CB', -34, -12), FS('M', 'LM', -8, -24), FS('M', 'CM', -10, 8), FS('M', 'CM', -10, -8), FS('M', 'RM', -8, 24), FS('A', 'RW', 12, 22), FS('A', 'ST', 16, 0), FS('A', 'LW', 12, -22)] },
  '5-3-2': { n: 'Zid de apărare', bonus: { def: 6, spd: 1 }, bt: '+6 DEF · +1 PAC', s: [FS('G', 'GK', -50, 0), FS('D', 'RWB', -26, 26), FS('D', 'CB', -34, 10), FS('D', 'CB', -36, 0), FS('D', 'LWB', -26, -26), FS('M', 'CM', -12, 12), FS('M', 'CDM', -16, 0), FS('M', 'CM', -12, -12), FS('D', 'CB', -34, -10), FS('A', 'ST', 14, 5), FS('A', 'ST', 14, -6)] },
  '4-1-4-1': { n: 'Control', bonus: { def: 3, pas: 2 }, bt: '+3 DEF · +2 PAS', s: [FS('G', 'GK', -50, 0), FS('D', 'RB', -30, 22), FS('D', 'CB', -34, 8), FS('D', 'CB', -34, -8), FS('D', 'LB', -30, -22), FS('M', 'CM', -8, 8), FS('M', 'CDM', -20, 0), FS('M', 'CM', -8, -8), FS('M', 'RM', -6, 23), FS('A', 'ST', 16, 0), FS('M', 'LM', -6, -23)] },
  '4-5-1': { n: 'Posesie', bonus: { pas: 4, spd: 1 }, bt: '+4 PAS · +1 PAC', s: [FS('G', 'GK', -50, 0), FS('D', 'RB', -30, 22), FS('D', 'CB', -34, 8), FS('D', 'CB', -34, -8), FS('D', 'LB', -30, -22), FS('M', 'CM', -10, 10), FS('M', 'CM', -12, 0), FS('M', 'CM', -10, -10), FS('M', 'RM', -6, 24), FS('A', 'ST', 16, 0), FS('M', 'LM', -6, -24)] },
  '4-1-2-1-2': { n: 'Romb', bonus: { pas: 2, dri: 2, sho: 2 }, bt: '+2 PAS · +2 DRI · +2 SHO', s: [FS('G', 'GK', -50, 0), FS('D', 'RB', -30, 22), FS('D', 'CB', -34, 8), FS('D', 'CB', -34, -8), FS('D', 'LB', -30, -22), FS('M', 'CM', -10, 12), FS('M', 'CDM', -20, 0), FS('M', 'CM', -10, -12), FS('M', 'CAM', 2, 0), FS('A', 'ST', 16, 5), FS('A', 'ST', 16, -6)] },
  '4-3-1-2': { n: 'Joc pe centru', bonus: { dri: 3, sho: 2 }, bt: '+3 DRI · +2 SHO', s: [FS('G', 'GK', -50, 0), FS('D', 'RB', -30, 22), FS('D', 'CB', -34, 8), FS('D', 'CB', -34, -8), FS('D', 'LB', -30, -22), FS('M', 'CM', -12, 12), FS('M', 'CM', -14, 0), FS('M', 'CM', -12, -12), FS('M', 'CAM', 2, 0), FS('A', 'ST', 16, 5), FS('A', 'ST', 16, -6)] },
  '4-3-2-1': { n: 'Bradul de Crăciun', bonus: { sho: 3, pas: 2 }, bt: '+3 SHO · +2 PAS', s: [FS('G', 'GK', -50, 0), FS('D', 'RB', -30, 22), FS('D', 'CB', -34, 8), FS('D', 'CB', -34, -8), FS('D', 'LB', -30, -22), FS('M', 'CM', -12, 12), FS('M', 'CDM', -16, 0), FS('M', 'CM', -12, -12), FS('A', 'CF', 6, 9), FS('A', 'ST', 16, 0), FS('A', 'CF', 6, -9)] },
  '4-2-2-2': { n: 'Pătratul', bonus: { dri: 2, pas: 2, def: 1 }, bt: '+2 DRI · +2 PAS · +1 DEF', s: [FS('G', 'GK', -50, 0), FS('D', 'RB', -30, 22), FS('D', 'CB', -34, 8), FS('D', 'CB', -34, -8), FS('D', 'LB', -30, -22), FS('M', 'CDM', -16, 8), FS('M', 'CDM', -16, -8), FS('M', 'CAM', 0, -14), FS('M', 'CAM', 0, 14), FS('A', 'ST', 16, 5), FS('A', 'ST', 16, -6)] },
  '4-2-4': { n: 'Asalt', bonus: { sho: 4, spd: 2 }, bt: '+4 SHO · +2 PAC', s: [FS('G', 'GK', -50, 0), FS('D', 'RB', -30, 22), FS('D', 'CB', -34, 8), FS('D', 'CB', -34, -8), FS('D', 'LB', -30, -22), FS('M', 'CM', -12, 8), FS('M', 'CM', -12, -8), FS('A', 'LW', 12, -24), FS('A', 'RW', 12, 24), FS('A', 'ST', 16, 5), FS('A', 'ST', 16, -6)] },
  '4-4-1-1': { n: 'Britanică', bonus: { def: 2, pas: 2, sho: 1 }, bt: '+2 DEF · +2 PAS · +1 SHO', s: [FS('G', 'GK', -50, 0), FS('D', 'RB', -30, 22), FS('D', 'CB', -34, 8), FS('D', 'CB', -34, -8), FS('D', 'LB', -30, -22), FS('M', 'CM', -12, 8), FS('M', 'CM', -12, -8), FS('M', 'LM', -6, -23), FS('M', 'RM', -6, 23), FS('A', 'ST', 16, 2), FS('A', 'CF', 5, -3)] },
  '4-6-0': { n: 'Fără atacant', bonus: { pas: 4, dri: 2 }, bt: '+4 PAS · +2 DRI', s: [FS('G', 'GK', -50, 0), FS('D', 'RB', -30, 22), FS('D', 'CB', -34, 8), FS('D', 'CB', -34, -8), FS('D', 'LB', -30, -22), FS('M', 'CM', -10, 9), FS('M', 'CDM', -16, 0), FS('M', 'CM', -10, -9), FS('M', 'RW', 4, 22), FS('M', 'CF', 6, 0), FS('M', 'LW', 4, -22)] },
  '3-4-1-2': { n: 'Fantezie', bonus: { dri: 3, sho: 2 }, bt: '+3 DRI · +2 SHO', s: [FS('G', 'GK', -50, 0), FS('D', 'CB', -34, 12), FS('D', 'CB', -36, 0), FS('D', 'CB', -34, -12), FS('M', 'LM', -8, -24), FS('M', 'CM', -12, 8), FS('M', 'CM', -12, -8), FS('M', 'CAM', 2, 0), FS('M', 'RM', -8, 24), FS('A', 'ST', 16, 5), FS('A', 'ST', 16, -6)] },
  '3-4-2-1': { n: 'Trei vârfuri', bonus: { sho: 3, dri: 2 }, bt: '+3 SHO · +2 DRI', s: [FS('G', 'GK', -50, 0), FS('D', 'CB', -34, 12), FS('D', 'CB', -36, 0), FS('D', 'CB', -34, -12), FS('M', 'LM', -8, -24), FS('M', 'CM', -12, 8), FS('M', 'CM', -12, -8), FS('A', 'CF', 6, -9), FS('M', 'RM', -8, 24), FS('A', 'ST', 16, 0), FS('A', 'CF', 6, 9)] },
  '3-1-4-2': { n: 'Italienească', bonus: { pas: 3, spd: 2 }, bt: '+3 PAS · +2 PAC', s: [FS('G', 'GK', -50, 0), FS('D', 'CB', -34, 12), FS('D', 'CB', -36, 0), FS('D', 'CB', -34, -12), FS('M', 'LM', -6, -24), FS('M', 'CM', -10, 9), FS('M', 'CDM', -20, 0), FS('M', 'CM', -10, -9), FS('M', 'RM', -6, 24), FS('A', 'ST', 16, 5), FS('A', 'ST', 16, -6)] },
  '5-4-1': { n: 'Autobuzul', bonus: { def: 7 }, bt: '+7 DEF', s: [FS('G', 'GK', -50, 0), FS('D', 'RWB', -26, 26), FS('D', 'CB', -34, 10), FS('D', 'CB', -36, 0), FS('D', 'LWB', -26, -26), FS('M', 'CM', -12, 8), FS('M', 'CM', -12, -8), FS('M', 'LM', -6, -22), FS('D', 'CB', -34, -10), FS('A', 'ST', 16, 0), FS('M', 'RM', -6, 22)] },
  '5-2-3': { n: 'Contraatac', bonus: { def: 4, spd: 2 }, bt: '+4 DEF · +2 PAC', s: [FS('G', 'GK', -50, 0), FS('D', 'RWB', -26, 26), FS('D', 'CB', -34, 10), FS('D', 'CB', -36, 0), FS('D', 'LWB', -26, -26), FS('D', 'CB', -34, -10), FS('M', 'CM', -14, 7), FS('M', 'CM', -14, -7), FS('A', 'RW', 12, 22), FS('A', 'ST', 16, 0), FS('A', 'LW', 12, -22)] },
  'WM 3-2-2-3': { n: 'WM (1930)', bonus: { sho: 3, pas: 2, dri: 1 }, bt: '+3 SHO · +2 PAS · +1 DRI', s: [FS('G', 'GK', -50, 0), FS('D', 'CB', -32, 14), FS('D', 'CB', -36, 0), FS('D', 'CB', -32, -14), FS('M', 'CDM', -18, -9), FS('M', 'CDM', -18, 9), FS('M', 'CAM', -2, -9), FS('M', 'CAM', -2, 9), FS('A', 'RW', 12, 22), FS('A', 'ST', 16, 0), FS('A', 'LW', 12, -22)] },
  '2-3-5': { n: 'Piramida (1900)', bonus: { sho: 5, spd: 2 }, bt: '+5 SHO · +2 PAC', s: [FS('G', 'GK', -50, 0), FS('D', 'CB', -34, 9), FS('D', 'CB', -34, -9), FS('M', 'RM', -14, 18), FS('M', 'LM', -14, -18), FS('M', 'CM', -16, 0), FS('A', 'CF', 12, 10), FS('A', 'CF', 12, -10), FS('A', 'RW', 10, 24), FS('A', 'ST', 16, 0), FS('A', 'LW', 10, -24)] },};
const FORM_ORDER = ['4-3-3', '4-4-2', '4-2-3-1', '3-5-2', '3-4-3', '5-3-2', '4-1-4-1', '4-5-1', '4-1-2-1-2', '4-3-1-2', '4-3-2-1', '4-2-2-2', '4-2-4', '4-4-1-1', '4-6-0', '3-4-1-2', '3-4-2-1', '3-1-4-2', '5-4-1', '5-2-3', 'WM 3-2-2-3', '2-3-5'], FORM_PRICE = 10000, FORM_WINS = 10;
prog.forms = prog.forms || ['4-3-3']; prog.form = FORMS[prog.form] ? prog.form : '4-3-3'; prog.formWins = prog.formWins || 0;
const curForm = () => FORMS[prog.form];
function applyForm() { const F = curForm(); squad[0].forEach((p, i) => { const s = F.s[i]; p.role = s.r; p.hx = s.x; p.hz = s.z; }); }
function formBonus(team) { const b = curForm().bonus; team.players.forEach((d, i) => { if (i === 0) return; for (const k in b) d[k] = Math.min(99, d[k] + b[k]); }); return team; }
function formWin() {                                      // o victorie in plus; la fiecare 10 -> formatie noua gratis
  prog.formWins++; saveProg();
  if (prog.formWins % FORM_WINS) return '';
  const nx = FORM_ORDER.find((k) => !prog.forms.includes(k)); if (!nx) return '';
  prog.forms.push(nx); saveProg(); setTimeout(() => toast('📋 Formație nouă deblocată: ' + nx + ' (' + FORMS[nx].n + ')!', 4), 2500);
  return '\n📋 Formație nouă: ' + nx + '!';
}
function openForm() { renderForm(); $('formPanel').classList.remove('hidden'); }
function renderForm() {
  const left = FORM_WINS - (prog.formWins % FORM_WINS);
  $('fmInfo').textContent = '🏆 Următoarea formație gratis peste ' + left + (left === 1 ? ' victorie' : ' victorii');
  $('fmList').innerHTML = FORM_ORDER.map((k) => {
    const F = FORMS[k], have = prog.forms.includes(k), on = prog.form === k;
    const dots = F.s.map((s) => `<i class="${s.r}" style="left:${50 + s.z / 30 * 40}%;top:${88 - (s.x + 50) / 66 * 76}%"></i>`).join('');
    return `<div class="fm-item${on ? ' on' : ''}${have ? '' : ' lock'}" data-f="${k}"><div class="fm-pitch">${dots}</div><b>${k}</b><small>${F.n}</small><span class="fm-bt">${F.bt}</span>
      <span class="fm-act">${on ? '✅ Activă' : have ? '▶ Alege' : '🔒 ' + FORM_PRICE.toLocaleString('ro-RO') + ' 💎'}</span></div>`;
  }).join('');
}
$('fmList').addEventListener('click', (e) => {
  const it = e.target.closest('.fm-item'); if (!it) return; const k = it.dataset.f;
  if (!prog.forms.includes(k)) {
    if (prog.gems < FORM_PRICE) return toast('Îți mai trebuie ' + (FORM_PRICE - prog.gems).toLocaleString('ro-RO') + ' 💎 · sau câștigă meciuri', 3);
    prog.gems -= FORM_PRICE; prog.forms.push(k); updateGems(); sfx.goal(); toast('🔓 Ai deblocat formația ' + k + '!', 3);
  }
  prog.form = k; saveProg(); applyClubs(clubIds); renderForm(); renderHome();
});
$('fmBack').addEventListener('click', () => $('formPanel').classList.add('hidden'));prog.coll = prog.coll || []; prog.squad = prog.squad || {}; prog.train = prog.train || {}; prog.uid = prog.uid || 1;
// ---------- JOACĂ: ligi cu steluțe (Versus = 1 min 30 s, Head-to-Head = meci de 90 de minute) ----------
// Câștigi = +1 steluță; 3 steluțe = treci la etapa următoare (Etapa 5 -> ... -> Etapa 1 -> liga următoare).
// Pierzi = -1 steluță. Până la World Class inclusiv te apără întâi cele 5 steluțe protectoare.
const DIVS = [
  { n: 'Slab', c: '#8d96a0', st: 1 }, { n: 'Mediu', c: '#4cd964', st: 2 }, { n: 'Semi-Pro', c: '#cd7f32', st: 3 }, { n: 'Pro', c: '#dfe6ee', st: 4 },
  { n: 'World Class', c: '#3b8bff', st: 5 }, { n: 'Legendary', c: '#c38fe6', st: 5 }, { n: 'FC Champion', c: '#ffcf3a', st: 0 },
];
const CHAMP = DIVS.length - 1, SHIELD_TOP = 4, RANK_DIFF = [0, 0, 1, 1, 1, 2, 2];
const RANK_MODES = { vs: { n: 'Versus', ic: '⚔️', t: '1 min 30 s' }, h2h: { n: 'Head-to-Head', ic: '🏟', t: 'meci de 90 de minute' } };
prog.rank = prog.rank || {};
for (const k in RANK_MODES) prog.rank[k] = prog.rank[k] || { div: 0, stage: DIVS[0].st, stars: 0, shields: 5, champ: 0 };
let rankPending = null;
const stars3 = (n) => '⭐'.repeat(n) + '⚪'.repeat(3 - n);
function divLine(r) { return r.div === CHAMP ? '🏆 FC Champion · ' + (r.champ % 10) + '/10 victorii' : DIVS[r.div].n + ' · Etapa ' + r.stage + ' ' + stars3(r.stars); }
// premii in JOACĂ: la fiecare etapa urcata, mai mari la liga noua, foarte mare la FC Champion
function rankReward(r, newDiv) {
  const k = r.div + 1, out = [];
  let gems, orbs, youth;
  if (r.div === CHAMP) { gems = 20000; orbs = 1000; youth = 1000; }
  else if (newDiv) { gems = 2000; orbs = 1400; youth = 10; }          // liga noua: dublu
  else { gems = 1000; orbs = 700; youth = 5; }                         // fiecare etapa trecuta: 1.000 gemuri + 700 rank-up
  prog.gems += gems; prog.orbs = (prog.orbs || 0) + orbs; addYouth(youth); saveProg(); updateGems();
  out.push('💎 ' + gems.toLocaleString('ro-RO'), '🔵 ' + orbs.toLocaleString('ro-RO') + ' rank-up', '🏋 ' + youth.toLocaleString('ro-RO') + ' jucători de antrenament');
  if (newDiv && r.div >= 4) { prog.champGift = (prog.champGift || 0) + 1; out.push('🏆 un jucător Campion'); }   // World Class, Legendary, FC Champion
  return '\n🎁 Premiu: ' + out.join(' · ');
}function rankResult(mode, won) {                          // aplica rezultatul meciului si spune ce s-a intamplat
  const r = prog.rank[mode]; if (!r) return '';
  let t;
  if (r.div === CHAMP) {
    if (won) { r.champ++; t = '⭐ Victorie la FC Champion!'; if (r.champ % 10 === 0) { prog.champGift = (prog.champGift || 0) + 1; t += '\n🎁 10 victorii: primești un jucător Campion!'; } }
    else t = 'Ai pierdut, dar la FC Champion nu pierzi nimic';
  } else if (won) {
    r.stars++; t = '⭐ +1 steluță';
    if (r.stars >= 3) {
      r.stars = 0;
      if (r.stage > 1) { r.stage--; t = '🎉 Ai trecut la Etapa ' + r.stage + '!' + rankReward(r, false); }
      else { r.div++; r.stage = DIVS[r.div].st; t = '🎉🎉 Ai urcat în ' + DIVS[r.div].n + '!' + rankReward(r, true); }
      sfx.goal();
    }
  } else if (r.div <= SHIELD_TOP && r.shields > 0) { r.shields--; t = '🛡 O steluță protectoare te-a salvat (mai ai ' + r.shields + ')'; }
  else if (r.stars > 0) { r.stars--; t = '💔 −1 steluță'; }
  else if (r.stage < DIVS[r.div].st) { r.stage++; r.stars = 2; t = '💔 Ai coborât la Etapa ' + r.stage; }
  else t = '💔 Ai pierdut (ești la începutul ligii, nu cobori)';
  saveProg();
  return '\n' + RANK_MODES[mode].ic + ' ' + RANK_MODES[mode].n + ': ' + t + '\n' + divLine(r);
}
function rankOpponent(div) {                              // adversar pe masura ligii: echipe slabe jos, cele mai tari sus
  const all = COUNTRIES.flatMap((c) => c.clubs).filter((k) => k.id !== prog.myClub && k.id !== 'legch').sort((a, b) => clubRating(a) - clubRating(b));
  const mid = Math.round(div / CHAMP * (all.length - 1)), i = clamp(mid + Math.floor(Math.random() * 7) - 3, 0, all.length - 1);
  return all[i].id;
}
function startRanked(mode) {
  const r = prog.rank[mode];
  $('playPanel').classList.add('hidden');
  applyClubs([prog.myClub, rankOpponent(r.div)]);              // in JOACĂ joci mereu cu echipa ta
  game.rankDiff = RANK_DIFF[r.div]; rankPending = mode;
  goFullscreen(); startMatch(1);
  setTimeout(() => toast(RANK_MODES[mode].ic + ' ' + RANK_MODES[mode].n + ' · ' + divLine(r), 3), 600);
}
function giveChampGift() { prog.champGift--; saveProg(); addCoins(5000, 'premiu FC Champion'); champCard(); }
function champCard() {                                   // un jucator campion (mai des cei mai slabi)
  const pool = cardPool().filter((p) => p.club === 'legch'), lo = Math.min(...pool.map((p) => p.ovr));
  const w = pool.map((p) => Math.exp(-(p.ovr - lo) / 4)), sum = w.reduce((a, b) => a + b, 0);
  let x = Math.random() * sum, p = pool[0]; for (let i = 0; i < pool.length; i++) { x -= w[i]; if (x <= 0) { p = pool[i]; break; } }
  const c = addToCollection(p);
  openPlayerReveal(p.country, p.club, cardD(c), p.role);
}
function openPlay() {
  initAudio(); renderPlay(); $('playPanel').classList.remove('hidden');
}
function renderPlay() {
  $('plModes').innerHTML = Object.entries(RANK_MODES).map(([k, m]) => {
    const r = prog.rank[k], D = DIVS[r.div];
    const steps = r.div === CHAMP ? `<div class="pl-champ">🏆 ${r.champ % 10} / 10 victorii până la următorul premiu<br><small>premiu: un jucător Campion (Mascherano, Puyol, Pirlo...) + 5.000 🪙</small></div>`
      : `<div class="pl-stage">Etapa ${r.stage} <span class="pl-stars">${[0, 1, 2].map((i) => `<i class="${i < r.stars ? 'on' : ''}">★</i>`).join('')}</span></div><div class="pl-steps">${Array.from({ length: D.st }, (_, i) => D.st - i).map((s) => `<i class="${s > r.stage ? 'ok' : s === r.stage ? 'now' : ''}">${s}</i>`).join('')}</div>`
        + (r.div <= SHIELD_TOP ? `<div class="pl-shield">🛡 ${r.shields} steluțe protectoare</div>` : '<div class="pl-shield red">⚠ Aici dacă pierzi, pierzi o steluță</div>');
    return `<div class="pl-mode" style="--dc:${D.c}"><div class="pl-head">${m.ic} <b>${m.n.toUpperCase()}</b><small>${m.t}</small></div>
      <div class="pl-div">${D.n}</div>${steps}
      <div class="pl-btns"><div class="up-btn pl-ai" data-m="${k}">🤖 Joacă vs AI</div><div class="hm-btn pl-fr" data-m="${k}">🌐 Cu prietenul</div></div></div>`;
  }).join('');
  $('plLadder').innerHTML = DIVS.map((d) => `<span style="--dc:${d.c}">${d.n}</span>`).join('<b>›</b>');
}
$('plModes').addEventListener('click', (e) => {
  const a = e.target.closest('.pl-ai'); if (a) return startRanked(a.dataset.m);
  const f = e.target.closest('.pl-fr'); if (f) { $('playPanel').classList.add('hidden'); rankPending = f.dataset.m; showNetPanel(true); toast(RANK_MODES[f.dataset.m].ic + ' ' + RANK_MODES[f.dataset.m].n + ' cu prietenul: creează jocul sau intră la el', 4); }
});
$('plBack').addEventListener('click', () => $('playPanel').classList.add('hidden'));
function roleOf(d) {                                      // postul unei rezerve, dupa statistici
  if (d.gk) return 'G';
  if (d.def >= 78 && d.sho < 72) return 'D';
  if (d.sho >= 80 && d.def < 62) return 'A';
  return 'M';
}
let POOL = null;
function cardPool() {                                     // toti jucatorii adevarati din toate echipele, cu nota lor
  if (POOL) return POOL; POOL = [];
  for (const c of COUNTRIES) for (const k of c.clubs) {
    const t = buildTeam(k);
    t.players.forEach((d, i) => POOL.push({ club: k.id, slot: 'x' + i, role: FORMATION[i].role, ovr: cardOvr(d, FORMATION[i].role), country: c, d }));
    t.bench.forEach((d, i) => { const r = roleOf(d); POOL.push({ club: k.id, slot: 'b' + i, role: r, ovr: cardOvr(d, r), country: c, d }); });
  }
  return POOL;
}
function cardD(c) {                                       // jucatorul (statisticile) dintr-un card din colectie
  if (c.fod) return Object.assign({}, c.fod);
  const k = findClub(c.club); if (!k) return null;
  const t = buildTeam(k.club), i = +c.slot.slice(1), d = c.slot[0] === 'x' ? t.players[i] : t.bench[i];
  return c.ver && d ? boostD(d, c.ver) : d;                // versiune de sezon: mai puternica
}
function applySquad(team) {                               // pune in echipa cardurile alese din colectie
  const lu = team.id === prog.myClub && prog.lineup && prog.lineup[team.id];   // titularii alesi de tine dintre rezerve
  if (lu && lu.length === 11) { const all = team.players.concat(team.bench); team.players = lu.map((i) => all[i]); team.bench = all.filter((_, i) => !lu.includes(i)); }
  const sq = team.id === prog.myClub && prog.squad[team.id]; if (!sq) return team;   // cardurile din colectie intra doar in echipa ta
  sq.forEach((uid, i) => { const c = uid && prog.coll.find((x) => x.uid === uid); const d = c && cardD(c); if (d) team.players[i] = d; });
  return team;
}
function pickWeighted(lo, hi) {                           // 80+ des, 90+ rar
  const pool = cardPool().filter((p) => p.ovr >= lo && p.ovr <= hi && p.club !== 'legch');   // Campionii FC vin doar ca premiu
  const w = pool.map((p) => Math.exp(-(p.ovr - lo) / 3.5)), sum = w.reduce((a, b) => a + b, 0);
  let r = Math.random() * sum; for (let i = 0; i < pool.length; i++) { r -= w[i]; if (r <= 0) return pool[i]; }
  return pool[pool.length - 1];
}
const FIRST = ['Andrei', 'Mihai', 'Alex', 'Ionuț', 'Vlad', 'Darius', 'Robert', 'Rareș', 'Tudor', 'Matei', 'David', 'Luca', 'Sebi', 'Cristi'];
const LAST = ['Popa', 'Ionescu', 'Stan', 'Dumitru', 'Marin', 'Toma', 'Neagu', 'Dinu', 'Lungu', 'Barbu', 'Moldovan', 'Rusu'];
function academyCard() {                                  // tanar de la academie (nume inventat), nota 50-70: bun pentru training
  const target = 50 + Math.floor(Math.random() * 21), role = ['D', 'M', 'A', 'M', 'D', 'A'][Math.floor(Math.random() * 6)];
  const v = () => Math.max(35, Math.min(80, target + Math.round((Math.random() - 0.5) * 14)));
  const d = { name: FIRST[Math.floor(Math.random() * FIRST.length)] + ' ' + LAST[Math.floor(Math.random() * LAST.length)], num: 30 + Math.floor(Math.random() * 60), spd: v(), sho: v(), pas: v(), dri: v(), def: v(), t: Math.floor(Math.random() * 3), from: 'acad' + prog.uid };
  return { uid: prog.uid++, fod: d, role, ovr: cardOvr(d, role), academy: true };
}
function addToCollection(entry) { const c = entry.fod ? entry : { uid: prog.uid++, club: entry.club, slot: entry.slot, role: entry.role, ovr: entry.ovr }; if (entry.ver) c.ver = entry.ver; prog.coll.push(c); saveProg(); return c; }
function buyPlayerPack() {
  if (prog.gems < PLAYER_PACK_PRICE) return toast('Îți mai trebuie ' + (PLAYER_PACK_PRICE - prog.gems).toLocaleString('ro-RO') + ' 💎', 3);
  prog.gems -= PLAYER_PACK_PRICE; updateGems();
  const got = [0, 1, 2].map(() => { const p = pickWeighted(80, packCap()), c = addToCollection(p); return { country: p.country, club: p.club, d: cardD(c), role: p.role }; });
  openPackReveal(got);                                    // 3 jucatori intr-un pachet
}
function giveAcademyPack() { const c = academyCard(); prog.coll.push(c); saveProg(); return c; }
// training: folosesti un tanar de la academie (cel mai slab) ca sa cresti un jucator din echipa
// training: pentru fiecare nivel folosesti jucatori slabi (de antrenament): nivelurile 1-10 = 5, 11-20 = 7, 21-30 = 10
const trainCost = (lv) => (lv < 10 ? 5 : lv < 20 ? 7 : 10);
function youthFree() { const inSquad = new Set(prog.squad[prog.myClub] || []); return prog.coll.filter((c) => c.academy && !inSquad.has(c.uid)); }
const youthCount = () => (prog.youth || 0) + youthFree().length;
function addYouth(n) { prog.youth = (prog.youth || 0) + n; saveProg(); }
function trainPlayer(i) {
  const d = TEAMS[0].players[i], key = upgKey(TEAMS[0].id, d), lv = prog.train[key] || 0, need = trainCost(lv);
  if (lv >= TRAIN_MAX) return toast('Trainingul e deja la maxim (' + TRAIN_MAX + ') 💪', 2);
  if (youthCount() < need) return toast('Îți trebuie ' + need + ' jucători de antrenament (ai ' + youthCount() + '). Îi primești când câștigi meciuri și urci etape! 🏋', 3.5);
  let left = need; const fromTok = Math.min(prog.youth || 0, left); prog.youth = (prog.youth || 0) - fromTok; left -= fromTok;
  if (left > 0) { const use = new Set(youthFree().sort((a, b) => a.ovr - b.ovr).slice(0, left)); prog.coll = prog.coll.filter((c) => !use.has(c)); }
  prog.train[key] = lv + 1; saveProg();
  applyClubs(clubIds); sfx.kick(0.4);
  toast('🏋 ' + d.name + ': training ' + prog.train[key] + '/' + TRAIN_MAX + ' (au ajutat ' + need + ' jucători slabi)', 3);
  showCardBig(i);
}// inlocuirea unui jucator din echipa cu un card din colectie
let collSlot = null;
// vanzarea jucatorilor de care nu ai nevoie: primesti gemuri dupa nota (indexul de preturi)
const SELL_INDEX = { 80: 700, 81: 800, 82: 900, 83: 1000, 84: 1200, 85: 1500, 86: 1800, 87: 2200, 88: 2600, 89: 3100, 90: 3700, 91: 4400, 92: 5200, 93: 6500, 94: 8000, 95: 10000 };
function sellPrice(c) {                                   // in bani 🪙
  if (c.academy) return 100 + Math.max(0, c.ovr - 50) * 10;          // tinerii de la academie: 100-300
  if (c.ovr < 80) return 500;
  return SELL_INDEX[c.ovr] || 10000 + (c.ovr - 95) * 2000;
}
const usedUids = () => new Set((prog.squad[prog.myClub] || []).filter(Boolean));   // cei din echipele tale nu se pot vinde
let sellPick = null;
function openSell() {
  collSlot = 'sell'; sellPick = null;
  const used = usedUids(), list = prog.coll.filter((c) => !used.has(c.uid)).sort((a, b) => b.ovr - a.ovr);
  $('clTitle').textContent = '💰 Vinde jucători (' + list.length + ')';
  $('clIndex').innerHTML = '<b>📈 Index prețuri:</b> ' + [80, 83, 85, 88, 90, 92, 93, 95].map((o) => `<span class="${o >= GOLD_FROM ? 'g' : ''}">${o} = ${SELL_INDEX[o].toLocaleString('ro-RO')} 🪙</span>`).join('') + '<span>tineri academie = 100–300 🪙</span>';
  $('clIndex').classList.remove('hidden');
  $('clGrid').innerHTML = list.length ? list.map((c) => { const d = cardD(c); return d ? `<div class="cl-item sell" data-u="${c.uid}">${cardHTML(d, c.role).replace('class="card ', 'class="card cl-card ')}<small class="price">💰 ${sellPrice(c).toLocaleString('ro-RO')} 🪙</small></div>` : ''; }).join('')
    : '<p>Nu ai jucători de vândut. Cei din echipa ta nu se pot vinde — scoate-i întâi din echipă.</p>';
  $('collPanel').classList.remove('hidden');
}
function sellCard(el) {
  const uid = +el.dataset.u, c = prog.coll.find((x) => x.uid === uid); if (!c) return;
  if (sellPick !== uid) {                                  // prima atingere: intreaba; a doua: vinde
    sellPick = uid; document.querySelectorAll('.cl-item.sell').forEach((x) => x.classList.remove('ask'));
    el.classList.add('ask'); el.querySelector('.price').textContent = 'Atinge iar ca să vinzi · ' + sellPrice(c).toLocaleString('ro-RO') + ' 🪙'; return;
  }
  const d = cardD(c), p = sellPrice(c);
  prog.coll = prog.coll.filter((x) => x !== c); saveProg(); addCoins(p, 'vândut ' + (d ? d.name : 'jucător'));
  sfx.kick(0.4); toast('💰 Ai vândut pe ' + (d ? d.name : 'jucător') + ' pentru ' + p.toLocaleString('ro-RO') + ' 🪙', 2.5);
  openSell();
}function openCollection(slot) {
  $('clIndex').classList.add('hidden');
  collSlot = slot; const sq = new Set(prog.squad[TEAMS[0].id] || []);
  const role = slot == null ? null : curForm().s[slot].r;
  let list = prog.coll.filter((c) => !sq.has(c.uid));
  if (role === 'G') list = list.filter((c) => c.role === 'G'); else if (role) list = list.filter((c) => c.role !== 'G');
  list.sort((a, b) => b.ovr - a.ovr);
  const orig = slot != null ? `<div class="cl-item" data-u="orig"><b>↩ Jucătorul original</b><small>${findClub(TEAMS[0].id).club.xi[slot].split(',')[0]}</small></div>` : '';
  $('clTitle').textContent = slot == null ? '🗂 Colecția mea (' + prog.coll.length + ' carduri)' : '🔄 Alege cine intră ca ' + POS_FULL[curForm().s[slot].pos] + ' (' + curForm().s[slot].pos + ')';
  $('clGrid').innerHTML = orig + (list.length ? list.map((c) => { const d = cardD(c); return d ? `<div class="cl-item" data-u="${c.uid}">${cardHTML(d, c.role).replace('class="card ', 'class="card cl-card ')}${c.academy ? '<small>academie · bun pentru training</small>' : ''}</div>` : ''; }).join('') : '<p>Nu ai încă alte carduri. Cumpără pachete din 🛒 Shop sau câștigă meciuri!</p>');
  $('collPanel').classList.remove('hidden');
}
$('collPanel').addEventListener('click', (e) => {
  if (e.target.closest('#clBack')) { $('collPanel').classList.add('hidden'); if (collSlot === 'sell') openShop(); return; }
  const it = e.target.closest('.cl-item'); if (!it || collSlot == null) return;
  if (collSlot === 'sell') return sellCard(it);
  const id = TEAMS[0].id, sq = prog.squad[id] || (prog.squad[id] = new Array(11).fill(0));
  sq[collSlot] = it.dataset.u === 'orig' ? 0 : +it.dataset.u; saveProg();
  $('collPanel').classList.add('hidden'); applyClubs(clubIds); showHome(); showCardBig(collSlot);
  toast('🔄 ' + TEAMS[0].players[collSlot].name + ' intră în echipă!', 2.5);
});
// cadoul lunar: 10.000 💎 o data pe luna
function checkMonthGift() {
  if (!prog.onboarded) return;                            // intai isi alege echipa
  if ([...new URLSearchParams(location.search).keys()].some((k) => !['touch', 'night', 'season', 'gift'].includes(k))) return;   // nu la teste
  const m = new Date().toISOString().slice(0, 7);
  if (prog.giftMonth === m) return;
  $('giftModal').classList.remove('hidden');
  $('giftOk').onclick = () => { prog.giftMonth = m; saveProg(); addGems(MONTH_GIFT, 'cadou lunar 🎁'); $('giftModal').classList.add('hidden'); sfx.goal(); };
}
// pachetul care se schimba la fiecare 2 saptamani (din doua in doua: All-Time cu legende)
const PACK_ROT = [
  { ic: '⭐', n: 'All-Time Legends', clubs: ['legw', 'legro'] }, { ic: '🇪🇸', n: 'La Liga', countries: ['es'] },
  { ic: '⭐', n: 'All-Time Legends', clubs: ['legw', 'legro'] }, { ic: '🏴', n: 'Premier League', countries: ['en'] },
  { ic: '⭐', n: 'All-Time Legends', clubs: ['legw', 'legro'] }, { ic: '🇮🇹', n: 'Serie A', countries: ['it'] },
  { ic: '⭐', n: 'All-Time Legends', clubs: ['legw', 'legro'] }, { ic: '🇩🇪', n: 'Bundesliga', countries: ['de'] },
  { ic: '⭐', n: 'All-Time Legends', clubs: ['legw', 'legro'] }, { ic: '🇫🇷', n: 'Ligue 1', countries: ['fr'] },
  { ic: '⭐', n: 'All-Time Legends', clubs: ['legw', 'legro'] }, { ic: '🌍', n: 'Restul lumii', countries: ['pt', 'nl', 'tr', 'sa', 'us', 'br', 'ar', 'ro'] },
];
const ROT_DAYS = 14, ROT_START = Date.UTC(2026, 10, 23);
function packRot() {
  if (ROM_EVENT) return { ic: '🇷🇴', n: 'Legendele României', rom: true, left: romDaysLeft() };   // de Ziua României: pachetul cu români
  const el = (Date.now() - ROT_START) / 864e5, n = Math.floor(el / ROT_DAYS);
  return Object.assign({ left: Math.max(1, Math.ceil(ROT_DAYS - (el - n * ROT_DAYS))) }, PACK_ROT[((n % PACK_ROT.length) + PACK_ROT.length) % PACK_ROT.length]);
}
const ROT_COINS = 18000; let ROT_GEMS = 3500;   // Pachetul Romaniei: 5.000
function rotCard() {
  const r = packRot(), lo = 80, hi = Math.max(packCap(), 95);
  const pool = cardPool().filter((p) => p.ovr >= lo && p.ovr <= hi && (r.rom ? isRomanian(p) : r.clubs ? r.clubs.includes(p.club) : r.countries.includes(p.country.id)));
  const w = pool.map((p) => Math.exp(-(p.ovr - lo) / 3.5)), sum = w.reduce((a, b) => a + b, 0);
  let x = Math.random() * sum, p = pool[pool.length - 1]; for (let i = 0; i < pool.length; i++) { x -= w[i]; if (x <= 0) { p = pool[i]; break; } }
  const c = addToCollection(p); openPlayerReveal(p.country, p.club, cardD(c), p.role);
}
function buyRot(coins) {
  ROT_GEMS = packRot().rom ? 5000 : 3500;
  if (coins ? prog.coins < ROT_COINS : prog.gems < ROT_GEMS) return toast('Îți mai trebuie ' + (coins ? (ROT_COINS - prog.coins).toLocaleString('ro-RO') + ' 🪙' : (ROT_GEMS - prog.gems).toLocaleString('ro-RO') + ' 💎'), 3);
  if (coins) prog.coins -= ROT_COINS; else prog.gems -= ROT_GEMS;
  saveProg(); updateGems(); rotCard();
}
// ---------- piata de jucatori: lista mare + cautare dupa nume, OVR, sezon, tara; cumperi cu bani 🪙 ----------
// fiecare sezon are versiuni speciale ale jucatorilor (mai puternice); jucatorul apare o data pentru fiecare versiune
const VER_BOOST = 4;
function verList() {
  const v = [{ id: S.id, n: S.name, ic: S.ic, ok: (p) => p.ovr >= 84 }];
  if (ROM_EVENT) v.push({ id: 'ro', n: 'Ziua României', ic: '🇷🇴', ok: isRomanian });
  return v;
}
function boostD(d, ver) { const x = Object.assign({}, d); for (const s of ['spd', 'sho', 'pas', 'dri', 'def']) x[s] = Math.min(99, x[s] + VER_BOOST); x.winter = ver; return x; }
let MK_ALL = null;
function mkAll() {                                        // toti jucatorii de pe piata, cu versiunile lor
  if (MK_ALL) return MK_ALL; MK_ALL = [];
  for (const p of cardPool()) {
    if (p.club === 'legch' || p.ovr < 70) continue;
    MK_ALL.push({ p, ver: null, d: p.d, ovr: p.ovr });
    for (const v of verList()) if (v.ok(p)) { const d = boostD(p.d, v.id); MK_ALL.push({ p, ver: v.id, d, ovr: cardOvr(d, p.role) }); }
  }
  MK_ALL.sort((a, b) => b.ovr - a.ovr);
  return MK_ALL;
}
const buyPrice = (o) => (o < 80 ? 1000 : (SELL_INDEX[o] || 10000 + (o - 95) * 2000) * 2);
let mkPick = null, mkShown = [];
function openMarket() {
  $('mkName').value = ''; mkPick = null;
  $('mkSeason').innerHTML = '<option value="">Toate sezoanele</option><option value="base">Normal</option>' + verList().map((v) => `<option value="${v.id}">${v.ic} ${v.n}</option>`).join('');
  $('mkCountry').innerHTML = '<option value="">Toate țările</option>' + COUNTRIES.map((c) => `<option value="${c.id}">${c.flag} ${c.name}</option>`).join('');
  renderMarket(); $('mkPanel').classList.remove('hidden'); updateGems();
}
function renderMarket() {
  const q = slug($('mkName').value), mo = +$('mkOvr').value || 0, se = $('mkSeason').value, co = $('mkCountry').value;
  mkShown = mkAll().filter((o) => (!q || slug(o.d.name).includes(q)) && o.ovr >= mo && (!se || (se === 'base' ? !o.ver : o.ver === se)) && (!co || o.p.country.id === co)).slice(0, 200);
  $('mkTitle').textContent = mkShown.length + ' jucători';
  $('mkGrid').innerHTML = mkShown.length ? mkShown.map((o, i) => {
    const v = o.ver && verList().find((x) => x.id === o.ver);
    return `<div class="cl-item mk" data-i="${i}">${cardHTML(o.d, o.p.role).replace('class="card ', 'class="card cl-card ')}<small>${o.p.country.flag} ${findClub(o.p.club).club.name}${v ? ' · ' + v.ic + ' ' + v.n : ''}</small><small class="price">🪙 ${buyPrice(o.ovr).toLocaleString('ro-RO')}</small></div>`;
  }).join('') : '<p>Nu am găsit niciun jucător. Încearcă alt nume sau scoate filtrele.</p>';
  $('mkGrid').scrollTop = 0;
}
for (const id of ['mkOvr', 'mkSeason', 'mkCountry']) $(id).addEventListener('change', () => { mkPick = null; renderMarket(); });
$('mkName').addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { mkPick = null; renderMarket(); $('mkName').blur(); } });
$('mkGo').addEventListener('click', () => { mkPick = null; renderMarket(); });
$('mkGrid').addEventListener('click', (e) => {
  const el = e.target.closest('.cl-item'); if (!el) return;
  const o = mkShown[+el.dataset.i]; if (!o) return; const price = buyPrice(o.ovr);
  if (mkPick !== o) { mkPick = o; document.querySelectorAll('.cl-item.mk').forEach((x) => x.classList.remove('ask')); el.classList.add('ask'); el.querySelector('.price').textContent = 'Atinge iar ca să cumperi · 🪙 ' + price.toLocaleString('ro-RO'); return; }
  if (prog.coins < price) return toast('Îți mai trebuie ' + (price - prog.coins).toLocaleString('ro-RO') + ' 🪙 · vinde jucători sau câștigă meciuri', 3);
  prog.coins -= price; saveProg(); updateGems(); mkPick = null;
  const c = addToCollection({ club: o.p.club, slot: o.p.slot, role: o.p.role, ovr: o.ovr, ver: o.ver });
  $('mkPanel').classList.add('hidden'); openPlayerReveal(o.p.country, o.p.club, cardD(c), o.p.role);
});
$('mkBack').addEventListener('click', () => { $('mkPanel').classList.add('hidden'); openShop(); });
$('spMarket').addEventListener('click', () => { $('shopPanel').classList.add('hidden'); openMarket(); });const DAY_PACK = 1000;                                    // pachetul zilei: o data pe zi, ieftin, jucatori mai buni (85+)
$('spDay').addEventListener('click', () => {
  if (prog.dayPack === today()) return toast('Pachetul zilei l-ai luat azi. Vino mâine pentru altul! ☀️', 3);
  if (prog.gems < DAY_PACK) return toast('Îți mai trebuie ' + (DAY_PACK - prog.gems).toLocaleString('ro-RO') + ' 💎', 3);
  prog.gems -= DAY_PACK; prog.dayPack = today(); updateGems(); saveProg(); renderDayPack();
  const pool = cardPool().filter((p) => p.ovr >= 85 && p.ovr <= 89 && p.club !== 'legch');   // sub 90
  const w = pool.map((p) => Math.exp(-(p.ovr - 85) / 5)), sum = w.reduce((a, b) => a + b, 0);
  let x = Math.random() * sum, p = pool[pool.length - 1]; for (let i = 0; i < pool.length; i++) { x -= w[i]; if (x <= 0) { p = pool[i]; break; } }
  const c = addToCollection(p); openPlayerReveal(p.country, p.club, cardD(c), p.role);
});
function renderDayPack() { const used = prog.dayPack === today(); $('spDay').classList.toggle('used', used); $('spDayS').textContent = used ? '✅ luat azi · vino mâine' : 'o dată pe zi · jucători 85–89'; }const GOLD_PACK = 20000;                                  // pachet auriu: sigur un jucator auriu (93+)
$('spGoldPk').addEventListener('click', () => {
  if (prog.gems < GOLD_PACK) return toast('Îți mai trebuie ' + (GOLD_PACK - prog.gems).toLocaleString('ro-RO') + ' 💎', 3);
  prog.gems -= GOLD_PACK; updateGems(); saveProg();
  const p = pickWeighted(GOLD_FROM, Math.max(packCap(), GOLD_FROM)), c = addToCollection(p);
  openPlayerReveal(p.country, p.club, cardD(c), p.role);
});$('spRot').addEventListener('click', () => buyRot(false));
$('csRot').addEventListener('click', () => buyRot(true));// ---------- EVENIMENT: Ziua României (1 - 21 decembrie): meciuri contra Echipei României + pachetul României ----------
const ROM_END = Date.UTC(2026, 11, 22);
const ROM_EVENT = new URLSearchParams(location.search).get('event') === 'ro' || (Date.now() >= Date.UTC(2026, 11, 1) - 3 * 3600e3 && Date.now() < ROM_END);
const ROM_NAMES = new Set(['Hagi', 'Mutu', 'Duckadam', 'Stelea', 'Prunea', 'Man']);
const isRomanian = (p) => ['legro', 'fcsb', 'ucv', 'cfr'].includes(p.club) || ((p.club === 'legw' || p.club === 'psv') && ROM_NAMES.has(p.d.name));
const romDaysLeft = () => Math.max(1, Math.ceil((ROM_END - Date.now()) / 864e5));
if (!prog.romEv || prog.romEv.y !== 2026) prog.romEv = { y: 2026, wins: 0, got: [] };
let romPending = false;
const ROM_PRIZES = [
  { at: 1, name: '2.000 🪙', give: () => addCoins(2000, 'Ziua României') },
  { at: 3, name: 'Pachetul României gratis', give: () => rotCard() },
  { at: 5, name: '3.000 💎', give: () => addGems(3000, 'Ziua României') },
  { at: 8, name: 'Cardul lui Hagi 🇷🇴', give: () => { const p = cardPool().find((x) => x.club === 'legro' && x.d.name === 'Hagi'); const c = addToCollection(p); openPlayerReveal(p.country, p.club, cardD(c), p.role); } },
];
function openRom() { renderRom(); $('romPanel').classList.remove('hidden'); }
function renderRom() {
  const e = prog.romEv;
  $('rmInfo').textContent = '🏆 ' + e.wins + ' victorii contra României · ⏳ încă ' + romDaysLeft() + ' zile';
  $('rmTrack').innerHTML = ROM_PRIZES.map((p, i) => {
    const got = e.got.includes(i), ready = !got && e.wins >= p.at;
    return `<div class="wp-ms${got ? ' got' : ''}${ready ? ' ready' : ''}"><b>${p.at} ${p.at === 1 ? 'victorie' : 'victorii'} → ${p.name}</b><div class="bar"><i style="width:${Math.min(100, e.wins / p.at * 100)}%"></i></div>${got ? '✅ Primit' : ready ? `<span class="claim" data-p="${i}">🎁 Ia premiul</span>` : 'mai ai ' + (p.at - e.wins)}</div>`;
  }).join('');
  $('rmXI').innerHTML = buildTeam(findClub('rou').club).players.map((d) => `<span>${d.name}</span>`).join('');
}
$('romPanel').addEventListener('click', (e) => {
  const c = e.target.closest('.claim');
  if (c) { const i = +c.dataset.p, ev = prog.romEv; if (!ev.got.includes(i) && ev.wins >= ROM_PRIZES[i].at) { ev.got.push(i); saveProg(); ROM_PRIZES[i].give(); renderRom(); } return; }
  if (e.target.closest('#rmPlay')) {
    initAudio(); $('romPanel').classList.add('hidden');
    applyClubs([prog.myClub, 'rou']); game.rankDiff = 1; romPending = true; goFullscreen(); startMatch(1);
    setTimeout(() => toast('🇷🇴 ' + TEAMS[0].name + ' contra Echipei României!', 3), 600);
  }
  if (e.target.closest('#rmPack')) buyRot(false);
  if (e.target.closest('#rmBack')) { $('romPanel').classList.add('hidden'); showHome(); }
});
$('hmRom').addEventListener('click', openRom);function openShop() { renderDayPack(); const r = packRot(); ROT_GEMS = r.rom ? 5000 : 3500; $('spRot').querySelector('.pr').textContent = ROT_GEMS.toLocaleString('ro-RO') + ' 💎'; $('spPlayer').querySelector('.pr').textContent = PLAYER_PACK_PRICE.toLocaleString('ro-RO') + ' 💎'; $('spRotT').textContent = r.ic + ' ' + r.n; $('csRotT').textContent = r.ic + ' ' + r.n; document.querySelectorAll('.rot-left').forEach((el) => { el.textContent = 'se schimbă în ' + r.left + (r.left === 1 ? ' zi' : ' zile'); }); $('shopPanel').classList.remove('hidden'); updateGems(); $('spCount').textContent = prog.coll.length + ' carduri'; $('spRange').textContent = '3 jucători adevărați, nota 80–' + packCap(); }
$('spPlayer').addEventListener('click', buyPlayerPack);
$('spTeams').addEventListener('click', () => { $('shopPanel').classList.add('hidden'); openPacks(); });
$('spColl').addEventListener('click', () => openCollection(null));
$('spSell').addEventListener('click', () => openSell());
$('spBack').addEventListener('click', () => { $('shopPanel').classList.add('hidden'); showHome(); });
// deschiderea unui pachet de jucator: steagul tarii clubului -> cardul -> "adaugat in colectie"
function openPlayerReveal(country, clubId, d, role) { openPackReveal([{ country, club: clubId, d, role }]); }
function openPackReveal(list) {                            // pachetul: il atingi ca sa-l deschizi, apoi jucatorii de la cel mai bun la cel mai slab
  const L = list.map((x) => ({ country: x.country, club: findClub(x.club).club, d: x.d, role: x.role, ovr: cardOvr(x.d, x.role) })).sort((a, b) => b.ovr - a.ovr);
  poData = { player: true, list: L, phase: 'pack', k: 0 }; poStep = 0;
  $('packOpen').classList.remove('gold', 'silver'); $('packOpen').classList.remove('hidden'); initAudio(); poNext();
}

// ecranul Versus AI: provocarile (cu tinta si gemuri) si meciul
function renderHub() {
  const s = prog.session, ids = { sprint: 'trSprint', fk: 'trFk', pen: 'trPen', pass: 'trPass' };
  for (const k in CHALLENGES) {
    const ch = CHALLENGES[k], el = $(ids[k]);
    el.classList.toggle('done', !!s[k]);
    el.innerHTML = `<b>${ch.label} ${s[k] ? '✅' : ''}</b>${ch.goal} · <span class="rw">+${ORB_REWARD} <i class="orb"></i> (azi ${ORB_PER_DAY - orbDayLeft(k)}/${ORB_PER_DAY})</span>`;
  }
  const n = Object.keys(CHALLENGES).filter((k) => s[k]).length + (s.win ? 1 : 0);
  const left = rewardsLeft();
  $('trSession').innerHTML = `Provocări: <b>${n} / 5</b> ${'✅'.repeat(n)}${'⬜'.repeat(5 - n)} · toate + victorie = <b style="color:#8fe9ff">${SESSION_REWARD} 💎</b> (pe Greu +${HARD_BONUS}) · recompense azi: <b>${REWARDS_PER_DAY - left}/${REWARDS_PER_DAY}</b>`;
  $('trWin').textContent = game.diff >= 1 ? 'câștigă pe ' + ['Ușor', 'Normal', 'Greu'][game.diff] + (game.diff === 2 ? ' (bonus +' + HARD_BONUS + ' 💎)' : '') : 'pe Ușor nu se numără — alege Normal în Setări';
  updateGems();
}

// ---------- pachete: 4000 💎 = o echipa noua din tara aleasa (sau surpriza), cu deschidere ca la jocurile mari ----------
function openPacks() { renderPacks(); $('packPanel').classList.remove('hidden'); }
function renderPacks() {
  const list = COUNTRIES.map((c) => {
    const left = lockedIn(c).length, price = isLegends(c) ? LEGEND_PACK_PRICE : PACK_PRICE, off = !left || prog.gems < price;
    return `<div class="pck${isLegends(c) ? ' gold' : ''}${off ? ' off' : ''}" data-c="${c.id}"><span class="fl">${c.flag}</span><b>Pachet ${c.name}</b><small>${left ? left + ' echipe de deblocat' : 'toate deblocate ✅'}</small><span class="pr">${price.toLocaleString('ro-RO')} 💎</span></div>`;
  });
  const anyLeft = COUNTRIES.some((c) => !isLegends(c) && lockedIn(c).length);
  list.unshift(`<div class="pck gold${!anyLeft || prog.gems < PACK_PRICE ? ' off' : ''}" data-c="surpriza"><span class="fl">🎁</span><b>Pachet Surpriză</b><small>o echipă din orice țară</small><span class="pr">${PACK_PRICE.toLocaleString('ro-RO')} 💎</span></div>`);
  $('ppGrid').innerHTML = list.join('');
  updateGems();
}
$('ppGrid').addEventListener('click', (e) => {
  const el = e.target.closest('.pck'); if (!el) return;
  let country = el.dataset.c === 'surpriza' ? null : COUNTRIES.find((c) => c.id === el.dataset.c);
  if (!country) { const opts = COUNTRIES.filter((c) => !isLegends(c) && lockedIn(c).length); country = opts[Math.floor(Math.random() * opts.length)]; }
  if (!country || !lockedIn(country).length) return toast('Ai deja toate echipele de aici ✅', 2);
  const price = isLegends(country) ? LEGEND_PACK_PRICE : PACK_PRICE;
  if (prog.gems < price) return toast('Îți mai trebuie ' + (price - prog.gems).toLocaleString('ro-RO') + ' 💎 · câștigă-le la Antrenament!', 3);
  const pool = lockedIn(country), club = pool[Math.floor(Math.random() * pool.length)];
  prog.gems -= price; prog.packs.push(club.id); saveProg(); updateGems();
  openPackAnim(country, club);
});
$('ppBack').addEventListener('click', () => { $('packPanel').classList.add('hidden'); showHome(); });
let poStep = 0, poTimer = 0, poData = null;
function openPackAnim(country, club) {
  poData = { country, club, team: buildTeam(club) }; poStep = 0;
  $('packOpen').classList.remove('hidden'); initAudio(); sfx.whistle(); poNext();
}
function poNext() {                                       // 1) steagul tarii  2) cardul celui mai bun jucator  3) echipa deblocata
  clearTimeout(poTimer);
  if (poData.player) return poNextPlayer();
  const { country, club, team } = poData, st = $('poStage');
  if (poStep === 0) st.innerHTML = `<div class="po-flag">${country.flag}</div><div class="po-name">${country.name.toUpperCase()}</div>`;
  else if (poStep === 1) {
    let best = 0, bi = 0; team.players.forEach((d, i) => { const o = cardOvr(d, FORMATION[i].role); if (o > best) { best = o; bi = i; } });
    st.innerHTML = '<div class="po-card">' + cardHTML(team.players[bi], FORMATION[bi].role, true) + '</div>'; sfx.goal();
  } else if (poStep === 2) {
    st.innerHTML = `<div class="po-team"><i class="badge" style="${badgeCss(team)}"></i><h2>${club.name}</h2><p>🔓 Echipă deblocată! O găsești la 🔄 Alege echipele</p></div>`;
    confetti(0, 0);
  } else { $('packOpen').classList.add('hidden'); renderPacks(); return; }
  poStep++; if (poStep < 3) poTimer = setTimeout(poNext, 2300);
}
$('packOpen').addEventListener('click', () => poNext());
function poNextPlayer() {
  const P = poData, st = $('poStage'), best = P.list[0], gold = best.ovr >= GOLD_FROM;
  const close = () => { $('packOpen').classList.add('hidden'); $('packOpen').classList.remove('gold', 'silver'); if (!$('shopPanel').classList.contains('hidden')) openShop(); };
  if (P.phase === 'pack') {                                // 1) pachetul inchis: il atingi
    st.innerHTML = `<div class="po-pack${gold ? ' g' : ''}"><div class="pp-in"><b>FOTBAL 3D</b><span>${P.list.length > 1 ? P.list.length + ' JUCĂTORI' : '1 JUCĂTOR'}</span><i>⚽</i></div></div><div class="po-hint">👆 Atinge pachetul ca să-l deschizi</div>`;
    P.phase = 'open'; return;
  }
  if (P.phase === 'open') { st.querySelector('.po-pack')?.classList.add('tear'); sfx.kick(0.5); P.phase = 'walk'; poStep = 0; poTimer = setTimeout(poNext, 650); return; }
  if (P.phase === 'walk') {                                // 2) cel mai bun: tara -> pozitia -> echipa -> cardul
    const { country, club, d, role } = best, ab = POS_RO[role];
    $('packOpen').classList.toggle('gold', gold); $('packOpen').classList.toggle('silver', !gold);
    if (poStep === 0) st.innerHTML = `<div class="po-flag">${country.flag}</div><div class="po-name">${country.name.toUpperCase()}</div>`;
    else if (poStep === 1) st.innerHTML = `<div class="po-pos">${ab}</div><div class="po-name">${POS_FULL[ab].toUpperCase()}</div>`;
    else if (poStep === 2) { const t = buildTeam(club); st.innerHTML = `<div class="po-team"><i class="badge" style="${badgeCss(t)}"></i><h2>${club.name}</h2></div>`; }
    else { st.innerHTML = '<div class="po-tier">' + (gold ? '✨ CARD DE AUR ✨' : best.ovr >= 88 ? '💜 CARD SPECIAL' : '🥈 Card de argint') + '</div><div class="po-card' + (gold ? ' shine' : '') + '">' + cardHTML(d, role, true) + '</div>'; sfx.goal(); if (gold) { confetti(0, 0); setTimeout(() => sfx.goal(), 600); } P.phase = P.list.length > 1 ? 'rest' : 'done'; P.k = 1; return; }
    if (poStep < 3) sfx.kick(0.25);
    poStep++; poTimer = setTimeout(poNext, 1500); return;
  }
  if (P.phase === 'rest') {                                // 3) ceilalti, pe rand
    const x = P.list[P.k];
    if (x) { $('packOpen').classList.remove('gold'); $('packOpen').classList.add('silver'); st.innerHTML = `<div class="po-tier">${P.k + 1} / ${P.list.length}</div><div class="po-card">${cardHTML(x.d, x.role, true)}</div>`; sfx.kick(0.4); P.k++; poTimer = setTimeout(poNext, 1800); return; }
    P.phase = 'done';
  }
  if (P.phase === 'done') {                                // 4) toti jucatorii din pachet
    st.innerHTML = `<div class="po-team"><h2>${P.list.length > 1 ? '🎉 Jucătorii tăi noi' : best.d.name + ' · ' + best.ovr}</h2>${P.list.length > 1 ? `<div class="po-sum">${P.list.map((x) => cardHTML(x.d, x.role).replace('class="card ', 'class="card cl-card ')).join('')}</div>` : ''}<p>✅ Adăugat în colecție! Ca să-l pui în echipă: atinge un card pe ecranul principal → 🔄 Înlocuiește</p></div>`;
    P.phase = 'close'; return;
  }
  close();
}
// ---------- sezoane lunare: in fiecare luna un sezon nou, cu tema lui, 3 jocuri, jetoane si premii ----------
// Jocurile sunt mereu aceleasi 3 tipuri (tinte la lovituri libere, slalom, penalty cu portar mai bun), dar cu tema lunii.
const SEASONS = [
  { id: 'newyear', ic: '🎆', name: 'Sezonul de Anul Nou', tok: '🎆', tokN: 'artificii', ball: 0xffd34d, bg: ['#5a2fb8', '#1a0f45'], card: ['#fff6d0', '#ffcf3a', '#7a3cd6'], games: ['Ținte de artificii', 'Slalomul de Revelion', 'Penalty la miezul nopții'] },
  { id: 'heroes', ic: '🦸', name: 'Sezonul Eroilor', tok: '⚡', tokN: 'fulgere', ball: 0xffe14d, bg: ['#c62828', '#2a0a3d'], card: ['#ffe9a8', '#ff5252', '#3d1a8a'], games: ['Ținte fulger', 'Cursa eroului', 'Penalty-ul eroului'] },
  { id: 'spring', ic: '🌱', name: 'Sezonul de primăvară', tok: '🌸', tokN: 'flori', ball: 0xff9ad5, bg: ['#3fa34d', '#0e3b1d'], card: ['#f6ffe8', '#ff9ad5', '#3fa34d'], games: ['Ținte de flori', 'Slalom prin grădină', 'Penalty de primăvară'] },
  { id: 'easter', ic: '🥚', name: 'Vânătoarea de ouă', tok: '🥚', tokN: 'ouă', ball: 0xfff0a0, bg: ['#ff8fb3', '#4a2a6e'], card: ['#fffbe6', '#ffd1e3', '#8fd3ff'], games: ['Ouă în colțuri', 'Slalomul iepurașului', 'Penalty-ul de aur'] },
  { id: 'final', ic: '🏆', name: 'Sezonul Finalelor', tok: '🏆', tokN: 'trofee', ball: 0xffffff, bg: ['#1f3c88', '#070d24'], card: ['#ffffff', '#c9d6ff', '#1f3c88'], games: ['Ținte de finală', 'Drumul spre finală', 'Penalty-uri în finală'] },
  { id: 'summer', ic: '☀️', name: 'Sezonul de vară', tok: '☀️', tokN: 'sori', ball: 0xffd000, bg: ['#ff9800', '#7a2e00'], card: ['#fffbe0', '#ffc400', '#ff6d00'], games: ['Ținte la soare', 'Slalom de vară', 'Penalty pe caniculă'] },
  { id: 'beach', ic: '🏖', name: 'Fotbal pe plajă', tok: '🐚', tokN: 'scoici', ball: 0x4ad0ff, bg: ['#29b6f6', '#0b3a5c'], card: ['#fff8e1', '#ffe0a0', '#29b6f6'], games: ['Ținte pe plajă', 'Slalom printre umbrele', 'Penalty pe nisip'] },
  { id: 'transfer', ic: '💼', name: 'Sezonul Transferurilor', tok: '💼', tokN: 'contracte', ball: 0xffffff, bg: ['#2e7d32', '#0b2a12'], card: ['#e8fff0', '#7dffb0', '#1b5e20'], games: ['Ținte de probă', 'Testul de viteză', 'Penalty-ul de transfer'] },
  { id: 'school', ic: '🎒', name: 'Școala de fotbal', tok: '✏️', tokN: 'creioane', ball: 0x7ed321, bg: ['#ffb300', '#3e2a00'], card: ['#fffde7', '#ffe082', '#5d4037'], games: ['Lecția de ținte', 'Ora de sport', 'Examenul de penalty'] },
  { id: 'halloween', ic: '🎃', name: 'Sezonul Halloween', tok: '🎃', tokN: 'dovleci', ball: 0xff7a00, bg: ['#5e2a84', '#120818'], card: ['#ffe0b2', '#ff7a00', '#2a0f3d'], games: ['Ținte fantomă', 'Slalom printre dovleci', 'Penalty-ul vampirului'] },
  { id: 'autumn', ic: '🍂', name: 'Sezonul de toamnă', tok: '🍁', tokN: 'frunze', ball: 0xd2691e, bg: ['#bf5b17', '#2e1405'], card: ['#fff3e0', '#ffab40', '#8d3b0a'], games: ['Ținte de toamnă', 'Slalom prin frunze', 'Penalty pe ploaie'] },
  { id: 'winter', ic: '❄️', name: 'Sezonul de iarnă', tok: '❄️', tokN: 'fulgi', ball: 0xff8a2a, bg: ['#2b6fb8', '#0b1e44'], card: ['#f2fbff', '#8fd8ff', '#2a6fd6'], games: ['Ținte de gheață', 'Slalom', 'Penalty pe zăpadă'] },
];
const MONTHS_RO = ['ianuarie', 'februarie', 'martie', 'aprilie', 'mai', 'iunie', 'iulie', 'august', 'septembrie', 'octombrie', 'noiembrie', 'decembrie'];
const seasonMonth = (() => { const q = new URLSearchParams(location.search).get('season'); const i = SEASONS.findIndex((s) => s.id === q); return i >= 0 ? i : new Date().getMonth(); })();
const S = SEASONS[seasonMonth], SEASON = S.id;
const SEASON_END = 'până pe ' + new Date(new Date().getFullYear(), seasonMonth + 1, 0).getDate() + ' ' + MONTHS_RO[seasonMonth];
const seasonKey = new Date().getFullYear() + '-' + seasonMonth;
prog.snow = prog.snow || 0; prog.snowGot = prog.snowGot || []; prog.sCards = prog.sCards || [];
if (prog.winterCard) { prog.sCards.push(Object.assign({ s: 'winter' }, prog.winterCard)); prog.winterCard = null; }
if (prog.snowSeason !== seasonKey) { prog.snowSeason = seasonKey; prog.snow = 0; prog.snowGot = []; }   // luna noua = sezon nou, jetoanele o iau de la zero
const SNOW_REWARD = 60, SNOW_PER_DAY = 2;
const WINTER_GAMES = {
  ice: { ic: '🎯', name: S.games[0], goal: 'nimerește 2 ținte din 5 lovituri libere' },
  slalom: { ic: '⛄', name: S.games[1], goal: 'treci printre conuri în sub 30 de secunde' },
  snowpen: { ic: '🥅', name: S.games[2], goal: '3 goluri din 5, portar mai bun' },
};
const WINTER_PRIZES = [
  { at: 250, name: '3.000 🪙', give: () => addCoins(3000, 'premiu de sezon') },
  { at: 500, name: 'Card de sezon ' + S.ic, give: () => giveWinterCard() },
  { at: 800, name: 'Pachet de echipă', give: () => giveWinterPack() },
  { at: 1100, name: '1.000 💎', give: () => addGems(1000, 'premiu de sezon') },
];
(() => {                                                  // culorile cardurilor de sezon (raman pentru totdeauna)
  const st = document.createElement('style');
  st.textContent = SEASONS.map((s) => `.card.sc-${s.id}{background:linear-gradient(160deg,${s.card[0]},${s.card[1]} 45%,${s.card[2]});color:#1a1030;box-shadow:0 0 16px ${s.card[1]},0 4px 12px rgba(0,0,0,.55);border:1px solid ${s.card[0]}}.card.sc-${s.id}::after{content:'${s.ic}';position:absolute;right:6%;top:3%;font-size:.45em}`).join('');
  document.head.append(st);
})();
function snowDayLeft(k) { if (!prog.snowDay || prog.snowDay.date !== today()) prog.snowDay = { date: today() }; return SNOW_PER_DAY - (prog.snowDay[k] || 0); }
function completeWinter(key, ok) {
  if (!ok) return '\n❌ Ținta: ' + WINTER_GAMES[key].goal;
  dailyAdd('season');
  if (snowDayLeft(key) <= 0) return '\n✅ Reușit! (' + S.tokN + ' de azi pentru acest joc i-ai luat deja)';
  prog.snowDay[key] = (prog.snowDay[key] || 0) + 1; prog.snow += SNOW_REWARD; saveProg();
  setTimeout(() => toast(S.tok + ' +' + SNOW_REWARD + ' ' + S.tokN + '!', 3), 900);
  return '\n✅ Reușit! +' + SNOW_REWARD + ' ' + S.tok;
}function giveWinterCard() {                               // cel mai bun jucator al echipei tale primeste cardul de iarna (+4 la tot, pentru totdeauna)
  let bi = 0, best = 0; TEAMS[0].players.forEach((d, i) => { const o = cardOvr(d, FORMATION[i].role); if (o > best) { best = o; bi = i; } });
  const d = TEAMS[0].players[bi]; prog.sCards = prog.sCards.filter((x) => !(x.club === (d.from || TEAMS[0].id) && x.name === d.name)); prog.sCards.push({ club: d.from || TEAMS[0].id, name: d.name, s: S.id }); saveProg();
  applyClubs(clubIds); toast(S.ic + ' ' + d.name + ' a primit Cardul de sezon! +4 la toate', 4); sfx.goal();
}
function giveWinterPack() {
  const pool = COUNTRIES.flatMap((c) => lockedIn(c).map((k) => ({ c, k })));
  if (!pool.length) return addGems(4000, 'pachet de iarnă (aveai toate echipele)');
  const pick = pool[Math.floor(Math.random() * pool.length)];
  prog.packs.push(pick.k.id); saveProg(); openPackAnim(pick.c, pick.k);
}
function openWinter() { renderWinter(); $('winterPanel').classList.remove('hidden'); }
function renderWinter() {
  $('wpSnow').textContent = S.tok + ' ' + prog.snow + ' ' + S.tokN; $('wpEnd').textContent = '⏳ ' + SEASON_END; $('wpTitle').textContent = S.ic + ' ' + S.name;
  $('winterPanel').style.background = 'radial-gradient(ellipse at top, ' + S.bg[0] + ', ' + S.bg[1] + ' 60%, #05060c)';
  $('wpGames').innerHTML = Object.entries(WINTER_GAMES).map(([k, g]) => `<div class="wp-game" data-g="${k}"><span class="ic">${g.ic}</span><b>${g.name}</b><small>${g.goal}</small><span class="rw">+${SNOW_REWARD} ${S.tok} · azi ${SNOW_PER_DAY - snowDayLeft(k)}/${SNOW_PER_DAY}</span></div>`).join('');
  $('wpTrack').innerHTML = WINTER_PRIZES.map((p, i) => {
    const got = prog.snowGot.includes(i), ready = !got && prog.snow >= p.at, pc = Math.min(100, prog.snow / p.at * 100);
    return `<div class="wp-ms${got ? ' got' : ''}${ready ? ' ready' : ''}"><b>${p.at} ${S.tok} → ${p.name}</b><div class="bar"><i style="width:${pc}%"></i></div>${got ? '✅ Primit' : ready ? `<span class="claim" data-p="${i}">🎁 Ia premiul</span>` : 'mai ai ' + (p.at - prog.snow) + ' ' + S.tok}</div>`;
  }).join('');
}
$('winterPanel').addEventListener('click', (e) => {
  const c = e.target.closest('.claim');
  if (c) { const i = +c.dataset.p; if (!prog.snowGot.includes(i) && prog.snow >= WINTER_PRIZES[i].at) { prog.snowGot.push(i); saveProg(); WINTER_PRIZES[i].give(); renderWinter(); } return; }
  const g = e.target.closest('.wp-game'); if (!g) return;
  initAudio(); goFullscreen(); $('winterPanel').classList.add('hidden');
  if (g.dataset.g === 'ice') startFkDrill('ice'); else if (g.dataset.g === 'snowpen') startPenDrill('snow'); else startSlalom();
});
$('wpBack').addEventListener('click', () => { $('winterPanel').classList.add('hidden'); showHome(); });
$('hmSeason').addEventListener('click', openWinter);
// tintele de gheata din coltul portii si conurile de slalom
const iceTargets = [], cones = [];
{
  const m = new THREE.MeshBasicMaterial({ color: 0x9be3ff, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false });
  for (const zs of [-1, 1]) for (const ys of [0, 1]) { const t = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 1.0), m); t.rotation.y = Math.PI / 2; t.position.set(0, ys ? GOAL_H - 0.55 : 0.55, zs * (GOAL_W - 0.7)); t.visible = false; scene.add(t); iceTargets.push(t); }
  const cm = new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.6 }), cg = new THREE.ConeGeometry(0.28, 0.75, 14);
  for (let i = 0; i < 12; i++) { const c = new THREE.Mesh(cg, cm); c.position.y = 0.37; c.castShadow = true; c.visible = false; scene.add(c); cones.push(c); }
}
const isIceTarget = () => Math.abs(ball.z) > GOAL_W - 1.4 || ball.y > GOAL_H - 1.05;
// slalom: 6 porti cu conuri in zig-zag, apoi linia de sosire
const SLALOM = [0, 1, 2, 3, 4, 5].map((i) => ({ x: -24 + i * 9.6, z: i % 2 ? 7 : -7 }));
function startSlalom() {
  const p = squad[myTeam].filter((q) => !q.isGK).sort((a, b) => b.d.dri - a.d.dri)[0];
  drillSetup([p]);
  game.drill = { type: 'slalom', gate: 0, phase: 'run', t: 0, p, lost: 0 };
  SLALOM.forEach((g, i) => { cones[i * 2].position.set(g.x, 0.37, g.z - 1.9); cones[i * 2 + 1].position.set(g.x, 0.37, g.z + 1.9); });
  cones.forEach((c) => { c.visible = true; }); sprintLines[1].position.x = 34; sprintLines[1].visible = true;
  p.x = -34; p.z = 0; p.fx = 1; p.fz = 0; ball.x = p.x + 0.6; ball.z = 0; ball.y = BALL_R; ball.vx = ball.vy = ball.vz = 0;
  setOwner(p); ball.protectT = 0;
  game.state = 'play'; game.freeze = 1.5; MARKERS[1].setVisible(true);
  showMsg('⛄ Slalom\nTreci cu mingea prin fiecare poartă, apoi la linia roșie!', 2.5);
}
function slalomWatch(dt) {
  const d = game.drill; if (d.phase !== 'run') return;
  d.t += dt;
  const p = d.p, g = SLALOM[d.gate];
  if (ball.owner === p) d.lost = 0; else { d.lost += dt; if (d.lost > 1.5) slalomReset('Mingea ți-a scăpat! +2 secunde'); }
  if (g && ball.owner === p && Math.hypot(ball.x - g.x, ball.z - g.z) < 1.9) { d.gate++; sfx.kick(0.2); toast('✔ Poarta ' + d.gate + ' / ' + SLALOM.length, 0.9); }
  if (!g && ball.owner === p && ball.x > 34) {
    d.final = d.t; d.phase = 'done'; d.t = 0; game.state = 'train'; MARKERS[1].setVisible(false);
    showMsg('⛄ Gata în ' + d.final.toFixed(1) + ' secunde!', 2.4); sfx.whistle();
  } else if (d.t > 50) { d.final = 99; d.phase = 'done'; d.t = 0; game.state = 'train'; showMsg('Timpul a expirat!', 2); }
}
function slalomReset(text) {
  const d = game.drill, p = d.p; d.t += 2; d.lost = 0;
  ball.vx = ball.vy = ball.vz = 0; ball.offside = ball.throwIn = ball.cornerK = ball.freeKick = null;
  p.x = clamp(p.x, -HALF_L + 3, HALF_L - 3); p.z = clamp(p.z, -HALF_W + 3, HALF_W - 3); setOwner(p);
  toast(text, 1.5);
}

// ---------- echipele reale: alegi tara, apoi clubul (al tau si al calculatorului) ----------
let clubIds = ['rma', 'fcb'];
try { const s = JSON.parse(localStorage.getItem('fotbal_clubs') || 'null'); if (Array.isArray(s) && findClub(s[0]) && findClub(s[1])) clubIds = s; } catch (_) {}
if (!prog.myClub || !findClub(prog.myClub)) { prog.myClub = clubIds[0]; saveProg(); }   // ECHIPA TA: aici intra jucatorii cumparati; ramane a ta chiar daca joci cu alte echipe
const badgeCss = (t) => `background:linear-gradient(135deg, ${hex(t.color)} 0 55%, ${hex(t.shorts)} 55% 100%)`;
function applyClubs(ids) {
  const a = findClub(ids[0]) || findClub('rma'), b = findClub(ids[1]) || findClub('fcb');
  const t0 = applyUpgrades(applySquad(buildTeam(a.club)));
  if (a.club.id === prog.myClub && prog.myLook && prog.myLook !== prog.myClub && findClub(prog.myLook)) {   // echipa ta cu alt nume si alte culori (jucatorii raman)
    const lt = buildTeam(findClub(prog.myLook).club); Object.assign(t0, { name: lt.name, short: lt.short, color: lt.color, shorts: lt.shorts, socks: lt.socks, gk: lt.gk });
  }
  const t1 = buildTeam(b.club, t0.color);   // jucatorii tai (din colectie) cu nivelurile lor   // daca tricourile seamana, adversarul joaca in echipamentul de deplasare
  TEAMS[0] = t0; TEAMS[1] = t1; clubIds = [a.club.id, b.club.id];
  world.setCrowdColors(t0.color, t1.color);               // suporterii poarta culorile echipelor
  myTeam = 0;                                             // tu esti mereu prima echipa aleasa
  if (a.club.id === prog.myClub) formBonus(t0);                   // bonusul formatiei tale
  for (let t = 0; t < 2; t++) squad[t].forEach((p, i) => { substitute(p, TEAMS[t].players[i]); origD[allPlayers.indexOf(p)] = TEAMS[t].players[i]; });
  applyForm();
  for (let t = 0; t < 2; t++) { $('t' + t).textContent = TEAMS[t].name; TEAM_CSS[t] = hex(TEAMS[t].color); bench[t] = TEAMS[t].bench.map((d) => ({ d, out: false })); }
  try { localStorage.setItem('fotbal_clubs', JSON.stringify(clubIds)); } catch (_) {}
  $('hmMine').innerHTML = `<i class="badge" style="${badgeCss(t0)}"></i>${t0.name}`;
  $('hmOpp').innerHTML = `<i class="badge" style="${badgeCss(t1)}"></i>${t1.name}`;
  if (homeReady) renderHome();
}
let pkSide = 0, pkCountry = null, pkSel = null;
let onboarding = false;
function openOnboard() {                                  // prima pornire: bun venit, alege tara si echipa ta
  onboarding = true; openPick(); $('pickPanel').classList.add('onboard');
  $('pkTitle').textContent = '👋 Bine ai venit! Alege-ți echipa';
}
function openPick() {
  pkSel = clubIds.slice(); pkSide = 0; pkCountry = findClub(pkSel[0]).country.id;
  renderPick(); $('pickPanel').classList.remove('hidden');
}
function renderPick() {
  $('pkCountries').innerHTML = COUNTRIES.map((c) => `<div class="pk-country${c.id === pkCountry ? ' sel' : ''}" data-c="${c.id}">${c.flag} ${c.name}</div>`).join('');
  const country = COUNTRIES.find((c) => c.id === pkCountry);
  $('pkClubs').innerHTML = country.clubs.map((k) => {
    const t = buildTeam(k), lock = !isUnlocked(k.id), cls = (pkSel[0] === k.id ? ' mine' : '') + (pkSel[1] === k.id ? ' opp' : '') + (lock ? ' locked' : '');
    const sub = lock ? `🔒 încă ${winsNeeded(k.id)} victorii` : `⭐ ${clubRating(k)} · ${t.players[9].name}`;
    return `<div class="pk-club${cls}" data-k="${k.id}"><i class="badge" style="${badgeCss(t)}"></i><div><b>${lock ? '🔒 ' : ''}${k.name}</b><small>${sub}</small></div></div>`;
  }).join('');
  $('pkProg').textContent = isLegends(country) ? '⭐ Legendele: o echipă nouă la fiecare ' + WINS_PER_LEGEND + ' victorii (cu orice echipă). Ai ' + prog.total + ' victorii.' : '🏆 Victorii cu echipe din ' + country.name + ': ' + (prog.wins[country.id] || 0) + ' · la fiecare ' + WINS_PER_UNLOCK + ' victorii pe Normal sau Greu deblochezi o echipă nouă.';
  const nm = (id) => findClub(id).club.name;
  $('pkMine').textContent = nm(pkSel[0]); $('pkOpp').textContent = nm(pkSel[1]);
  document.querySelectorAll('.pk-side').forEach((el) => el.classList.toggle('sel', +el.dataset.s === pkSide));
}
$('pickPanel').addEventListener('click', (e) => {
  const c = e.target.closest('.pk-country'); if (c) { pkCountry = c.dataset.c; return renderPick(); }
  const s = e.target.closest('.pk-side'); if (s) { pkSide = +s.dataset.s; pkCountry = findClub(pkSel[pkSide]).country.id; return renderPick(); }
  const k = e.target.closest('.pk-club');
  if (k && pkSide === 0 && !isUnlocked(k.dataset.k)) return toast('🔒 Câștigă încă ' + winsNeeded(k.dataset.k) + ' meciuri pe Normal sau Greu ca s-o deblochezi (o poți alege ca adversar)', 3.5);
  if (k) { pkSel[pkSide] = k.dataset.k; if (pkSide === 0 && !onboarding) { pkSide = 1; toast('Acum alege echipa calculatorului 🤖', 2); } renderPick(); }
});
$('pkDone').addEventListener('click', () => {
  if (onboarding) {                                       // adversarul: alta echipa din aceeasi tara
    const ctry = findClub(pkSel[0]).country; pkSel[1] = (ctry.clubs.find((k) => k.id !== pkSel[0]) || findClub('fcb').club).id;
    onboarding = false; prog.onboarded = true; prog.myClub = pkSel[0]; saveProg(); $('pickPanel').classList.remove('onboard'); $('pkTitle').textContent = 'Alege echipele';
    toast('⚽ Super! Echipa ta: ' + findClub(pkSel[0]).club.name, 3);
  }
  if (pkSel[0] === pkSel[1]) return toast('Alege două echipe diferite', 2);
  $('pickPanel').classList.add('hidden'); applyClubs(pkSel); showHome();
});
const myTeamName = () => findClub(prog.myLook && findClub(prog.myLook) ? prog.myLook : prog.myClub).club.name;
let mkMine = null;
$('pkMakeMine').addEventListener('click', () => {   // echipa ta primeste numele si culorile altui club, dar jucatorii tai raman
  const id = pkSel[0], cur = prog.myLook || prog.myClub;
  if (id === cur) return toast('⭐ ' + findClub(id).club.name + ' e deja echipa ta', 2);
  const fresh = prog.lookAt && Date.now() - prog.lookAt < 864e5;                // in prima zi dupa o schimbare poti reveni (daca ai gresit)
  if (!fresh && lockLeft(prog.lookAt) > 0) return toast('⭐ Echipa ta o poți schimba din nou peste ' + lockLeft(prog.lookAt) + ' zile (o dată la 3 luni)', 3.5);
  if (mkMine !== id) { mkMine = id; return toast('Atinge iar ca echipa ta să devină ' + findClub(id).club.name + ' (jucătorii tăi rămân, apoi poți schimba abia peste 3 luni)', 4); }
  mkMine = null;
  const noCards = !(prog.squad[prog.myClub] || []).some(Boolean);              // fara carduri in echipa: devii chiar echipa aleasa (cu jucatorii ei)
  if (noCards) { prog.myClub = id; prog.myLook = null; } else prog.myLook = id === prog.myClub ? null : id;
  if (!fresh) prog.lookAt = Date.now(); saveProg();
  pkSel[0] = prog.myClub; if (pkSel[1] === prog.myClub) pkSel[1] = 'fcb';
  applyClubs(pkSel); renderPick(); toast('⭐ Echipa ta se numește acum ' + myTeamName() + '!', 3); sfx.goal();
});
$('hmPick').addEventListener('click', openPick);
$('hmMatch').addEventListener('click', openPick);
homeReady = true;
updateGems();
if (SEASON === 'winter') world.setWinter(true);              // iarna: ninge
ballGfx.mesh.material.color.set(S.ball);                       // mingea are culoarea sezonului
if (!isUnlocked(clubIds[0])) clubIds[0] = findClub(clubIds[0]).country.clubs[0].id;
if (clubIds[0] === clubIds[1]) clubIds[1] = clubIds[0] === 'fcb' ? 'rma' : 'fcb';
applyClubs(clubIds);

// ---------- introducerea: camera zboara in jurul stadionului, apare logo-ul; o atingere te duce in meniu ----------
function endIntro() {
  if (game.state !== 'intro') return;
  initAudio(); sfx.whistle(); sfx.goal();                // publicul te primeste
  $('intro').classList.add('fade'); setTimeout(() => $('intro').classList.add('hidden'), 750);
  game.state = 'menu'; showHome(); document.body.classList.remove('intro');
  if (!prog.name) setTimeout(() => openName(() => { if (!prog.onboarded) openOnboard(); }), 500);   // prima data: porecla, apoi echipa
  else if (!prog.onboarded) setTimeout(openOnboard, 500);
}
if (![...new URLSearchParams(location.search).keys()].some((k) => k !== 'touch')) {   // la teste (?demo, ?sim...) sarim peste
  game.state = 'intro'; $('menu').classList.add('hidden'); $('home').classList.add('hidden'); $('intro').classList.remove('hidden'); document.body.classList.add('intro');
  $('intro').addEventListener('pointerdown', (e) => { e.preventDefault(); endIntro(); });
} else if (game.state === 'menu') showHome();             // fara introducere: direct ecranul cu echipa

if (new URLSearchParams(location.search).has('divetest')) { game.state = 'divetest'; document.body.classList.add('iconshot'); allPlayers.forEach((p) => { p.group.visible = p === squad[1][0]; }); }
if (new URLSearchParams(location.search).has('iconshot')) {     // doar pentru a face iconita
  world.setNight(true); game.state = 'iconshot'; document.body.classList.add('iconshot');
  allPlayers.forEach((p) => { p.group.visible = p === squad[1][0]; });
}

// ---------- bucla principala ----------
const demo = new URLSearchParams(location.search).has('demo');
const autoMode = +new URLSearchParams(location.search).get('mode');
if (autoMode === 1 || autoMode === 2) startMatch(autoMode);
if (demo) { $('menu').classList.add('hidden'); $('home').classList.add('hidden'); game.state = 'play'; kickoff(0); }
if (new URLSearchParams(location.search).has('pens') && game.state === 'play') { game.half = 4; startShootout(); }   // test: direct la penalty-uri

const SNAP = 11;
function record() {
  const a = new Float32Array(allPlayers.length * SNAP + 3); let i = 0;
  for (const p of allPlayers) { a[i++] = p.x; a[i++] = p.z; a[i++] = p.fx; a[i++] = p.fz; a[i++] = p.vx; a[i++] = p.vz; a[i++] = p.phase; a[i++] = p.kickT; a[i++] = p.lungeT; a[i++] = p.diveT; a[i++] = p.jumpT; }
  a[i++] = ball.x; a[i++] = ball.y; a[i++] = ball.z;
  rec.push(a); if (rec.length > 330) rec.shift();
}
function applySnap(a) {
  let i = 0;
  for (const p of allPlayers) { p.x = a[i++]; p.z = a[i++]; p.fx = a[i++]; p.fz = a[i++]; p.vx = a[i++]; p.vz = a[i++]; p.phase = a[i++]; p.kickT = a[i++]; p.lungeT = a[i++]; p.diveT = a[i++]; p.jumpT = a[i++]; }
  ball.x = a[i++]; ball.y = a[i++]; ball.z = a[i++];
}

function tick(dt, now) {
  if (toastT > 0) { toastT -= dt; if (toastT <= 0) $('toast').classList.remove('on'); }
  if (game.msgT > 0) { game.msgT -= dt; if (game.msgT <= 0) $('msg').classList.remove('on'); }
  if (net.role === 'client') { clientTick(dt); return endTick(dt); }   // online, la prieten: doar afisam ce trimite telefonul gazda
  if (game.state === 'play') {
    if (game.freeze > 0) game.freeze -= dt; else { step(dt); record(); }
  } else if (game.state === 'goal' || game.state === 'break') {
    idleStep(dt); game.timer -= dt;
    if (game.state === 'goal' && game.timer > 2.4) record();   // inregistram si mingea in plasa
    if (game.timer <= 0) {
      if (game.state === 'goal' && rec.length > 90) { game.state = 'replay'; game.rp = Math.max(0, rec.length - 260); const s0 = rec[game.rp | 0]; if (s0) { applySnap(s0); cam.x = clamp(ball.x, -47, 47); cam.z = ball.z; cam.lz = ball.z * 0.75; } toast('🎬 Reluare', 99); }
      else {
        if (game.state === 'break' && game.next === 'shootout') { game.next = null; startShootout(); return endTick(dt); }
        if (game.state === 'break') { game.half++; game.time = 0; game.kick = game.half % 2 === 0 ? 1 : 0; newPeriod(); for (const p of allPlayers) p.sign = -p.sign; }
        game.state = 'play'; kickoff(game.kick);
      }
    }
  } else if (game.state === 'replay') {                  // reluarea golului, cu incetinitorul
    if (!game.rpHold) game.rp += dt * 60 * 0.5;
    if (game.rp >= rec.length - 1 || pressed.size) { toast('', 0); game.state = 'play'; kickoff(game.kick); }
    else applySnap(rec[game.rp | 0]);
  } else if (game.state === 'shootout') {
    for (const p of players) p.human = null;
    shootoutStep(dt);
  } else if (game.state === 'train') {
    drillStep(dt);
  } else if (game.state === 'menu') {
    cam.x = Math.sin(now / 6000) * 25;                   // camera se plimba in meniu
  }
  endTick(dt);
}
function endTick(dt) {
  if (net.role === 'host') netSendSnap();
  for (const inp of [LOCAL, REMOTE]) { inp.pressed.clear(); inp.released.clear(); }
  syncGfx(dt); updateHud(); updateTouchUi(); drawRadar();
}

const simN = +new URLSearchParams(location.search).get('sim');
if (simN) {
  let own = [0, 0, 0], err = '';
  try { for (let i = 0; i < simN; i++) { tick(1 / 60, 0); own[ball.owner ? ball.owner.team : 2]++; if (!isFinite(ball.x + ball.y + ball.z)) throw new Error('NaN minge la pasul ' + i); } } catch (e) { err = String(e.stack || e); }
  const pre = document.createElement('pre'); pre.id = 'simout';
  pre.textContent = JSON.stringify({ err, state: game.state, half: game.half, time: game.time, score: game.score, own, ball: [ball.x, ball.y, ball.z], log }, null, 1);
  document.body.append(pre);
}

let last = performance.now(), perfT = 0, perfN = 0;
function frame(now) {
  const dt = clamp((now - last) / 1000, 0, 0.033); last = now;
  if (game.paused) { for (const inp of [LOCAL, REMOTE]) { inp.pressed.clear(); inp.released.clear(); } } else tick(dt, now);
  if (perfN >= 0 && game.state === 'play' && !game.paused) {            // telefon lent -> imagine mai putin detaliata, dar fluida
    perfT += dt; perfN++;
    if (perfN === 120) {
      if (perfT / perfN > 0.027) {
        if (renderer.shadowMap.enabled) { setShadows(false); perfN = 0; perfT = 0; }        // pasul 1: fara umbre reale
        else { renderer.setPixelRatio(1); resize(); perfN = -1; }                           // pasul 2: rezolutie mai mica
      } else perfN = -1;
    }
  }
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
window.__game = { game, ball, players, tick, log, humans, stats, keys, pressed, released };
if (new URLSearchParams(location.search).has('goalcard')) { showGoalCard(squad[0][8]); clearTimeout(goalCardT); }   // test: poza cu cardul de gol (ramane pe ecran)
if (new URLSearchParams(location.search).has('onboardtest')) {
  const res = []; try {
    const saved = JSON.stringify(prog); prog.onboarded = false; showHome(); openOnboard();
    res.push('titlu=' + $('pkTitle').textContent + ' adversar ascuns=' + (getComputedStyle(document.querySelector('.pk-side[data-s="1"]')).display === 'none'));
    $('pkCountries').querySelector('[data-c="es"]').click(); $('pkClubs').querySelector('[data-k="rma"]').click(); $('pkDone').click();
    res.push('dupa: onboarded=' + prog.onboarded + ' echipe=' + clubIds.join(' vs ') + ' cap pachete=' + packCap());
    prog = JSON.parse(saved); saveProg();
  } catch (e) { res.push('ERR ' + e.stack); }
  const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
}
const rv = new URLSearchParams(location.search).get('reveal');
if (rv) { const p = cardPool().filter((x) => (rv === 'gold' ? x.ovr >= 93 && x.ovr <= 95 : x.ovr >= 84 && x.ovr <= 88))[0]; openPlayerReveal(p.country, p.club, p.d, p.role); poNext(); clearTimeout(poTimer); }if (new URLSearchParams(location.search).has('shopshot')) { prog.gems = 12000; showHome(); openShop(); }
if (new URLSearchParams(location.search).has('trshot')) { prog.coll.push(academyCard()); showHome(); showCardBig(9); }
if (new URLSearchParams(location.search).has('utest')) {       // test: shop, colectie, academie, training, inlocuire
  const res = [], dt = 1 / 60;
  try {
    const saved = JSON.stringify(prog); prog = Object.assign(JSON.parse(saved), { gems: 10000, coll: [], squad: {}, train: {} });
    applyClubs(['rma', 'fcb']); showHome(); openShop();
    $('spPlayer').click(); const c1 = prog.coll[0]; res.push('pachet: gemuri=' + prog.gems + ' card=' + cardD(c1).name + ' (' + c1.ovr + ', ' + c1.role + ') etapa=' + $('poStage').textContent.slice(0, 18));
    for (let k = 0; k < 4; k++) $('packOpen').click();
    for (let k = 0; k < 3; k++) { startMatch(1); game.diff = 1; game.score = [1, 0]; endMatch(); }
    const acad = prog.coll.filter((x) => x.academy); res.push('academie dupa 3 victorii: ' + acad.length + ' tineri (' + acad.map((x) => x.ovr).join(',') + ')');
    showHome(); showCardBig(9); const before = squad[0][9].d.spd; $('hmCard').querySelector('.tr-btn').click(); $('hmCard').querySelector('.tr-btn').click(); $('hmCard').querySelector('.tr-btn').click();
    res.push('training ' + squad[0][9].d.name + ': ' + (prog.train['rma:' + squad[0][9].d.name] || 0) + '/30 viteza ' + before + '->' + squad[0][9].d.spd + ' tineri ramasi=' + prog.coll.filter((x) => x.academy).length);
    const slot = c1.role === 'G' ? 0 : c1.role === 'D' ? 2 : c1.role === 'M' ? 6 : 8;
    showCardBig(slot); $('hmCard').querySelector('.rp-btn').click();
    res.push('colectie deschisa=' + !$('collPanel').classList.contains('hidden') + ' optiuni=' + $('clGrid').children.length);
    const it = $('clGrid').querySelector('[data-u="' + c1.uid + '"]'); if (it) it.click();
    res.push('dupa inlocuire: slot ' + slot + ' = ' + squad[0][slot].d.name + ' (in TEAMS: ' + TEAMS[0].players[slot].name + ')');
    if (!new URLSearchParams(location.search).has('keep')) { prog = JSON.parse(saved); saveProg(); applyClubs(clubIds); }
  } catch (e) { res.push('ERR ' + e.stack); }
  const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
}if (new URLSearchParams(location.search).has('wintershot')) { showHome(); openWinter(); }
if (new URLSearchParams(location.search).has('wintertest')) {  // test: sezonul de iarna (slalom, penalty pe zapada, premii)
  const res = [], dt = 1 / 60, T = (n) => { for (let i = 0; i < n; i++) tick(dt, 0); }, vis = (id) => !$(id).classList.contains('hidden');
  try {
    const saved = JSON.stringify(prog); prog = Object.assign(JSON.parse(saved), { snow: 0, snowGot: [], snowDay: null, winterCard: null });
    res.push('sezon=' + SEASON + ' banner=' + (showHome(), vis('hmSeason')));
    openWinter(); res.push('jocuri=' + $('wpGames').children.length + ' premii=' + $('wpTrack').children.length);
    $('wpGames').querySelector('[data-g="slalom"]').click(); T(100);
    const d = game.drill; for (const g of SLALOM) { d.p.x = g.x - 0.6; d.p.z = g.z; setOwner(d.p); T(2); }
    d.p.x = 35; d.p.z = 0; setOwner(d.p); T(5);
    res.push('slalom: porti=' + d.gate + ' faza=' + d.phase + ' timp=' + (d.final || 0).toFixed(1));
    T(200); res.push('dupa slalom: panou iarna=' + vis('winterPanel') + ' fulgi=' + prog.snow);
    $('winterPanel').classList.add('hidden'); startPenDrill('snow'); for (let k = 0; k < 5; k++) { T(100); LOCAL.pressed.add('KeyG'); LOCAL.keys.add('KeyG'); T(20); LOCAL.keys.delete('KeyG'); LOCAL.released.add('KeyG'); T(260); }
    res.push('penalty zapada: fulgi=' + prog.snow + ' panou=' + vis('winterPanel'));
    prog.snow = 800; const g0 = prog.gems; renderWinter();
    for (let i = 0; i < 3; i++) { const b = $('wpTrack').querySelector('.claim'); if (b) b.click(); }
    res.push('premii: gemuri +' + (prog.gems - g0) + ' card=' + (prog.winterCard && prog.winterCard.name) + ' pachet=' + vis('packOpen') + ' primite=' + prog.snowGot.length);
    $('packOpen').click(); $('packOpen').click(); $('packOpen').click();
    if (!new URLSearchParams(location.search).has('keep')) { prog = JSON.parse(saved); saveProg(); applyClubs(clubIds); }
  } catch (e) { res.push('ERR ' + e.stack); }
  const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
}
if (new URLSearchParams(location.search).has('upgtest')) {     // test: biluțe castigate si 6 imbunatatiri
  const res = [];
  try {
    const saved = JSON.stringify(prog); prog = Object.assign(JSON.parse(saved), { orbs: 0, upg: {}, orbDay: null, session: {} });
    for (let r = 0; r < 3; r++) completeChallenge('sprint', true);
    res.push('3x sprint reusit: orbs=' + prog.orbs + ' (max 2/zi = 50)');
    startMatch(1); game.diff = 2; game.score = [1, 0]; endMatch(); res.push('victorie pe Greu: orbs=' + prog.orbs);
    applyClubs(['rma', 'fcb']); showHome(); const d0 = squad[0][9].d, o0 = cardOvr(d0, 'A');
    prog.orbs = 2100; showCardBig(9);
    for (let k = 0; k < 7; k++) { const b = $('hmCard').querySelector('.up-btn'); if (b) b.click(); }
    const d1 = squad[0][9].d;
    res.push(d1.name + ': nivel ' + d1.lvl + ' nota ' + o0 + '->' + cardOvr(d1, 'A') + ' viteza ' + d0.spd + '->' + d1.spd + ' orbs ramase=' + prog.orbs + ' max=' + !!$('hmCard').querySelector('.up-max'));
    if (!new URLSearchParams(location.search).has('keep')) { prog = JSON.parse(saved); saveProg(); applyClubs(clubIds); }
  } catch (e) { res.push('ERR ' + e.stack); }
  const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
}
if (new URLSearchParams(location.search).has('upgshot')) { prog.orbs = 450; prog.upg['rma:Mbappé'] = 2; applyClubs(clubIds); showHome(); showCardBig(9); }
if (new URLSearchParams(location.search).has('rewardtest')) {  // test: 500 💎 doar pentru toate provocarile + victorie, de maxim 2 ori pe zi
  const res = [];
  try {
    const saved = JSON.stringify(prog); prog = { wins: {}, total: 0, packs: [], gems: 0, session: {} };
    const round = (diff) => { for (const k of Object.keys(CHALLENGES)) completeChallenge(k, true); game.diff = diff; startMatch(1); game.score = [1, 0]; endMatch(); };
    startMatch(1); game.diff = 1; game.score = [2, 0]; endMatch(); res.push('doar meci castigat: gemuri=' + prog.gems);
    round(1); res.push('runda 1 (Normal): gemuri=' + prog.gems + ' azi=' + prog.daily.count);
    round(2); res.push('runda 2 (Greu): gemuri=' + prog.gems + ' azi=' + prog.daily.count);
    round(1); res.push('runda 3: azi=' + prog.daily.count + ' ramase=' + rewardsLeft());
    setTimeout(() => { res.push('gemuri primite in total: ' + prog.gems + ' (asteptat 500 + 1000 = 1500)'); prog = JSON.parse(saved); saveProg(); const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre); }, 4500);
  } catch (e) { res.push('ERR ' + e.stack); }
}
if (new URLSearchParams(location.search).has('unlocktest')) {  // test: 5 victorii pe Normal cu o echipa din Spania deblocheaza Atletico
  const res = [];
  try {
    const saved = JSON.stringify(prog); prog = { wins: {}, total: 0, packs: [], gems: 0, session: {} };
    res.push('la inceput: Real=' + isUnlocked('rma') + ' Barca=' + isUnlocked('fcb') + ' Atletico=' + isUnlocked('atm') + ' Athletic=' + isUnlocked('ath') + ' (mai trebuie ' + winsNeeded('ath') + ') Betis=' + winsNeeded('bet') + ' LegendeMondiale=' + isUnlocked('legw'));
    applyClubs(['rma', 'fcb']); game.diff = 1;
    for (let i = 0; i < 5; i++) { startMatch(1); game.score = [2, 1]; game.half = 2; endMatch(); }
    res.push('dupa 5 victorii: Athletic=' + isUnlocked('ath') + ' Villarreal=' + isUnlocked('vil') + ' mesaj="' + $('msg').textContent.split('\n').slice(1, 3).join(' / ') + '"');
    game.diff = 0; startMatch(1); game.score = [3, 0]; endMatch(); res.push('pe Usor: total=' + prog.total);
    prog.total = 9; game.diff = 2; startMatch(1); game.score = [1, 0]; endMatch(); res.push('a 10-a victorie: LegendeRomania=' + isUnlocked('legro') + ' / Mondiale=' + isUnlocked('legw'));
    res.push('gemuri castigate=' + prog.gems);
    // pachet: 4000 gemuri -> o echipa din Spania
    prog.gems = 4000; openPacks(); const before = lockedIn(COUNTRIES[0]).length;
    $('ppGrid').querySelector('[data-c="es"]').click();
    res.push('pachet Spania: gemuri=' + prog.gems + ' blocate ' + before + '->' + lockedIn(COUNTRIES[0]).length + ' nou=' + prog.packs.join(',') + ' etapa=' + $('poStage').textContent.slice(0, 20));
    $('packOpen').click(); res.push('card=' + $('poStage').textContent.slice(0, 30)); $('packOpen').click(); res.push('echipa=' + $('poStage').textContent.slice(0, 40)); $('packOpen').click();
    prog = JSON.parse(saved); saveProg();
  } catch (e) { res.push('ERR ' + e.stack); }
  const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
}
if (new URLSearchParams(location.search).has('pickshot')) { showHome(); openPick(); }
if (new URLSearchParams(location.search).has('hubshot')) { showHome(); openTrain(); }
if (new URLSearchParams(location.search).has('packshot')) { prog.gems = 9000; showHome(); openPacks(); }
if (new URLSearchParams(location.search).has('openshot')) { const c0 = COUNTRIES[0]; openPackAnim(c0, c0.clubs[5]); poNext(); clearTimeout(poTimer); }   // test: poza cu alegerea echipelor
if (new URLSearchParams(location.search).has('picktest')) {    // test: alegi tara si echipele, apoi meci
  const res = [];
  try {
    showHome(); openPick();
    res.push('tari=' + $('pkCountries').children.length + ' echipe Spania=' + $('pkClubs').children.length);
    $('pkCountries').querySelector('[data-c="ro"]').click(); $('pkClubs').querySelector('[data-k="fcsb"]').click();
    $('pkCountries').querySelector('[data-c="leg"]').click(); $('pkClubs').querySelector('[data-k="legw"]').click();
    res.push('ales: ' + $('pkMine').textContent + ' vs ' + $('pkOpp').textContent);
    $('pkDone').click();
    res.push('home: ' + $('hmMine').textContent + ' VS ' + $('hmOpp').textContent + ' | atacant=' + squad[0][9].d.name + ' / ' + squad[1][9].d.name + ' | ' + $('hmOvr').textContent);
    startMatch(1); for (let i = 0; i < 3000; i++) tick(1 / 60, 0);
    res.push('meci: ' + game.score.join('-') + ' t0=' + $('t0').textContent + ' t1=' + $('t1').textContent + ' log=' + log.slice(-2).join(' / '));
    if (!new URLSearchParams(location.search).has('keep')) applyClubs(['rma', 'fcb']);
  } catch (e) { res.push('ERR ' + e.stack); }
  const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
}
if (new URLSearchParams(location.search).has('hometest')) {    // test: ecranul principal si butoanele lui
  const res = [], vis = (id) => !$(id).classList.contains('hidden');
  try {
    showHome(); res.push('home=' + vis('home') + ' carduri=' + $('hmPitch').children.length + ' ' + $('hmOvr').textContent);
    $('hmPitch').children[9].click(); res.push('card mare=' + vis('hmCard') + ' (' + $('hmCard').querySelector('.c-name').textContent + ')'); $('hmCard').click();
    $('hmSet').click(); res.push('setari=' + vis('menu') + ' home=' + vis('home')); $('setBack').click();
    $('hmTrain').click(); res.push('VERSUS AI: hub=' + vis('trainPanel') + ' ' + $('trSession').textContent.slice(0, 30)); $('trPlay').click(); for (let i = 0; i < 60; i++) tick(1 / 60, 0); res.push('meci: state=' + game.state);
    toMenu(); res.push('inapoi: home=' + vis('home') + ' state=' + game.state);
    $('hmPacks').click(); res.push('shop=' + vis('shopPanel'));
  } catch (e) { res.push('ERR ' + e.stack); }
  const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
}
if (new URLSearchParams(location.search).has('crosstest')) {   // test: centrare de pe margine si pasa cu joystick-ul tinut in alta parte
  const res = [], dt = 1 / 60, T = (n) => { for (let i = 0; i < n; i++) tick(dt, 0); };
  try {
    startMatch(1); T(120);
    const me = humans[0], s = squad[myTeam][0].sign, w = squad[myTeam][8], st = squad[myTeam][9];
    w.x = s * (HALF_L - 22); w.z = 25; st.x = s * (HALF_L - 10); st.z = 1;
    ball.freeKick = null; ball.owner = null; setOwner(w); ball.protectT = 1; me.ctrl = w;
    LOCAL.pressed.add('KeyX'); T(1);
    res.push('centrare: aer=' + !ball.owner + ' vy=' + ball.vy.toFixed(1) + ' tinta=' + (ball.passTarget ? ball.passTarget.d.name : 'punct'));
    let who = null; for (let i = 0; i < 150 && !who; i++) { T(1); if (ball.owner) who = ball.owner.d.name; if (ball.lastPlayer && ball.lastPlayer !== w && !who && ball.lastPlayer.team === myTeam) who = 'cap: ' + ball.lastPlayer.d.name; }
    res.push('dupa centrare: ' + (who || 'nimeni') + ' log=' + log.slice(-2).join(' / '));
    // pasa scurta, apoi tinem joystick-ul in directia opusa: colegul trebuie sa prinda totusi mingea
    const a = squad[myTeam][6], b = squad[myTeam][5];
    a.x = 0; a.z = 0; b.x = s * 12; b.z = 3; ball.owner = null; ball.freeKick = null; setOwner(a); me.ctrl = a; ball.protectT = 1;
    for (const q of players) if (q.team !== myTeam) { q.x = -s * 40; q.z = 30; }
    LOCAL.keys.add('KeyD'); if (s < 0) { LOCAL.keys.delete('KeyD'); LOCAL.keys.add('KeyA'); }
    LOCAL.pressed.add('KeyF'); T(2);
    LOCAL.keys.clear(); LOCAL.keys.add(s > 0 ? 'KeyA' : 'KeyD');      // fugim invers
    T(120);
    res.push('pasa: owner=' + (ball.owner ? ball.owner.d.name : 'nimeni') + ' (trebuia ' + b.d.name + ')');
    LOCAL.keys.clear();
  } catch (e) { res.push('ERR ' + e.stack); }
  const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
}
if (new URLSearchParams(location.search).has('selltest') || new URLSearchParams(location.search).has('sellshot')) {   // test: vanzarea jucatorilor
  const res = [], saved = JSON.stringify(prog), shot = new URLSearchParams(location.search).has('sellshot');
  setTimeout(() => {
    try {
      prog.coll = []; prog.squad = {}; prog.gems = 1000;
      const a = addToCollection(pickWeighted(90, 95)), b = addToCollection(pickWeighted(80, 84)); prog.coll.push(academyCard());
      prog.squad[TEAMS[0].id] = [b.uid, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      showHome(); openShop(); $('spSell').click();
      res.push('de vandut=' + $('clGrid').querySelectorAll('.cl-item').length + ' (b e in echipa)');
      if (!shot) {
        const el = $('clGrid').querySelector('[data-u="' + a.uid + '"]'); el.click(); res.push('prima atingere: gemuri=' + prog.gems + ' ask=' + el.classList.contains('ask'));
        $('clGrid').querySelector('[data-u="' + a.uid + '"]').click(); res.push('vandut ' + a.ovr + ': gemuri=' + prog.gems + ' (pret ' + sellPrice(a) + ') ramase=' + prog.coll.length);
      }
    } catch (e) { res.push('ERR ' + e.stack); }
    if (!shot) { prog = JSON.parse(saved); saveProg(); }
    const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); if (!shot) document.body.append(pre);
  }, 0);
}
if (new URLSearchParams(location.search).has('cointest')) {    // test: bani, obiective zilnice, magazin cu bani
  const res = [], saved = JSON.stringify(prog);
  setTimeout(() => {
    try {
      prog.coins = 0; prog.obj = null; prog.coll = [];
      startMatch(1); game.score = [3, 0]; for (let i = 0; i < 3; i++) dailyAdd('goals'); endMatch();
      res.push('dupa victorie amical: bani=' + prog.coins + ' obiective=' + JSON.stringify(prog.obj));
      prog.rank.vs = { div: 0, stage: 1, stars: 0, shields: 5, champ: 0 }; startRanked('vs'); game.score = [1, 0]; endMatch(); res.push('dupa victorie Versus: bani=' + prog.coins);
      showHome(); openDaily(); const cl = $('dyList').querySelector('.claim'); res.push('obiective gata=' + $('dyList').querySelectorAll('.claim').length); if (cl) cl.click(); res.push('dupa luat: bani=' + prog.coins);
      prog.coins = 70000; openShop(); $('csChamp').click(); res.push('pachet campion: bani=' + prog.coins + ' carte=' + (prog.coll[0] && prog.coll[0].club));

      res.push('sezon=' + S.name + ' jocuri=' + Object.values(WINTER_GAMES).map((g) => g.name).join('/'));
    } catch (e) { res.push('ERR ' + e.stack); }
    prog = JSON.parse(saved); saveProg();
    const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
  }, 0);
}
if (new URLSearchParams(location.search).has('dailyshot')) setTimeout(() => { prog.obj = { date: today(), got: [0], win: 2, goals: 5 }; showHome(); openDaily(); }, 0);
if (new URLSearchParams(location.search).has('seasonshot')) setTimeout(() => { showHome(); openWinter(); }, 0);
if (new URLSearchParams(location.search).has('myteamtest')) {  // test: echipa mea ramane, pachetul de 2 saptamani
  const res = [], saved = JSON.stringify(prog), savedClubs = clubIds.slice();
  setTimeout(() => {
    try {
      prog.myClub = 'rma'; prog.coll = []; prog.squad = {}; applyClubs(['rma', 'fcb']);
      const c = addToCollection(pickWeighted(90, 95)); prog.squad.rma = [0, 0, 0, 0, 0, 0, 0, 0, 0, c.uid, 0]; applyClubs(['rma', 'fcb']);
      res.push('echipa mea: atacant=' + TEAMS[0].players[9].name + ' (card ' + cardD(c).name + ')');
      applyClubs(['liv', 'fcb']); showHome(); res.push('joc cu Liverpool: atacant=' + TEAMS[0].players[9].name + ' buton inapoi=' + !$('hmMyTeam').classList.contains('hidden') + ' ' + $('hmOvr').textContent);
      prog.rank.vs = { div: 2, stage: 3, stars: 0, shields: 5, champ: 0 }; startRanked('vs'); res.push('JOACĂ cu: ' + TEAMS[0].name + ' vs ' + TEAMS[1].name); toMenu();
      $('hmMyTeam').click(); res.push('inapoi: ' + TEAMS[0].name + ' atacant=' + TEAMS[0].players[9].name);
      const r = packRot(); prog.gems = 7000; openShop(); $('spRot').click(); res.push('pachet ' + r.n + ' (' + r.left + ' zile): gemuri=' + prog.gems + ' card=' + prog.coll[prog.coll.length - 1].club);
    } catch (e) { res.push('ERR ' + e.stack); }
    prog = JSON.parse(saved); saveProg(); applyClubs(savedClubs);
    const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
  }, 0);
}
if (new URLSearchParams(location.search).has('t58test')) {     // test v58: premii la etape, training cu 5/7/10, pachet auriu
  const res = [], saved = JSON.stringify(prog);
  setTimeout(() => {
    try {
      prog.gems = 0; prog.orbs = 0; prog.youth = 0; prog.champGift = 0;
      prog.rank.vs = { div: 1, stage: 2, stars: 2, shields: 5, champ: 0 }; rankResult('vs', true);
      res.push('etapa urcata: ' + divLine(prog.rank.vs) + ' gemuri=' + prog.gems + ' orbs=' + prog.orbs + ' tineri=' + prog.youth);
      prog.rank.vs = { div: 5, stage: 1, stars: 2, shields: 0, champ: 0 }; const t = rankResult('vs', true);
      res.push('FC Champion: gemuri=' + prog.gems + ' orbs=' + prog.orbs + ' tineri=' + prog.youth + ' campion=' + prog.champGift);
      prog.myClub = clubIds[0]; applyClubs(clubIds); const key = upgKey(TEAMS[0].id, TEAMS[0].players[9]); prog.train[key] = 9; prog.youth = 20;
      trainPlayer(9); res.push('training 9->' + prog.train[key] + ' tineri=' + prog.youth); trainPlayer(9); res.push('10->' + prog.train[key] + ' tineri=' + prog.youth);
      prog.gems = 25000; openShop(); $('spGoldPk').click(); const c = prog.coll[prog.coll.length - 1]; res.push('pachet auriu: gemuri=' + prog.gems + ' nota=' + c.ovr);
    } catch (e) { res.push('ERR ' + e.stack); }
    prog = JSON.parse(saved); saveProg();
    const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
  }, 0);
}
if (new URLSearchParams(location.search).has('romtest')) {     // test: Ziua Romaniei
  const res = [], saved = JSON.stringify(prog);
  setTimeout(() => {
    try {
      prog.romEv = { y: 2026, wins: 0, got: [] }; showHome();
      res.push('eveniment=' + ROM_EVENT + ' banner=' + !$('hmRom').classList.contains('hidden') + ' pachet=' + packRot().n);
      openRom(); res.push('XI: ' + $('rmXI').textContent.slice(0, 80));
      $('rmPlay').click(); res.push('meci: ' + TEAMS[0].name + ' vs ' + TEAMS[1].name + ' rom=' + game.rom + ' dif=' + game.rankDiff);
      game.score = [2, 1]; endMatch(); res.push('final: ' + $('msg').textContent.split('\n').slice(-2).join(' / '));
      toMenu(); openRom(); $('rmTrack').querySelector('.claim').click(); res.push('premiu 1: bani=' + prog.coins);
      const pool = cardPool().filter((p) => isRomanian(p) && p.ovr >= 80 && p.ovr <= 95); res.push('pachet Romania: ' + pool.length + ' jucatori: ' + pool.map((p) => p.d.name + ' ' + p.ovr).join(', '));
    } catch (e) { res.push('ERR ' + e.stack); }
    prog = JSON.parse(saved); saveProg();
    const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
  }, 0);
}
if (new URLSearchParams(location.search).has('romshot')) setTimeout(() => { showHome(); openRom(); }, 0);
if (new URLSearchParams(location.search).has('portshot')) setTimeout(() => {   // poze mari cu fetele de pe carduri (pentru verificare)
  const w = document.createElement('div'); w.style.cssText = 'position:fixed;inset:0;z-index:999;background:#223;display:flex;flex-wrap:wrap;gap:6px;padding:6px';
  const ds = TEAMS[0].players.concat(TEAMS[1].players).slice(0, 12);
  ds.forEach((d) => { PORTRAITS.clear(); const u = portrait(d); w.insertAdjacentHTML('beforeend', `<div style="text-align:center;color:#fff;font:11px sans-serif"><img src="${u}" style="width:140px;height:140px;background:#456;border-radius:8px"><br>${d.name}</div>`); });
  document.body.append(w);
}, 500);
if (new URLSearchParams(location.search).has('formtest')) {    // test: formatii
  const res = [], saved = JSON.stringify(prog);
  setTimeout(() => {
    try {
      prog.forms = ['4-3-3']; prog.form = '4-3-3'; prog.formWins = 9; prog.gems = 12000; applyClubs([prog.myClub, 'fcb']);
      const before = TEAMS[0].players[9].sho;
      startMatch(1); game.score = [1, 0]; endMatch(); res.push('dupa a 10-a victorie: formatii=' + prog.forms.join(','));
      toMenu(); openForm(); $('fmList').querySelector('[data-f="4-4-2"]').click(); res.push('aleasa=' + prog.form + ' roluri=' + squad[0].map((p) => p.role).join('') + ' pozitie slot 7=' + $('hmPitch').querySelectorAll('.card')[7].querySelector('.c-pos').textContent);
      $('fmList').querySelector('[data-f="3-4-3"]').click(); res.push('cumparat 3-4-3: gemuri=' + prog.gems + ' sut ' + before + '->' + TEAMS[0].players[9].sho);
      startMatch(1); for (let i = 0; i < 300; i++) tick(1 / 60, 0); res.push('meci ok, stare=' + game.state);
    } catch (e) { res.push('ERR ' + e.stack); }
    prog = JSON.parse(saved); saveProg(); applyClubs(clubIds);
    const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
  }, 0);
}
if (new URLSearchParams(location.search).has('formshot')) setTimeout(() => { prog.forms = ['4-3-3', '4-4-2']; showHome(); openForm(); }, 0);
if (new URLSearchParams(location.search).has('posshot')) setTimeout(() => { const p = pickWeighted(85, 90); openPlayerReveal(p.country, p.club, p.d, p.role); poNext(); clearTimeout(poTimer); }, 0);
if (new URLSearchParams(location.search).has('markettest')) {  // test: piata de jucatori
  const res = [], saved = JSON.stringify(prog);
  setTimeout(() => {
    try {
      prog.coins = 100000; prog.coll = []; showHome(); openShop(); $('spMarket').click();
      res.push('lista=' + $('mkGrid').children.length + ' sezoane=' + [...$('mkSeason').options].map((o) => o.text).join('/'));
      $('mkName').value = 'hagi'; $('mkGo').click(); res.push('hagi: ' + mkShown.map((o) => o.d.name + ' ' + o.ovr + (o.ver ? ' ' + o.ver : '')).join(', '));
      $('mkName').value = ''; $('mkOvr').value = '90'; $('mkCountry').value = 'es'; $('mkGo').click(); res.push('90+ Spania: ' + mkShown.length + ' (primul ' + (mkShown[0] && mkShown[0].d.name + ' ' + mkShown[0].ovr) + ')');
      $('mkOvr').value = '0'; $('mkCountry').value = ''; $('mkName').value = 'hagi'; $('mkSeason').value = 'ro'; $('mkGo').click();
      const el = $('mkGrid').querySelector('.cl-item'); el.click(); el.click(); const c = prog.coll[prog.coll.length - 1];
      res.push('cumparat: ' + cardD(c).name + ' ver=' + c.ver + ' ovr=' + c.ovr + ' bani=' + prog.coins);
    } catch (e) { res.push('ERR ' + e.stack); }
    prog = JSON.parse(saved); saveProg();
    const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
  }, 0);
}
if (new URLSearchParams(location.search).has('marketshot')) setTimeout(() => { prog.coins = 50000; showHome(); openMarket(); }, 0);
if (new URLSearchParams(location.search).has('locktest')) {    // test: porecla si echipa o data la 3 luni
  const res = [], saved = JSON.stringify(prog);
  setTimeout(() => {
    try {
      prog.name = 'Leul'; prog.nameAt = Date.now(); prog.myClub = 'rma'; prog.myLook = null; prog.lookAt = 0; showHome();
      $('hmName').click(); res.push('porecla blocata=' + $('nameModal').classList.contains('hidden') + ' "' + $('toast').textContent + '"');
      openPick(); pkSel[0] = 'fcb'; $('pkMakeMine').click(); $('pkMakeMine').click(); res.push('echipa: ' + myTeamName() + ' TEAMS0=' + TEAMS[0].name + ' atacant=' + TEAMS[0].players[9].name + ' id=' + TEAMS[0].id);
      pkSel[0] = 'liv'; $('pkMakeMine').click(); res.push('a doua oara: "' + $('toast').textContent + '"');
    } catch (e) { res.push('ERR ' + e.stack); }
    prog = JSON.parse(saved); saveProg(); applyClubs(clubIds);
    const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
  }, 0);
}
if (new URLSearchParams(location.search).has('clubtest')) {    // test: toate echipele se construiesc corect
  const res = [], bad = [];
  try {
    for (const c of COUNTRIES) { res.push(c.name + '=' + c.clubs.length); for (const k of c.clubs) { const t = buildTeam(k); if (t.players.length !== 11 || t.bench.length !== 5 || t.players.some((d) => !d.name || isNaN(d.spd + d.sho + d.pas + d.dri + d.def))) bad.push(k.id); } }
    const ids = COUNTRIES.flatMap((c) => c.clubs.map((k) => k.id)); const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
    res.push('gresite=' + bad.join(',') + ' dubluri=' + dup.join(',') + ' total=' + ids.length);
    applyClubs(['fey', 'rap']); startMatch(1); for (let i = 0; i < 600; i++) tick(1 / 60, 0); res.push('meci Feyenoord-Rapid: ' + game.state + ' ' + TEAMS[0].name + ' vs ' + TEAMS[1].name);
  } catch (e) { res.push('ERR ' + e.stack); }
  const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
}
if (new URLSearchParams(location.search).has('pack3test')) {   // test: pachet cu 3 jucatori, deschis prin atingeri
  const res = [], saved = JSON.stringify(prog);
  setTimeout(() => {
    try {
      prog.gems = 4000; prog.coll = []; showHome(); openShop(); $('spPlayer').click();
      res.push('colectie=' + prog.coll.length + ' faza=' + poData.phase + ' pachet=' + !!$('poStage').querySelector('.po-pack'));
      const phases = []; for (let i = 0; i < 14 && !$('packOpen').classList.contains('hidden'); i++) { clearTimeout(poTimer); poNext(); phases.push(poData.phase + (poData.phase === 'walk' ? poStep : '')); }
      res.push('pasi: ' + phases.join(' > ') + ' | inchis=' + $('packOpen').classList.contains('hidden') + ' note=' + poData.list.map((x) => x.ovr).join(','));
    } catch (e) { res.push('ERR ' + e.stack); }
    prog = JSON.parse(saved); saveProg();
    const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
  }, 0);
}
{ const ps = new URLSearchParams(location.search).get('packstage'); if (ps) setTimeout(() => {   // poze: pachetul inchis / rezumatul
  prog.gems = 4000; showHome(); openShop(); $('spPlayer').click();
  if (ps === 'sum') for (let i = 0; i < 9 && poData.phase !== 'close'; i++) { clearTimeout(poTimer); poNext(); }
  clearTimeout(poTimer);
}, 0); }
if (new URLSearchParams(location.search).has('cardshot')) setTimeout(() => { showHome(); showCardBig(9); }, 0);
if (new URLSearchParams(location.search).has('perr')) setTimeout(() => { showHome(); const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = window.__perr || 'ok'; document.body.append(pre); }, 0);
{ const rs = new URLSearchParams(location.search).get('replayshot'); if (rs) setTimeout(() => {   // poza din reluare: rs = cat de aproape de final (0..1)
  startMatch(1); for (let i = 0; i < 120; i++) tick(1 / 60, 0);
  const s = Math.sign(squad[1][0].x) || 1; ball.owner = null; ball.x = s * 30; ball.z = 6; ball.y = 0.3; ball.vx = s * 24; ball.vz = -1.2; ball.vy = 1.5; ball.lastTouch = 0; ball.lastPlayer = squad[0][9];
  for (const q of players) if (q.team === 1) { q.x = -s * 20; q.z = 30; }
  for (let i = 0; i < 150; i++) { ball.x = s * (20 + i * 0.22); ball.z = 6 - i * 0.03; ball.y = 0.3 + Math.sin(i / 150 * 3) * 0.8; record(); }   // mingea merge spre poarta
  ball.lastPlayer = squad[0][9]; goal(0);
  for (let i = 0; i < 900 && game.state !== 'replay'; i++) tick(1 / 60, 0);
  const end = rec.length - 1, st = game.rp; game.rp = st + (end - st) * +rs; game.rpHold = true;
  for (let i = 0; i < 90; i++) tick(1 / 60, 0);
  const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = 'stare=' + game.state + ' scor=' + game.score.join('-') + ' minge x=' + ball.x.toFixed(1) + ' camera x=' + camera.position.x.toFixed(1); document.body.append(pre);
}, 300); }
if (new URLSearchParams(location.search).has('passrate')) {    // test: cate pase ale omului ajung la colegi (in meci, cu adversari)
  const res = [];
  setTimeout(() => {
    try {
      const dt = 1 / 60, T = (n) => { for (let i = 0; i < n; i++) tick(dt, 0); };
      let ok = 0, bad = 0, lost = 0, n = 0; const why = {};
      startMatch(1); T(200);
      for (let k = 0; k < 40; k++) {
        const me = humans[0], mates = squad[myTeam].filter((q) => !q.isGK && players.includes(q));
        const p = mates[(k * 7) % mates.length]; ball.freeKick = null; ball.throwIn = null; ball.cornerK = null; game.cornerSet = null; ball.owner = null; setOwner(p); me.ctrl = p; ball.protectT = 0.5; game.state = 'play'; game.freeze = 0;
        T(20);
        if (ball.owner !== p) { lost++; continue; }
        // directia: spre un coleg la intamplare (ca omul care tine joystick-ul spre el)
        const cands = mates.filter((q) => q !== p && Math.hypot(q.x - p.x, q.z - p.z) > 6 && Math.hypot(q.x - p.x, q.z - p.z) < 30);
        const m = cands[k % Math.max(1, cands.length)]; if (!m) continue;
        const dx = m.x - p.x, dz = m.z - p.z, l = Math.hypot(dx, dz);
        LOCAL.stick.x = dx / l; LOCAL.stick.z = dz / l; LOCAL.stick.mag = 1; LOCAL.pressed.add('KeyF'); T(1); LOCAL.stick.mag = 0;
        n++; let who = null; for (let i = 0; i < 180 && !who; i++) { T(1); if (ball.owner && ball.owner !== p) who = ball.owner; if (game.state !== 'play') break; }
        if (who && who.team === p.team) ok++; else { bad++; why[who ? 'adversar' : game.state !== 'play' || ball.throwIn || ball.freeKick ? 'afara' : 'nimeni'] = (why[who ? 'adversar' : game.state !== 'play' || ball.throwIn || ball.freeKick ? 'afara' : 'nimeni'] || 0) + 1; }
      }
      res.push('pase=' + n + ' reusite=' + ok + ' pierdute=' + bad + ' (' + Math.round(ok / Math.max(1, n) * 100) + '%) ' + JSON.stringify(why));
    } catch (e) { res.push('ERR ' + e.stack); }
    const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
  }, 0);
}
if (new URLSearchParams(location.search).has('cornertest') || new URLSearchParams(location.search).has('cornershot')) {   // test: corner - jucatori in careu, lovituri de cap
  const res = [], shot = new URLSearchParams(location.search).has('cornershot');
  setTimeout(() => {
    try {
      const dt = 1 / 60, T = (n) => { for (let i = 0; i < n; i++) tick(dt, 0); };
      let heads = 0, inBox = 0, n = shot ? 1 : 6;
      startMatch(1); T(100);
      for (let k = 0; k < n; k++) {
        const atk = k % 2, side = squad[atk][0].sign, def = 1 - atk;   // echipa atk ataca spre +side
        ball.owner = null; ball.freeKick = null; ball.x = side * (HALF_L + 1); ball.z = 10; ball.y = 0.2; ball.vx = ball.vz = 0; ball.lastTouch = def; game.state = 'play';
        checkBounds(side * (HALF_L - 1));
        const box = players.filter((q) => q.team === atk && !q.isGK && Math.abs(q.x - side * HALF_L) < 17 && Math.abs(q.z) < 20).length;
        inBox += box; if (shot) { T(30); return; }
        const tk = ball.owner; let first = null; for (let i = 0; i < 200 && ball.owner === tk; i++) T(1);
        let h = 0; for (let i = 0; i < 240; i++) { T(1); if (!first && ball.lastPlayer && ball.lastPlayer !== tk) first = ball.lastPlayer; if (!first && ball.owner && ball.owner !== tk) first = ball.owner; if (players.some((q) => q.jumpT > 0.3)) h = 1; if (game.state !== 'play') break; }
        heads += h; res.push('corner ' + (k + 1) + ': in careu=' + box + ' cap=' + (h ? 'da' : 'nu') + ' prima atingere=' + (first ? (first.isGK ? 'portar' : first.team === atk ? 'atac' : 'aparare') : '-'));
        game.state = 'play'; kickoff(0); T(60);
      }
      res.push('total lovituri de cap: ' + heads + ' din ' + n);
    } catch (e) { res.push('ERR ' + e.stack); }
    const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); if (!shot) document.body.append(pre);
  }, 0);
}
if (new URLSearchParams(location.search).has('benchtest') || new URLSearchParams(location.search).has('benchshot')) {   // test: rezerve
  const res = [], saved = JSON.stringify(prog), shot = new URLSearchParams(location.search).has('benchshot');
  setTimeout(() => {
    try {
      prog.lineup = {}; showHome(); openBench(); const inN = TEAMS[0].bench[2].name, outN = TEAMS[0].players[9].name;
      res.push('rezerve=' + $('bnBench').children.length + ' ' + $('bnOvr').textContent);
      if (!shot) {
        $('bnBench').children[2].click(); $('bnXI').children[9].click();
        res.push('dupa: slot9=' + TEAMS[0].players[9].name + ' (trebuia ' + inN + ') iesit pe banca=' + TEAMS[0].bench.some((d) => d.name === outN));
        applyClubs(clubIds); res.push('ramane dupa reincarcare=' + (TEAMS[0].players[9].name === inN));
        $('bnBench').children[1].click(); $('bnXI').children[0].click(); res.push('portar cu jucator de camp: ' + $('toast').textContent);
      }
    } catch (e) { res.push('ERR ' + e.stack); }
    if (!shot) { prog = JSON.parse(saved); saveProg(); applyClubs(clubIds); }
    const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); if (!shot) document.body.append(pre);
  }, 0);
}
if (new URLSearchParams(location.search).has('sticktest')) {   // test: cat de repede asculta jucatorul tau de joystick
  const res = [];
  setTimeout(() => {
    try {
      const dt = 1 / 60, T = (n) => { for (let i = 0; i < n; i++) tick(dt, 0); };
      startMatch(1); T(60); const h = humans[0], p = squad[myTeam][6]; ball.owner = null; ball.freeKick = null; setOwner(squad[myTeam][2]); h.ctrl = p; p.x = 0; p.z = 0;
      for (const q of players) if (q !== p) { q.x = -40; q.z = 30; }
      const o = squad[1 - myTeam][9]; o.x = 6; o.z = -9; ball.owner = null; setOwner(o); o.holdT = 99;
      LOCAL.stick.x = 1; LOCAL.stick.z = 0; LOCAL.stick.mag = 1; T(90);
      const v0 = p.vx; LOCAL.stick.x = -1; let t = 0; while (p.vx > 0 && t < 3) { T(1); t += dt; }
      let tf = 0; while (p.fx > -0.9 && tf < 3) { T(1); tf += dt; }
      LOCAL.stick.x = 0; LOCAL.stick.z = -1; let t2 = 0; while (p.vz > -2 && t2 < 3) { T(1); t2 += dt; }
      res.push('control pastrat=' + (h.ctrl === p) + ' fx=' + p.fx.toFixed(2) + ' vx=' + p.vx.toFixed(1) + ' vz=' + p.vz.toFixed(1) + ' stun=' + p.stunT + ' state=' + game.state);
      res.push('viteza=' + v0.toFixed(1) + ' intoarcere completa in ' + t.toFixed(2) + 's, privire in +' + tf.toFixed(2) + 's, viraj 90° in ' + t2.toFixed(2) + 's');
      LOCAL.stick.mag = 0;
    } catch (e) { res.push('ERR ' + e.stack); }
    const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
  }, 0);
}
if (new URLSearchParams(location.search).has('ranktest')) {    // test: ligi, steluțe, protectoare, FC Champion
  const res = [], saved = JSON.stringify(prog);
  setTimeout(() => {
    try {
      prog.rank.vs = { div: 0, stage: 1, stars: 0, shields: 5, champ: 0 };
      for (let i = 0; i < 3; i++) rankResult('vs', true);
      res.push('3 victorii la Slab -> ' + divLine(prog.rank.vs));
      rankResult('vs', false); res.push('pierdere -> ' + divLine(prog.rank.vs) + ' scuturi=' + prog.rank.vs.shields);
      prog.rank.vs = { div: 5, stage: 5, stars: 1, shields: 2, champ: 0 }; rankResult('vs', false); rankResult('vs', false);
      res.push('Legendary 2 pierderi -> ' + divLine(prog.rank.vs) + ' scuturi=' + prog.rank.vs.shields);
      prog.rank.vs = { div: 5, stage: 1, stars: 2, shields: 0, champ: 0 }; rankResult('vs', true); res.push('-> ' + divLine(prog.rank.vs));
      for (let i = 0; i < 10; i++) rankResult('vs', true); res.push('10 la champion: cadou=' + prog.champGift);
      prog.rank.vs = { div: 4, stage: 3, stars: 0, shields: 5, champ: 0 };
      startRanked('vs'); res.push('meci ranked: rank=' + game.rank + ' diff=' + game.rankDiff + ' adversar=' + TEAMS[1].name + ' repriza=' + periodLen().toFixed(0) + 's');
      game.score = [2, 1]; endMatch(); res.push('final: ' + $('msg').textContent.split('\n').slice(-2).join(' / '));
      startMatch(1); res.push('meci amical: rank=' + game.rank);
    } catch (e) { res.push('ERR ' + e.stack); }
    if (!new URLSearchParams(location.search).has('keep')) { prog = JSON.parse(saved); saveProg(); }
    const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
  }, 0);
}
if (new URLSearchParams(location.search).has('playshot')) setTimeout(() => { showHome(); openPlay(); }, 0);
if (new URLSearchParams(location.search).has('t51test')) {     // test v51: sut puternic, iesirea portarului, plonjon la parada
  const res = [], dt = 1 / 60, T = (n) => { for (let i = 0; i < n; i++) tick(dt, 0); };
  try {
    startMatch(1); T(120);
    const me = humans[0], s = squad[myTeam][0].sign, st = squad[myTeam][9], k = gkOf(1 - myTeam);
    for (const q of players) if (q.team === myTeam && !q.isGK) { q.x = -s * 20; q.z = -30; }
    st.x = s * (HALF_L - 18); st.z = 2; st.fx = s; st.fz = 0; ball.freeKick = null; ball.owner = null; setOwner(st); ball.protectT = 1; me.ctrl = st;
    LOCAL.pressed.add('PowerShot'); T(1);
    res.push('sut puternic: v=' + Math.hypot(ball.vx, ball.vz).toFixed(1) + ' vy=' + ball.vy.toFixed(1));
    let dove = false, out = ''; for (let i = 0; i < 90; i++) { T(1); if (k.diveT > 0) dove = true; if (ball.owner) { out = ball.owner.d.name; break; } }
    res.push('portar plonjeaza=' + dove + ' minge la=' + (out || 'nimeni') + ' scor=' + game.score.join('-'));
    // iesirea portarului: adversarul vine spre poarta mea
    startMatch(1); T(120);
    const op = squad[1 - myTeam][9], g = gkOf(myTeam);
    for (const q of players) if (q !== op && q !== g) { q.x = s * 30; q.z = 30; }
    op.x = -s * (HALF_L - 22); op.z = 0; ball.freeKick = null; ball.owner = null; setOwner(op); ball.protectT = 0;
    const gx0 = g.x; me.ctrl = squad[myTeam][5]; LOCAL.pressed.add('KeyV'); T(1);
    res.push('iesire: rushT=' + (g.rushT || 0).toFixed(2));
    let lunge = false; for (let i = 0; i < 120; i++) { op.vx = op.vz = 0; T(1); if (g.lungeT > 0) lunge = true; }
    res.push('portarul a iesit ' + Math.abs(g.x - gx0).toFixed(1) + 'm, deposedare=' + lunge + ' minge la=' + (ball.owner ? ball.owner.d.name : 'nimeni'));
    // centrare cu X de oriunde
    startMatch(1); T(120);
    const w = squad[myTeam][8]; w.x = s * 10; w.z = 20; ball.freeKick = null; ball.owner = null; setOwner(w); me.ctrl = w; ball.protectT = 1;
    LOCAL.pressed.add('KeyX'); T(1);
    res.push('centrare X: aer=' + !ball.owner + ' vy=' + ball.vy.toFixed(1));
  } catch (e) { res.push('ERR ' + e.stack); }
  const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
}
if (new URLSearchParams(location.search).has('auttest')) {     // test: autul echipei tale asteapta oricat, apoi il arunci tu
  const res = [], dt = 1 / 60, T = (n) => { for (let i = 0; i < n; i++) tick(dt, 0); };
  try {
    startMatch(1); T(120);
    ball.owner = null; ball.freeKick = null; ball.x = 10; ball.z = HALF_W + 1; ball.y = BALL_R; ball.vx = ball.vz = ball.vy = 0; ball.lastTouch = 1 - myTeam;
    checkBounds(ball.x);
    const who = ball.owner; res.push('aut pentru echipa ' + (who && who.team) + ' (eu=' + myTeam + ') arunca ' + (who && who.d.name));
    T(1200);
    res.push('dupa 20 s: owner=' + (ball.owner ? ball.owner.d.name + '/t' + ball.owner.team : 'nimeni') + ' throwIn=' + !!ball.throwIn + ' fk=' + !!ball.freeKick + ' state=' + game.state);
    LOCAL.pressed.add('KeyF'); T(30);
    res.push('dupa PASA: owner=' + (ball.owner ? ball.owner.d.name : 'nimeni (mingea e in aer)') + ' throwIn=' + !!ball.throwIn);
  } catch (e) { res.push('ERR ' + e.stack); }
  const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
}
if (new URLSearchParams(location.search).has('traintest')) {   // test: cele trei antrenamente, cu taste apasate automat
  const res = [], dt = 1 / 60, T = (n) => { for (let i = 0; i < n; i++) tick(dt, 0); };
  const press = (code) => { LOCAL.keys.add(code); LOCAL.pressed.add(code); }, rel = (code) => { LOCAL.keys.delete(code); LOCAL.released.add(code); };
  try {
    openTrain(); startSprint(); T(200);
    press('KeyD'); press('ShiftLeft'); T(600); rel('KeyD'); rel('ShiftLeft');
    res.push('sprint: best=' + (game.drill && game.drill.best ? game.drill.best.toFixed(2) : 'nimic') + ' x=' + game.drill.p.x.toFixed(1));
    drillCleanup(); startFkDrill(); T(60);
    res.push('fk: aim=' + !!game.fkAim + ' wall=' + players.length + ' state=' + game.state);
    press('KeyG'); T(30); rel('KeyG'); T(400);
    res.push('fk dupa sut: n=' + game.drill.n + ' scor=' + game.drill.score + ' faza=' + game.drill.phase + ' state=' + game.state);
    drillCleanup(); startPenDrill();
    for (let k = 0; k < 5; k++) { T(100); press('KeyG'); T(20); rel('KeyG'); T(260); }
    drillCleanup(); startPassDrill(); T(100);
    for (let k = 0; k < 40 && game.drill && game.drill.phase === 'run'; k++) { const o = ball.owner, tg = game.drill.target; if (o && tg) { const dx = tg.x - o.x, dz = tg.z - o.z, l = Math.hypot(dx, dz); LOCAL.stick.x = dx / l; LOCAL.stick.z = dz / l; LOCAL.stick.mag = 1; ['KeyD','KeyA','KeyW','KeyS'].forEach((c) => LOCAL.keys.delete(c)); if (dx > 0.3 * l) press('KeyD'); if (dx < -0.3 * l) press('KeyA'); if (dz > 0.3 * l) press('KeyS'); if (dz < -0.3 * l) press('KeyW'); T(2); press('KeyF'); T(1); rel('KeyF'); ['KeyD','KeyA','KeyW','KeyS'].forEach(rel); LOCAL.stick.mag = 0; } T(90); }
    res.push('pase: scor=' + (game.drill ? game.drill.score + ' faza=' + game.drill.phase + ' t=' + game.drill.t.toFixed(1) : 'terminat') + ' rezultat=' + $('trResult').textContent);
    res.push('pen: ' + (game.drill ? 'n=' + game.drill.n : 'terminat') + ' rezultat="' + $('trResult').textContent + '" panou=' + !$('trainPanel').classList.contains('hidden'));
  } catch (e) { res.push('ERR ' + e.stack); }
  const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
}
if (new URLSearchParams(location.search).has('maninfo')) {      // test: cum e construit manechinul
  const pre = document.createElement('pre'); pre.id = 'simout'; document.body.append(pre);
  const iv = setInterval(() => { if (window.__manInfo) { pre.textContent = JSON.stringify(window.__manInfo); clearInterval(iv); } }, 200);
}
if (new URLSearchParams(location.search).has('fktest')) {       // test: fault langa careu pentru echipa omului
  const res = [], dt = 1 / 60;
  try {
    startMatch(1); for (let i = 0; i < 100; i++) tick(dt, 0);
    const me = humans[0].team, opp = squad[1 - me][6], victim = squad[me][9], side = squad[1 - me][0].sign;
    ball.x = -side * (HALF_L - 24); ball.z = 4; victim.x = ball.x; victim.z = ball.z; setOwner(victim);
    foul(opp, victim, false);
    res.push('panel=' + !$('fkPanel').classList.contains('hidden') + ' rows=' + $('fkList').children.length + ' best=' + $('fkList').firstElementChild.textContent);
    $('fkList').firstElementChild.click();
    res.push('aim=' + !!game.fkAim + ' taker=' + (game.fkAim && game.fkAim.taker.d.name));
    for (let i = 0; i < 160; i++) tick(dt, 0);
    if (new URLSearchParams(location.search).get('fktest') === 'aim') { game.fkAim.curve = 0.35; game.fkAim.aimZ = -2; throw new Error('stop-aim'); }
    keys.add('KeyG'); pressed.add('KeyG'); for (let i = 0; i < 40; i++) tick(dt, 0); keys.delete('KeyG'); released.add('KeyG');
    for (let i = 0; i < 50; i++) tick(dt, 0);
    res.push('after: aim=' + !!game.fkAim + ' owner=' + (ball.owner ? ball.owner.d.name : 'none') + ' ballv=' + Math.hypot(ball.vx, ball.vz).toFixed(1) + ' curve=' + (ball.curve || 0).toFixed(2) + ' dots=' + fkDots.visible);
    for (let i = 0; i < 120; i++) tick(dt, 0);
    res.push('score=' + game.score.join('-') + ' log=' + log.slice(-3).join(' / '));
  } catch (e) { res.push('ERR ' + e.stack); }
  const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
}
if (new URLSearchParams(location.search).has('subtest')) {      // test: deschide echipa si face o schimbare
  const res = [];
  try {
    startMatch(1); for (let i = 0; i < 30; i++) tick(1 / 60, 0);
    openTeam(true);
    const before = squad[0][9].d.name;
    $('tpField').querySelector('[data-i="9"]').click(); $('tpBench').querySelector('[data-i="4"]').click();
    res.push(before + ' -> ' + squad[0][9].d.name + ' subs=' + subsUsed[0] + ' benchOut=' + bench[0][4].d.name + '/' + bench[0][4].out + ' paused=' + game.paused);
    $('tpField').querySelector('[data-i="0"]').click(); $('tpBench').querySelector('[data-i="1"]').click();
    res.push('gk-check subs=' + subsUsed[0] + ' toast=' + $('toast').textContent);
  } catch (e) { res.push('ERR ' + e.stack); }
  const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
}
if (new URLSearchParams(location.search).has('tricktest')) {     // test: apasa SPRINT de 2 ori cu mingea la picior
  const res = [], dt = 1 / 60;
  try {
    startMatch(1);
    for (let i = 0; i < 120; i++) tick(dt, 0);
    pressed.add('KeyF'); tick(dt, 0);
    for (let i = 0; i < 60; i++) tick(dt, 0);
    setOwner(humans[0].ctrl); ball.protectT = 3; ball.freeKick = null;
    res.push('owner=' + (ball.owner ? ball.owner.d.name + '/t' + ball.owner.team : 'none') + ' ctrl=' + humans[0].ctrl.d.name + ' state=' + game.state + ' fk=' + !!ball.freeKick);
    const tap = () => { keys.add('ShiftLeft'); pressed.add('ShiftLeft'); tick(dt, 0); keys.delete('ShiftLeft'); released.add('ShiftLeft'); tick(dt, 0); };
    tap(); for (let i = 0; i < 6; i++) tick(dt, 0); tap();
    res.push('after: trickT=' + (ball.trickT || 0).toFixed(2) + ' y=' + ball.y.toFixed(2) + ' owner=' + (ball.owner ? ball.owner.d.name : 'none') + ' tapT=' + (humans[0].tapT || 0).toFixed(2));
  } catch (e) { res.push('ERR ' + e.stack); }
  const pre = document.createElement('pre'); pre.id = 'simout'; pre.textContent = res.join(' | '); document.body.append(pre);
}
