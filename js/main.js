import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { TEAMS, DIFFICULTY, DEFAULT_SETTINGS, FIELD } from './config.js';
import { clamp, lerp, ordinal, fmtClock, weighted } from './util.js';
import { buildField } from './render/field.js';
import { buildStadium } from './render/stadium.js';
import { Markers, ViewModel } from './render/props.js';
import { PlaySim, predictLanding, throwSpeed } from './sim/play.js';
import { PLAYS, PLAY_CATEGORIES } from './sim/playbook.js';
import { Game } from './game/rules.js';
import { HUD } from './ui/hud.js';
import { Input, IS_TOUCH } from './input.js';
import { TouchControls } from './touch.js';
import { GameAudio } from './audio.js';
import { hostRoom, joinRoom } from './net.js';

// ------------------------------------------------------------------ renderer / scene
const canvas = document.getElementById('game');
// phones: no MSAA and a lower pixel ratio keep the frame rate up (shadows are trimmed in stadium.js)
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !IS_TOUCH, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, IS_TOUCH ? 1.25 : 1.6));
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

const fieldGroup = buildField(scene, renderer);
const stadium = buildStadium(scene);
const markers = new Markers(scene);
const viewmodel = new ViewModel(camera, TEAMS.home);

const settings = { ...DEFAULT_SETTINGS };
const hud = new HUD();
const audio = new GameAudio();
const input = new Input(canvas);
const touch = input.touch ? new TouchControls(input) : null;
const TK = (keys, tap) => (touch ? tap : keys);     // prompt text: keyboard version or touch version
// phone turned upright mid-play: the rotate notice covers the field, so pause underneath it
if (touch) window.addEventListener('resize', () => { if (window.innerHeight > window.innerWidth && (state === 'live' || state === 'presnap')) pause(); });
document.querySelector('.pcall-pause').addEventListener('click', (e) => { e.stopPropagation(); input.tapKey('Escape'); });
if (touch) {   // "mouse" sensitivity is look sensitivity on a touch screen
  for (const n of [document.querySelector('label:has(#optSens)')?.firstChild, document.getElementById('pSensVal')?.previousSibling]) if (n && n.nodeType === 3) n.textContent = n.textContent.replace('Mouse', 'Look');
}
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
// instant replay: frames recorded during each play, and the playback in progress
const rec = { frames: [], marks: [] };
let rp = null;

// ------------------------------------------------------------------ multiplayer state
// role: solo | host | guest. The host runs the real game; guests send inputs and draw snapshots.
// A room holds any number of players (up to 10 a team). Each picks a team plus an offense and a
// defense position; nobody shares a position with a teammate, and the computer plays every open spot.
// roster: [{ id, name, team, off, def, ingame }], kept by the host and mirrored to every guest.
// playKeys: { id: position key } frozen for the current play (changes apply from the next play).
const mp = {
  role: 'solo', link: null, links: new Map(), myId: 'h', nextId: 2, roster: [], playKeys: {}, callers: {}, lastSeen: {}, away: {}, rate: {},
  myTeam: 'home', chargeAt: {}, wantAt: {}, admissionTimers: new Map(), remoteIn: {}, sendT: 0, menuOpen: false, awaitingPAT: null, offSeen: 'home', specInit: false,
};
const isMP = () => mp.role !== 'solo';
// is the local player the QB on this play?
// ---- positions: you can play any position on either side
const OFF_POSITIONS = [['QB', 'QB'], ['RB', 'RB'], ['X', 'WR X'], ['Z', 'WR Z'], ['H', 'SLOT'], ['LT', 'LT'], ['LG', 'LG'], ['C', 'C'], ['RG', 'RG'], ['RT', 'RT']];
const DEF_POSITIONS = [['DE_L', 'LE'], ['DT_L', 'LDT'], ['DT_R', 'RDT'], ['DE_R', 'RE'], ['WLB', 'WILL'], ['MLB', 'MIKE'], ['SLB', 'SAM'], ['CB_L', 'LCB'], ['CB_R', 'RCB'], ['FS', 'FS'], ['SS', 'SS']];
const posLabel = (key) => ([...OFF_POSITIONS, ...DEF_POSITIONS].find((p) => p[0] === key) || [key, key])[1];
const posPick = { off: 'QB', def: 'MLB' };       // what the local player plays on each side (chosen on the menu)
const POS_NAMES = {
  QB: 'Quarterback', RB: 'Running back', X: 'Wide receiver (X)', Z: 'Wide receiver (Z)', H: 'Slot receiver',
  LT: 'Left tackle', LG: 'Left guard', C: 'Center', RG: 'Right guard', RT: 'Right tackle',
  DE_L: 'Left end', DT_L: 'Left defensive tackle', DT_R: 'Right defensive tackle', DE_R: 'Right end',
  WLB: 'Will linebacker', MLB: 'Mike linebacker', SLB: 'Sam linebacker', CB_L: 'Left cornerback', CB_R: 'Right cornerback', FS: 'Free safety', SS: 'Strong safety',
};
let call = { off: null, def: null };             // this play's calls: offense {play, pos}, defense {cov, pos}
let callSide = 'off';                            // which call screen the local player is looking at
let cpuSnapAt = Infinity;
// position menus: start menu (before kickoff / joining) and pause settings (mid-game)
for (const sel of document.querySelectorAll('select.pos-select')) {
  const list = sel.dataset.side === 'def' ? DEF_POSITIONS : OFF_POSITIONS;
  sel.innerHTML = list.map(([k]) => `<option value="${k}">${POS_NAMES[k]}</option>`).join('');
  sel.value = posPick[sel.dataset.side];
  sel.addEventListener('change', () => {
    if (isMP() && sel.closest('#pause')) { requestChange({ [sel.dataset.side]: sel.value }); return; }   // online: the host checks it's free
    posPick[sel.dataset.side] = sel.value;
    for (const other of document.querySelectorAll(`select.pos-select[data-side="${sel.dataset.side}"]`)) other.value = sel.value;
  });
}
// ---- start menu: Play solo shows your lineup, Play friends shows host / join. Position chips, the
// defense choice and the quarter / difficulty buttons drive hidden selects, so startGame reads them as before.
// Their drives start unchosen: Kick off stays locked until you pick Play defense or Offense only.
let menuMode = null;            // null | 'solo' | 'friends'
let drivesChosen = false;
const menuCard = document.getElementById('menuCard');
function setMenuMode(m) {
  menuMode = m;
  menuCard.classList.remove('hidden');
  document.getElementById('menuModes').classList.add('picked');
  document.getElementById('soloPanel').classList.toggle('hidden', m !== 'solo');
  document.getElementById('soloFoot').classList.toggle('hidden', m !== 'solo');
  document.getElementById('mpPanel').classList.toggle('hidden', m !== 'friends');
  document.getElementById('mcHead').textContent = m === 'solo' ? 'YOUR LINEUP' : 'PLAY WITH FRIENDS';
  for (const [id, mode] of [['btnSolo', 'solo'], ['btnFriend', 'friends']]) {
    const b = document.getElementById(id);
    b.classList.toggle('primary', m === mode);
    b.setAttribute('aria-pressed', String(m === mode));
  }
  menuCard.style.animation = 'none'; void menuCard.offsetWidth; menuCard.style.animation = '';
}
function renderChips(boxId, list, selId) {
  const box = document.getElementById(boxId), sel = document.getElementById(selId);
  box.innerHTML = list.map(([k, short]) => `<button type="button" class="chip" role="radio" data-k="${k}" title="${POS_NAMES[k]}" aria-checked="${sel.value === k}">${short}</button>`).join('');
}
function renderSeg(boxId, selId, fmt) {
  const sel = document.getElementById(selId);
  document.getElementById(boxId).innerHTML = [...sel.options].map((o) => `<button type="button" role="radio" data-v="${o.value}" aria-checked="${sel.value === o.value}">${fmt(o)}</button>`).join('');
}
function syncMenu() {
  renderChips('chipsOff', OFF_POSITIONS, 'optPosOff');
  renderChips('chipsDef', DEF_POSITIONS, 'optPosDef');
  renderSeg('segQuarter', 'optQuarter', (o) => `${o.value} MIN`);
  renderSeg('segDiff', 'optDiff', (o) => o.textContent.toUpperCase());
  const drives = document.getElementById('optDrives').value;
  document.querySelectorAll('.def-choice button').forEach((b) => b.setAttribute('aria-checked', String(drivesChosen && b.dataset.drives === drives)));
  document.getElementById('chipsDef').classList.toggle('hidden', !(drivesChosen && drives === 'play'));
  document.getElementById('btnStart').classList.toggle('locked', !drivesChosen);
  document.getElementById('startHint').textContent = drivesChosen ? '' : 'Choose how you play defense to kick off';
}
const pickSelect = (selId, v) => { const sel = document.getElementById(selId); sel.value = v; sel.dispatchEvent(new Event('change')); syncMenu(); };
document.getElementById('chipsOff').addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (b) pickSelect('optPosOff', b.dataset.k); });
document.getElementById('chipsDef').addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (b) pickSelect('optPosDef', b.dataset.k); });
document.getElementById('segQuarter').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) pickSelect('optQuarter', b.dataset.v); });
document.getElementById('segDiff').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) pickSelect('optDiff', b.dataset.v); });
document.querySelectorAll('.def-choice button').forEach((b) => b.addEventListener('click', () => { drivesChosen = true; pickSelect('optDrives', b.dataset.drives); }));
document.getElementById('btnSolo').addEventListener('click', () => setMenuMode('solo'));
syncMenu();
function readMenuPositions() {
  posPick.off = document.getElementById('optPosOff').value;
  posPick.def = document.getElementById('optPosDef').value;
}
// which side the local player is on this play
const localSide = () => (!game || game.off === mp.myTeam ? 'off' : 'def');
const localKey = () => posPick[localSide()];
const localIsQB = () => localSide() === 'off' && localKey() === 'QB';
// ---- room roster
const MAX_PER_TEAM = 10;
const rosterMe = () => mp.roster.find((p) => p.id === mp.myId);
const playersOn = (team) => mp.roster.filter((p) => p.team === team && p.ingame);
const nameOf = (id) => (mp.roster.find((p) => p.id === id) || {}).name || 'A player';
const posFree = (team, side, pos, exceptId) => !mp.roster.some((p) => p.team === team && p.id !== exceptId && p[side] === pos);
const firstFree = (team, side, exceptId) => (side === 'off' ? OFF_POSITIONS : DEF_POSITIONS).map((x) => x[0]).find((k) => posFree(team, side, k, exceptId));
// Who calls each side's play: the QB on offense, the Mike linebacker on defense, otherwise the
// first player on that team. Returns { off: id, def: id } (missing = the computer calls it).
// Solo games use the same shape with your own id.
function humanSides() {
  if (!isMP()) return { [localSide()]: mp.myId };
  const s = {};
  for (const side of ['off', 'def']) {
    const frozen = state === 'presnap' || state === 'live';
    const list = playersOn(side === 'off' ? game.off : game.def).filter((p) => !frozen || mp.playKeys[p.id]);
    const lead = list.find((p) => (frozen ? mp.playKeys[p.id] : p[side]) === (side === 'off' ? 'QB' : 'MLB')) || list[0];
    if (lead) s[side] = lead.id;
  }
  return s;
}
const amCaller = (side) => !!game && humanSides()[side] === mp.myId;
// the position a player has on this play
const playKeyOf = (p) => mp.playKeys[p.id];
// guest -> host, or host -> every guest
const send = (m) => {
  if (mp.role === 'guest') { if (mp.link) mp.link.send(m); }
  else if (mp.role === 'host') {
    const roomMessage = ['roster', 'chat', 'ping', 'bye'].includes(m.t);
    for (const p of mp.roster) if (roomMessage || p.ingame) mp.links.get(p.id)?.send(m);
  }
};
const sendTo = (id, m) => { const l = mp.links.get(id); if (l) l.send(m); };
const myStats = () => (game.statsBy ? game.statsBy[mp.myTeam] : game.stats);
const canThrowLocal = () => (mp.role === 'guest' ? sim.netCanThrow : sim.canThrow());

