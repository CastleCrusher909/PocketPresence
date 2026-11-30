const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

// Run the production handlers without WebGL/DOM startup. No copied handler logic.
const source = readFileSync(new URL('../js/main.js', `file://${__filename}`), 'utf8');
function fn(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  const lineEnd = source.indexOf('\n', start);
  if (source.slice(start, lineEnd).endsWith('}')) return source.slice(start, lineEnd);
  return source.slice(start, source.indexOf('\n}', start) + 2);
}
function harness() {
  const sent = [], effects = [];
  const context = vm.createContext({
    performance: { now: () => 100 }, Math, Map, Set, clearTimeout, setTimeout,
    mp: { role: 'host', myId: 'h', nextId: 2, chargeAt: {}, wantAt: {}, admissionTimers: new Map(), links: new Map(), roster: [], playKeys: {}, remoteIn: {}, rate: {}, lastSeen: {}, away: {} },
    state: 'playcall', call: { off: null, def: null }, rp: null,
    game: { off: 'home', def: 'away', mode: 'normal', canKickFG: () => true,
      punt: () => effects.push('punt'), kickFieldGoal: () => effects.push('fg') },
    sim: { canThrow: () => true, humanAct: k => effects.push(['act', k]), humanMove: k => effects.push(['move', k]),
      pumpFake: () => effects.push('pump'), setup: () => {}, covInfo: { key: 'cover3' }, netState: () => ({ P: [1, 2] }) },
    hud: { hidePlaycall() {}, toast() {} },
    PLAYS: [{ id: 'pass', cat: 'pass' }, { id: 'kneel', cat: 'st' }], ALL_COVS: ['cover3'],
    OFF_POSITIONS: [['QB'], ['X']], DEF_POSITIONS: [['MLB'], ['FS']], MAX_PER_TEAM: 10,
    TEAMS: { home: { name: 'Home' }, away: { name: 'Away' } },
    clamp: (v, a, b) => Math.min(b, Math.max(a, v)),
    isMP: () => true, localSide: () => 'off',
    showOutcome: () => {}, checkCalls: () => effects.push('call'),
    doSnapNow: () => effects.push('snap'), toPlaycall: () => effects.push('audible'),
    onRosterChange() {}, requestCalls() {}, hostChat() {}, voteSkip() {},
    gameSnap: () => ({ off: 'home' }),
  });
  const constants = ['playersOn', 'playKeyOf', 'finite', 'cleanName', 'posFree', 'firstFree'];
  vm.runInContext(constants.map(n => source.split('\n').find(l => l.startsWith(`const ${n} =`))).join('\n') + '\n' +
    source.slice(source.indexOf('const send ='), source.indexOf('const myStats =')) + '\n' +
    ['acceptGuestLink', 'humanSides', 'rateOK', 'cleanInput', 'hostMsg', 'doPunt', 'doFG', 'addPlayer', 'removePlayer', 'broadcastRoster', 'simSetup', 'guestMsg'].map(fn).join('\n'), context);
  function player(id, team, off, ingame = true) {
    const p = { id, name: id, team, off, def: 'MLB', ingame };
    context.mp.roster.push(p);
    connect(id);
    return p;
  }
  function connect(id) {
    context.mp.links.set(id, { send: m => sent.push({ id, m }), close: () => effects.push(['close', id]) });
  }
  function run(code) { return vm.runInContext(code, context); }
  return { c: context, sent, effects, player, connect, run };
}

test('caller can kick legally, but conversions, out-of-range and repeat kicks are rejected', () => {
  const h = harness(); h.player('p2', 'home', 'QB');
  h.c.game.mode = 'conversion';
  for (const what of ['fg', 'punt']) h.c.hostMsg({ t: 'kick', what }, 'p2');
  h.c.hostMsg({ t: 'pick', id: 'kneel' }, 'p2');
  assert.equal(h.effects.length, 0);
  h.c.game.mode = 'normal'; h.c.game.canKickFG = () => false;
  h.c.hostMsg({ t: 'kick', what: 'fg' }, 'p2');
  assert.equal(h.effects.length, 0);
  h.c.game.canKickFG = () => true;
  h.c.hostMsg({ t: 'kick', what: 'fg' }, 'p2');
  assert.deepEqual(h.effects, ['fg']);
  h.c.state = 'result'; h.c.hostMsg({ t: 'kick', what: 'fg' }, 'p2');
  assert.deepEqual(h.effects, ['fg']);
});

