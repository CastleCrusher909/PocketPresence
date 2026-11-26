import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { TEAMS, DIFFICULTY, DEFAULT_SETTINGS, FIELD } from './config.js';
import { clamp, lerp, ordinal, fmtClock } from './util.js';
import { buildField } from './render/field.js';
import { buildStadium } from './render/stadium.js';
import { Markers, ViewModel } from './render/props.js';
import { PlaySim, predictLanding, throwSpeed } from './sim/play.js';
import { PLAYS, PLAY_CATEGORIES } from './sim/playbook.js';
import { Game } from './game/rules.js';
import { HUD } from './ui/hud.js';
import { Input } from './input.js';
import { GameAudio } from './audio.js';

// ------------------------------------------------------------------ renderer / scene
const canvas = document.getElementById('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.6));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#060a14');
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.35;

// night sky dome with light-pollution glow at the horizon
{
  const geo = new THREE.SphereGeometry(700, 32, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: 'varying vec3 vP; void main(){ float h = clamp(vP.y, 0.0, 1.0); vec3 top = vec3(0.012,0.018,0.04); vec3 hor = vec3(0.09,0.11,0.19); gl_FragColor = vec4(mix(hor, top, pow(h, 0.45)), 1.0); }',
  });
  scene.add(new THREE.Mesh(geo, mat));
}

const camera = new THREE.PerspectiveCamera(64, window.innerWidth / window.innerHeight, 0.05, 1500);
camera.rotation.order = 'YXZ';
scene.add(camera);

buildField(scene, renderer);
const stadium = buildStadium(scene);
const markers = new Markers(scene);
const viewmodel = new ViewModel(camera, TEAMS.home);

const settings = { ...DEFAULT_SETTINGS };
const hud = new HUD();
const audio = new GameAudio();
const input = new Input(canvas);
const sim = new PlaySim(scene, DIFFICULTY[settings.difficulty], onSimEvent);

// ------------------------------------------------------------------ state
let game = null;
let state = 'menu';            // menu | playcall | presnap | live | result | modal | paused
let prevState = null;
let time = 0;
let yaw = 0, pitch = -0.06;
let charging = false, charge = 0;
let showTags = true, showRoutes = true, routeFade = 1;
let excite = 0.15, exciteBoost = 0;
let shake = 0;
let eyeH = 1.93, fallT = 0;
let pending = null, pendingT = 0;
let lastPlay = PLAYS[0];
// play-call menu selection: category index + sub-category index per category
let pcCat = 1, pcSub = [0, 0, 0, 0];
let boardMsg = null, boardMsgT = 0;
let qbTackled = false;

// ------------------------------------------------------------------ menu
const menu = document.getElementById('menu');
document.getElementById('menuHelp').innerHTML =
  'You are the quarterback. Mouse to look, <b>hold left click</b> to build power and release to throw where you are looking. ' +
  'WASD to move, Shift to sprint, Space to snap. Press <b>H</b> in game for all controls.';