// ------------------------------------------------------------------ menu
const menu = document.getElementById('menu');
// the menu's controls guide is static markup in index.html
document.getElementById('btnStart').addEventListener('click', () => {
  if (!drivesChosen) {   // nudge toward the defense choice instead of starting
    const dc = document.querySelector('.def-choice');
    dc.classList.remove('nudge'); void dc.offsetWidth; dc.classList.add('nudge');
    clearTimeout(dc.nudgeT); dc.nudgeT = setTimeout(() => dc.classList.remove('nudge'), 600);
    return;
  }
  startGame();
});
document.getElementById('btnHelpClose').addEventListener('click', () => toggleHelp(false));
document.getElementById('btnResume').addEventListener('click', () => resume());
document.getElementById('btnControls').addEventListener('click', () => toggleHelp(true));
document.getElementById('btnQuit').addEventListener('click', () => quitToMenu());
document.getElementById('btnRestart').addEventListener('click', (e) => {
  const b = e.currentTarget;
  if (!b.classList.contains('confirm')) { b.classList.add('confirm'); b.innerHTML = '<span>Click again to restart</span>'; return; }
  closePauseUI();
  hideModal(); hud.hidePlaycall(); hud.hideBanner(); hud.prompt(null);
  startGame();
});
// pause-menu settings apply immediately
const pSens = document.getElementById('pSens'), pDiff = document.getElementById('pDiff');
const pTags = document.getElementById('pTags'), pRoutes = document.getElementById('pRoutes');
pSens.addEventListener('input', () => { settings.sensitivity = +pSens.value; optSens.value = pSens.value; optSens.dispatchEvent(new Event('input')); syncPauseUI(); });
pDiff.addEventListener('change', () => { settings.difficulty = pDiff.value; sim.diff = DIFFICULTY[pDiff.value]; document.getElementById('optDiff').value = pDiff.value; });
// music and sound effects: pause-menu switches, the corner buttons and the M / N keys all go through here
const pMusic = document.getElementById('pMusic'), pSfx = document.getElementById('pSfx');
const btnMusic = document.getElementById('btnMusic'), btnSfx = document.getElementById('btnSfx');
try {
  const saved = JSON.parse(localStorage.getItem('pp-sound') || '{}');
  if (saved.music === false) settings.music = false;
  if (saved.sfx === false) settings.sfx = false;
} catch (e) { /* storage blocked: keep defaults */ }
function applySound() {
  audio.setMusic(settings.music !== false);
  audio.setSfx(settings.sfx !== false);
  pMusic.checked = settings.music !== false;
  pSfx.checked = settings.sfx !== false;
  btnMusic.classList.toggle('off', settings.music === false);
  btnSfx.classList.toggle('off', settings.sfx === false);
  btnMusic.setAttribute('aria-pressed', String(settings.music !== false));
  btnSfx.setAttribute('aria-pressed', String(settings.sfx !== false));
  btnMusic.title = settings.music === false ? 'Music off (M)' : 'Music on (M)';
  btnSfx.title = settings.sfx === false ? 'Sound effects off (N)' : 'Sound effects on (N)';
  try { localStorage.setItem('pp-sound', JSON.stringify({ music: settings.music !== false, sfx: settings.sfx !== false })); } catch (e) { /* ignore */ }
}
function setSound(kind, on, toast = false) {
  settings[kind] = on;
  audio.init();
  applySound();
  if (toast && state !== 'menu') hud.toast(kind === 'music' ? (on ? 'Music on' : 'Music off') : (on ? 'Sound effects on' : 'Sound effects off'));
}
pMusic.addEventListener('change', () => setSound('music', pMusic.checked));
pSfx.addEventListener('change', () => setSound('sfx', pSfx.checked));
btnMusic.addEventListener('click', (e) => { e.stopPropagation(); setSound('music', settings.music === false); btnMusic.blur(); });
btnSfx.addEventListener('click', (e) => { e.stopPropagation(); setSound('sfx', settings.sfx === false); btnSfx.blur(); });
applySound();
pTags.addEventListener('change', () => { showTags = pTags.checked; });
pRoutes.addEventListener('change', () => { showRoutes = pRoutes.checked; });
const pReplays = document.getElementById('pReplays');
pReplays.addEventListener('change', () => { settings.replays = pReplays.checked; });
const pDrives = document.getElementById('pDrives');
pDrives.addEventListener('change', () => { settings.oppDrives = pDrives.checked ? 'play' : 'sim'; document.getElementById('optDrives').value = settings.oppDrives; drivesChosen = true; syncMenu(); });
// segmented difficulty control drives the (hidden) select
document.querySelectorAll('#pDiffSeg button').forEach((btn) => btn.addEventListener('click', () => {
  pDiff.value = btn.dataset.v;
  pDiff.dispatchEvent(new Event('change'));
  syncPauseUI();
}));
// sliders show their filled portion in gold
function sliderFill(el) { el.style.setProperty('--fill', `${((el.value - el.min) / (el.max - el.min)) * 100}%`); }
const optSens = document.getElementById('optSens');
optSens.addEventListener('input', () => { sliderFill(optSens); document.getElementById('optSensVal').textContent = `${(+optSens.value).toFixed(1)}×`; });
sliderFill(optSens);
function syncPauseUI() {
  pSens.value = settings.sensitivity;
  sliderFill(pSens);
  document.getElementById('pSensVal').textContent = `${(+settings.sensitivity).toFixed(1)}×`;
  pDiff.value = settings.difficulty;
  document.querySelectorAll('#pDiffSeg button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === settings.difficulty)));
  pMusic.checked = settings.music !== false;
  pSfx.checked = settings.sfx !== false;
  pTags.checked = showTags;
  pRoutes.checked = showRoutes;
  pReplays.checked = settings.replays !== false;
  pDrives.checked = settings.oppDrives !== 'sim';
  document.getElementById('pDrivesRow').classList.toggle('hidden', isMP());   // online, both sides are always human
  const me = isMP() && rosterMe();
  document.getElementById('pPosOff').value = me ? me.off : posPick.off;
  document.getElementById('pPosDef').value = me ? me.def : posPick.def;
}

// GoatCounter event (no-op locally or if the script is blocked). Online games are counted by the host only.
function track(name) {
  try { if (mp.role !== 'guest' && window.goatcounter && window.goatcounter.count) window.goatcounter.count({ path: name, title: name, event: true }); } catch (e) { /* ignore */ }
}

// Keyword-rich <title> stays in the HTML for Google; the tab shows just the name during a game.
const MENU_TITLE = document.title;
const GAME_TITLE = 'Pocket Presence';

function startGame() {
  audio.init();
  document.title = GAME_TITLE;
  document.body.classList.add('ingame');
  if (touch) goFullscreen();
  track(mp.role === 'host' ? 'kickoff-online' : 'kickoff-solo');
  settings.quarterMinutes = +document.getElementById('optQuarter').value;
  settings.difficulty = document.getElementById('optDiff').value;
  settings.sensitivity = +document.getElementById('optSens').value;
  settings.oppDrives = document.getElementById('optDrives').value;
  readMenuPositions();
  if (isMP()) { const me = rosterMe(); if (me) { posPick.off = me.off; posPick.def = me.def; } }
  sim.diff = DIFFICULTY[settings.difficulty];
  game = new Game(settings);
  pcCat = 1; pcSub = [0, 0, 0, 0];
  menu.classList.add('hidden');
  hud.show(true);
  if (mp.role === 'host') {                     // everyone in the lobby kicks off together
    for (const p of mp.roster) p.ingame = true;
    send(startMsg());
    broadcastRoster();
  }
  applyPossession();
  showModal({
    kicker: 'OPENING KICKOFF',
    title: `${TEAMS.home.name.toUpperCase()} RECEIVE`,
    body: isMP()
      ? `Touchback. ${TEAMS.home.name} start at their 25; ${TEAMS.away.name} get the ball after them.<br><span style="color:#a9b3c4">The QB calls the offense's plays and the Mike linebacker calls the defense (or the team's first player if nobody has that spot).</span>`
      : `Touchback. You start at your own 25.<br><span style="color:#a9b3c4">Tip: zone defenders read your eyes, so look them off before you throw.</span>`,
    actions: [{ label: 'TAKE THE FIELD', key: 'Enter', run: () => { hideModal(); game.startPossession(25); toPlaycall(); } }],
  });
  state = 'modal';
}

// Phones: full screen (hides the browser bars) and landscape where the browser allows it.
// iPhone Safari doesn't support either, so there the rotate notice and the page layout do the work.
function goFullscreen() {
  try {
    const el = document.documentElement;
    if (document.fullscreenElement || !el.requestFullscreen) return;
    const p = el.requestFullscreen({ navigationUI: 'hide' });
    if (p && p.then) p.then(() => { try { const q = screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape'); if (q && q.catch) q.catch(() => {}); } catch (e) { /* ignore */ } }).catch(() => {});
  } catch (e) { /* ignore */ }
}

function quitToMenu() {
  closePauseUI();
  mpLeave();
  renderLobby();
  hideModal(); hud.hidePlaycall(); hud.hideBanner(); hud.prompt(null);
  hud.show(false);
  menu.classList.remove('hidden');
  syncMenu();
  document.title = MENU_TITLE;
  document.body.classList.remove('ingame');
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
// Modals the host opens are mirrored to the guest (who can't act on them).
function showModal(opts) {
  hud.modal(opts);
  if (mp.role === 'host') send({ t: 'modal', kicker: opts.kicker, title: opts.title, body: opts.body });
}
function hideModal() {
  hud.hideModal();
  if (mp.role === 'host') send({ t: 'modalClose' });
}
// Dress each team and turn the stadium so the offense always attacks the far end zone.
function applyPossession() {
  if (!game) return;
  const off = game.off || 'home', def = off === 'home' ? 'away' : 'home';
  sim.setColors(TEAMS[off], TEAMS[def]);
  const r = off === 'home' ? 0 : Math.PI;
  fieldGroup.rotation.y = r;
  stadium.group.rotation.y = r;
  sim.fpKey = localKey();
  mp.offSeen = off;
  mp.specInit = false;
}
// sim.setup + tell the guest which play/spot so it can draw routes and tags.
function simSetup(opts) {
  sim.setup(opts);
  if (mp.role === 'host' && game) {
    // Only teammates receive their playbook choice. Positions remain public for rendering.
    const n = sim.netState(), g = gameSnap();
    for (const p of mp.roster) if (p.ingame) sendTo(p.id, {
      t: 'setup', play: p.team === game.off ? opts.play.id : undefined,
      cov: p.team === game.def ? sim.covInfo.key : undefined,
      bx: opts.bx, losZ: opts.losZ, g, n,
      presnap: !!opts.presnap, keys: opts.presnap ? mp.playKeys : undefined,
    });
  }
}
function setupDisplayFormation() {
  const yard = game ? game.ballYard : 25;
  simSetup({ play: lastPlay, bx: game ? game.ballX : 0, losZ: 50 - yard, down: game?.down, toGo: game?.toGo, yardLine: yard });
  markers.setLOS(50 - yard);
  markers.setFirstDown(game ? game.fdZ : 50 - yard - 10);
  markers.clearRoutes();
  viewmodel.set('hidden');
}

// Every play needs an offensive call (play + position) and a defensive call (coverage + position).
// Humans make their side's call on a play-call screen; computer-controlled sides call instantly.
// audible = true when the offense goes back from the line (keeps the running play clock and the defense's call).
function toPlaycall(audible = false) {
  state = 'playcall';
  input.unlock();
  charging = false;
  qbTackled = false;
  fallT = 0;
  cpuSnapAt = Infinity;
  if (!audible) { game.playClock = 40; setupDisplayFormation(); call = { off: null, def: null }; }
  else call.off = null;
  hud.prompt(null);
  mp.callers = {};
  requestCalls(audible);
}
// Ask whoever calls each side for their call (the computer calls a side with no humans).
// Also re-run when the roster changes mid play call (a caller left or a QB joined).
function requestCalls(audible = false) {
  if (state !== 'playcall') return;
  const sides = humanSides();
  if (!sides.off && !call.off) {   // the computer's offense
    const c = cpuOffenseCall();
    if (c.kick) { (c.kick === 'punt' ? doPunt : doFG)(); return; }
    call.off = { play: c.play, pos: null };
  }
  if (!sides.def && !call.def) call.def = { cov: null, pos: null };   // computer picks the coverage in setup
  for (const side of ['off', 'def']) {
    if (call[side] || mp.callers[side] === sides[side]) continue;
    if (mp.callers[side] === mp.myId) hud.hidePlaycall();             // the call moved away from us
    else if (mp.callers[side]) sendTo(mp.callers[side], { t: 'pcClose' });
    mp.callers[side] = sides[side];
    if (sides[side] === mp.myId) openLocalCall(side, audible);
    else if (sides[side]) sendTo(sides[side], { t: 'pc', side, audible, g: gameSnap() });
  }
  checkCalls();
}
function openLocalCall(side, audible = false) {
  callSide = side;
  yaw = side === 'off' ? 0 : Math.PI; pitch = -0.06;
  if (side === 'off') {
    if (game.mode === 'conversion' && pcCat === 3) pcCat = 1;
    if (!audible && game.down === 4 && game.mode !== 'conversion') { pcCat = 3; pcSub[3] = 0; }  // 4th down: open on special teams
  }
  renderPlaycall();
}
// both calls in: line up
function checkCalls() {
  if (state !== 'playcall') return;
  if (call.off && call.def) { beginPresnap(); return; }
  const mine = call[localSide()];
  if (mine) hud.prompt(`Waiting for ${TEAMS[localSide() === 'off' ? game.def : game.off].name} to call…`);
  else if (isMP() && !amCaller(localSide())) hud.prompt(waitingText());
}
// "Waiting for Sam to call the play…" for teammates of the play caller
function waitingText() {
  const c = humanSides()[localSide()];
  return c ? `Waiting for ${escapeHTML(nameOf(c))} to call the play…` : 'Waiting for the play call…';
}
// Host-sent text shown on a guest's page: keep simple formatting, drop everything else
// (no scripts, links, images or event handlers).
function safeHTML(html) {
  const t = document.createElement('template');
  t.innerHTML = String(html || '');
  for (const el of [...t.content.querySelectorAll('*')]) {
    if (!['B', 'STRONG', 'EM', 'I', 'BR', 'SPAN', 'DIV', 'KBD'].includes(el.tagName)) { el.replaceWith(document.createTextNode(el.textContent)); continue; }
    for (const a of [...el.attributes]) if (a.name !== 'class') el.removeAttribute(a.name);
  }
  return t.innerHTML;
}
const escapeHTML = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function beginPresnap() {
  hud.hidePlaycall();
  hud.prompt(null);
  const play = call.off.play;
  lastPlay = play;
  // freeze who plays what for this play (roster changes apply from the next one)
  const sides = humanSides();
  if (isMP()) {
    mp.playKeys = {};
    mp.chargeAt = {};
    for (const p of mp.roster) if (p.ingame) mp.playKeys[p.id] = p.team === game.off ? p.off : p.def;
    const me = rosterMe();
    if (me) { posPick.off = me.off; posPick.def = me.def; }
  }
  simSetup({ play, bx: game.ballX, losZ: game.losZ, down: game.down, toGo: game.toGo, yardLine: game.ballYard, coverage: call.def.cov || undefined, presnap: true });
  sim.setHumans(isMP() ? Object.values(mp.playKeys) : [posPick[localSide()]]);
  sim.fpKey = localKey();
  markers.setLOS(game.losZ);
  markers.setFirstDown(game.fdZ);
  if (localSide() === 'off') markers.showRoutes(sim.routeOverlay(), localKey()); else markers.clearRoutes();
  routeFade = 1;
  setupLocalView();
  state = 'presnap';
  // the computer's offense snaps on its own (sooner once the defense says it's ready)
  cpuSnapAt = sides.off ? Infinity : time + 2.5 + Math.random() * 1.5;
}
function setupLocalView() {
  yaw = localSide() === 'off' ? 0 : Math.PI; pitch = -0.06;
  viewmodel.set(localIsQB() && lastPlay.form !== 'under' ? 'ready' : 'hidden');
  eyeH = localIsQB() && lastPlay.form === 'under' ? 1.7 : 1.93;
  qbTackled = false; fallT = 0;
}
function kickItems() {
  const items = [{ label: 'PUNT', sub: game.down === 4 ? 'Flip the field' : 'Punt it away (gives up the ball)', action: doPunt }];
  const d = game.fieldGoalDistance();
  items.push(game.canKickFG()
    ? { label: 'FIELD GOAL', sub: `${d} yds · ${Math.round(game.fgChance(d) * 100)}%`, action: doFG }
    : { label: 'FIELD GOAL', sub: `${d} yds · out of range`, action: () => {}, disabled: true });
  return items;
}
const DEF_CALLS = {
  man: [['cover1', 'COVER 1', 'Man-to-man, one deep safety'], ['cover1rob', 'ROBBER', 'Man, a safety lurks in the middle'], ['twoMan', '2 MAN', 'Man under, two deep safeties']],
  zone: [['cover2', 'COVER 2', 'Two deep halves, corners in the flats'], ['cover3', 'COVER 3', 'Three deep, four underneath']],
  blitz: [['cover0', 'COVER 0', 'Six rush, nobody deep'], ['fireZone', 'FIRE ZONE', 'Five rush, three deep behind it']],
};
let dcSub = 0;
function currentMenu() {
  if (callSide === 'def') {
    const subs = [{ id: 'man', name: 'Man' }, { id: 'zone', name: 'Zone' }, { id: 'blitz', name: 'Blitz' }];
    const cats = [{ id: 'def', name: 'DEFENSIVE CALL', subs }];
    const items = DEF_CALLS[subs[dcSub].id].map(([cov, label, sub]) => ({ label, sub, action: () => pickCoverage(cov) }));
    return { cats, items, plays: [], def: true };
  }
  const cats = PLAY_CATEGORIES.map((c) => ({ ...c, disabled: c.id === 'st' && game.mode === 'conversion' }));
  const c = cats[pcCat], sub = c.subs[pcSub[pcCat]];
  if (c.id === 'st' && sub.id === 'kick') return { cats, items: kickItems(), plays: [] };
  return { cats, items: null, plays: PLAYS.filter((p) => p.cat === c.id && p.sub === sub.id) };
}
function renderPlaycall() {
  const m = currentMenu();
  hud.showPlaycall({
    cats: m.cats, cat: m.def ? 0 : pcCat, sub: m.def ? dcSub : pcSub[pcCat], game, plays: m.plays, items: m.items, onPick: pickPlay,
    onCat: (i) => { if (!m.def) { pcCat = i; renderPlaycall(); } },
    onSub: (i) => { if (m.def) dcSub = i; else pcSub[pcCat] = i; renderPlaycall(); },
    title: callSide === 'def' ? `DEFENSE · ${game.downText()} · ${game.spotText()}` : null,
  });
}

// local offense picks a play
function pickPlay(play) {
  if (state !== 'playcall' || callSide !== 'off') return;
  hud.hidePlaycall();
  input.lock();      // picking is a click or key press, which browsers accept as permission to capture the mouse
  if (mp.role === 'guest') { send({ t: 'pick', id: play.id, pos: posPick.off }); hud.prompt('Waiting for the defense…'); return; }
  call.off = { play, pos: posPick.off };
  checkCalls();
}
// local defense picks a coverage
function pickCoverage(cov) {
  if (state !== 'playcall' || callSide !== 'def') return;
  hud.hidePlaycall();
  input.lock();
  if (mp.role === 'guest') { send({ t: 'dpick', cov, pos: posPick.def }); hud.prompt('Waiting for the offense…'); return; }
  call.def = { cov, pos: posPick.def };
  checkCalls();
}

// The offense snaps (Space). On defense against the computer, Space means "ready" and it snaps shortly after.
function doSnap() {
  if (state !== 'presnap') return;
  input.lock();
  if (isMP() && localSide() === 'off' && !amCaller('off')) return;   // only the play caller snaps
  if (localSide() === 'def') {
    if (!isMP()) cpuSnapAt = Math.min(cpuSnapAt, time + 0.4 + Math.random() * 0.8);
    return;
  }
  if (mp.role === 'guest') { send({ t: 'snap' }); return; }
  doSnapNow();
}
function doSnapNow() {
  if (state !== 'presnap') return;
  rec.frames = []; rec.marks = [];
  sim.snap();
  state = 'live';
  charging = false;
}

// The computer's play call: run/pass by down and distance, kicks on 4th down.
function cpuOffenseCall() {
  const g = game;
  if (g.mode !== 'conversion' && g.down === 4) {
    const d = g.fieldGoalDistance();
    const goForIt = g.toGo <= 2 && g.ballYard >= 45 && Math.random() < 0.5;
    if (!goForIt && g.canKickFG() && d <= 52) return { kick: 'fg' };
    if (!goForIt) return { kick: 'punt' };
  }
  const short = g.toGo <= 3, long = g.toGo >= 9;
  const runP = g.mode === 'conversion' ? 0.3 : short ? 0.6 : long ? 0.22 : 0.45;
  let pool;
  if (Math.random() < runP) pool = PLAYS.filter((p) => p.cat === 'run' && (p.run.type !== 'qb' || g.toGo <= 1));
  else {
    const sub = long ? weighted([['deep', 0.45], ['short', 0.45], ['quick', 0.1]]) : weighted([['quick', 0.35], ['short', 0.45], ['deep', 0.2]]);
    pool = PLAYS.filter((p) => (p.cat === 'pass' || p.cat === 'pa') && p.sub === sub);
  }
  return { play: pool[Math.floor(Math.random() * pool.length)] };
}

function finishPlay() {
  const res = sim.result;
  const out = game.applyResult(res);
  out.note = `vs ${res.coverage}`;
  out.replay = settings.replays !== false && (['td', 'defTD', 'intDown', 'fumbleLost', 'safety'].includes(res.kind) || !!out.big);
  showOutcome(out);
}

function showOutcome(out, delay = 2.6) {
  outcomeVisuals(out, delay);
  pending = out;
  pendingT = delay;
  state = 'result';
}
function outcomeVisuals(out, delay) {
  if (mp.role === 'host') send({ t: 'out', out: { headline: out.headline, sub: out.sub, note: out.note, big: out.big, sound: out.sound }, delay });
  hud.banner(out.headline, out.sub || '', out.note || '', !!out.big, delay * 1000);
  if (out.sound) audio.play(out.sound);
  if (out.sound === 'td' || out.big) { exciteBoost = 1; }
  if (out.headline.includes('TOUCHDOWN') && out.sound === 'td') { boardMsg = 'TOUCHDOWN!'; boardMsgT = 6; }
  if (out.headline.includes('FIELD GOAL IS GOOD')) { boardMsg = 'IT\'S GOOD!'; boardMsgT = 4; }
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

function kickXP() { hideModal(); mp.awaitingPAT = null; const r = game.extraPoint(); showOutcome(r, 2); }
function goForTwo() { hideModal(); mp.awaitingPAT = null; game.startConversion(); toPlaycall(); }
function patChoice() {
  state = 'modal';
  input.unlock();
  const offBy = humanSides().off;
  if (!offBy) {                    // the computer scored: it decides
    const behindBy = game.score[game.def] - game.score[game.off];
    if (game.quarter >= 4 && (behindBy === 2 || behindBy === 5) && Math.random() < 0.7) goForTwo(); else kickXP();
    return;
  }
  if (offBy !== mp.myId) {         // a guest's team scored: their play caller chooses
    mp.awaitingPAT = offBy;
    showModal({ kicker: 'TOUCHDOWN', title: 'POINT AFTER', body: scoreHTML() + `Waiting for ${escapeHTML(nameOf(offBy))} to choose…`, actions: [] });
    sendTo(offBy, { t: 'pat', body: scoreHTML() });
    return;
  }
  showModal({
    kicker: 'TOUCHDOWN', title: 'POINT AFTER',
    body: scoreHTML() + 'Kick the extra point (94%) or go for two from the 2-yard line?',
    actions: [
      { label: 'KICK EXTRA POINT', key: '1', run: kickXP },
      { label: 'GO FOR TWO', key: '2', run: goForTwo },
    ],
  });
}

function doPunt() { if (game.mode === 'conversion') return; hud.hidePlaycall(); if (mp.role === 'guest') return send({ t: 'kick', what: 'punt' }); showOutcome(game.punt(), 2.4); }
function doFG() { if (game.mode === 'conversion' || !game.canKickFG()) return; hud.hidePlaycall(); if (mp.role === 'guest') return send({ t: 'kick', what: 'fg' }); showOutcome(game.kickFieldGoal(), 2.4); }

// multiplayer: the other human QB takes over
function mpSwitch(start, pre = '') {
  game.switchPossession(start);
  applyPossession();
  outcomeVisuals({ headline: `${TEAMS[game.off].abbr} BALL`, sub: `${pre ? pre + ' · ' : ''}${TEAMS[game.off].name} take over at their ${Math.round(start)}` }, 2.2);
  afterEvent(toPlaycall);
}
// The ball changes hands. ('oppDrive'/'kickoff' mean "the other team gets it", whoever that is.)
// Single player: when the computer's team gets it, the "Opponent drives" setting decides whether
// you play that drive on defense or it's simulated. When it goes back to you, you just take over.
function runOppDrive(start, pre = '') {
  if (isMP() || game.off !== 'home' || settings.oppDrives !== 'sim') return mpSwitch(start, pre);
  state = 'modal';
  input.unlock();
  const r = game.simulateOpponentDrive(start);
  if (r.outcome === 'td') { boardMsg = `${TEAMS.away.abbr} TD`; boardMsgT = 4; audio.play('groan'); }
  if (r.outcome === 'turnover') { audio.play('roar'); exciteBoost = 1; }
  showModal({
    kicker: `${TEAMS.away.name.toUpperCase()} POSSESSION · STARTED AT THEIR ${start}`,
    title: r.headline,
    body: (pre ? `<div style="color:#a9b3c4">${pre}</div>` : '') + r.lines.map((l) => `<div>${l}</div>`).join('') + scoreHTML(),
    actions: [{ label: 'TAKE THE FIELD', key: 'Enter', run: () => { hideModal(); game.startPossession(r.ourStart); afterEvent(toPlaycall); } }],
  });
}

function scoreHTML() {
  const e = escapeHTML;
  return `<div class="score"><span class="h">${TEAMS.home.abbr} ${e(game.score.home)}</span><span class="a">${TEAMS.away.abbr} ${e(game.score.away)}</span><span style="background:#232b3a">${e(game.quarterText())} ${e(game.clockText())}</span></div>`;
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
    showModal({
      kicker: 'HALFTIME', title: `${TEAMS.home.abbr} ${game.score.home} – ${TEAMS.away.abbr} ${game.score.away}`,
      body: statLine() + `<div style="margin-top:8px;color:#a9b3c4">${TEAMS.away.name} receive the second-half kickoff.</div>`,
      actions: [{ label: 'START 2ND HALF', key: 'Enter', run: () => { hideModal(); game.off = 'home'; runOppDrive(25, 'Second-half kickoff, touchback'); } }],
    });
    return;
  }
  if (tr.type === 'overtime') {
    showModal({
      kicker: 'TIED AFTER REGULATION', title: 'OVERTIME',
      body: isMP() ? `${TEAMS.home.name} win the toss and start at their 25.` : `Win the coin toss: you get the ball at your 25.`,
      actions: [{ label: 'PLAY OVERTIME', key: 'Enter', run: () => { hideModal(); game.off = 'home'; applyPossession(); game.startPossession(25); toPlaycall(); } }],
    });
    return;
  }
  showModal({
    kicker: `END OF ${ordinal(q)} QUARTER`, title: `${TEAMS.home.abbr} ${game.score.home} – ${TEAMS.away.abbr} ${game.score.away}`,
    body: statLine(),
    actions: [{ label: 'CONTINUE', key: 'Enter', run: () => { hideModal(); next(); } }],
  });
}

function statLine() {
  const s = Object.fromEntries(STAT_KEYS.map((k) => [k, Math.round(Number(myStats()[k]) || 0)]));
  const pct = s.att ? Math.round((s.comp / s.att) * 100) : 0;
  return `<div>Passing: <b>${s.comp}/${s.att}</b> (${pct}%), <b>${s.yds}</b> yds, ${s.td} TD, ${s.int} INT</div><div>Rushing: ${s.rushYds} yds · Sacked ${s.sacks}×</div>`;
}

function showFinal() {
  state = 'modal';
  track('game-finished');
  if (mp.role === 'host') send({ t: 'final' });
  const mine = game.score[mp.myTeam], theirs = game.score[mp.myTeam === 'home' ? 'away' : 'home'];
  const w = mine > theirs ? 'VICTORY' : mine < theirs ? 'DEFEAT' : 'TIE GAME';
  audio.play(w === 'VICTORY' ? 'td' : 'groan');
  const actions = mp.role === 'guest'
    ? [{ label: 'MAIN MENU', run: () => { hud.hideModal(); quitToMenu(); } }]
    : [{ label: 'PLAY AGAIN', key: 'Enter', run: () => { hud.hideModal(); startGame(); } },
       { label: 'MAIN MENU', run: () => { hud.hideModal(); quitToMenu(); } }];
  hud.modal({ kicker: 'FINAL', title: w, body: scoreHTML() + statLine() + (mp.role === 'guest' ? '<div style="margin-top:8px">The host can start a rematch.</div>' : ''), actions });
}

function delayOfGame() {
  const back = Math.min(5, game.ballYard / 2);
  game.ballYard -= back;
  game.toGo = game.firstDownYard - game.ballYard;
  game.playClock = 40;
  game.clockRunning = false;
  outcomeVisuals({ headline: 'DELAY OF GAME', sub: `${Math.round(back)}-yard penalty, replay ${ordinal(game.down)} down` }, 2.2);
  audio.whistle();
  toPlaycall();
}

// ------------------------------------------------------------------ input
input.on('key', (code, e) => {
  audio.init();
  if (!document.getElementById('help').classList.contains('hidden')) {
    if (code === 'KeyH' || code === 'Escape' || code === 'Enter') toggleHelp(false);
    return;
  }
  const typing = e && e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.type !== 'checkbox' && e.target.type !== 'range';
  if (!typing && code === 'KeyM') { setSound('music', settings.music === false, true); return; }
  if (!typing && code === 'KeyN') { setSound('sfx', settings.sfx === false, true); return; }
  if ((code === 'Escape' || code === 'KeyP') && state !== 'menu') {
    if (state === 'paused' || mp.menuOpen) { if (performance.now() - pausedAt > 200) resume(); }
    else pause();
    return;
  }
  if (state === 'paused' || mp.menuOpen) return;
  if (code === 'Enter' && isMP() && game && state !== 'modal') { openChat(); return; }
  if (state === 'replay') {
    if (code === 'Space' || code === 'Enter') skipReplay();
    return;
  }
  if (code === 'KeyH' && state !== 'menu') { if (state === 'live') pause(); toggleHelp(true); return; }
  if (code === 'KeyT') { showTags = !showTags; hud.toast(showTags ? 'Receiver tags on' : 'Receiver tags off'); return; }
  if (state === 'modal' && hud.modalActions) {
    const a = hud.modalActions.find((x) => (x.key === 'Enter' && code === 'Enter') || (x.key && code === `Digit${x.key}`));
    if (a) a.run();
    else if ((code === 'Enter' || code === 'Space') && hud.modalActions.length) hud.modalActions[0].run();
    return;
  }
  if (state === 'playcall' && hud.playcallOpen()) {
    const nCats = PLAY_CATEGORIES.length;
    if (callSide === 'def' && (code === 'KeyA' || code === 'KeyD')) { dcSub = (dcSub + (code === 'KeyD' ? 1 : -1) + 3) % 3; renderPlaycall(); return; }
    if (callSide === 'def' && (code === 'KeyQ' || code === 'KeyE')) return;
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
  if (state === 'live' && code === 'KeyE' && !localIsQB()) { callForBall(); return; }
  if (state === 'live' && (code === 'Space' || code === 'KeyC')) {
    const kind = code === 'Space' ? 'jump' : 'dive';
    if (mp.role === 'guest') send({ t: 'move', kind }); else sim.humanMove(localKey(), kind);
    return;
  }
  if (state === 'presnap') {
    if (code === 'Space') doSnap();
    if (code === 'Tab' && localSide() === 'off' && (!isMP() || amCaller('off'))) { if (mp.role === 'guest') send({ t: 'audible' }); else toPlaycall(true); }
    if (code === 'KeyR') { showRoutes = !showRoutes; pRoutes.checked = showRoutes; hud.toast(showRoutes ? 'Route lines on' : 'Route lines off'); }
    return;
  }
});

input.on('down', (button) => {
  audio.init();
  if (state === 'replay' && button === 0) { skipReplay(); return; }
  if (state === 'menu' || state === 'modal' || state === 'playcall' || state === 'paused' || state === 'replay' || mp.menuOpen) return;
  if (!input.locked) { input.lock(); return; }
  if (state !== 'live') return;
  if (!localIsQB()) {
    if (button === 0) { if (mp.role === 'guest') send({ t: 'act' }); else sim.humanAct(localKey()); }
    if (button === 2) callForBall();
    return;
  }
  if (button === 0 && canThrowLocal()) {
    charging = true; charge = 0;
    if (mp.role === 'guest') send({ t: 'charge' });
  }
  if (button === 2 && (charging || canThrowLocal())) {
    charging = false;
    if (mp.role === 'guest') { send({ t: 'pump' }); viewmodel.set('pump'); } else sim.pumpFake();
  }
});

input.on('up', (button) => {
  if (button === 0 && charging) {
    charging = false;
    releaseThrow();
  }
});

input.on('lock', (locked, byGame) => {
  // Esc while the mouse is captured releases it: treat that as "pause" (but not when the game released it)
  if (!locked && !byGame && (state === 'live' || state === 'presnap') && document.getElementById('help').classList.contains('hidden')) pause();
});

let pausedAt = 0;
function pause() {
  if (state === 'paused' || state === 'menu' || mp.menuOpen) return;
  pausedAt = performance.now();
  if (isMP()) mp.menuOpen = true;            // online: the game can't stop for one player
  else { prevState = state; state = 'paused'; }
  charging = false;
  input.unlock();
  syncPauseUI();
  const g = game;
  const ms = g && myStats();
  const e = escapeHTML;
  document.getElementById('pauseScore').innerHTML = g
    ? `<b>${TEAMS.home.abbr} ${e(g.score.home)} – ${e(g.score.away)} ${TEAMS.away.abbr}</b>` +
      `${e(g.quarterText())} qtr ${e(g.clockText())} · ${e(g.downText())} at ${e(g.spotText())}<br>` +
      `You: ${e(ms.comp)}/${e(ms.att)}, ${e(ms.yds)} yds, ${e(ms.td)} TD, ${e(ms.int)} INT` +
      (isMP() ? '<br><span style="color:var(--gold)">Online game: play continues while this menu is open.</span>' : '')
    : '';
  document.getElementById('btnRestart').classList.toggle('hidden', isMP());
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
  if (mp.menuOpen) { mp.menuOpen = false; closePauseUI(); if (state === 'live' || state === 'presnap') input.lock(); return; }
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
  if (!canThrowLocal()) return;
  if (mp.role === 'guest') {
    const d = aimDir();
    send({ t: 'throw', dir: [d.x, d.y, d.z], power: charge });
    viewmodel.set('throwing');
    return;
  }
  const ok = sim.throwBall(releasePoint(), aimDir(), charge);
  if (ok) viewmodel.set('throwing');
}

// ------------------------------------------------------------------ sim events
let lastPop = 0;
// a receiver calls for the ball (E, right-click or CALL); the host's sim decides if it counts
function callForBall() {
  if (mp.role === 'guest') send({ t: 'call' }); else sim.humanCall(localKey());
}
const callouts = {};                     // receiver key -> time their call was heard (for the bubble)
function onSimEvent(e) {
  if (mp.role === 'host') send({ t: 'ev', e: { type: e.type, who: e.who } });
  if (mp.role !== 'guest' && ['catch', 'int', 'tackle', 'sack', 'fumble', 'whistle'].includes(e.type)) rec.marks.push({ type: e.type, t: sim.t });
  const me = localIsQB();              // first-person QB effects (arms, ball)
  const mine = e.who && e.who === localKey();
  switch (e.type) {
    case 'snap': audio.hut(sim.play.form !== 'under' ? 'Hut!' : 'Set, hut!'); break;
    case 'received': if (me) viewmodel.set('holding'); break;
    case 'handoff': if (me) viewmodel.set('hidden'); audio.thud(0.25, 300); break;
    case 'throw': audio.whoosh(); exciteBoost = Math.max(exciteBoost, 0.45); break;
    case 'pump': if (me) { viewmodel.set('pump'); hud.toast('Pump fake'); } break;
    case 'catch': audio.catchSnd(); exciteBoost = Math.max(exciteBoost, 0.5); break;
    case 'drop': audio.thud(0.3, 260); hud.toast('Dropped!'); break;
    case 'breakup': audio.thud(0.5, 200); hud.toast('Broken up!'); break;
    case 'int': hud.toast('INTERCEPTED!', 1600); if (me) viewmodel.set('hidden'); break;
    case 'tackle':
    case 'sack':
      audio.hit();
      if (mine) { hud.hit(); shake = 1; qbTackled = true; viewmodel.set('hidden'); }
      else {
        const c = sim.by[e.who], you = sim.by[localKey()] || sim.qb;
        const d = c ? Math.hypot(c.x - you.x, c.z - you.z) : 30;
        shake = Math.max(shake, clamp(0.35 - d / 40, 0, 0.35));
      }
      if (e.type === 'sack') exciteBoost = 0.8;
      break;
    case 'pop':
      if (time - lastPop > 0.08) { audio.pads(); lastPop = time; }
      break;
    case 'brokenTackle': hud.toast('Broken tackle!'); exciteBoost = Math.max(exciteBoost, 0.6); break;
    case 'fumble': hud.toast('FUMBLE!', 1500); exciteBoost = 1; break;
    case 'scramble': if (me) hud.toast('Scramble! Past the line: no more passing', 1600); break;
    case 'whistle': audio.whistle(); break;
    case 'swim': if (mine) hud.toast('Swim move!'); audio.thud(0.25, 240); break;
    case 'call':                       // a receiver wants the ball: the QB hears and sees it
      callouts[e.who] = time;
      if (mine) hud.toast('Calling for it!');
      if (me || mine) audio.hut('Ball!');
      break;
  }
}

// ------------------------------------------------------------------ update
function qbControl(dt) {
  const me = sim.by[localKey()] || sim.qb;
  if (mp.menuOpen) return { mx: 0, mz: 0, f: 0, sprint: false, lookYaw: yaw, look: { x: me.x - Math.sin(yaw) * 16, z: me.z - Math.cos(yaw) * 16 } };
  let f = 0, r = 0;
  if (input.stick) {                       // touch joystick (analog; small pushes count as nothing)
    const sx = input.stick.x, sy = input.stick.y;
    f = Math.abs(sy) > 0.35 ? -sy : 0;
    r = Math.abs(sx) > 0.35 ? sx : 0;
  }
  if (input.down('KeyW')) f += 1;
  if (input.down('KeyS')) f -= 1;
  if (input.down('KeyD')) r += 1;
  if (input.down('KeyA')) r -= 1;
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const rx = Math.cos(yaw), rz = -Math.sin(yaw);
  let mx = fx * f + rx * r, mz = fz * f + rz * r;
  const l = Math.hypot(mx, mz);
  if (l > 0) { mx /= l; mz /= l; }
  // where your eyes are pointed (zone defenders read the QB's)
  const look = { x: me.x - Math.sin(yaw) * 16, z: me.z - Math.cos(yaw) * 16 };
  return { mx, mz, f, sprint: input.down('ShiftLeft') || input.down('ShiftRight'), lookYaw: yaw, look };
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
  if (mp.role === 'guest') { guestUpdate(dt); return; }
  if (state === 'paused') return;
  if (state !== 'menu') updateLook(dt);
  else { yaw = Math.sin(time * 0.12) * 0.45; pitch = -0.05 + Math.sin(time * 0.09) * 0.03; }

  // controls for every human-controlled player this play (you, plus everyone online)
  const ctrl = {};
  if (state !== 'menu' && game) {
    ctrl[localKey()] = qbControl(dt);
    if (mp.role === 'host') for (const p of mp.roster) if (p.id !== mp.myId && p.ingame && playKeyOf(p)) ctrl[playKeyOf(p)] = remoteCtrl(p);
  }
  switch (state) {
    case 'playcall':
    case 'presnap': {
      game.tick(dt, false);
      if (state === 'presnap') game.playClock -= dt;   // play clock waits while you pick a play
      if (game.clock <= 0 && game.clockRunning) { hud.hidePlaycall(); afterEvent(toPlaycall); break; }
      if (game.playClock <= 0) { delayOfGame(); break; }
      if (state === 'presnap' && time >= cpuSnapAt) { doSnapNow(); break; }
      sim.update(dt, ctrl);
      break;
    }
    case 'live': {
      game.tick(dt, true);
      if (charging) charge = Math.min(1, charge + dt / 1.2);
      if (charging && !(localIsQB() && sim.canThrow())) charging = false;
      viewmodel.charge = charging ? charge : 0;
      sim.update(dt, ctrl);
      recordFrame();
      if (sim.phase === 'dead' && sim.deadT > 1.4) finishPlay();
      break;
    }
    case 'result': {
      sim.update(dt, ctrl);
      if (sim.phase === 'dead' && sim.deadT < 2.2) recordFrame();
      pendingT -= dt;
      if (pendingT <= 0 && pending) {
        if (pending.replay && rec.frames.length > 30) startReplay();
        else proceed(pending);
      }
      break;
    }
    case 'replay':
      updateReplay(dt);
      break;
    case 'modal':
    case 'menu':
      sim.update(dt, {});
      break;
  }
  if (state !== 'replay') sim.animate(dt);
  if (mp.role === 'host') hostSend(dt);
  renderFrame(dt);
}

// one-line control hint for the position you're playing
// the keys that matter mid-play, lit when they do something right now (keyboard players; phones have buttons)
const OL_KEYS = ['LT', 'LG', 'C', 'RG', 'RT'];
function actionKeyList(qbHasIt) {
  const k = localKey(), me = sim.by[k];
  if (!me) return null;
  const list = [];
  if (localSide() === 'off' && ['RB', 'X', 'Z', 'H'].includes(k)) {
    const since = time - (callouts[k] ?? -9);
    const canCall = qbHasIt && sim.ball.state !== 'air' && !sim.qbRunner && since >= 1.5 && !me.down;
    list.push({ k: 'E', label: 'Call for it', st: since < 1.4 ? 'on' : !canCall ? 'off' : sim.separation(me) > 2.5 ? 'hot' : '' });
  }
  list.push({ k: 'SHIFT', label: 'Sprint', st: input.down('ShiftLeft') || input.down('ShiftRight') ? 'on' : me.engaged || me.down ? 'off' : '' });
  if (!OL_KEYS.includes(k)) list.push({ k: 'C', label: 'Dive', st: me.engaged || me.down || me.y > 0.01 ? 'off' : '' });
  return list;
}
function roleHint(key) {
  if (key === 'QB') return '';
  if (key === 'RB') return TK('Runs: get to the QB for the handoff · Passes: <kbd>E</kbd> call for it · click to go up for the ball', 'Runs: get to the QB for the handoff · Passes: tap CALL for the ball · JUMP to go up for it');
  if (['X', 'Z', 'H'].includes(key)) return TK('Run your route · <kbd>E</kbd> call for it · click to go up for the ball', 'Run your route · tap CALL for the ball · JUMP to go up for it');
  if (['LT', 'LG', 'C', 'RG', 'RT'].includes(key)) return TK('Run into a rusher to block · hold <kbd>W</kbd> to drive · <kbd>S</kbd> to let go', 'Run into a rusher to block · push forward to drive · pull back to let go');
  if (['DE_L', 'DT_L', 'DT_R', 'DE_R'].includes(key)) return TK('<kbd>CLICK</kbd> swim past your blocker · hold <kbd>W</kbd> to bull rush', 'Tap SWIM to get past your blocker · push forward to bull rush');
  return TK('Run into the runner to tackle · <kbd>CLICK</kbd> to dive at him, shed a blocker or swat a pass', 'Run into the runner to tackle · tap SWAT to dive at him, shed a blocker or knock a pass down');
}

// ---- online chat (rooms only). The host checks and relays every line, and the name and team on
// a line come from the host's roster, never from the sender, so nobody can post as someone else.
const chat = {
  el: document.getElementById('chat'), log: document.getElementById('chatLog'), form: document.getElementById('chatForm'),
  inp: document.getElementById('chatIn'), btn: document.getElementById('chatBtn'), open: false, lastAt: {},
};
function addChatLine(m) {
  const line = document.createElement('div');
  line.className = 'chat-line ' + (m.sys ? 'sys' : m.team === 'away' ? 'away' : 'home');
  if (!m.sys) { const b = document.createElement('b'); b.textContent = m.name; line.appendChild(b); }
  line.appendChild(document.createTextNode(m.text));
  chat.log.appendChild(line);
  while (chat.log.children.length > 8) chat.log.firstChild.remove();
  setTimeout(() => line.classList.add('old'), 9000);
}
function openChat() {
  if (!isMP()) return;
  chat.open = true;
  chat.el.classList.add('open');
  if (game && !IS_TOUCH) input.unlock();
  chat.inp.focus();
}
function closeChat() {
  chat.open = false;
  chat.inp.blur();
  if (game && !IS_TOUCH && (state === 'presnap' || state === 'live' || state === 'result')) input.lock();
}
const cleanChat = (t) => String(t || '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
function hostChat(id, text) {
  const p = mp.roster.find((x) => x.id === id), clean = cleanChat(text), now = performance.now();
  if (!p || !clean || now - (chat.lastAt[id] || 0) < 600) return;      // one line every 0.6 s at most
  chat.lastAt[id] = now;
  const msg = { t: 'chat', id, name: p.name, team: p.team, text: clean };
  send(msg);
  addChatLine(msg);
}
chat.form.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = cleanChat(chat.inp.value);
  chat.inp.value = '';
  if (text) { if (mp.role === 'guest') send({ t: 'chat', text }); else hostChat(mp.myId, text); }
  if (game) closeChat();
});
chat.inp.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); chat.inp.value = ''; closeChat(); } });
chat.inp.addEventListener('blur', () => { if (game && chat.open && !chat.inp.value) chat.open = false; });
chat.btn.addEventListener('click', () => (chat.open ? closeChat() : openChat()));
function syncChat() {
  const on = isMP();
  chat.el.classList.toggle('hidden', !on);
  chat.el.classList.toggle('open', on && (chat.open || !game));
}

// ---- online name tags: every other human's name floats over their player, so you can tell
// friends from the computer. Your own player has none (you're looking out of his eyes).
const nameTags = new Map();      // player key -> { sprite, label }
function makeNameTag(label, team) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 96;
  const g = c.getContext('2d');
  g.font = '800 58px "Barlow Condensed", "Arial Narrow", sans-serif';
  const w = Math.min(500, g.measureText(label).width + 52);
  const x0 = (512 - w) / 2;
  g.fillStyle = 'rgba(8,13,24,0.82)';
  g.fillRect(x0, 10, w, 76);
  g.fillStyle = TEAMS[team].accent;
  g.fillRect(x0, 10, 9, 76);
  g.fillStyle = '#ffffff';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(label, 256 + 4, 50, 440);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, sizeAttenuation: false }));
  sprite.center.set(0.5, 0);
  sprite.scale.set(0.24, 0.045, 1);
  sprite.renderOrder = 12;
  scene.add(sprite);
  return { sprite, label };
}
function clearNameTag(key) {
  const t = nameTags.get(key);
  if (!t) return;
  scene.remove(t.sprite); t.sprite.material.map.dispose(); t.sprite.material.dispose();
  nameTags.delete(key);
}
function updateNameTags() {
  const want = new Map();
  if (isMP() && game && state !== 'menu') {
    for (const who of mp.roster) {             // everyone in the game, both teams
      if (!who.ingame || (who.id === mp.myId && state !== 'replay')) continue;
      const key = playKeyOf(who);
      if (!key || !sim.by[key]) continue;
      want.set(key, { label: (who.name || 'Player').slice(0, 16).toUpperCase(), team: who.team });
    }
  }
  for (const key of [...nameTags.keys()]) {
    const w = want.get(key);
    if (!w || nameTags.get(key).label !== w.label + '|' + w.team) clearNameTag(key);
  }
  for (const [key, w] of want) {
    if (!nameTags.has(key)) { const t = makeNameTag(w.label, w.team); t.label = w.label + '|' + w.team; nameTags.set(key, t); }
    const p = sim.by[key], t = nameTags.get(key);
    t.sprite.position.set(p.x, p.down ? 1.1 : 2.45, p.z);
  }
}