test('non-callers cannot kick or overwrite score state', () => {
  const h = harness(); h.player('p2', 'home', 'QB'); h.player('p3', 'home', 'X');
  h.c.hostMsg({ t: 'kick', what: 'fg' }, 'p3');
  h.c.hostMsg({ t: 's', g: { score: { home: 999 } } }, 'p3');
  assert.equal(h.effects.length, 0); assert.equal(h.c.game.score, undefined);
});

test('late join cannot take active QB via changed roster; ownership and caller stay frozen', () => {
  const h = harness(); h.player('p2', 'home', 'X'); h.player('p3', 'home', 'QB');
  h.c.mp.playKeys.p2 = 'QB'; h.c.state = 'presnap';
  h.c.hostMsg({ t: 'snap' }, 'p3'); h.c.hostMsg({ t: 'audible' }, 'p3');
  h.c.hostMsg({ t: 'in', mx: 1 }, 'p3');
  assert.equal(h.c.mp.remoteIn.p3, undefined);
  assert.equal(h.run("playKeyOf(mp.roster[1])"), undefined);
  h.c.state = 'live';
  for (const m of [{ t: 'act' }, { t: 'move', kind: 'dive' }, { t: 'pump' }]) h.c.hostMsg(m, 'p3');
  assert.equal(h.effects.length, 0);
  h.c.hostMsg({ t: 'act' }, 'p2');
  assert.deepEqual(h.effects, [['act', 'QB']]);
  h.c.mp.playKeys = { p2: 'X', p3: 'QB' }; // next beginPresnap assignment
  h.c.hostMsg({ t: 'act' }, 'p3');
  assert.deepEqual(h.effects, [['act', 'QB'], ['act', 'QB']]);
});

test('setup reveals only own team strategy, preserving public rendering data', () => {
  const h = harness(); h.player('p2', 'home', 'QB'); h.player('p3', 'away', 'QB'); h.player('p4', 'away', 'X', false); h.connect('pending');
  h.c.simSetup({ play: { id: 'secret-pass' }, bx: 0, losZ: 25, presnap: true });
  assert.equal(h.sent.length, 2);
  const offense = JSON.parse(JSON.stringify(h.sent[0].m)), defense = JSON.parse(JSON.stringify(h.sent[1].m));
  assert.equal(offense.play, 'secret-pass'); assert.equal('cov' in offense, false);
  assert.equal(defense.cov, 'cover3'); assert.equal('play' in defense, false);
  assert.deepEqual(offense.n, defense.n); assert.deepEqual(defense.n.P, [1, 2]);
});

test('unregistered, rejected and lobby connections cannot receive game broadcasts', () => {
  const h = harness();
  for (let i = 0; i < 20; i++) h.player(`p${i}`, i < 10 ? 'home' : 'away', 'X');
  h.connect('pending'); h.connect('rejected');
  h.c.hostMsg({ t: 'hello' }, 'rejected');
  assert.equal(h.c.mp.links.has('rejected'), false);
  assert.ok(h.effects.some(e => e[0] === 'close' && e[1] === 'rejected'));
  h.c.mp.roster[0].ingame = false;
  h.sent.length = 0; h.run("send({ t: 's' })");
  assert.equal(h.sent.length, 19);
  assert.ok(h.sent.every(x => !['pending', 'rejected', 'p0'].includes(x.id)));
  h.c.hostMsg({ t: 'hello' }, 'rejected');
  assert.equal(h.c.mp.rate.rejected, undefined);
  h.sent.length = 0; h.run("send({ t: 'roster' })");
  assert.equal(h.sent.length, 20);
});

test('malformed guest inputs stay bounded and malformed host envelopes/roster entries do not throw', () => {
  const h = harness(); h.player('p2', 'home', 'QB'); h.c.mp.playKeys.p2 = 'QB';
  for (const m of [null, [], 3, { t: 'in', mx: Infinity, mz: 99999, sprint: 'yes' }]) h.c.hostMsg(m, 'p2');
  const input = h.c.mp.remoteIn.p2;
  assert.equal(input.mx, 0); assert.equal(input.mz, 1); assert.equal(input.sprint, false);
  for (const m of [null, [], 3, {}]) assert.doesNotThrow(() => h.c.guestMsg(m));
  h.c.guestMsg({ t: 'roster', roster: [null, [], { id: 'p2', off: 'QB' }] });
  assert.equal(h.c.mp.roster.length, 1);
});