document.getElementById('btnStart').addEventListener('click', startGame);
document.getElementById('btnHelpClose').addEventListener('click', () => toggleHelp(false));
document.getElementById('btnResume').addEventListener('click', () => resume());
document.getElementById('btnControls').addEventListener('click', () => toggleHelp(true));
document.getElementById('btnQuit').addEventListener('click', () => quitToMenu());
document.getElementById('btnRestart').addEventListener('click', (e) => {
  const b = e.currentTarget;
  if (!b.classList.contains('confirm')) { b.classList.add('confirm'); b.innerHTML = '<span>Click again to restart</span>'; return; }
  closePauseUI();
  hud.hideModal(); hud.hidePlaycall(); hud.hideBanner(); hud.prompt(null);
  startGame();
});
// pause-menu settings apply immediately
const pSens = document.getElementById('pSens'), pDiff = document.getElementById('pDiff');
const pSound = document.getElementById('pSound'), pTags = document.getElementById('pTags'), pRoutes = document.getElementById('pRoutes');
pSens.addEventListener('input', () => { settings.sensitivity = +pSens.value; document.getElementById('optSens').value = pSens.value; syncPauseUI(); });
pDiff.addEventListener('change', () => { settings.difficulty = pDiff.value; sim.diff = DIFFICULTY[pDiff.value]; document.getElementById('optDiff').value = pDiff.value; });
pSound.addEventListener('change', () => { settings.sound = pSound.checked; audio.setEnabled(pSound.checked); });
pTags.addEventListener('change', () => { showTags = pTags.checked; });
pRoutes.addEventListener('change', () => { showRoutes = pRoutes.checked; });
// segmented difficulty control drives the (hidden) select
document.querySelectorAll('#pDiffSeg button').forEach((btn) => btn.addEventListener('click', () => {
  pDiff.value = btn.dataset.v;
  pDiff.dispatchEvent(new Event('change'));
  syncPauseUI();
}));
// sliders show their filled portion in gold
function sliderFill(el) { el.style.setProperty('--fill', `${((el.value - el.min) / (el.max - el.min)) * 100}%`); }
const optSens = document.getElementById('optSens');
optSens.addEventListener('input', () => sliderFill(optSens));
sliderFill(optSens);
function syncPauseUI() {
  pSens.value = settings.sensitivity;
  sliderFill(pSens);
  document.getElementById('pSensVal').textContent = `${(+settings.sensitivity).toFixed(1)}×`;
  pDiff.value = settings.difficulty;
  document.querySelectorAll('#pDiffSeg button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === settings.difficulty)));
  pSound.checked = settings.sound !== false;
  pTags.checked = showTags;
  pRoutes.checked = showRoutes;
}

function startGame() {
  audio.init();
  settings.quarterMinutes = +document.getElementById('optQuarter').value;
  settings.difficulty = document.getElementById('optDiff').value;
  settings.sensitivity = +document.getElementById('optSens').value;
  sim.diff = DIFFICULTY[settings.difficulty];
  game = new Game(settings);
  pcCat = 1; pcSub = [0, 0, 0, 0];
  menu.classList.add('hidden');
  hud.show(true);
  hud.modal({
    kicker: 'OPENING KICKOFF',
    title: `${TEAMS.home.name.toUpperCase()} RECEIVE`,
    body: `Touchback. You start at your own 25.<br><span style="color:#a9b3c4">Tip: zone defenders read your eyes, so look them off before you throw.</span>`,
    actions: [{ label: 'TAKE THE FIELD', key: 'Enter', run: () => { hud.hideModal(); game.startPossession(25); toPlaycall(); } }],
  });
  state = 'modal';
}

function quitToMenu() {
  closePauseUI();
  hud.hideModal(); hud.hidePlaycall(); hud.hideBanner(); hud.prompt(null);
  hud.show(false);
  menu.classList.remove('hidden');
  state = 'menu';
  game = null;
  setupDisplayFormation();
}

function toggleHelp(v) {
  const h = document.getElementById('help');
  const on = v ?? h.classList.contains('hidden');
  h.classList.toggle('hidden', !on);
  if (on) input.unlock();
}

// ------------------------------------------------------------------ flow
function setupDisplayFormation() {
  const yard = game ? game.ballYard : 25;
  sim.setup({ play: lastPlay, bx: game ? game.ballX : 0, losZ: 50 - yard, down: game?.down, toGo: game?.toGo, yardLine: yard });
  markers.setLOS(50 - yard);
  markers.setFirstDown(game ? game.fdZ : 50 - yard - 10);
  markers.clearRoutes();
  viewmodel.set(lastPlay.form !== 'under' ? 'ready' : 'hidden');
}

// audible = true when coming back from the line (keeps the running play clock)
function toPlaycall(audible = false) {
  state = 'playcall';
  input.unlock();
  charging = false;
  qbTackled = false;
  fallT = 0;
  if (!audible) game.playClock = 40;
  if (!audible) setupDisplayFormation();
  yaw = 0; pitch = -0.06;
  if (game.mode === 'conversion' && pcCat === 3) pcCat = 1;
  if (!audible && game.down === 4 && game.mode !== 'conversion') { pcCat = 3; pcSub[3] = 0; }  // 4th down: open on special teams
  renderPlaycall();
  hud.prompt(null);
}
function kickItems() {
  const items = [{ label: 'PUNT', sub: game.down === 4 ? 'Flip the field' : 'Punt it away (gives up the ball)', action: doPunt }];
  const d = game.fieldGoalDistance();
  items.push(game.canKickFG()
    ? { label: 'FIELD GOAL', sub: `${d} yds · ${Math.round(game.fgChance(d) * 100)}%`, action: doFG }
    : { label: 'FIELD GOAL', sub: `${d} yds · out of range`, action: () => {}, disabled: true });
  return items;
}
function currentMenu() {
  const cats = PLAY_CATEGORIES.map((c) => ({ ...c, disabled: c.id === 'st' && game.mode === 'conversion' }));
  const c = cats[pcCat], sub = c.subs[pcSub[pcCat]];
  if (c.id === 'st' && sub.id === 'kick') return { cats, items: kickItems(), plays: [] };
  return { cats, items: null, plays: PLAYS.filter((p) => p.cat === c.id && p.sub === sub.id) };
}
function renderPlaycall() {
  const m = currentMenu();
  hud.showPlaycall({
    cats: m.cats, cat: pcCat, sub: pcSub[pcCat], game, plays: m.plays, items: m.items, onPick: pickPlay,
    onCat: (i) => { pcCat = i; renderPlaycall(); },
    onSub: (i) => { pcSub[pcCat] = i; renderPlaycall(); },
  });
}

function pickPlay(play) {
  if (state !== 'playcall' && state !== 'presnap') return;
  lastPlay = play;
  hud.hidePlaycall();
  hud.fade(true);
  setTimeout(() => hud.fade(false), 160);
  sim.setup({ play, bx: game.ballX, losZ: game.losZ, down: game.down, toGo: game.toGo, yardLine: game.ballYard });
  markers.setLOS(game.losZ);
  markers.setFirstDown(game.fdZ);
  markers.showRoutes(sim.routeOverlay());
  routeFade = 1;
  viewmodel.set(play.form !== 'under' ? 'ready' : 'hidden');
  yaw = 0; pitch = -0.06;
  eyeH = play.form !== 'under' ? 1.93 : 1.7;
  state = 'presnap';
  // picking a play is a click or key press, which browsers accept as permission to capture the mouse
  input.lock();
}

function doSnap() {
  if (state !== 'presnap') return;
  input.lock();   // Space is a key press too, so this works if the earlier capture didn't
  sim.snap();
  state = 'live';
  charging = false;
}

function finishPlay() {
  const res = sim.result;
  const out = game.applyResult(res);
  out.note = `vs ${res.coverage}`;
  showOutcome(out);
}

function showOutcome(out, delay = 2.6) {
  hud.banner(out.headline, out.sub || '', out.note || '', !!out.big, delay * 1000);
  if (out.sound) audio.play(out.sound);
  if (out.sound === 'td' || out.big) { exciteBoost = 1; }
  if (out.headline.includes('TOUCHDOWN') && out.sound === 'td') { boardMsg = 'TOUCHDOWN!'; boardMsgT = 6; }
  if (out.headline.includes('FIELD GOAL IS GOOD')) { boardMsg = 'IT\'S GOOD!'; boardMsgT = 4; }
  pending = out;
  pendingT = delay;
  state = 'result';
}

function proceed(out) {
  pending = null;
  switch (out.next) {
    case 'pat': return patChoice();
    case 'kickoff': return afterEvent(() => runOppDrive(25, 'Kickoff, touchback'));
    case 'oppDrive': return afterEvent(() => runOppDrive(out.oppStart));
    case 'receive': game.startPossession(25); return afterEvent(toPlaycall);
    default: return afterEvent(toPlaycall);
  }
}

function patChoice() {
  state = 'modal';
  input.unlock();
  hud.modal({
    kicker: 'TOUCHDOWN', title: 'POINT AFTER',
    body: scoreHTML() + 'Kick the extra point (94%) or go for two from the 2-yard line?',
    actions: [
      { label: 'KICK EXTRA POINT', key: '1', run: () => { hud.hideModal(); const r = game.extraPoint(); showOutcome(r, 2); } },
      { label: 'GO FOR TWO', key: '2', run: () => { hud.hideModal(); game.startConversion(); toPlaycall(); } },
    ],
  });
}

function doPunt() { hud.hidePlaycall(); showOutcome(game.punt(), 2.4); }
function doFG() { hud.hidePlaycall(); showOutcome(game.kickFieldGoal(), 2.4); }

function runOppDrive(start, pre = '') {
  state = 'modal';
  input.unlock();
  const r = game.simulateOpponentDrive(start);
  if (r.outcome === 'td') { boardMsg = `${TEAMS.away.abbr} TD`; boardMsgT = 4; audio.play('groan'); }
  if (r.outcome === 'turnover') { audio.play('roar'); exciteBoost = 1; }
  hud.modal({
    kicker: `${TEAMS.away.name.toUpperCase()} POSSESSION · STARTED AT THEIR ${start}`,
    title: r.headline,
    body: (pre ? `<div style="color:#a9b3c4">${pre}</div>` : '') + r.lines.map((l) => `<div>${l}</div>`).join('') + scoreHTML(),
    actions: [{ label: 'TAKE THE FIELD', key: 'Enter', run: () => { hud.hideModal(); game.startPossession(r.ourStart); afterEvent(toPlaycall); } }],
  });
}

function scoreHTML() {
  return `<div class="score"><span class="h">${TEAMS.home.abbr} ${game.score.home}</span><span class="a">${TEAMS.away.abbr} ${game.score.away}</span><span style="background:#232b3a">${game.quarterText()} ${game.clockText()}</span></div>`;
}

// Handles the end of quarters / half / game before continuing.
function afterEvent(next) {
  if (!game || game.over) return;
  if (game.clock > 0) { next(); return; }
  const q = game.quarter;
  const tr = game.endQuarter();
  state = 'modal';
  input.unlock();
  hud.hidePlaycall();
  if (tr.type === 'final') return showFinal();
  if (tr.type === 'half') {
    audio.play('cheer');
    hud.modal({
      kicker: 'HALFTIME', title: `${TEAMS.home.abbr} ${game.score.home} – ${TEAMS.away.abbr} ${game.score.away}`,
      body: statLine() + `<div style="margin-top:8px;color:#a9b3c4">${TEAMS.away.name} receive the second-half kickoff.</div>`,
      actions: [{ label: 'START 2ND HALF', key: 'Enter', run: () => { hud.hideModal(); runOppDrive(25, 'Second-half kickoff, touchback'); } }],
    });
    return;
  }
  if (tr.type === 'overtime') {
    hud.modal({
      kicker: 'TIED AFTER REGULATION', title: 'OVERTIME',
      body: `Win the coin toss: you get the ball at your 25.`,
      actions: [{ label: 'PLAY OVERTIME', key: 'Enter', run: () => { hud.hideModal(); game.startPossession(25); toPlaycall(); } }],
    });
    return;
  }
  hud.modal({
    kicker: `END OF ${ordinal(q)} QUARTER`, title: `${TEAMS.home.abbr} ${game.score.home} – ${TEAMS.away.abbr} ${game.score.away}`,
    body: statLine(),
    actions: [{ label: 'CONTINUE', key: 'Enter', run: () => { hud.hideModal(); next(); } }],
  });
}

function statLine() {
  const s = game.stats;
  const pct = s.att ? Math.round((s.comp / s.att) * 100) : 0;
  return `<div>Passing: <b>${s.comp}/${s.att}</b> (${pct}%), <b>${s.yds}</b> yds, ${s.td} TD, ${s.int} INT</div><div>Rushing: ${s.rushYds} yds · Sacked ${s.sacks}×</div>`;
}

function showFinal() {
  state = 'modal';
  const w = game.score.home > game.score.away ? 'VICTORY' : game.score.home < game.score.away ? 'DEFEAT' : 'TIE GAME';
  audio.play(w === 'VICTORY' ? 'td' : 'groan');
  hud.modal({
    kicker: 'FINAL', title: w,
    body: scoreHTML() + statLine(),
    actions: [
      { label: 'PLAY AGAIN', key: 'Enter', run: () => { hud.hideModal(); startGame(); } },
      { label: 'MAIN MENU', run: () => { hud.hideModal(); quitToMenu(); } },
    ],
  });
}

function delayOfGame() {
  const back = Math.min(5, game.ballYard / 2);
  game.ballYard -= back;
  game.toGo = game.firstDownYard - game.ballYard;
  game.playClock = 40;
  game.clockRunning = false;
  hud.banner('DELAY OF GAME', `${Math.round(back)}-yard penalty, replay ${ordinal(game.down)} down`, '', false, 2200);
  audio.whistle();
  toPlaycall();
}

// ------------------------------------------------------------------ input
input.on('key', (code) => {
  audio.init();
  if (!document.getElementById('help').classList.contains('hidden')) {
    if (code === 'KeyH' || code === 'Escape' || code === 'Enter') toggleHelp(false);
    return;
  }
  if ((code === 'Escape' || code === 'KeyP') && state !== 'menu') {
    if (state === 'paused') { if (performance.now() - pausedAt > 200) resume(); }
    else pause();
    return;
  }
  if (state === 'paused') return;
  if (code === 'KeyH' && state !== 'menu') { if (state === 'live') pause(); toggleHelp(true); return; }
  if (code === 'KeyT') { showTags = !showTags; hud.toast(showTags ? 'Receiver tags on' : 'Receiver tags off'); return; }
  if (state === 'modal' && hud.modalActions) {
    const a = hud.modalActions.find((x) => (x.key === 'Enter' && code === 'Enter') || (x.key && code === `Digit${x.key}`));
    if (a) a.run();
    else if (code === 'Enter' || code === 'Space') hud.modalActions[0].run();
    return;
  }
  if (state === 'playcall') {
    const nCats = PLAY_CATEGORIES.length;
    if (code === 'KeyQ' || code === 'KeyE') {
      do { pcCat = (pcCat + (code === 'KeyE' ? 1 : -1) + nCats) % nCats; }
      while (game.mode === 'conversion' && PLAY_CATEGORIES[pcCat].id === 'st');
      renderPlaycall();
      return;
    }
    if (code === 'KeyA' || code === 'KeyD') {
      const n = PLAY_CATEGORIES[pcCat].subs.length;
      pcSub[pcCat] = (pcSub[pcCat] + (code === 'KeyD' ? 1 : -1) + n) % n;
      renderPlaycall();
      return;
    }
    const m = code.match(/^Digit(\d)$/);
    if (m) {
      const idx = m[1] === '0' ? 9 : +m[1] - 1;
      const menu = currentMenu();
      if (menu.items) { const it = menu.items[idx]; if (it && !it.disabled) it.action(); }
      else if (menu.plays[idx]) pickPlay(menu.plays[idx]);
    }
    return;
  }
  if (state === 'presnap') {
    if (code === 'Space') doSnap();
    if (code === 'Tab') toPlaycall(true);
    if (code === 'KeyR') { showRoutes = !showRoutes; }
    return;
  }
});

input.on('down', (button) => {
  audio.init();
  if (state === 'menu' || state === 'modal' || state === 'playcall' || state === 'paused') return;
  if (!input.locked) { input.lock(); return; }
  if (state !== 'live') return;
  if (button === 0 && sim.canThrow()) { charging = true; charge = 0; }
  if (button === 2) {
    if (charging) { charging = false; sim.pumpFake(); }
    else if (sim.canThrow()) sim.pumpFake();
  }
});

input.on('up', (button) => {
  if (button === 0 && charging) {
    charging = false;
    releaseThrow();
  }
});

input.on('lock', (locked) => {
  // Esc while the mouse is captured releases it: treat that as "pause"
  if (!locked && (state === 'live' || state === 'presnap') && document.getElementById('help').classList.contains('hidden')) pause();
});

let pausedAt = 0;
function pause() {
  if (state === 'paused' || state === 'menu') return;
  prevState = state;
  state = 'paused';
  pausedAt = performance.now();
  charging = false;
  input.unlock();
  syncPauseUI();
  const g = game;
  document.getElementById('pauseScore').innerHTML = g
    ? `<b>${TEAMS.home.abbr} ${g.score.home} – ${g.score.away} ${TEAMS.away.abbr}</b>` +
      `${g.quarterText()} qtr ${g.clockText()} · ${g.downText()} at ${g.spotText()}<br>` +
      `You: ${g.stats.comp}/${g.stats.att}, ${g.stats.yds} yds, ${g.stats.td} TD, ${g.stats.int} INT`
    : '';
  const rb = document.getElementById('btnRestart');
  rb.classList.remove('confirm'); rb.innerHTML = '<span>Restart game</span>';
  document.getElementById('pause').classList.remove('hidden');
  document.body.classList.add('paused');
}
function closePauseUI() {
  document.body.classList.remove('paused');
  document.getElementById('pause').classList.add('hidden');
  document.getElementById('help').classList.add('hidden');
}
function resume() {
  if (state !== 'paused') return;
  closePauseUI();
  state = prevState;
  if (state === 'live' || state === 'presnap') input.lock();
}

// ------------------------------------------------------------------ aiming
const _dir = new THREE.Vector3();
const _right = new THREE.Vector3();
// The throw leaves exactly along the line of sight (the crosshair), from just in front of the eyes.
function aimDir() {
  const cp = Math.cos(pitch);
  return new THREE.Vector3(-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp);
}
function releasePoint() {
  const q = sim.qb;
  return new THREE.Vector3(q.x, eyeH, q.z).addScaledVector(aimDir(), 0.5);
}
// Where a throw released right now, with the current power, would come down.
function previewLanding(power) {
  const v = aimDir().multiplyScalar(throwSpeed(power));
  return predictLanding(releasePoint(), v);
}

function releaseThrow() {
  if (!sim.canThrow()) return;
  const ok = sim.throwBall(releasePoint(), aimDir(), charge);
  if (ok) viewmodel.set('throwing');
}

// ------------------------------------------------------------------ sim events
let lastPop = 0;
function onSimEvent(e) {
  switch (e.type) {
    case 'snap': audio.hut(sim.play.form !== 'under' ? 'Hut!' : 'Set, hut!'); break;
    case 'received': viewmodel.set('holding'); break;
    case 'handoff': viewmodel.set('hidden'); audio.thud(0.25, 300); break;
    case 'throw': audio.whoosh(); exciteBoost = Math.max(exciteBoost, 0.45); break;
    case 'pump': viewmodel.set('pump'); hud.toast('Pump fake'); break;
    case 'catch': audio.catchSnd(); exciteBoost = Math.max(exciteBoost, 0.5); break;
    case 'drop': audio.thud(0.3, 260); hud.toast('Dropped!'); break;
    case 'breakup': audio.thud(0.5, 200); hud.toast('Broken up!'); break;
    case 'int': audio.groan(); hud.toast('INTERCEPTED!', 1600); viewmodel.set('hidden'); break;
    case 'tackle':
    case 'sack':
      audio.hit();
      if (e.who === 'QB') { hud.hit(); shake = 1; qbTackled = true; viewmodel.set('hidden'); }
      else {
        const c = sim.by[e.who];
        const d = c ? Math.hypot(c.x - sim.qb.x, c.z - sim.qb.z) : 30;
        shake = Math.max(shake, clamp(0.35 - d / 40, 0, 0.35));
      }
      if (e.type === 'sack') exciteBoost = 0.8;
      break;
    case 'pop':
      if (time - lastPop > 0.08) { audio.pads(); lastPop = time; }
      break;
    case 'brokenTackle': hud.toast('Broken tackle!'); exciteBoost = Math.max(exciteBoost, 0.6); break;
    case 'fumble': hud.toast('FUMBLE!', 1500); exciteBoost = 1; break;
    case 'scramble': hud.toast('Scramble! Past the line: no more passing', 1600); break;
    case 'whistle': audio.whistle(); break;
  }
}

// ------------------------------------------------------------------ update
function qbControl(dt) {
  let f = 0, r = 0;
  if (input.down('KeyW')) f += 1;
  if (input.down('KeyS')) f -= 1;
  if (input.down('KeyD')) r += 1;
  if (input.down('KeyA')) r -= 1;
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const rx = Math.cos(yaw), rz = -Math.sin(yaw);
  let mx = fx * f + rx * r, mz = fz * f + rz * r;
  const l = Math.hypot(mx, mz);
  if (l > 0) { mx /= l; mz /= l; }
  // where the QB's eyes are pointed (for defenders reading him)
  const look = { x: sim.qb.x - Math.sin(yaw) * 16, z: sim.qb.z - Math.cos(yaw) * 16 };
  return { mx, mz, sprint: input.down('ShiftLeft') || input.down('ShiftRight'), lookYaw: yaw, look };
}

function updateLook(dt) {
  const [dx, dy] = input.consumeMouse();
  const s = 0.0021 * settings.sensitivity;
  yaw -= dx * s;
  pitch -= dy * s;
  const k = 1.7 * dt;
  if (input.down('ArrowLeft')) yaw += k;
  if (input.down('ArrowRight')) yaw -= k;
  if (input.down('ArrowUp')) pitch += k * 0.6;
  if (input.down('ArrowDown')) pitch -= k * 0.6;
  pitch = clamp(pitch, -1.25, 0.95);
}

function update(dt) {
  time += dt;
  if (state === 'paused') return;
  if (state !== 'menu') updateLook(dt);
  else { yaw = Math.sin(time * 0.12) * 0.45; pitch = -0.05 + Math.sin(time * 0.09) * 0.03; }

  const ctrl = state === 'menu' ? null : qbControl(dt);
  switch (state) {
    case 'playcall':
    case 'presnap': {
      game.tick(dt, false);
      if (state === 'presnap') game.playClock -= dt;   // play clock waits while you pick a play
      if (game.clock <= 0 && game.clockRunning) { hud.hidePlaycall(); afterEvent(toPlaycall); break; }
      if (game.playClock <= 0) { delayOfGame(); break; }
      sim.update(dt, ctrl);
      break;
    }
    case 'live': {
      game.tick(dt, true);
      if (charging) charge = Math.min(1, charge + dt / 1.2);
      if (charging && !sim.canThrow()) charging = false;
      viewmodel.charge = charging ? charge : 0;
      sim.update(dt, ctrl);
      if (sim.phase === 'dead' && sim.deadT > 1.4) finishPlay();
      break;
    }
    case 'result': {
      sim.update(dt, ctrl);
      pendingT -= dt;
      if (pendingT <= 0 && pending) proceed(pending);
      break;
    }
    case 'modal':
    case 'menu':
      sim.update(dt, null);
      break;
  }
  sim.animate(dt);

  // ---- camera ----
  const qb = sim.qb;
  const under = sim.play && sim.play.form === 'under' && sim.phase === 'pre';
  const targetEye = sim.result && sim.result.kneel ? 1.05 : under ? 1.7 : 1.93;
  eyeH = lerp(eyeH, targetEye, clamp(dt * (under ? 10 : 5), 0, 1));
  const spd = Math.hypot(qb.vx, qb.vz);
  const bob = Math.sin(time * (6 + spd * 1.1)) * 0.025 * clamp(spd / 6, 0, 1);
  let y = eyeH + bob;
  let roll = 0, pAdd = 0;
  if (qbTackled) {
    fallT = Math.min(1, fallT + dt * 2.6);
    const e = 1 - Math.pow(1 - fallT, 3);
    y = lerp(eyeH, 0.42, e);
    roll = 0.75 * e;
    pAdd = 0.35 * e;
  }
  shake = Math.max(0, shake - dt * 2.2);
  const sh = shake * shake * 0.06;
  camera.position.set(qb.x + (Math.random() - 0.5) * sh, y + (Math.random() - 0.5) * sh, qb.z);
  camera.rotation.set(pitch + pAdd + (Math.random() - 0.5) * sh * 0.5, yaw, roll);
  viewmodel.update(dt, bob * 0.6);

  // ---- markers ----
  const routesOn = showRoutes && (state === 'presnap');
  routeFade = lerp(routeFade, routesOn ? 1 : 0, clamp(dt * (routesOn ? 8 : 3), 0, 1));
  markers.setRoutesOpacity(routeFade);
  let aimYds = 0;
  if (state === 'live' && charging) {
    const a = previewLanding(charge);
    aimYds = Math.hypot(a.x - qb.x, a.z - qb.z);
    const col = charge < 0.4 ? '#ffffff' : charge < 0.75 ? '#f5c518' : '#ff8a3d';
    markers.setAim(a.x, a.z, true, col, clamp(aimYds / 16, 0.55, 3), aimYds, qb.x, qb.z);
    markers.fadeChevNearCrosshair(camera);  // small up close, grows downfield
  } else markers.setAim(0, 0, false);

  // ---- crowd / stadium ----
  let target = state === 'live' ? (sim.ball.state === 'air' ? 0.55 : 0.32) : 0.18;
  exciteBoost = Math.max(0, exciteBoost - dt * 0.25);
  excite = lerp(excite, Math.max(target, exciteBoost), clamp(dt * 3, 0, 1));
  stadium.update(time, excite, game ? game.losZ - 8 : 17);
  audio.setCrowd(excite);
  if (boardMsgT > 0) boardMsgT -= dt;
  if (game) {
    stadium.scoreboard.draw(boardMsgT > 0 ? { message: boardMsg } : {
      home: game.score.home, away: game.score.away, clock: game.clockText(), quarter: `${game.quarterText()} QTR`, down: `${game.downText()} · ${game.spotText()}`,
    });
  } else stadium.scoreboard.draw({ message: 'GAME DAY' });

  // ---- HUD ----
  if (game) {
    hud.scorebug(game);
    const w = window.innerWidth, h = window.innerHeight;
    const tagsOn = showTags && (state === 'presnap' || (state === 'live' && sim.ball.state !== 'air' && (sim.carrier === qb || sim.ball.state === 'snap') && !sim.qbRunner));
    hud.tags(sim, camera, tagsOn, w, h, charging);
    hud.meter(charging, charge, sim.canThrow() || state !== 'live', aimYds);
    hud.crosshair(state === 'live' || state === 'presnap');
    if (state === 'presnap') {
      hud.prompt(input.locked
        ? `<kbd>SPACE</kbd> snap · <kbd>TAB</kbd> audible · <kbd>R</kbd> routes${game.down === 3 || game.down === 4 ? ` · ${game.downText()}` : ''}`
        : `<kbd>SPACE</kbd> to snap and take control of your eyes · <kbd>TAB</kbd> audible`);
    } else if (state === 'live' && !input.locked) {
      hud.prompt('<kbd>CLICK</kbd> to grab the mouse');
    } else hud.prompt(null);
  }
}

// ------------------------------------------------------------------ loop
function onResize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.fov = w / h < 1 ? 78 : 64;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', onResize);
onResize();

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  update(dt);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

setupDisplayFormation();
document.getElementById('loading').classList.add('hidden');
requestAnimationFrame(frame);

// Debug / test hooks
window.__qb = {
  get state() { return state; }, sim, get game() { return game; }, camera,
  start: startGame,
  pick: (i) => { const m = currentMenu(); pickPlay(m.plays[i] || m.plays[0]); },
  pickId: (id) => pickPlay(PLAYS.find((p) => p.id === id)),
  menu: (c, sb) => { pcCat = c; pcSub[c] = sb ?? 0; renderPlaycall(); },
  plays: PLAYS,
  snap: doSnap,
  look: (y, p) => { yaw = y; pitch = p; },
  // aim the crosshair so a throw with power p lands on (x, z), then throw
  throwAt: (x, z, p = 0.75) => {
    const q = sim.qb;
    const d = Math.hypot(x - q.x, z - q.z), v = throwSpeed(p), g = 10.73, dy = 1.3 - eyeH;
    const disc = v ** 4 - g * (g * d * d + 2 * dy * v * v);
    yaw = Math.atan2(-(x - q.x), -(z - q.z));
    pitch = disc < 0 ? Math.PI / 4 : Math.atan((v * v - Math.sqrt(disc)) / (g * d));
    return sim.throwBall(releasePoint(), aimDir(), p);
  },
  pause, resume, hud,
  preview: (p) => previewLanding(p),
  modal: () => hud.modalActions && hud.modalActions[0].run(),
  setTime: (s) => { if (game) game.clock = s; },
  // advance the game by `sec` seconds in fixed steps (works even when the tab is hidden)
  step: (sec, fn) => {
    const n = Math.round(sec * 60);
    for (let i = 0; i < n; i++) { if (fn) fn(); update(1 / 60); }
    renderer.render(scene, camera);
    last = performance.now();
  },
  input,
  // capture the 3D view (debug server only)
  shot: async (name = 'shot.jpg') => {
    renderer.render(scene, camera);
    const url = canvas.toDataURL('image/jpeg', 0.85);
    await fetch(`/__shot/${name}`, { method: 'POST', body: url });
  },
};