// Camera, markers, crowd and HUD: shared by single player, host and guest.
function renderFrame(dt) {
  updateNameTags();
  syncChat();
  const replaying = state === 'replay';
  const spectating = replaying;
  document.getElementById('replayTag').classList.toggle('hidden', !replaying);
  if (replaying) { const sk = document.querySelector('#replayTag .rp-skip'), t = replaySkipText(); if (sk.innerHTML !== t) sk.innerHTML = t; }
  document.body.classList.toggle('replaying', replaying);
  // ---- camera: first person from whichever player you are ----
  const qb = sim.qb;
  const me = (game && sim.by[localKey()]) || qb;
  const isQB = !game || localIsQB();
  const pre = sim.phase === 'pre';
  const under = isQB && sim.play && sim.play.form === 'under' && pre;
  const pose = me.anim.pose;
  let targetEye = pre ? (pose === 'stance3' ? 1.3 : pose === 'stance2' ? 1.72 : under ? 1.7 : 1.93) : 1.93;
  if (isQB && sim.result && sim.result.kneel) targetEye = 1.05;
  if (!pre && pose === 'down' && !qbTackled) targetEye = 0.75;      // diving / on the turf
  eyeH = lerp(eyeH, targetEye, clamp(dt * (pre ? 10 : 5), 0, 1));
  const spd = Math.hypot(me.vx, me.vz);
  const bob = Math.sin(time * (6 + spd * 1.1)) * 0.025 * clamp(spd / 6, 0, 1);
  let y = eyeH + bob + (me.y || 0);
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
  if (replaying) {
    replayCam(dt);
    viewmodel.set('hidden');
  } else if (state === 'menu') {
    // title screen: a slow, high drift behind the offense, looking down the field at the line
    const sway = Math.sin(time * 0.12);
    camera.position.set(qb.x + sway * 9, 5.2 + Math.sin(time * 0.09) * 0.6, qb.z + 13);
    camera.lookAt(qb.x + sway * 3, 1.2, qb.z - 9);
    viewmodel.set('hidden');
  } else {
    camera.position.set(me.x + (Math.random() - 0.5) * sh, y + (Math.random() - 0.5) * sh, me.z);
    camera.rotation.set(pitch + pAdd + (Math.random() - 0.5) * sh * 0.5, yaw, roll);
    if (!isQB) viewmodel.set('hidden');
  }
  viewmodel.update(dt, bob * 0.6);

  // ---- markers ----
  const routesOn = showRoutes && (state === 'presnap');
  routeFade = lerp(routeFade, routesOn ? 1 : 0, clamp(dt * (routesOn ? 8 : 3), 0, 1));
  markers.setRoutesOpacity(routeFade);
  if (routesOn && game && lastPlay && localSide() === 'off' && !lastPlay.special) hud.showPlaymap(lastPlay, localKey()); else hud.hidePlaymap();
  let aimYds = 0;
  if (state === 'live' && charging && isQB) {
    const a = previewLanding(charge);
    aimYds = Math.hypot(a.x - qb.x, a.z - qb.z);
    const col = charge < 0.4 ? '#ffffff' : charge < 0.75 ? '#f5c518' : '#ff8a3d';
    markers.setAim(a.x, a.z, true, col, clamp(aimYds / 16, 0.55, 3), aimYds, qb.x, qb.z);
    markers.fadeChevNearCrosshair(camera);  // small up close, grows downfield
  } else {
    // receivers and defenders see where a thrown ball will come down
    const land = !isQB && state === 'live' && sim.ball.state === 'air'
      ? (mp.role === 'guest' ? sim.netLanding : sim.throwInfo && [sim.throwInfo.x, sim.throwInfo.z]) : null;
    if (land) {
      const d = Math.hypot(land[0] - me.x, land[1] - me.z);
      markers.setAim(land[0], land[1], true, '#ffffff', clamp(d / 16, 0.55, 3), d, me.x, me.z);
      markers.fadeChevNearCrosshair(camera);
    } else markers.setAim(0, 0, false);
  }

  // ---- crowd / stadium ----
  let target = state === 'live' ? (sim.ball.state === 'air' ? 0.55 : 0.32) : 0.18;
  exciteBoost = Math.max(0, exciteBoost - dt * 0.25);
  excite = lerp(excite, Math.max(target, exciteBoost), clamp(dt * 3, 0, 1));
  stadium.update(time, excite, game ? game.losZ - 8 : 17);
  audio.setMusicScene(state === 'menu' ? 'menu' : state === 'live' ? 'live' : 'idle');
  if (boardMsgT > 0) boardMsgT -= dt;
  if (game) {
    stadium.scoreboard.draw(boardMsgT > 0 ? { message: boardMsg } : {
      home: game.score.home, away: game.score.away, clock: game.clockText(), quarter: `${game.quarterText()} QTR`, down: `${game.downText()} · ${game.spotText()}`,
    });
  } else stadium.scoreboard.draw({ message: 'GAME DAY' });

  // ---- HUD ----
  if (game) {
    hud.scorebug(game, mp.myTeam);
    hud.playerCard(posLabel(localKey()), me.num, localSide());
    const w = window.innerWidth, h = window.innerHeight;
    const qbHasIt = mp.role === 'guest' ? sim.netCarrierQB : sim.carrier === qb;
    const tagsOn = isQB && !spectating && showTags && (state === 'presnap' || (state === 'live' && sim.ball.state !== 'air' && (qbHasIt || sim.ball.state === 'snap') && !sim.qbRunner));
    hud.tags(sim, camera, tagsOn, w, h, charging);
    hud.callouts(sim, camera, isQB && !spectating && state === 'live' ? callouts : null, time, w, h);
    hud.actionKeys(!touch && !spectating && !replaying && state === 'live' && !mp.menuOpen ? actionKeyList(qbHasIt) : null);
    hud.meter(charging && isQB, charge, !isQB || canThrowLocal() || state !== 'live', aimYds);
    hud.crosshair(!spectating && (state === 'live' || state === 'presnap'));
    const hint = roleHint(localKey());
    if (replaying) {
      hud.prompt(null);
    } else if (state === 'presnap') {
      const def = localSide() === 'def';
      const snapper = !isMP() || amCaller('off');      // online, the offense's play caller snaps
      const lead = !def && !snapper ? `${escapeHTML(nameOf(humanSides().off))} snaps the ball`
        : touch ? '' : def
        ? (isMP() ? TK('<kbd>W A S D</kbd> move before the snap', 'Move before the snap') : TK('<kbd>W A S D</kbd> move before the snap · <kbd>SPACE</kbd> ready', 'Move before the snap · tap READY'))
        : (input.locked ? `<kbd>SPACE</kbd> snap · <kbd>TAB</kbd> audible${isQB ? ' · <kbd>R</kbd> routes' : ''}` : '<kbd>SPACE</kbd> to snap and take control of your eyes');
      hud.prompt([lead, hint].filter(Boolean).join(' · ') || null);
    } else if (state === 'live' && !input.locked) {
      hud.prompt('<kbd>CLICK</kbd> to grab the mouse');
    } else if (state === 'playcall' && isMP() && !hud.playcallOpen() && !call[localSide()] && !amCaller(localSide())) {
      hud.prompt(waitingText());
    } else if (state !== 'playcall') hud.prompt(null);
  }
  if (touch) {
    const paused = state === 'paused' || mp.menuOpen || !document.getElementById('help').classList.contains('hidden');
    const k = localKey();
    const live = state === 'live' && !spectating, presnap = state === 'presnap';
    const def = game && localSide() === 'def';
    const mainLabel = !game || !live ? null
      : isQB ? 'THROW'
      : ['RB', 'X', 'Z', 'H'].includes(k) ? 'JUMP'
      : ['DE_L', 'DT_L', 'DT_R', 'DE_R'].includes(k) ? 'SWIM'
      : ['LT', 'LG', 'C', 'RG', 'RT'].includes(k) ? null : 'SWAT';
    touch.update({
      state,
      show: !!game && !paused && (live || presnap || replaying),
      mainLabel,
      canAct: !isQB || canThrowLocal(),
      canPump: live && (isQB ? canThrowLocal() : ['RB', 'X', 'Z', 'H'].includes(k) && localSide() === 'off'),
      pumpLabel: isQB ? 'PUMP' : 'CALL',
      canDive: live && !(['LT', 'LG', 'C', 'RG', 'RT'].includes(k)),
      snapLabel: presnap ? (def ? (isMP() ? null : 'READY') : (!isMP() || amCaller('off') ? 'SNAP' : null)) : null,
      canAudible: presnap && !def && (!isMP() || amCaller('off')),
      canRoutes: presnap && isQB,
      routesOn: showRoutes,
      pausable: live || presnap,
    });
  }
}