test('guest setup accepts redacted defense packets and still applies public positions', () => {
  const h = harness();
  h.c.mp.role = 'guest'; h.c.mp.offSeen = 'home';
  h.c.localSide = () => 'def'; h.c.localKey = () => 'MLB';
  h.c.markers = { setLOS() {}, setFirstDown() {}, clearRoutes() {} };
  h.c.sim.all = [{ netInit: true }];
  let setup, snapshot;
  h.c.sim.setup = opts => { setup = opts; };
  h.c.sim.applyNet = n => { snapshot = n; };
  h.c.guestMsg({ t: 'setup', cov: 'cover3', bx: 0, losZ: 25, n: { P: [4, 5] } });
  assert.deepEqual(Object.keys(setup.play.routes), []);
  assert.equal(setup.coverage, 'cover3');
  assert.deepEqual(snapshot.P, [4, 5]);
  assert.equal(h.c.sim.all[0].netInit, false);
});


test('throw requires a charge and caps power by host elapsed time; pump cancels it', () => {
  const h = harness(); h.player('p2', 'home', 'QB'); h.c.mp.playKeys.p2 = 'QB'; h.c.state = 'live';
  let now = 0; h.c.performance.now = () => now;
  const powers = [], directions = [];
  h.c.THREE = { Vector3: class {
    constructor(...v) { this.v = v; }
    normalize() { const n = Math.hypot(...this.v); this.v = this.v.map(v => v / n); return this; }
    addScaledVector() { return this; }
  } };
  h.c.sim.qb = { x: 0, z: 0 };
  h.c.sim.throwBall = (from, d, p) => { powers.push(p); directions.push(d.v); };
  const shot = { t: 'throw', dir: [Number.MAX_VALUE, Number.MAX_VALUE, 0], power: 1 };
  h.c.hostMsg(shot, 'p2'); assert.equal(powers.length, 0);
  h.c.hostMsg({ t: 'charge' }, 'p2'); now = 300;
  h.c.hostMsg(shot, 'p2'); assert.equal(powers[0], 0.25);
  assert.ok(directions[0].every(Number.isFinite));
  assert.ok(Math.abs(Math.hypot(...directions[0]) - 1) < 1e-10);
  h.c.hostMsg(shot, 'p2'); assert.equal(powers.length, 1);
  h.c.hostMsg({ t: 'charge' }, 'p2'); now = 1500;
  h.c.hostMsg(shot, 'p2'); assert.equal(powers[1], 1);
  h.c.hostMsg({ t: 'charge' }, 'p2'); h.c.hostMsg({ t: 'pump' }, 'p2');
  h.c.hostMsg(shot, 'p2'); assert.equal(powers.length, 2);
});

test('pings cannot extend introduction deadline; admission clears the timer', () => {
  const h = harness(), timers = new Map(); let nextTimer = 0;
  h.c.setTimeout = fn => { timers.set(++nextTimer, fn); return nextTimer; };
  h.c.clearTimeout = id => timers.delete(id);
  function link() {
    return { send() {}, close() { this.closed = true; }, onMessage(fn) { this.message = fn; }, onClose(fn) { this.closedHandler = fn; } };
  }
  const pending = link(); h.c.acceptGuestLink(pending);
  pending.message({ t: 'ping' });
  assert.equal(timers.size, 1);
  [...timers.values()][0]();
  assert.equal(pending.closed, true); assert.equal(h.c.mp.links.size, 0);
  const admitted = link(); h.c.acceptGuestLink(admitted);
  admitted.message({ t: 'hello', name: 'Player' });
  assert.equal(timers.size, 0); assert.equal(admitted.closed, undefined);
});

test('roster changes have a separate throttle below the input message budget', () => {
  const h = harness(); h.player('p2', 'home', 'QB');
  let now = 0, calls = 0; h.c.performance.now = () => now;
  h.c.wantChange = () => calls++;
  for (let i = 0; i < 20; i++) h.c.hostMsg({ t: 'want', name: 'Player' }, 'p2');
  assert.equal(calls, 1);
  now = 250; h.c.hostMsg({ t: 'want', name: 'Player' }, 'p2');
  assert.equal(calls, 2);
});

const simSource = readFileSync(new URL('../js/sim/play.js', `file://${__filename}`), 'utf8');
function simMethod(name) {
  const start = simSource.indexOf(`  ${name}(`);
  return simSource.slice(start, simSource.indexOf('\n  }', start) + 4);
}
const ActionSim = vm.runInNewContext(`(class { ${['pumpFake', 'humanMove', 'humanAct'].map(simMethod).join('\n')} })`);

test('pump and jump spam cannot refresh active effects or bypass recovery', () => {
  const sim = new ActionSim(); sim.phase = 'live'; sim.t = 0; sim.pumpReadyAt = 0;
  sim.canThrow = () => true; sim.emit = () => {};
  sim.by = { X: { y: 0, diveEnd: 0, jumpReadyAt: 0 } };
  sim.pumpFake(); sim.humanMove('X', 'jump');
  sim.t = 0.5; sim.by.X.y = 0.3;
  sim.pumpFake(); sim.humanMove('X', 'jump');
  assert.equal(sim.pumpUntil, 0.7); assert.equal(sim.by.X.goUpUntil, 0.75);
  sim.t = 0.8; sim.by.X.y = 0;
  sim.pumpFake(); sim.humanMove('X', 'jump');
  assert.ok(sim.pumpUntil < sim.t && sim.by.X.goUpUntil < sim.t);
  sim.t = 1.2; sim.pumpFake(); sim.humanMove('X', 'jump');
  assert.ok(sim.pumpUntil > sim.t && sim.by.X.goUpUntil > sim.t);
});

test('diving at an overlapping carrier cannot create NaN velocity', () => {
  const sim = new ActionSim(); sim.phase = 'live'; sim.t = 1;
  const p = { x: 0, z: 0, vx: 0, vz: 0, y: 0, team: 'def', diveEnd: 0, jumpReadyAt: 0 };
  sim.by = { MLB: p }; sim.carrier = { ...p, team: 'off' }; sim.ball = { state: 'held' }; sim.emit = () => {};
  sim.humanAct('MLB');
  assert.ok(Number.isFinite(p.vx) && Number.isFinite(p.vz));
});

test('transport cap includes unopened connections and releases capacity on close/timeout', async () => {
  const { EventEmitter } = require('node:events');
  const timers = new Map(); let nextTimer = 0, peer;
  class Peer extends EventEmitter {
    constructor() { super(); peer = this; queueMicrotask(() => this.emit('open')); }
    destroy() {}
  }
  class Connection extends EventEmitter {
    close() { this.closed = true; this.emit('close'); }
    send() {}
  }
  const netSource = readFileSync(new URL('../js/net.js', `file://${__filename}`), 'utf8').replaceAll('export async function', 'async function');
  const c = vm.createContext({ window: { Peer }, Math, Set,
    setTimeout: fn => { timers.set(++nextTimer, fn); return nextTimer; },
    clearTimeout: id => timers.delete(id),
  });
  vm.runInContext(netSource, c);
  const room = await c.hostRoom();
  let admitted = 0; room.onGuest(() => admitted++);
  const connections = Array.from({ length: 25 }, () => new Connection());
  for (const conn of connections) peer.emit('connection', conn);
  assert.equal(connections[24].closed, true);
  assert.equal(timers.size, 24);
  connections[0].open = true; connections[0].emit('open');
  assert.equal(admitted, 1); assert.equal(timers.size, 23);
  connections[0].close();
  const replacement = new Connection(); peer.emit('connection', replacement);
  assert.equal(replacement.closed, undefined);
  for (const fn of [...timers.values()]) fn();
  assert.equal(timers.size, 0);
  assert.ok(connections.slice(1).every(conn => conn.closed));
  connections[1].emit('open'); assert.equal(admitted, 1);
  const fresh = new Connection(); peer.emit('connection', fresh); fresh.emit('open');
  assert.equal(admitted, 2);
  room.cancel(); assert.equal(fresh.closed, true);
});