// ------------------------------------------------------------------ instant replay
function recordFrame() {
  const last = rec.frames[rec.frames.length - 1];
  if (last && sim.t - last.t < 1 / 40) return;           // ~40 frames a second is plenty
  rec.frames.push({ t: sim.t, s: sim.netState() });
}
function startReplay() {
  const F = rec.frames, t0 = F[0].t, tEnd0 = F[F.length - 1].t;
  const mark = (types) => rec.marks.find((m) => types.includes(m.type));
  const whistle = mark(['whistle']);
  const key = mark(['catch', 'int', 'fumble']) || mark(['tackle', 'sack']) || whistle;
  const focus = key ? key.t : tEnd0 - 1;
  const end = Math.min(tEnd0, (whistle ? whistle.t : tEnd0) + 1.1);
  const start = Math.max(t0 + 0.15, focus - 4.5);         // trim a long drop-back
  rp = { t: start, end, focus, i: 0, shot: '', cam: null, pos: new THREE.Vector3(), look: new THREE.Vector3(), votes: new Set() };
  state = 'replay';
  charging = false;
  hud.hideBanner();
  input.unlock();
  audio.whoosh();
}
function updateReplay(dt) {
  if (!rp) return;
  const slow = Math.abs(rp.t - rp.focus) < 0.9;             // slow motion around the catch / pick / hit
  const speed = slow ? 0.35 : 1;
  rp.t += dt * speed;
  if (rp.t >= rp.end) { endReplay(); return; }
  const F = rec.frames;
  while (rp.i < F.length - 2 && F[rp.i + 1].t <= rp.t) rp.i++;
  const a = F[rp.i], b = F[Math.min(rp.i + 1, F.length - 1)];
  const f = b.t > a.t ? clamp((rp.t - a.t) / (b.t - a.t), 0, 1) : 0;
  sim.playFrame(a.s, b.s, f, dt * speed);
}
// Single player skips at once. Online, both players have to press skip (each press is a "ready" vote).
function skipReplay() {
  if (mp.role === 'guest') { send({ t: 'skipReplay' }); mp.mySkip = true; return; }
  if (mp.role === 'host') return voteSkip(mp.myId);
  endReplay();
}
// online: the replay ends once every player in the game has pressed skip
function voteSkip(id) {
  if (!rp) return;
  if (id) rp.votes.add(id);
  // players whose tab is in the background can't press skip, so they don't hold it up
  const ids = mp.roster.filter((p) => p.ingame && !mp.away[p.id]).map((p) => p.id);
  if (ids.every((x) => rp.votes.has(x))) endReplay();
}
function replaySkipText() {
  if (!isMP()) return TK('<kbd>SPACE</kbd> skip', 'Tap to skip');
  const votes = mp.role === 'host' ? (rp ? [...rp.votes] : []) : (mp.replayVotes || []);
  const n = mp.roster.filter((p) => p.ingame).length;
  const mine = votes.includes(mp.myId) || (mp.role === 'guest' && mp.mySkip);
  const count = `${votes.length}/${n} ready`;
  if (mine) return `Waiting for everyone · ${count}`;
  return votes.length ? TK(`<kbd>SPACE</kbd> skip · ${count}`, `Tap to skip · ${count}`) : TK('<kbd>SPACE</kbd> skip (everyone)', 'Tap to skip (everyone)');
}
function endReplay() {
  if (state !== 'replay') return;
  rp = null;
  sim.fpKey = localKey();
  const out = pending;
  if (out) proceed(out); else afterEvent(toPlaycall);
}
// Two broadcast angles: high behind the offense, then a low sideline shot for the key moment.
function replayCam(dt) {
  if (mp.role === 'guest') {
    if (!mp.replayCam) return;
    const c = mp.replayCam;
    camera.position.lerp(new THREE.Vector3(c[0], c[1], c[2]), 1 - Math.exp(-dt * 10));
    camera.lookAt(c[3], c[4], c[5]);
    return;
  }
  if (!rp) return;
  const b = sim.ballMesh.position;
  const shot = rp.t < rp.focus - 0.55 ? 'high' : 'low';
  let tp, tl;
  if (shot === 'high') {
    tp = new THREE.Vector3(b.x * 0.5, 9.5, b.z + 15);
    tl = new THREE.Vector3(b.x * 0.8, 0.5, b.z - 6);
  } else {
    if (rp.shot !== 'low') rp.side = b.x > 0 ? -1 : 1;     // shoot from the middle of the field outward
    tp = new THREE.Vector3(b.x + rp.side * 8.5, 2.3, b.z + 4.5);
    tl = new THREE.Vector3(b.x, 1.1, b.z);
  }
  if (shot !== rp.shot) { rp.pos.copy(tp); rp.look.copy(tl); rp.shot = shot; }   // hard cut between angles
  const k = 1 - Math.exp(-dt * 5);
  rp.pos.lerp(tp, k);
  rp.look.lerp(tl, k);
  camera.position.copy(rp.pos);
  camera.lookAt(rp.look);
  rp.cam = [+rp.pos.x.toFixed(2), +rp.pos.y.toFixed(2), +rp.pos.z.toFixed(2), +rp.look.x.toFixed(2), +rp.look.y.toFixed(2), +rp.look.z.toFixed(2)];
}

// ------------------------------------------------------------------ multiplayer
// Broadcast-style camera above and behind the offense, for watching the other QB's drive.
const specPos = new THREE.Vector3(), specLook = new THREE.Vector3();
function spectatorCam(dt) {
  const q = sim.qb, b = sim.ballMesh.position;
  const followBall = (state === 'live' || state === 'result') && sim.ballMesh.visible;
  const fx = followBall ? b.x : q.x, fz = followBall ? b.z : q.z;
  const tp = new THREE.Vector3(fx * 0.6, 7.5, fz + 12), tl = new THREE.Vector3(fx * 0.85, 0.6, fz - 9);
  if (!mp.specInit) { specPos.copy(tp); specLook.copy(tl); mp.specInit = true; }
  const k = 1 - Math.exp(-dt * 3);
  specPos.lerp(tp, k);
  specLook.lerp(tl, k);
  camera.position.copy(specPos);
  camera.lookAt(specLook);
}

// host: a guest's controls for their player
function remoteCtrl(p) {
  const r = mp.remoteIn[p.id] || {}, me = sim.by[playKeyOf(p)] || sim.qb, y = r.yaw || 0;
  return { mx: r.mx || 0, mz: r.mz || 0, f: r.f || 0, sprint: !!r.sprint, lookYaw: y, look: { x: me.x - Math.sin(y) * 16, z: me.z - Math.cos(y) * 16 } };
}
function gameSnap() {
  const d = game.fieldGoalDistance();
  return {
    score: game.score, statsBy: game.statsBy, off: game.off, mode: game.mode, down: game.down, playClock: game.playClock,
    quarter: game.quarter, losZ: game.losZ, fdZ: game.fdZ, ballX: game.ballX, over: game.over,
    s: { qt: game.quarterText(), ct: game.clockText(), dt: game.downText(), sp: game.spotText(), fgd: d, fgc: game.fgChance(d), cfg: game.canKickFG() },
  };
}
// host: ~30 snapshots a second
function hostSend(dt) {
  if (!game) return;
  mp.sendT += dt;
  if (mp.sendT < 1 / 30) return;
  mp.sendT = 0;
  send({ t: 's', st: state, n: sim.netState(), g: gameSnap(), cam: state === 'replay' && rp ? rp.cam : undefined, rv: state === 'replay' && rp ? [...rp.votes] : undefined });
}
// ---- host-side checks: the host's browser runs the game, so it never trusts what a guest sends.
// Every number is checked and clamped, every choice must be one the game offers, and each guest
// gets a message budget (inputs arrive ~30/s; anything far past that is dropped).
const finite = (v, d = 0) => (typeof v === 'number' && isFinite(v) ? v : d);
const ALL_COVS = Object.values(DEF_CALLS).flat().map((c) => c[0]);
function rateOK(id) {
  const now = performance.now(), r = mp.rate[id] || (mp.rate[id] = { t: now, n: 0 });
  if (now - r.t > 1000) { r.t = now; r.n = 0; }
  return ++r.n <= 80;
}
function cleanInput(m) {
  let mx = clamp(finite(m.mx), -1, 1), mz = clamp(finite(m.mz), -1, 1);
  const l = Math.hypot(mx, mz);
  if (l > 1) { mx /= l; mz /= l; }                      // never faster than full stick
  return { mx, mz, f: clamp(Math.round(finite(m.f)), -1, 1), sprint: m.sprint === true, yaw: finite(m.yaw) % (Math.PI * 2) };
}
function hostMsg(m, id) {
  if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.t !== 'string' || !mp.links.has(id)) return;
  if (!rateOK(id)) return;
  mp.lastSeen[id] = performance.now();
  if (m.t === 'ping') return;
  if (m.t === 'bye') { const l = mp.links.get(id); if (l) l.close(); removePlayer(id); return; }
  const p = mp.roster.find((x) => x.id === id);
  // room messages (work in the lobby and mid-game)
  switch (m.t) {
    case 'hello': return addPlayer(id, m);
    case 'chat': return hostChat(id, m.text);
    case 'want':
      if (p && performance.now() - (mp.wantAt[id] ?? -Infinity) >= 250) {
        mp.wantAt[id] = performance.now();
        wantChange(p, m);
      }
      return;
    case 'ready':                              // a late joiner jumps into the game in progress
      if (p && game && !p.ingame) { p.ingame = true; sendTo(id, startMsg()); broadcastRoster(); hud.toast(`${p.name} joined the ${TEAMS[p.team].name}`, 1800); requestCalls(); }
      return;
  }
  if (!game || !p || !p.ingame) return;
  const side = p.team === game.off ? 'off' : 'def';
  const key = playKeyOf(p);
  const callers = humanSides();
  const offCaller = callers.off === id, defCaller = callers.def === id;
  const isQB = side === 'off' && key === 'QB';
  switch (m.t) {
    case 'in': if (key) mp.remoteIn[id] = cleanInput(m); break;
    case 'pick':                               // offensive call (from the offense's play caller)
      if (state === 'playcall' && offCaller && !call.off) {
        const pl = PLAYS.find((x) => x.id === m.id);
        if (pl && !(game.mode === 'conversion' && pl.cat === 'st')) { call.off = { play: pl, pos: p.off }; checkCalls(); }
      }
      break;
    case 'dpick':                              // defensive call
      if (state === 'playcall' && defCaller && !call.def && ALL_COVS.includes(m.cov)) { call.def = { cov: m.cov, pos: p.def }; checkCalls(); }
      break;
    case 'kick': if (offCaller && state === 'playcall' && !call.off && (m.what === 'punt' || m.what === 'fg')) (m.what === 'punt' ? doPunt : doFG)(); break;
    case 'snap': if (offCaller && state === 'presnap') doSnapNow(); break;
    case 'audible': if (offCaller && state === 'presnap') toPlaycall(true); break;
    case 'charge':
      if (isQB && state === 'live' && sim.canThrow() && mp.chargeAt[id] === undefined) mp.chargeAt[id] = performance.now();
      break;
    case 'throw':
      if (isQB && state === 'live' && sim.canThrow() && mp.chargeAt[id] !== undefined && Array.isArray(m.dir) && m.dir.length === 3 && m.dir.every((v) => typeof v === 'number' && isFinite(v)) && Math.hypot(...m.dir) > 0.1) {
        // Scale before normalization so very large finite components cannot overflow.
        const scale = Math.max(...m.dir.map(Math.abs));
        const d = new THREE.Vector3(...m.dir.map((v) => v / scale)).normalize();
        const from = new THREE.Vector3(sim.qb.x, 1.93, sim.qb.z).addScaledVector(d, 0.5);
        const maxPower = clamp((performance.now() - mp.chargeAt[id]) / 1200, 0, 1);
        delete mp.chargeAt[id];
        sim.throwBall(from, d, clamp(finite(m.power, 0.5), 0, maxPower));
      }
      break;
    case 'pump': if (isQB && state === 'live') { delete mp.chargeAt[id]; sim.pumpFake(); } break;
    case 'call': if (key && state === 'live') sim.humanCall(key); break;
    case 'act': if (key && state === 'live') sim.humanAct(key); break;
    case 'vis': mp.away[id] = !!m.h; if (state === 'replay') voteSkip(null); break;
    case 'move': if (key && state === 'live' && (m.kind === 'jump' || m.kind === 'dive')) sim.humanMove(key, m.kind); break;
    case 'patChoice': if (mp.awaitingPAT === id) { mp.awaitingPAT = null; (m.v === 'two' ? goForTwo : kickXP)(); } break;
    case 'skipReplay': if (state === 'replay') voteSkip(id); break;
  }
}