test('guest keeps only typed game fields from the host: no HTML in scores, no method overwrite', () => {
  const h = harness();
  const e = source.split('\n').filter(l => /^const (escapeHTML|STAT_KEYS|snapNum|snapText) =/.test(l)).join('\n');
  vm.runInContext(e + '\n' + ['applyGameSnap', 'makeGuestGame', 'scoreHTML', 'statLine'].map(fn).join('\n'), h.c);
  h.c.mp.role = 'guest'; h.c.mp.offSeen = 'home'; h.c.applyPossession = () => {};
  h.run('game = makeGuestGame(); myStats = () => game.statsBy.home; showFinal = () => {};');
  const marker = '<b id="x">M</b>';
  h.c.guestMsg({ t: 'final', g: { score: { home: marker, away: 7 }, statsBy: { home: { yds: marker, td: 2 } },
    s: { qt: marker, ct: { toString: () => marker } }, clockText: 0, quarterText: 'x', mode: '<i>', off: 'nope' } });
  assert.equal(typeof h.c.game.clockText, 'function');
  assert.equal(typeof h.c.game.quarterText, 'function');
  assert.equal(h.c.game.score.home, 0); assert.equal(h.c.game.score.away, 7);
  assert.equal(h.c.game.statsBy.home.yds, 0); assert.equal(h.c.game.statsBy.home.td, 2);
  assert.equal(h.c.game.mode, 'normal'); assert.equal(h.c.game.off, 'home');
  const html = h.run('scoreHTML() + statLine()');
  assert.ok(!html.includes('<b id='), html);
  assert.ok(html.includes('&lt;b id='));
});

test('guest ignores host-sent positions, states and banners that are not real values', () => {
  const h = harness();
  vm.runInContext(source.split('\n').find(l => l.startsWith('const GUEST_STATES =')) + '\n' + ['makeGuestGame', 'applyGameSnap'].map(fn).join('\n') +
    '\n' + source.split('\n').filter(l => /^const (STAT_KEYS|snapNum|snapText) =/.test(l)).join('\n'), h.c);
  const banners = [];
  h.run(`mp.role = 'guest'; mp.myId = 'p2'; mp.offSeen = 'home'; game = makeGuestGame(); posPick = { off: 'QB', def: 'MLB' };
    applyPossession = () => {}; lastPlay = null; localKey = () => posPick.off; setupLocalView = () => {};
    markers = { setLOS() {}, setFirstDown() {}, showRoutes() {}, clearRoutes() {} }; routeFade = 0; sim.all = []; sim.applyNet = () => {}; sim.routeOverlay = () => [];
    PLAYS[0].routes = {};`);
  h.c.outcomeVisuals = (o, d) => banners.push([o, d]);
  h.c.guestMsg({ t: 'setup', play: 'pass', keys: { p2: '<img src=x onerror=alert(1)>', p3: 'X' } });
  assert.equal(h.c.posPick.off, 'QB');
  assert.deepEqual(Object.keys(h.c.mp.playKeys), ['p3']);
  h.c.guestMsg({ t: 'setup', play: 'pass', keys: { p2: 'MLB' } });   // a defensive spot is not an offensive position
  assert.equal(h.c.posPick.off, 'QB');
  h.c.guestMsg({ t: 'setup', play: 'pass', keys: { p2: 'X' } });
  assert.equal(h.c.posPick.off, 'X');
  h.run(`state = 'live'`);
  h.c.guestMsg({ t: 's', st: 'menu', g: {}, n: {}, rv: { length: 3 }, cam: [1, 2] });
  assert.equal(h.c.state, 'live');
  assert.deepEqual([...h.c.mp.replayVotes], []); assert.equal(h.c.mp.replayCam, null);
  h.c.guestMsg({ t: 'out' }); h.c.guestMsg({ t: 'out', out: { headline: 7 } });
  assert.equal(banners.length, 0);
  h.c.guestMsg({ t: 'out', out: { headline: 'SACK', sub: {} }, delay: 1e9 });
  assert.equal(banners[0][0].sub, ''); assert.equal(banners[0][1], 10);
});

test('call for the ball reaches the sim only from an in-game player during a live play', () => {
  const h = harness(); h.player('p2', 'home', 'X'); h.player('p3', 'away', 'X');
  h.c.sim.humanCall = k => h.effects.push(['call', k]);
  h.c.mp.playKeys = { p2: 'X', p3: 'MLB' };
  h.c.hostMsg({ t: 'call' }, 'p2');                 // play-calling: ignored
  h.c.state = 'live';
  h.c.hostMsg({ t: 'call' }, 'p2');
  h.c.hostMsg({ t: 'call' }, 'p3');                 // the sim rejects defenders (not a receiver)
  assert.deepEqual(h.effects, [['call', 'X'], ['call', 'MLB']]);
});

test('a lost welcome is resent by the heartbeat until the guest says hello', () => {
  const src = source.slice(source.indexOf('function heartbeat()'), source.indexOf('\n}', source.indexOf('function heartbeat()')));
  assert.match(src, /admissionTimers\.keys\(\)\) sendTo\(id, \{ t: 'welcome', id \}\)/);
});