// Bound the application handshake independently of heartbeat traffic.
function acceptGuestLink(link) {
  const id = `p${mp.nextId++}`;
  mp.links.set(id, link);
  // A ping cannot extend the deadline to introduce and admit this connection.
  mp.admissionTimers.set(id, setTimeout(() => {
    removePlayer(id);
    link.close();
  }, 10000));
  link.onMessage((m) => hostMsg(m, id));
  link.onClose(() => removePlayer(id));
  mp.lastSeen[id] = performance.now();
  link.send({ t: 'welcome', id });         // the heartbeat resends it until the guest says hello
}

// ---- room management (host)
const cleanName = (n, fallback) => (String(n || '').replace(/[^\w .'-]/g, '').trim().slice(0, 14) || fallback);
const startMsg = () => ({ t: 'start', quarterMinutes: settings.quarterMinutes, g: gameSnap() });
function broadcastRoster() {
  send({ t: 'roster', roster: mp.roster, started: !!game });
  onRosterChange();
}
function addPlayer(id, m) {
  if (mp.roster.some((p) => p.id === id)) return;
  const count = (t) => mp.roster.filter((p) => p.team === t).length;
  let team = count('away') <= count('home') ? 'away' : 'home';
  if (count(team) >= MAX_PER_TEAM) team = team === 'home' ? 'away' : 'home';
  if (count(team) >= MAX_PER_TEAM) {
    const link = mp.links.get(id);
    sendTo(id, { t: 'full' });
    removePlayer(id);                      // revoke access before closing the transport
    link?.close();
    return;
  }
  const p = { id, name: cleanName(m.name, `Player ${mp.roster.length + 1}`), team, off: null, def: null, ingame: false };
  p.off = OFF_POSITIONS.some((x) => x[0] === m.off) && posFree(team, 'off', m.off, id) ? m.off : firstFree(team, 'off', id);
  p.def = DEF_POSITIONS.some((x) => x[0] === m.def) && posFree(team, 'def', m.def, id) ? m.def : firstFree(team, 'def', id);
  mp.roster.push(p);
  clearTimeout(mp.admissionTimers.get(id));
  mp.admissionTimers.delete(id);
  broadcastRoster();
  if (game) hud.toast(`${p.name} is in the lobby`, 1600);
}
// a player asks to change name, team or positions (the host checks nobody on that team has them)
function wantChange(p, m) {
  if (m.name !== undefined) p.name = cleanName(m.name, p.name);
  if (m.team && m.team !== p.team && (!game || !p.ingame) && (m.team === 'home' || m.team === 'away')) {
    if (mp.roster.filter((x) => x.team === m.team).length < MAX_PER_TEAM) {
      p.team = m.team;
      if (!posFree(p.team, 'off', p.off, p.id)) p.off = firstFree(p.team, 'off', p.id);
      if (!posFree(p.team, 'def', p.def, p.id)) p.def = firstFree(p.team, 'def', p.id);
    }
  }
  if (m.off && OFF_POSITIONS.some((x) => x[0] === m.off) && posFree(p.team, 'off', m.off, p.id)) p.off = m.off;
  if (m.def && DEF_POSITIONS.some((x) => x[0] === m.def) && posFree(p.team, 'def', m.def, p.id)) p.def = m.def;
  broadcastRoster();
  if (game) requestCalls();                    // a new QB / Mike may take over the play call
}
function removePlayer(id) {
  const p = mp.roster.find((x) => x.id === id);
  mp.links.delete(id);
  clearTimeout(mp.admissionTimers.get(id));
  mp.admissionTimers.delete(id);
  delete mp.chargeAt[id];
  delete mp.wantAt[id];
  delete mp.remoteIn[id];
  delete mp.lastSeen[id];
  delete mp.rate[id];
  delete mp.away[id];
  if (!p) return;
  mp.roster = mp.roster.filter((x) => x.id !== id);
  broadcastRoster();
  if (!game) return;
  hud.toast(`${p.name} left the game`, 1800);
  if (rp) voteSkip('__left');                  // the replay may now be waiting on nobody
  if (mp.awaitingPAT === id) kickXP();
  requestCalls();
}
// local changes (lobby controls, pause-menu positions) go through the same checks
function requestChange(m) {
  if (mp.role === 'host') { const me = rosterMe(); if (me) wantChange(me, m); }
  else if (mp.role === 'guest') send({ t: 'want', ...m });
}

// guest: a stand-in for Game, filled from the host's snapshots
function makeGuestGame() {
  const mk = () => ({ att: 0, comp: 0, yds: 0, td: 0, int: 0, sacks: 0, rushYds: 0 });
  return {
    score: { home: 0, away: 0 }, statsBy: { home: mk(), away: mk() }, off: 'home', mode: 'normal', down: 1, playClock: 40,
    quarter: 1, losZ: 25, fdZ: 15, ballX: 0, over: false, s: { qt: '1st', ct: '', dt: '', sp: '', fgd: 0, fgc: 0, cfg: false },
    get def() { return this.off === 'home' ? 'away' : 'home'; },
    get stats() { return this.statsBy[this.off]; },
    quarterText() { return this.s.qt; }, clockText() { return this.s.ct; }, downText() { return this.s.dt; }, spotText() { return this.s.sp; },
    fieldGoalDistance() { return this.s.fgd; }, fgChance() { return this.s.fgc; }, canKickFG() { return this.s.cfg; },
  };
}
// guest: copy only known game fields from the host, each forced to its type, so a bad or
// malicious host can't put HTML in the score dialogs or overwrite the stand-in's methods.
const STAT_KEYS = ['att', 'comp', 'yds', 'td', 'int', 'sacks', 'rushYds'];
const snapNum = (v, d) => (typeof v === 'number' && isFinite(v) ? Math.max(-1e6, Math.min(1e6, v)) : d);
const snapText = (v, d) => (typeof v === 'string' ? v.slice(0, 40) : d);
function applyGameSnap(g) {
  if (!game || !g || typeof g !== 'object' || Array.isArray(g)) return;
  for (const k of ['down', 'playClock', 'quarter', 'losZ', 'fdZ', 'ballX']) game[k] = snapNum(g[k], game[k]);
  if (g.off === 'home' || g.off === 'away') game.off = g.off;
  if (['normal', 'conversion'].includes(g.mode)) game.mode = g.mode;
  if (typeof g.over === 'boolean') game.over = g.over;
  if (g.score && typeof g.score === 'object') for (const t of ['home', 'away']) game.score[t] = Math.round(snapNum(g.score[t], game.score[t]));
  if (g.statsBy && typeof g.statsBy === 'object') for (const t of ['home', 'away']) {
    const src = g.statsBy[t];
    if (src && typeof src === 'object') for (const k of STAT_KEYS) game.statsBy[t][k] = Math.round(snapNum(src[k], game.statsBy[t][k]));
  }
  if (g.s && typeof g.s === 'object') {
    const s = game.s;
    for (const k of ['qt', 'ct', 'dt', 'sp']) s[k] = snapText(g.s[k], s[k]);
    s.fgd = snapNum(g.s.fgd, s.fgd); s.fgc = snapNum(g.s.fgc, s.fgc); s.cfg = !!g.s.cfg;
  }
}
const GUEST_STATES = ['modal', 'playcall', 'presnap', 'live', 'result', 'replay'];   // states a host snapshot may put a guest in
function guestMsg(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.t !== 'string') return;
  mp.lastSeen.host = performance.now();
  if (m.t === 'ping') return;
  if (m.t === 'bye') { mpLost(); return; }
  // until we're in the game, only room messages matter (not the plays of a game under way)
  if (!game && !['welcome', 'full', 'roster', 'start', 'chat'].includes(m.t)) return;
  // messages that change possession carry the game state, so act on it before the next snapshot
  if (m.g && game) { applyGameSnap(m.g); if (game.off !== mp.offSeen) applyPossession(); }
  switch (m.t) {
    case 'welcome':                            // the host gave us an id: introduce ourselves
      mp.myId = m.id;
      send({ t: 'hello', name: mp.myName, off: posPick.off, def: posPick.def });
      break;
    case 'full':
      setMpStatus('mpJoinStatus', 'That game is full (10 players a team).');
      mpLeave(); renderLobby();
      break;
    case 'roster':
      if (!Array.isArray(m.roster)) return;
      mp.roster = m.roster.slice(0, MAX_PER_TEAM * 2).filter((p) => p && typeof p === 'object' && !Array.isArray(p)).map((p) => ({
        id: String(p.id).slice(0, 8), name: cleanName(p.name, 'Player'), team: p.team === 'away' ? 'away' : 'home',
        off: OFF_POSITIONS.some((x) => x[0] === p.off) ? p.off : null, def: DEF_POSITIONS.some((x) => x[0] === p.def) ? p.def : null, ingame: !!p.ingame,
      }));
      mp.started = m.started;
      onRosterChange();
      break;
    case 'pcClose':
      if (state === 'playcall') { hud.hidePlaycall(); hud.prompt(waitingText()); }
      break;
    case 'start':
      settings.quarterMinutes = m.quarterMinutes;
      game = makeGuestGame();
      applyGameSnap(m.g);
      pcCat = 1; pcSub = [0, 0, 0, 0];
      menu.classList.add('hidden');
      document.getElementById('mpPanel').classList.add('hidden');
      hud.hideModal(); hud.hidePlaycall(); hud.hideBanner();
      hud.show(true);
      document.title = GAME_TITLE;
      document.body.classList.add('ingame');
      state = 'modal';
      onRosterChange();
      applyPossession();
      break;
    case 's':
      if (!game) return;
      applyGameSnap(m.g);
      sim.applyNet(m.n);
      mp.replayCam = Array.isArray(m.cam) && m.cam.length === 6 && m.cam.every((v) => typeof v === 'number' && isFinite(v)) ? m.cam : null;
      mp.replayVotes = Array.isArray(m.rv) ? m.rv.slice(0, MAX_PER_TEAM * 2).map(String) : [];
      if (m.st !== 'replay') mp.mySkip = false;
      sim.fpKey = m.st === 'replay' ? null : localKey();   // replays show your own player too
      if (game.off !== mp.offSeen) applyPossession();
      if (GUEST_STATES.includes(m.st)) state = m.st;
      if (state !== 'live') charging = false;
      break;
    case 'setup': {
      if (!game) return;
      // Defense draws public positions from snapshots, without the offensive play or routes.
      const play = localSide() === 'off' ? PLAYS.find((p) => p.id === m.play) : { ...PLAYS[0], routes: {} };
      if (!play) return;
      sim.setup({ play, bx: m.bx, losZ: m.losZ, coverage: m.cov || 'cover1' });
      if (m.n) {
        for (const p of sim.all) p.netInit = false;
        sim.applyNet(m.n);
      }
      lastPlay = play;
      if (m.keys && typeof m.keys === 'object' && !Array.isArray(m.keys)) {   // this play's positions
        // keep only real positions: these become your player card label and first-person player
        const ok = new Set([...OFF_POSITIONS, ...DEF_POSITIONS].map((x) => x[0]));
        mp.playKeys = Object.fromEntries(Object.entries(m.keys).slice(0, MAX_PER_TEAM * 2).filter(([, k]) => ok.has(k)));
        const k = mp.playKeys[mp.myId], mine = localSide() === 'off' ? OFF_POSITIONS : DEF_POSITIONS;
        if (k && mine.some((x) => x[0] === k)) posPick[localSide()] = k;
      }
      markers.setLOS(m.losZ);
      markers.setFirstDown(game.fdZ);
      sim.fpKey = localKey();
      if (localSide() === 'off') { markers.showRoutes(sim.routeOverlay(), localKey()); routeFade = 1; } else markers.clearRoutes();
      if (m.presnap) setupLocalView();
      break;
    }
    case 'pc':
      if (!game || m.side !== localSide()) return;
      state = 'playcall';
      input.unlock();
      qbTackled = false; fallT = 0;
      openLocalCall(m.side, m.audible);
      break;
    case 'out': {
      const o = m.out && typeof m.out === 'object' ? m.out : {}, txt = (v) => (typeof v === 'string' ? v.slice(0, 120) : '');
      if (!txt(o.headline)) return;
      outcomeVisuals({ headline: txt(o.headline), sub: txt(o.sub), note: txt(o.note), big: !!o.big, sound: txt(o.sound) }, Math.max(0, Math.min(10, finite(m.delay, 2))));
      break;
    }
    case 'ev': if (m.e && typeof m.e === 'object' && typeof m.e.type === 'string') onSimEvent({ type: m.e.type, who: typeof m.e.who === 'string' ? m.e.who : undefined }); break;
    case 'modal':
      hud.modal({ kicker: String(m.kicker || ''), title: String(m.title || ''), body: safeHTML(m.body) + '<div style="margin-top:10px;color:var(--text-3)">The host continues.</div>', actions: [] });
      break;
    case 'modalClose': hud.hideModal(); break;
    case 'pat':
      input.unlock();
      hud.modal({
        kicker: 'TOUCHDOWN', title: 'POINT AFTER', body: safeHTML(m.body) + 'Kick the extra point (94%) or go for two from the 2-yard line?',
        actions: [
          { label: 'KICK EXTRA POINT', key: '1', run: () => { hud.hideModal(); send({ t: 'patChoice', v: 'kick' }); } },
          { label: 'GO FOR TWO', key: '2', run: () => { hud.hideModal(); send({ t: 'patChoice', v: 'two' }); } },
        ],
      });
      break;
    case 'final': showFinal(); break;
    case 'chat': addChatLine({ name: cleanName(m.name, 'Player'), team: m.team, text: cleanChat(m.text) }); break;
  }
}
function guestUpdate(dt) {
  if (state !== 'menu' && !mp.menuOpen) updateLook(dt);
  if (state === 'live' && charging) {
    charge = Math.min(1, charge + dt / 1.2);
    if (!sim.netCanThrow) charging = false;
  }
  viewmodel.charge = charging ? charge : 0;
  if (game) {   // our controls go to the host ~30x a second
    mp.sendT += dt;
    if (mp.sendT > 1 / 30) {
      mp.sendT = 0;
      const c = qbControl(dt);
      send({ t: 'in', mx: +c.mx.toFixed(3), mz: +c.mz.toFixed(3), f: c.f, sprint: c.sprint, yaw: +yaw.toFixed(4) });
    }
  }
  sim.animateNet(dt);
  renderFrame(dt);
}

let mpRoom = null;
function mpLeave() {
  for (const timer of mp.admissionTimers.values()) clearTimeout(timer);
  mp.admissionTimers.clear();
  mp.chargeAt = {}; mp.wantAt = {};
  if (mp.link) mp.link.close();
  for (const l of mp.links.values()) l.close();
  if (mpRoom) mpRoom.cancel();
  mp.link = null; mpRoom = null; mp.links = new Map();
  const was = mp.role;
  chat.log.textContent = ''; chat.open = false; mp.role = 'solo'; mp.myId = 'h'; mp.away = {}; mp.roster = []; mp.playKeys = {}; mp.callers = {}; mp.remoteIn = {}; mp.started = false;
  mp.myTeam = 'home'; mp.menuOpen = false; mp.awaitingPAT = null;
  document.body.classList.remove('inroom', 'inroom-guest');
  for (const sel of document.querySelectorAll('#pause select.pos-select')) fillPosSelect(sel, sel.dataset.side, null);
  if (was !== 'solo') {
    viewmodel.setTeam(TEAMS.home);
    sim.setColors(TEAMS.home, TEAMS.away);
    fieldGroup.rotation.y = stadium.group.rotation.y = 0;
    sim.fpKey = 'QB';
    mp.offSeen = 'home';
    readMenuPositions();
  }
}
function mpLost() {
  if (!isMP()) return;
  mpLeave();
  renderLobby();
  if (!game) { setMpStatus('mpHostStatus', 'Connection closed.'); setMpStatus('mpJoinStatus', 'The host closed the room or the connection dropped.'); return; }
  state = 'modal';
  input.unlock();
  hud.modal({ kicker: 'ONLINE GAME', title: 'CONNECTION LOST', body: 'The host left or the connection dropped.', actions: [{ label: 'MAIN MENU', key: 'Enter', run: () => { hud.hideModal(); quitToMenu(); } }] });
}
// Heartbeat: a closed tab or a dead phone connection doesn't always report itself, so everyone
// pings every 2 s and anyone silent for 20 s is treated as gone (the host drops the player;
// a guest whose host went quiet gets "Connection lost"). Closing the page says goodbye at once.
const HEARTBEAT_MS = 2000, TIMEOUT_MS = 20000;
let lastBeat = 0;
function heartbeat() {
  if (!isMP()) return;
  const now = performance.now();
  lastBeat = now;
  send({ t: 'ping' });
  if (mp.role === 'host') {
    for (const id of [...mp.links.keys()]) if (now - (mp.lastSeen[id] || now) > TIMEOUT_MS) { mp.links.get(id).close(); removePlayer(id); }
    // a welcome lost while the guest's side was still opening left that player stuck outside the
    // lobby (often the 3rd or 4th to join), so keep resending it until their hello arrives
    for (const id of mp.admissionTimers.keys()) sendTo(id, { t: 'welcome', id });
  } else if (now - (mp.lastSeen.host || now) > TIMEOUT_MS) mpLost();
}
setInterval(heartbeat, HEARTBEAT_MS);   // also driven by bgTick: hidden tabs throttle page timers hard
window.addEventListener('pagehide', () => { if (isMP()) { send({ t: 'bye' }); mpLeave(); } });
function setMpStatus(id, text) { const el = document.getElementById(id); if (el) el.textContent = text; }

// ---- lobby (before kickoff, and for anyone who joins a game already under way)
const lobby = {
  el: document.getElementById('mpLobby'), code: document.getElementById('lbCode'), status: document.getElementById('lbStatus'),
  home: document.getElementById('lbHome'), away: document.getElementById('lbAway'), name: document.getElementById('lbName'),
  off: document.getElementById('lbOff'), def: document.getElementById('lbDef'), start: document.getElementById('lbStart'), leave: document.getElementById('lbLeave'),
};
// options for a position menu: taken spots say who has them and can't be picked
function fillPosSelect(sel, side, me) {
  const list = side === 'off' ? OFF_POSITIONS : DEF_POSITIONS;
  const html = list.map(([k]) => {
    const owner = me && mp.roster.find((p) => p.team === me.team && p.id !== me.id && p[side] === k);
    return `<option value="${k}"${owner ? ' disabled' : ''}>${POS_NAMES[k]}${owner ? ` · ${escapeHTML(owner.name)}` : ''}</option>`;
  }).join('');
  if (sel.dataset.html !== html) { sel.innerHTML = html; sel.dataset.html = html; }
  if (me) sel.value = me[side];
}
function onRosterChange() {
  const me = rosterMe();
  if (me) {
    if (me.team !== mp.myTeam) { mp.myTeam = me.team; viewmodel.setTeam(TEAMS[me.team]); }
    if (!game || !me.ingame) { posPick.off = me.off; posPick.def = me.def; }
    for (const sel of document.querySelectorAll('select.pos-select')) if (sel.closest('#pause')) fillPosSelect(sel, sel.dataset.side, me);
  }
  renderLobby();
}
function renderLobby() {
  const me = rosterMe();
  const inLobby = isMP() && !!me && (!game || !me.ingame);
  const waiting = mp.role === 'guest' && !me;            // connected, waiting for the host to add us
  document.body.classList.toggle('inroom', inLobby || waiting);
  document.body.classList.toggle('inroom-guest', mp.role === 'guest');
  lobby.el.classList.toggle('hidden', !(inLobby || waiting));
  if (!(inLobby || waiting)) return;
  lobby.code.textContent = mp.code || '';
  if (waiting) { lobby.status.textContent = 'Joining…'; return; }
  for (const team of ['home', 'away']) {
    const ul = team === 'home' ? lobby.home : lobby.away;
    const list = mp.roster.filter((p) => p.team === team);
    ul.innerHTML = list.length ? list.map((p) => `<li class="${p.id === mp.myId ? 'you' : ''}"><b>${escapeHTML(p.name)}${p.id === mp.myId ? ' (you)' : ''}${p.id === 'h' ? ' · host' : ''}</b><span>${posLabel(p.off)} · ${posLabel(p.def)}${p.ingame ? '' : game ? ' · in lobby' : ''}</span></li>`).join('')
      : '<li class="empty">Computer</li>';
  }
  if (document.activeElement !== lobby.name) lobby.name.value = me.name;
  document.querySelectorAll('#lbTeam button').forEach((b) => {
    b.setAttribute('aria-checked', String(b.dataset.t === me.team));
    b.disabled = me.ingame || (b.dataset.t !== me.team && mp.roster.filter((p) => p.team === b.dataset.t).length >= MAX_PER_TEAM);
  });
  fillPosSelect(lobby.off, 'off', me);
  fillPosSelect(lobby.def, 'def', me);
  const n = mp.roster.length;
  if (mp.role === 'host') {
    lobby.start.textContent = 'KICK OFF';
    lobby.start.classList.remove('hidden');
    lobby.status.textContent = n > 1 ? `${n} players. Kick off when everyone's in; friends can still join later.` : 'Send the code to your friends. You can kick off any time; anyone who joins later picks a spot and jumps in.';
  } else if (mp.started) {                               // a game is already under way
    lobby.start.textContent = 'JOIN THE GAME';
    lobby.start.classList.remove('hidden');
    lobby.status.textContent = 'This game is under way. Pick a team and open positions, then jump in.';
  } else {
    lobby.start.classList.add('hidden');
    lobby.status.textContent = 'Waiting for the host to kick off…';
  }
}
lobby.name.addEventListener('keydown', (e) => e.stopPropagation());
lobby.name.addEventListener('change', () => { mp.myName = lobby.name.value; requestChange({ name: lobby.name.value }); });
lobby.off.addEventListener('change', () => requestChange({ off: lobby.off.value }));
lobby.def.addEventListener('change', () => requestChange({ def: lobby.def.value }));
document.querySelectorAll('#lbTeam button').forEach((b) => b.addEventListener('click', () => requestChange({ team: b.dataset.t })));
lobby.leave.addEventListener('click', () => { mpLeave(); renderLobby(); setMpStatus('mpHostStatus', ''); setMpStatus('mpJoinStatus', ''); });
lobby.start.addEventListener('click', () => {
  audio.init();
  if (mp.role === 'host' && !game) { if (mp.myName === undefined) requestChange({ name: lobby.name.value }); startGame(); return; }
  if (mp.role === 'guest' && mp.started) { if (touch) goFullscreen(); send({ t: 'ready' }); lobby.status.textContent = 'Joining…'; }
});

document.getElementById('btnFriend').addEventListener('click', () => setMenuMode('friends'));
document.getElementById('btnHost').addEventListener('click', async () => {
  audio.init();
  if (mpRoom || isMP()) return;
  setMpStatus('mpHostStatus', 'Creating a room…');
  readMenuPositions();
  try {
    mpRoom = await hostRoom();
    mp.role = 'host'; mp.myId = 'h'; mp.code = mpRoom.code; mp.myTeam = 'home';
    mp.roster = [{ id: 'h', name: cleanName(mp.myName, 'Player 1'), team: 'home', off: posPick.off, def: posPick.def, ingame: false }];
    mpRoom.onGuest(acceptGuestLink);
    setMpStatus('mpHostStatus', '');
    onRosterChange();
  } catch (e) {
    mpRoom = null;
    setMpStatus('mpHostStatus', e.message);
  }
});
document.getElementById('btnJoin').addEventListener('click', async () => {
  audio.init();
  if (isMP()) return;
  const code = document.getElementById('mpCodeIn').value.trim().toUpperCase();
  if (code.length !== 4) { setMpStatus('mpJoinStatus', 'Enter the 4-character code from your friend.'); return; }
  setMpStatus('mpJoinStatus', 'Connecting…');
  readMenuPositions();
  try {
    const link = await joinRoom(code);
    mp.role = 'guest'; mp.link = link; mp.myId = null; mp.code = code; mp.roster = []; mp.lastSeen.host = performance.now();
    link.onMessage(guestMsg);
    link.onClose(mpLost);
    setMpStatus('mpJoinStatus', '');
    renderLobby();
  } catch (e) {
    setMpStatus('mpJoinStatus', e.message);
  }
});
document.getElementById('mpCodeIn').addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') document.getElementById('btnJoin').click(); });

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

// A hidden tab gets no animation frames, so when the host (whose browser runs the game) switched
// tabs, the online game froze for everyone. While hidden in an online game, a tiny worker timer
// (not throttled like page timers) keeps the game updating ~30 times a second, without drawing.
let bgTicker = null;
function bgTick() {
  if (!document.hidden || !isMP()) return;
  const now = performance.now();
  let dt = Math.min(0.5, (now - last) / 1000);
  last = now;
  while (dt > 0) { const h = Math.min(0.05, dt); update(h); dt -= h; }
  if (now - lastBeat > HEARTBEAT_MS) heartbeat();
}
document.addEventListener('visibilitychange', () => {
  if (!isMP()) return;
  if (mp.role === 'guest') send({ t: 'vis', h: document.hidden });
  else { mp.away.h = document.hidden; if (state === 'replay') voteSkip(null); }
  if (document.hidden && !bgTicker) {
    try {
      const src = 'setInterval(() => postMessage(0), 33);';
      bgTicker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      bgTicker.onmessage = bgTick;
    } catch (e) { bgTicker = null; }
  }
  if (!document.hidden) last = performance.now();
});

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  update(dt);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

sim.fpKey = 'QB';
setupDisplayFormation();
document.getElementById('loading').classList.add('hidden');
requestAnimationFrame(frame);

// Debug / test hooks
const DEV = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
if (DEV) window.__qb = {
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
  pause, resume, hud, mp, hostMsg, guestMsg, rec, get rp() { return rp; },
  posPick, pickCoverage, get call() { return call; }, get callSide() { return callSide; }, settings,
  preview: (p) => previewLanding(p),
  modal: () => hud.modalActions && hud.modalActions[0].run(),
  setTime: (s) => { if (game) game.clock = s; },
  proceed: (out) => proceed(out),   // e.g. proceed({ next: 'oppDrive', oppStart: 30 })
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
