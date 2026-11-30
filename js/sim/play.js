import * as THREE from 'three';
import { ARCHETYPES, FIELD, PHYS, TEAMS } from '../config.js';
import { clamp, lerp, rand, gauss, dist, wrapAngle } from '../util.js';
import { createPlayerModel, animatePlayer, handWorldPos } from '../render/playerModel.js';
import { createBallModel } from '../render/props.js';
import {
  OFFENSE_ROSTER, DEFENSE_ROSTER, offenseFormation, buildRoute, defenseAlignment, ZONES, chooseCoverage,
} from './playbook.js';

const HW = FIELD.halfWidth;
const G = PHYS.g;
const ELIGIBLE = ['X', 'Z', 'H', 'Y', 'RB'];
const POSES = ['idle', 'stance3', 'stance2', 'run', 'block', 'reach', 'carry', 'down', 'celebrate'];

// Throw power (0..1) -> release speed in yd/s, and the power needed to reach a spot.
export const throwSpeed = (power) => lerp(11, 31, clamp(power, 0, 1));
export function powerNeeded(d, dy = PHYS.catchHeight - 1.95) {
  const vmin = Math.sqrt(G * (dy + Math.sqrt(dy * dy + d * d)));
  return clamp((vmin - 11) / 20, 0, 1);
}

// Where a ball released at `from` with velocity `vel` comes down to catch height.
export function predictLanding(from, vel) {
  const y0 = from.y - PHYS.catchHeight;
  const disc = vel.y * vel.y + 2 * G * y0;
  const T = disc > 0 ? (vel.y + Math.sqrt(disc)) / G : 0.05;
  return { x: from.x + vel.x * T, z: from.z + vel.z * T, T };
}

function makePlayer(team, info, colors) {
  const a = ARCHETYPES[info.arche];
  const p = {
    team, key: info.key, role: info.role, arche: info.arche, num: info.num,
    x: 0, z: 0, vx: 0, vz: 0, heading: 0, face: 0, speed: 0,
    maxSpeed: a.speed * rand(0.97, 1.03), accel: a.accel, decel: a.decel,
    block: a.block * rand(0.92, 1.08), rush: a.rush * rand(0.92, 1.08), hands: a.hands, tackle: a.tackle,
    radius: a.big ? 0.5 : 0.4, mass: a.big ? 1.7 : (info.arche === 'TE' || info.arche === 'LB' ? 1.25 : 1.0),
    model: null,
    anim: { pose: 'idle', phase: Math.random() * 6, t: 0, fallDir: 1 },
  };
  p.model = createPlayerModel(colors, info.num, info.role);   // the QB's model is hidden while you are him (first person)
  return p;
}

// ---- steering helpers ----
function steer(p, dx, dz, targetSpeed, dt) {
  if (targetSpeed > 0.05) {
    const desired = Math.atan2(dx, dz);
    const diff = wrapAngle(desired - p.heading);
    const ratio = clamp(p.speed / p.maxSpeed, 0, 1);
    const turn = lerp(16, 5, ratio) * dt;
    p.heading += clamp(diff, -turn, turn);
    if (Math.abs(diff) > 1.1 && p.speed > 3) targetSpeed *= 0.3; // plant and cut
  }
  if (p.speed < targetSpeed) p.speed = Math.min(targetSpeed, p.speed + p.accel * dt);
  else p.speed = Math.max(targetSpeed, p.speed - p.decel * dt);
  p.vx = Math.sin(p.heading) * p.speed;
  p.vz = Math.cos(p.heading) * p.speed;
}

export class PlaySim {
  constructor(scene, difficulty, events) {
    this.scene = scene;
    this.diff = difficulty;
    this.emit = events || (() => {});
    this.offense = OFFENSE_ROSTER.map((r) => makePlayer('off', r, TEAMS.home));
    this.defense = DEFENSE_ROSTER.map((r) => makePlayer('def', r, TEAMS.away));
    this.all = [...this.offense, ...this.defense];
    this.by = {};
    for (const p of this.offense) this.by[p.key] = p;
    for (const p of this.defense) this.by[p.key] = p;
    this.qb = this.by.QB;
    for (const p of this.all) if (p.model) scene.add(p.model);
    this.fpKey = null;            // the local player's own key: their model is hidden (first person)
    this.humans = {};
    this.colorKey = TEAMS.home.abbr;
    this.ballMesh = createBallModel(1.15);
    scene.add(this.ballMesh);
    this.ball = { pos: new THREE.Vector3(), vel: new THREE.Vector3(), state: 'pre', spin: 0 };
    this.phase = 'idle';
    this.t = 0;
    this.blocks = [];
    this.lookPoint = { x: 0, z: 0 };
    this.eyeShift = 0;
  }

  // ---------------------------------------------------------------- setup
  setup({ play, bx, losZ, coverage, down = 1, toGo = 10, yardLine = 25 }) {
    this.play = play;
    this.bx = bx;
    this.z0 = losZ;
    this.t = 0;
    this.phase = 'pre';
    this.result = null;
    this.blocks = [];
    this.carrier = null;
    this.thrown = false;
    this.throwInfo = null;
    this.turnover = false;
    this.qbRunner = false;
    this.pumpUntil = -1;
    this.pumpReadyAt = 0;
    this.paUntil = -1;
    this.handedOff = false;
    this.autoEnd = null;
    this.qbRead = null;
    this.lookPoint = { x: bx, z: losZ - 12 };
    this.stats = { completion: false, attempt: false, int: false, sack: false, airYards: 0 };
    const off = offenseFormation(play.form, bx, losZ);
    this.formation = off;
    const covKey = coverage || chooseCoverage(down, toGo, yardLine);
    const def = defenseAlignment(covKey, off, bx, losZ);
    this.covInfo = { key: covKey, name: def.name };

    const reset = (p, spot) => {
      Object.assign(p, {
        x: spot.x, z: spot.z, vx: 0, vz: 0, speed: 0,
        engaged: null, stunUntil: 0, slowUntil: 0, down: false, hist: [], route: null, routeIdx: 0,
        settled: false, attempted: false, attack: false, breakAt: Infinity, assign: null, tackleCd: 0, diveUntil: 0, diveCd: 0, y: 0, vy: 0, diveEnd: 0, diveLanded: true, downUntil: 0,
        noEngage: {}, rushSide: 0, blockTarget: null, settleX: 0, reactAt: 0, jam: 0,
        rushing: false, decided: false, celebrate: false, faceLock: false, reach: false, isBlocker: false, cut: false, holeX: null, holeT: -1,
        goUpUntil: 0, jumpReadyAt: 0, swimCd: 0, callCd: 0, callUntil: 0, humanPush: false, humanBack: false,
      });
      p.anim.pose = spot.stance || 'idle';
      p.anim.t = 0;
      if (p.model) {
        p.model.visible = true;
        p.model.position.set(p.x, 0, p.z);
        const rig = p.model.userData.rig;
        rig.body.rotation.x = 0;
      }
    };
    for (const p of this.offense) {
      reset(p, off[p.key]);
      p.heading = p.face = Math.PI; // facing -z
      if (p.model) p.model.rotation.y = Math.PI;
      let r = play.routes[p.key];
      if (play.run && p.key !== 'RB') r = p.key === 'Y' ? 'block' : 'stalk';
      if (play.run && p.key === 'RB') r = play.run.type === 'qb' ? 'block' : 'run';
      if (play.special) r = 'block';
      if (p.key !== 'QB' && p.key !== 'C' && !['LG', 'RG', 'LT', 'RT'].includes(p.key)) {
        if (r === 'run') { p.route = null; p.routeName = 'run'; }
        else if (r && r !== 'block') {
          p.route = buildRoute(r, p.x, p.z, bx, play.rbSide || 1, p.key);
          p.routeName = r;
        } else { p.route = null; p.routeName = 'block'; }
      } else p.routeName = p.key === 'QB' ? 'qb' : 'block';
    }
    for (const p of this.defense) {
      const spot = def.align[p.key];
      reset(p, spot);
      p.heading = p.face = 0; // facing +z (toward offense)
      if (p.model) p.model.rotation.y = 0;
      p.assign = def.assign[p.key] || { rush: true };
      p.press = !!spot.press;
    }
    // pass protection assignments
    this.assignProtection();
    // ball on the spot, in the center's hands
    this.ball.state = 'pre';
    this.ball.pos.set(bx, 0.14, losZ + 0.08);
    this.ball.vel.set(0, 0, 0);
    this.ballMesh.visible = true;
    this.ballMesh.position.copy(this.ball.pos);
    this.ballMesh.rotation.set(0, 0, 0);
    this.ballMesh.rotation.y = 0;
  }

  // Route lines for the pre-snap overlay.
  routeOverlay() {
    const out = [];
    for (const p of this.offense) {
      if (p.key === 'QB') continue;
      if (p.routeName === 'run') {
        const side = this.play.run.side;
        const m = this.meshPoint();
        const hx = this.bx + side * (this.play.run.type === 'outside' ? 6.8 : 2.2);
        const pts = this.play.run.type === 'outside'
          ? [[p.x, p.z], [m.x, m.z], [hx, this.z0 + 0.8], [hx + side * 0.6, this.z0 - 4]]
          : [[p.x, p.z], [m.x, m.z], [hx, this.z0 - 4]];
        out.push({ points: pts, kind: 'hot', key: p.key });
      } else if (p.routeName === 'stalk') {
        out.push({ points: [[p.x, p.z], [p.x, p.z - 2.5]], kind: 'block', key: p.key });
      } else if (p.route) {
        const pts = [[p.x, p.z], ...p.route.pts];
        // trim very long final legs for display
        const last = pts[pts.length - 1], prev = pts[pts.length - 2];
        const len = Math.hypot(last[0] - prev[0], last[1] - prev[1]);
        if (len > 14) {
          const f = 14 / len;
          pts[pts.length - 1] = [prev[0] + (last[0] - prev[0]) * f, prev[1] + (last[1] - prev[1]) * f];
        }
        out.push({ points: pts, kind: 'route', key: p.key });
      } else if (['Y', 'RB'].includes(p.key)) {
        out.push({ points: [[p.x, p.z], [p.x, p.z - 1.3]], kind: 'block', key: p.key });
      }
    }
    return out;
  }

  assignProtection() {
    const blockers = this.offense.filter((p) => ['C', 'LG', 'RG', 'LT', 'RT'].includes(p.key) || (p.routeName === 'block' && ['Y', 'RB'].includes(p.key)));
    const rushers = this.defense.filter((d) => d.assign.rush);
    const free = new Set(blockers);
    const dl = rushers.filter((d) => d.role === 'DE' || d.role === 'DT').sort((a, b) => a.x - b.x);
    const others = rushers.filter((d) => !(d.role === 'DE' || d.role === 'DT'));
    const pickFor = (r, preferBacks) => {
      let best = null, bestS = Infinity;
      for (const b of free) {
        const pen = preferBacks ? (b.key === 'RB' ? -2 : b.key === 'Y' ? 0 : 1.2) : (b.key === 'RB' ? 3 : b.key === 'Y' ? 0.6 : 0);
        const s = Math.abs(b.x - r.x) + pen;
        if (s < bestS) { bestS = s; best = b; }
      }
      if (best) { free.delete(best); best.blockTarget = r; }
    };
    for (const r of dl) pickFor(r, false);
    // blitzers: globally closest pairs first (so the center takes the A-gap linebacker, etc.)
    const left = [...others];
    while (left.length && free.size) {
      let bestR = null, bestB = null, bestS = Infinity;
      for (const r of left) for (const b of free) {
        const s = Math.abs(b.x - r.x) + (b.key === 'RB' ? -1.5 : 0);
        if (s < bestS) { bestS = s; bestR = r; bestB = b; }
      }
      bestB.blockTarget = bestR;
      free.delete(bestB);
      left.splice(left.indexOf(bestR), 1);
    }
    for (const b of free) b.blockTarget = null; // helpers
    for (const b of blockers) b.isBlocker = true;
    for (const p of this.offense) if (!blockers.includes(p)) p.isBlocker = false;
    // edge rushers' path choice
    for (const r of rushers) r.rushSide = r.role === 'DE' ? Math.sign(r.x - this.bx) || 1 : (Math.random() < 0.5 ? -1 : 1);
  }

  // ---------------------------------------------------------------- snap / throw
  snap() {
    if (this.phase !== 'pre') return;
    this.phase = 'live';
    this.t = 0;
    const qb = this.qb;
    this.ball.state = 'snap';
    this.snapFrom = this.ball.pos.clone();
    this.snapDur = this.play.form === 'under' ? 0.12 : clamp(0.085 * (this.qb.z - this.z0), 0.2, 0.45);
    this.qbStartX = qb.x;
    for (const p of this.offense) {
      if (p.route) p.anim.pose = 'run';
      p.anim.pose = p.isBlocker ? 'block' : 'run';
    }
    for (const d of this.defense) {
      d.anim.pose = 'run';
      // press corners jam their receiver at the line
      if (d.press && d.assign.man) {
        const r = this.by[d.assign.man];
        if (Math.random() < 0.55) r.jam = rand(0.25, 0.55);
      }
    }
    const sp = this.play.special;
    if (sp === 'kneel') this.autoEnd = { t: 0.55, res: { kind: 'tackle', kneel: true } };
    if (sp === 'spike') this.autoEnd = { t: 0.45, res: { kind: 'incomplete', reason: 'spike' } };
    if (this.play.pa) this.paUntil = 1.0;
    this.emit({ type: 'snap' });
  }

  meshPoint() {
    const side = (this.play.run && this.play.run.side) || this.play.rbSide || 1;
    if (this.play.form === 'under') return { x: this.bx + side * 0.9, z: this.z0 + 2.4 };
    return { x: this.qb.x + side * 0.65, z: this.qb.z - 0.4 };
  }

  handoff(rb) {
    this.carrier = rb;
    this.ball.state = 'held';
    this.handedOff = true;
    this.handoffT = this.t;
    for (const d of this.defense) d.breakAt = Math.min(d.breakAt, this.t + this.diff.reaction * (d.role === 'LB' ? 0.6 : 1) + rand(0.05, 0.3));
    this.emit({ type: 'handoff' });
  }

  // Running back on a designed run: take the handoff, press the hole, then cut.
  runRB(p, dt) {
    const run = this.play.run;
    if (!this.handedOff) {
      const m = this.meshPoint();
      this.moveTo(p, m.x, m.z, dt, 0.8, 0.3);
      if (this.t > 0.3 && this.carrier === this.qb && this.ball.state === 'held' &&
          (dist(p.x, p.z, m.x, m.z) < 0.8 || dist(p.x, p.z, this.qb.x, this.qb.z) < 1.25)) this.handoff(p);
      return;
    }
    if (!p.cut) {
      const intended = this.bx + run.side * (run.type === 'outside' ? 6.8 : 2.2);
      if (this.t > p.holeT) {
        p.holeT = this.t + 0.15;
        let best = intended, bestS = Infinity;
        for (const off of [0, -1.6, 1.6, -3.2]) {
          const gx = clamp(intended + off * run.side, -HW + 2, HW - 2);
          let crowd = 0;
          for (const d of this.defense) {
            if (d.engaged || d.down) continue;
            const dd = dist(d.x, d.z, gx, this.z0 - 0.5);
            if (dd < 3.2) crowd += 3.2 - dd;
          }
          const sc = crowd + Math.abs(off) * 0.35;
          if (sc < bestS) { bestS = sc; best = gx; }
        }
        p.holeX = best;
      }
      const tz = run.type === 'outside' && Math.abs(p.x - p.holeX) > 2 ? this.z0 + 0.8 : this.z0 - 2;
      this.moveTo(p, p.holeX, tz, dt, 1, 0.1);
      if (p.z < this.z0 - 0.4 || this.t - this.handoffT > 1.9) p.cut = true;
      return;
    }
    this.runWithBall(p, dt);
  }

  canThrow() {
    return this.phase === 'live' && this.ball.state === 'held' && this.carrier === this.qb && !this.qbRunner && !this.thrown && !this.play.run && !this.play.special;
  }

  // The ball leaves exactly along the QB's line of sight (`dir`, a unit vector) at a speed
  // set by how long the throw was held. Gravity does the rest.
  throwBall(from, dir, power) {
    if (!this.canThrow()) return false;
    const qb = this.qb;
    // accuracy: a small random wobble on the release angle
    const moving = clamp(Math.hypot(qb.vx, qb.vz) / 7, 0, 1);
    let pressure = 0;
    for (const r of this.defense) {
      const dd = dist(r.x, r.z, qb.x, qb.z);
      if (dd < 3) pressure += (3 - dd) / 3;
    }
    pressure = clamp(pressure, 0, 1.5);
    const sigma = 0.006 * (1 + moving * 0.9 + pressure * 1.3) / this.diff.accuracy;
    const yaw = Math.atan2(dir.x, dir.z) + gauss() * sigma;
    const pitch = Math.asin(clamp(dir.y, -1, 1)) + gauss() * sigma * 0.8;
    const v = throwSpeed(power);
    const vel = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(v);
    const land = predictLanding(from, vel);

    this.ball.pos.copy(from);
    this.ball.vel.copy(vel);
    this.ball.state = 'air';
    this.ball.spin = 0;
    this.carrier = null;
    this.thrown = true;
    this.stats.attempt = true;
    this.throwInfo = { x: land.x, z: land.z, T: land.T, tThrow: this.t, from: from.clone(), losZ: this.z0 };
    this.ballMesh.visible = true;
    this.lastTouch = null;
    for (const p of this.all) p.attempted = false;
    this.planCatch();
    this.emit({ type: 'throw', speed: v, power });
    return true;
  }

  pumpFake() {
    if (!this.canThrow() || this.t < this.pumpReadyAt) return;
    this.pumpReadyAt = this.t + 1.2;
    this.pumpUntil = this.t + 0.7;
    this.emit({ type: 'pump' });
  }

  // Decide who goes for the ball.
  planCatch() {
    const ti = this.throwInfo;
    const T = ti.T;
    let best = null, bestS = Infinity;
    for (const p of this.offense) {
      if (!ELIGIBLE.includes(p.key) || !p.route) continue;
      const need = dist(p.x, p.z, ti.x, ti.z) - p.maxSpeed * T * 0.95;
      if (need < bestS) { bestS = need; best = p; }
      p.attack = false;
    }
    if (best && bestS < 3.5) { best.attack = true; ti.intended = best; }
    else ti.intended = null;
    for (const d of this.defense) {
      d.attack = false;
      if (d.assign.rush && !d.assign.zone) { d.breakAt = this.t + 0.4; continue; }
      let react = this.diff.reaction;
      // trailing man defenders (back to the QB) react later
      if (d.assign.man && ti.intended && this.by[d.assign.man] === ti.intended) {
        const r = ti.intended;
        if (d.z > r.z) react += 0.15;
      }
      const need = dist(d.x, d.z, ti.x, ti.z) - d.maxSpeed * Math.max(0, T - react);
      if (need < 0.8) { d.attack = true; d.breakAt = this.t + react; }
      else d.breakAt = this.t + react + 0.2;
    }
  }

  // ---------------------------------------------------------------- update
  // ctrl: { mx, mz (world dir), sprint, lookYaw, look:{x,z} }
  // Which players humans control this play (keys like 'QB', 'X', 'MLB'). Everyone else is AI.
  setHumans(keys) {
    this.humans = {};
    for (const k of keys) if (k && this.by[k]) this.humans[k] = true;
  }
  isHuman(p) { return !!(this.humans && this.humans[p.key]); }

  // ctrls: { [playerKey]: { mx, mz, sprint, f, lookYaw, look } } for the human-controlled players
  update(dt, ctrls = {}) {
    if (this.phase === 'idle') return;
    this.t += dt;
    const qbCtrl = this.isHuman(this.qb) ? ctrls.QB : null;
    if (qbCtrl && qbCtrl.look && isFinite(qbCtrl.look.x) && isFinite(qbCtrl.look.z)) {
      this.lookPoint.x = lerp(this.lookPoint.x, qbCtrl.look.x, clamp(dt * 2.2, 0, 1));
      this.lookPoint.z = lerp(this.lookPoint.z, qbCtrl.look.z, clamp(dt * 2.2, 0, 1));
    }
    if (this.phase === 'pre') {
      for (const k in this.humans) if (ctrls[k]) this.updateHuman(this.by[k], dt, ctrls[k], true);
      this.updateBall(dt);
      return;
    }
    // record route histories (for man-coverage lag)
    for (const p of this.offense) {
      p.hist.push({ t: this.t, x: p.x, z: p.z, vx: p.vx, vz: p.vz });
      if (p.hist.length > 90) p.hist.shift();
    }
    for (const k in this.humans) this.updateHuman(this.by[k], dt, ctrls[k], false);
    if (this.phase === 'live') {
      if (!this.isHuman(this.qb)) this.qbAI(dt);
      this.humanHandoff();
      for (const p of this.offense) if (p !== this.qb && !this.isHuman(p)) this.offenseAI(p, dt);
      for (const d of this.defense) if (!this.isHuman(d)) this.defenseAI(d, dt);
      this.updateBlocks(dt);
    } else {
      for (const p of this.all) if (!this.isHuman(p)) this.postPlayAI(p, dt);
    }
    // integrate (humans move themselves; engaged pairs are placed by the block)
    for (const p of this.all) {
      if (this.isHuman(p) || p.engaged) continue;
      p.x += p.vx * dt;
      p.z += p.vz * dt;
    }
    this.collide();
    this.updateBall(dt);
    if (this.phase === 'live') this.checkRules(dt);
    if (this.phase === 'live' && this.autoEnd && this.t > this.autoEnd.t) {
      const q = this.qb;
      this.endPlay({ ...this.autoEnd.res, carrier: q, spotX: q.x, spotZ: q.z });
    }
    if (this.phase === 'dead') this.deadT += dt;
  }

  animate(dt) {
    for (const p of this.all) {
      if (!p.model) continue;
      if (!p.down && this.phase !== 'pre') {
        if (p.engaged) p.anim.pose = 'block';
        else if (p === this.carrier) p.anim.pose = this.result && this.result.kind === 'td' && p.team === 'off' ? 'celebrate' : 'carry';
        else if (p.reach) p.anim.pose = 'reach';
        else if (p.celebrate) p.anim.pose = 'celebrate';
        else p.anim.pose = 'idle';
      }
      // non-moving players face their facing target
      if (p.speed > 0.5 && !p.engaged && !p.faceLock) p.face = p.heading;
      if (this.t < (p.goUpUntil || 0) && !p.down && !p.engaged) p.anim.pose = 'reach';
      if (this.t < (p.diveEnd || 0)) { p.anim.pose = 'down'; p.anim.fallDir = 1; }
      animatePlayer(p, dt);
      p.model.visible = p.key !== this.fpKey;
    }
    // ball mesh
    const b = this.ball;
    if (b.state === 'held' && this.carrier && this.carrier !== this.qb) {
      handWorldPos(this.carrier, this.ballMesh.position);
      this.ballMesh.rotation.set(-0.4, this.carrier.model.rotation.y, 0);
      this.ballMesh.visible = this.carrier.key !== this.fpKey;
    } else if (b.state === 'held' && this.carrier === this.qb) {
      this.ballMesh.visible = this.fpKey !== 'QB';
      if (this.ballMesh.visible) handWorldPos(this.qb, this.ballMesh.position);
    } else if (b.state === 'snap') {
      this.ballMesh.visible = this.play.form !== 'under';
      this.ballMesh.position.copy(b.pos);
    } else {
      this.ballMesh.visible = b.state !== 'gone';
      this.ballMesh.position.copy(b.pos);
      if (b.state === 'air') {
        const v = b.vel;
        if (v.lengthSq() > 1) {
          this.ballMesh.lookAt(b.pos.x + v.x, b.pos.y + v.y, b.pos.z + v.z);
          b.spin += dt * 50;
          this.ballMesh.rotateZ(b.spin);
        }
      } else if (b.state === 'loose') {
        b.spin += dt * Math.hypot(b.vel.x, b.vel.z) * 3;
        this.ballMesh.rotation.set(b.spin, b.spin * 0.6, 0);
      }
    }
  }

  // ---------------------------------------------------------------- QB (user)
  // A human-controlled player of any position: WASD relative to where they look, Shift to sprint.
  updateHuman(p, dt, ctrl, pre) {
    if (!p) return;
    // jump arc (Space / click for the ball)
    if (p.y > 0 || p.vy > 0) {
      p.vy -= 10.73 * dt;
      p.y = Math.max(0, p.y + p.vy * dt);
      if (p.y === 0) p.vy = 0;
    }
    // dive (C): a forward lunge you can't steer, then you hit the turf
    if (this.t < p.diveEnd) {
      p.x += p.vx * dt; p.z += p.vz * dt;
      p.vx *= Math.max(0, 1 - dt * 1.4); p.vz *= Math.max(0, 1 - dt * 1.4);
      p.speed = Math.hypot(p.vx, p.vz);
      return;
    }
    if (!p.diveLanded) {
      p.diveLanded = true;
      if (this.phase === 'live' && p === this.carrier && this.ball.state === 'held') {
        // a diving ball carrier is down where he lands
        if (p.team === 'off' && p.z < -50) this.endPlay({ kind: 'td', carrier: p });
        else this.endPlay({ kind: p.team === 'off' ? 'tackle' : 'intDown', spotX: p.x, spotZ: p.z, carrier: p, dive: true });
        return;
      }
      p.down = true; p.anim.pose = 'down'; p.downUntil = this.t + 0.7;
      p.vx = p.vz = p.speed = 0;
    }
    if (p.down && p.downUntil && this.t > p.downUntil && this.phase === 'live') { p.down = false; p.downUntil = 0; p.anim.pose = 'idle'; }
    p.faceLock = true;
    if (ctrl) p.face = (ctrl.lookYaw || 0) + Math.PI;
    p.humanPush = !!(ctrl && ctrl.f > 0);
    p.humanBack = !!(ctrl && ctrl.f < 0);
    if (p.engaged) return;                     // the block moves us; W/S steer it (updateBlocks)
    // defenders may move around before the snap (shift, show blitz, cheat over), on their side of the ball
    const preMove = pre && p.team === 'def' && ctrl;
    if ((pre && !preMove) || !ctrl || p.down || this.phase === 'dead') {
      p.vx *= Math.max(0, 1 - dt * 10);
      p.vz *= Math.max(0, 1 - dt * 10);
      if (!pre) { p.x += p.vx * dt; p.z += p.vz * dt; }
      p.speed = Math.hypot(p.vx, p.vz);
      return;
    }
    const isQB = p === this.qb;
    const top = preMove ? p.maxSpeed * 0.5 : ctrl.sprint ? p.maxSpeed : isQB ? 5.0 : p.maxSpeed * (p.team === 'def' ? 0.85 : 0.72);
    let tvx = ctrl.mx * top, tvz = ctrl.mz * top;
    // backpedaling (toward his own end zone) is slow: a QB can't outrun a linebacker going backwards
    if (isQB && tvz > 0) tvz *= 0.72;
    if (this.t < p.stunUntil) { tvx *= 0.3; tvz *= 0.3; }
    const ax = tvx - p.vx, az = tvz - p.vz, a = Math.hypot(ax, az);
    const maxA = (a > 0 && Math.hypot(tvx, tvz) < 0.1 ? 22 : 13) * dt;
    if (a > maxA) { p.vx += ax / a * maxA; p.vz += az / a * maxA; } else { p.vx = tvx; p.vz = tvz; }
    p.x += p.vx * dt;
    p.z += p.vz * dt;
    p.speed = Math.hypot(p.vx, p.vz);
    if (p.speed > 0.2) p.heading = Math.atan2(p.vx, p.vz);
    if (preMove) {
      if (!isFinite(p.x) || !isFinite(p.z)) { p.x = p.lx ?? p.x0 ?? 0; p.z = p.lz ?? this.z0 - 5; p.vx = p.vz = p.speed = 0; }
      if (p.z > this.z0 - 0.7) { p.z = this.z0 - 0.7; p.vz = Math.min(0, p.vz); }   // stay out of the neutral zone
      p.x = clamp(p.x, -HW + 0.5, HW - 0.5);
      if (p.speed > 0.6) p.anim.pose = 'idle';
      for (const o of this.all) {                // don't walk through anyone
        if (o === p) continue;
        const dx = p.x - o.x, dz = p.z - o.z, d = Math.hypot(dx, dz), rr = p.radius + o.radius;
        if (d < rr && d > 1e-4) { p.x = o.x + dx / d * rr; p.z = o.z + dz / d * rr; }
      }
      if (isFinite(p.x) && isFinite(p.z)) { p.lx = p.x; p.lz = p.z; }
      return;
    }
    if (isQB) this.checkQBRunner();
    if (this.phase !== 'live') return;
    // assisted blocking: run into a defender to lock onto him
    if (p.team === 'off' && !isQB && p !== this.carrier) {
      const c = this.carrier;
      const type = c && c !== this.qb ? 'run' : this.play.run ? 'drive' : 'pass';
      for (const d of this.defense) {
        if (d.engaged || d.down) continue;
        if (dist(d.x, d.z, p.x, p.z) < (this.isHuman(d) ? 0.8 : 1.05) && !(d.noEngage[p.key] > this.t)) { this.engage(p, d, type); break; }
      }
    }
    // a human defender who crosses the line is a rusher, so blockers pick him up
    if (p.team === 'def' && p.z > this.z0 + 0.3) p.rushing = true;
  }

  checkQBRunner() {
    const qb = this.qb;
    if (this.carrier === qb && !this.qbRunner && qb.z < this.z0 - 0.6) {
      this.qbRunner = true;
      for (const d of this.defense) d.breakAt = Math.min(d.breakAt, this.t + this.diff.reaction + 0.15);
      this.emit({ type: 'scramble' });
    }
  }

  // Click / tap from a human: swim move when blocked as a rusher, otherwise "go up" for the ball.
  humanAct(key) {
    const p = this.by[key];
    if (!p || this.phase !== 'live') return;
    const pair = p.engaged;
    if (pair && pair.r === p) {
      if (this.t < (p.swimCd || 0)) return;
      p.swimCd = this.t + 0.9;
      pair.meter += 1.1 * clamp(p.rush / Math.max(0.3, pair.b.block), 0.5, 1.6);
      this.emit({ type: 'swim', who: key });
      return;
    }
    // defender near the ball carrier: dive at him (a burst toward him with a longer tackle reach)
    const c = this.carrier;
    if (c && c.team !== p.team && this.ball.state === 'held' && !p.down && this.t >= (p.diveCd || 0)) {
      const dx = c.x + c.vx * 0.15 - p.x, dz = c.z + c.vz * 0.15 - p.z, d = Math.hypot(dx, dz);
      if (d > 0.001 && d < 3.6) {
        p.diveCd = this.t + 0.9;
        p.diveUntil = this.t + 0.45;
        p.vx = dx / d * 9.5; p.vz = dz / d * 9.5;
        p.stunUntil = 0;
        this.emit({ type: 'dive', who: key });
        return;
      }
    }
    this.humanMove(key, 'jump');
  }

  // A human receiver calls for the ball (E / right-click / CALL). Only while the QB still has it
  // and hasn't taken off. An AI QB looks their way and gives them extra credit for a step on
  // their man; a human QB sees a callout over them.
  humanCall(key) {
    const p = this.by[key];
    if (!p || this.phase !== 'live' || p.down || !this.receivers().includes(p)) return;
    if (this.carrier !== this.qb || this.ball.state === 'air' || this.qbRunner || this.t < (p.callCd || 0)) return;
    p.callCd = this.t + 1.5;
    p.callUntil = this.t + 1.4;
    const R = this.qbRead;
    if (R && !this.isHuman(this.qb)) {          // the AI QB snaps his eyes to the call
      const i = this.receivers().indexOf(p);
      if (i >= 0) { R.idx = i; R.nextLook = this.t + 1.0; }
    }
    this.emit({ type: 'call', who: key });
  }

  // Jump (Space, or click for the ball) and dive (C) for any human player.
  humanMove(key, kind) {
    const p = this.by[key];
    if (!p || this.phase !== 'live' || p.down || p.engaged || this.t < p.diveEnd) return;
    if (kind === 'jump') {
      if (p.y > 0.01 || this.t < p.jumpReadyAt) return;
      p.jumpReadyAt = this.t + 1;
      p.goUpUntil = this.t + 0.75;               // one reach window per accepted jump
      p.vy = 4.4; p.y = 0.001;
      this.emit({ type: 'jump', who: key });
      return;
    }
    if (kind === 'dive') {
      if (p.y > 0.01 || (p === this.qb && this.ball.state === 'snap')) return;
      const dx = Math.sin(p.face), dz = Math.cos(p.face);
      const v = Math.max(8.5, p.speed + 2.5);
      p.vx = dx * v; p.vz = dz * v;
      p.diveEnd = this.t + 0.5; p.diveLanded = false;
      p.diveUntil = this.t + 0.5;                // longer tackle reach while flying (defenders)
      p.goUpUntil = 0;
      p.anim.pose = 'down'; p.anim.fallDir = 1;
      this.emit({ type: 'dive', who: key });
    }
  }

  // A human running back takes the handoff by getting to the QB.
  humanHandoff() {
    const run = this.play.run;
    if (!run || run.type === 'qb' || this.handedOff || this.carrier !== this.qb || this.t < 0.25) return;
    const rb = this.by.RB;
    if (this.isHuman(rb) && dist(rb.x, rb.z, this.qb.x, this.qb.z) < 1.35) this.handoff(rb);
  }

  // ---------------------------------------------------------------- computer QB
  qbAI(dt) {
    const qb = this.qb, play = this.play;
    qb.faceLock = false;
    if (qb.down) { steer(qb, 0, 0, 0, dt); return; }
    const holding = this.carrier === qb && this.ball.state === 'held';
    if (!holding) { this.moveTo(qb, qb.x, qb.z, dt, 0.3); return; }       // after the throw / handoff
    if (play.special) { steer(qb, 0, 0, 0, dt); return; }
    if (play.run) {
      // QB runs go after a beat; on handoffs, keep it and run only if the back never arrives
      const waited = this.t > (play.run.type === 'qb' ? (play.form === 'under' ? 0.3 : 0.9) : 2.4);
      if (waited) { this.runWithBall(qb, dt); this.checkQBRunner(); } else steer(qb, 0, 0, 0, dt);
      return;
    }
    if (this.qbRunner || (this.qbRead && this.qbRead.scramble)) { this.runWithBall(qb, dt); this.checkQBRunner(); return; }
    if (!this.qbRead) {
      this.qbRead = {
        drop: this.z0 + (play.form === 'under' ? 7 : 6.5),
        ready: (play.sub === 'quick' ? 0.55 : play.sub === 'deep' ? 1.5 : 1.0) + (play.pa ? 0.6 : 0) + (play.form === 'under' ? 0.3 : 0),
        idx: 0, nextLook: 0, scramble: false,
      };
      const recs0 = this.receivers();
      const hi = recs0.findIndex((r) => this.isHuman(r));
      if (hi >= 0) this.qbRead.idx = hi;                 // first look goes to you
    }
    const R = this.qbRead;
    let press = Infinity;
    for (const d of this.defense) if (!d.engaged && !d.down) press = Math.min(press, dist(d.x, d.z, qb.x, qb.z));
    // drop back, then hang in the pocket (slide a step away from pressure)
    if (qb.z < R.drop - 0.3 && this.t < 2.5) this.moveTo(qb, this.bx, R.drop, dt, 0.7, 0.4);
    else steer(qb, 0, 0, 0, dt);
    const recs = this.receivers();
    if (!recs.length) { if (this.t > 3) this.throwAway(); return; }
    if (this.t > R.nextLook) { R.idx++; R.nextLook = this.t + (this.isHuman(recs[(R.idx) % recs.length]) ? 1.1 : 0.7); }
    const look = recs[R.idx % recs.length];
    this.lookPoint.x = lerp(this.lookPoint.x, look.x, clamp(dt * 3, 0, 1));
    this.lookPoint.z = lerp(this.lookPoint.z, look.z, clamp(dt * 3, 0, 1));
    qb.face = Math.atan2(look.x - qb.x, look.z - qb.z);
    qb.faceLock = true;
    if (this.t < R.ready) return;
    const need = lerp(3.0, 1.4, clamp((this.t - R.ready) / 2.6, 0, 1)) - (press < 2.5 ? 0.7 : 0);
    let best = null, bs = -9;
    for (const r of recs) {
      const sep = this.separation(r);
      const far = dist(r.x, r.z, qb.x, qb.z);
      const downfield = this.z0 - r.z;            // yards past the line
      // the QB is looking for YOU: a human receiver who has gotten downfield (or a back in the flat)
      // and has a step on his man gets the ball much more readily
      const humanBonus = this.isHuman(r) && sep > 1.0 && (downfield > 2 || r.key === 'RB') ? 1.9 : 0;
      // calling for it helps, but only with some room: it can't force a throw into coverage
      const callBonus = this.t < (r.callUntil || 0) && sep > 1.4 ? 1.0 : 0;
      const sc = sep + humanBonus + callBonus - (far > 45 ? 1 : 0) - (r.z > qb.z ? 2 : 0) - (downfield < 1 && r.key !== 'RB' ? 1.5 : 0);
      if (sc > bs) { bs = sc; best = r; }
    }
    if (best && bs >= need) { this.aiThrow(best); return; }
    if (press < 1.4 && Math.random() < dt * 2.5) {
      if (this.t > 2.6 && Math.random() < 0.45) this.throwAway();
      else R.scramble = true;
    }
    if (this.t > 5.5) this.throwAway();
  }

  // Lead the receiver: solve for the release angle at a sensible power, then throw.
  aiThrow(r) {
    const qb = this.qb;
    let tx = r.x, tz = r.z, p = 0.6;
    for (let i = 0; i < 3; i++) {
      const d = dist(tx, tz, qb.x, qb.z);
      p = clamp(0.42 + d / 75, 0.45, 1);
      const T = d / (throwSpeed(p) * 0.93);
      tx = r.x + r.vx * T; tz = r.z + r.vz * T;
    }
    this.throwToward(tx, tz, p);
  }
  throwAway() {
    const qb = this.qb, side = Math.sign(qb.x) || 1;
    this.throwToward(side * (HW + 7), qb.z - 12, 0.9);
  }
  throwToward(tx, tz, p) {
    const qb = this.qb, d = Math.max(1, dist(tx, tz, qb.x, qb.z));
    let v = throwSpeed(p);
    const dy = PHYS.catchHeight - 1.93;
    let disc = v ** 4 - G * (G * d * d + 2 * dy * v * v);
    if (disc < 0) { p = 1; v = throwSpeed(1); disc = v ** 4 - G * (G * d * d + 2 * dy * v * v); }
    const pitch = disc < 0 ? Math.PI / 4 : Math.atan((v * v - Math.sqrt(disc)) / (G * d));
    const yaw = Math.atan2(tx - qb.x, tz - qb.z);
    const dir = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    const from = new THREE.Vector3(qb.x, 1.93, qb.z).addScaledVector(dir, 0.5);
    this.throwBall(from, dir, p);
  }

  // ---------------------------------------------------------------- AI helpers
  moveTo(p, tx, tz, dt, frac = 1, arrive = 1.0) {
    let dx = tx - p.x, dz = tz - p.z;
    const d = Math.hypot(dx, dz);
    let s = p.maxSpeed * frac;
    if (this.t < p.stunUntil) s *= 0.3;
    if (this.t < p.slowUntil) s *= 0.65;
    if (d < arrive) s *= d / arrive;
    if (d < 0.02) { steer(p, 0, 0, 0, dt); return; }
    steer(p, dx / d, dz / d, s, dt);
  }

  lagged(p, lag) {
    const h = p.hist;
    const t = this.t - lag;
    for (let i = h.length - 1; i >= 0; i--) if (h[i].t <= t) return h[i];
    return h[0] || { x: p.x, z: p.z, vx: 0, vz: 0 };
  }

  pursue(p, c, dt, frac = 1) {
    const d = dist(p.x, p.z, c.x, c.z);
    const lead = clamp(d / p.maxSpeed, 0, 1.1) * 0.85;
    this.moveTo(p, c.x + c.vx * lead, c.z + c.vz * lead, dt, frac, 0.3);
  }

  facePoint(p, x, z) { p.face = Math.atan2(x - p.x, z - p.z); p.faceLock = true; }

  // ---------------------------------------------------------------- offense AI
  offenseAI(p, dt) {
    p.faceLock = false;
    p.reach = false;
    if (p.down) { steer(p, 0, 0, 0, dt); return; }
    if (p.engaged) return; // handled by blocks
    const c = this.carrier;
    // turnover: chase the returner
    if (this.turnover && c) { this.pursue(p, c, dt); return; }
    // loose ball: everyone goes for it
    if (this.ball.state === 'loose') { this.moveTo(p, this.ball.pos.x, this.ball.pos.z, dt, 1, 0.2); return; }
    // teammate is running with it: block downfield
    if (c && c.team === 'off' && c !== p && (c !== this.qb || this.qbRunner)) { this.blockDownfield(p, c, dt); return; }
    if (p.routeName === 'run' && !this.turnover && (!p.cut || c !== p)) {
      if (!this.handedOff || c === p) { this.runRB(p, dt); return; }
    }
    if (c === p) { this.runWithBall(p, dt); return; }
    // play-action: the back carries out the fake before his real job
    if (this.play.pa && p.key === 'RB' && this.t < 0.75) {
      const m = this.meshPoint();
      this.moveTo(p, m.x, m.z, dt, 0.8, 0.3);
      return;
    }

    if (p.isBlocker) { this.passBlock(p, dt); return; }

    // ball in the air: intended receiver attacks it
    if (this.ball.state === 'air' && p.attack) {
      const ti = this.throwInfo;
      const tLeft = ti.T - (this.t - ti.tThrow);
      const d = dist(p.x, p.z, ti.x, ti.z);
      const frac = tLeft > 0.1 ? clamp(d / (p.maxSpeed * tLeft) + 0.15, 0.5, 1) : 1;
      // aim at where the ball actually is near the end
      const bx = tLeft < 0.35 ? this.ball.pos.x : ti.x, bz = tLeft < 0.35 ? this.ball.pos.z : ti.z;
      this.moveTo(p, bx, bz, dt, frac, 0.25);
      if (tLeft < 0.6) { p.reach = true; this.facePoint(p, this.ball.pos.x, this.ball.pos.z); }
      return;
    }
    if (this.ball.state === 'air') {
      // others keep working but ease off
      this.runRoute(p, dt, 0.8);
      return;
    }
    this.runRoute(p, dt, 1);
  }

  runRoute(p, dt, frac) {
    if (!p.route) { this.moveTo(p, p.x, p.z, dt); return; }
    if (this.t < p.jam) frac *= 0.45;
    if (p.settled) {
      // sit in the hole, slide with the QB, face the QB
      const shift = clamp((this.qb.x - this.qbStartX) * 0.5, -5, 5);
      this.moveTo(p, p.settleX + shift, p.settleZ, dt, 0.5, 0.8);
      this.facePoint(p, this.qb.x, this.qb.z);
      return;
    }
    const pts = p.route.pts;
    let tgt = pts[p.routeIdx];
    if (!tgt) {
      // past the end: keep running along the last leg until near a boundary
      const a = pts[pts.length - 2] || [p.x, p.z + 1], b = pts[pts.length - 1];
      const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
      let tx = p.x + dx / l * 5, tz = p.z + dz / l * 5;
      if (Math.abs(tx) > HW - 1.5) tx = Math.sign(tx) * (HW - 1.5);
      tz = Math.max(tz, -58.5);
      this.moveTo(p, tx, tz, dt, frac * 0.9, 0.5);
      return;
    }
    const d = dist(p.x, p.z, tgt[0], tgt[1]);
    if (d < 0.75) {
      p.routeIdx++;
      if (p.routeIdx >= pts.length && p.route.settle) {
        p.settled = true; p.settleX = tgt[0]; p.settleZ = tgt[1];
      }
      tgt = pts[p.routeIdx] || tgt;
    }
    this.moveTo(p, tgt[0], tgt[1], dt, frac, 0.3);
  }

  passBlock(p, dt) {
    const qb = this.qb;
    let r = p.blockTarget;
    if (r && (r.down || this.thrown && !r.engaged)) r = null;
    // help: pick up the most dangerous unblocked rusher, else double the nearest
    if (!r || (r.engaged && r.engaged.b !== p && !r.engaged.helpers.includes(p))) {
      let best = null, bestD = Infinity;
      for (const d of this.defense) {
        if (!d.assign.rush && !d.rushing) continue;
        if (d.down) continue;
        const dd = dist(d.x, d.z, qb.x, qb.z);
        const free = !d.engaged;
        const score = dd + (free ? -4 : 0) + dist(d.x, d.z, p.x, p.z) * 0.6;
        const range = p.key === 'RB' ? 11 : 7;
        if (score < bestD && dist(d.x, d.z, p.x, p.z) < range) { bestD = score; best = d; }
      }
      r = best;
    }
    if (!r) {
      // hold the pocket
      this.moveTo(p, p.x, Math.max(p.z, this.z0 + 1.2), dt, 0.5);
      this.facePoint(p, p.x, p.z - 5);
      return;
    }
    const run = !!this.play.run;
    const dx = qb.x - r.x, dz = qb.z - r.z, d = Math.hypot(dx, dz) || 1;
    let tx = r.x + dx / d * 0.95, tz = r.z + dz / d * 0.95;
    if (run) { tx = r.x; tz = r.z + 0.9; }      // fire off the ball at the defender
    else tz = Math.min(tz, qb.z - 0.9);
    this.moveTo(p, tx, tz, dt, 1, 0.4);
    this.facePoint(p, r.x, r.z);
    const dd = dist(p.x, p.z, r.x, r.z);
    const inFront = dist(p.x, p.z, qb.x, qb.z) < dist(r.x, r.z, qb.x, qb.z) + 0.3;
    if (dd < 1.08 && inFront && !(r.noEngage[p.key] > this.t)) {
      if (!r.engaged) this.engage(p, r, run || this.play.special ? 'drive' : 'pass');
      else if (r.engaged.b !== p && !r.engaged.helpers.includes(p) && r.engaged.helpers.length < 1) {
        r.engaged.helpers.push(p);
        p.engaged = r.engaged;
      }
    }
  }

  engage(b, r, type) {
    const pair = {
      b, r, type, helpers: [], t: 0, meter: 0,
      threshold: type === 'pass' ? rand(1.7, 3.4) : type === 'drive' ? rand(1.8, 3.8) : rand(0.6, 1.9),
      noise: 0, side: r.rushSide || (Math.random() < 0.5 ? -1 : 1), seed: Math.random() * 6,
    };
    b.engaged = pair; r.engaged = pair;
    this.blocks.push(pair);
    this.emit({ type: 'pop', x: r.x, z: r.z, big: type === 'pass' });
  }

  release(pair, shed) {
    const { b, r } = pair;
    b.engaged = null; r.engaged = null;
    for (const h of pair.helpers) h.engaged = null;
    this.blocks = this.blocks.filter((x) => x !== pair);
    r.noEngage[b.key] = this.t + (this.isHuman(r) ? 2.4 : 1.3);
    if (shed) {
      b.stunUntil = this.t + 0.65;
      r.speed = 2;
    }
  }

  updateBlocks(dt) {
    const qb = this.qb;
    for (const pair of [...this.blocks]) {
      const { b, r } = pair;
      pair.t += dt;
      if (b.down || r.down) { this.release(pair, false); continue; }
      // a helper peels off the double team to pick up a free blitzer
      for (const h of [...pair.helpers]) {
        for (const f of this.defense) {
          if (!(f.assign.rush || f.rushing) || f.engaged || f.down) continue;
          if (dist(f.x, f.z, qb.x, qb.z) < 8 && dist(f.x, f.z, h.x, h.z) < 6) {
            pair.helpers.splice(pair.helpers.indexOf(h), 1);
            h.engaged = null;
            h.blockTarget = f;
            break;
          }
        }
      }
      // where is the defender trying to go?
      let gx, gz;
      const c = this.carrier;
      if (pair.type === 'pass' && !this.thrown && c === qb) {
        const rg = this.rushGoal(r);
        gx = rg.x; gz = rg.z;
      } else if (c) { gx = c.x; gz = c.z; }
      else if (this.throwInfo) { gx = this.throwInfo.x; gz = this.throwInfo.z; }
      else { gx = qb.x; gz = qb.z; }
      let ux = gx - r.x, uz = gz - r.z;
      const ul = Math.hypot(ux, uz) || 1; ux /= ul; uz /= ul;
      pair.noise = clamp(pair.noise + rand(-1, 1) * dt * 1.2, -0.35, 0.35);
      const helpers = pair.helpers.length;
      // humans steer their block: W drives harder, S lets go
      if (this.isHuman(b) && b.humanBack && pair.t > 0.2) { this.release(pair, false); continue; }
      const bp = b.block * (1 + helpers * 0.7) * (pair.type === 'drive' ? 1.3 : 1) * (this.isHuman(b) ? (b.humanPush ? 1.35 : 0.95) : 1);
      const rp = r.rush * (this.isHuman(r) ? (r.humanPush ? 1.35 : 1.05) : this.diff.rush) * (pair.type === 'pass' ? 1 : 0.8);
      const push = rp * (1 + pair.noise) - bp;
      const v = clamp(push * 1.8, -0.7, 1.7);
      // shed meter
      const ratio = clamp(rp / bp, 0.25, 2.5);
      // a human linebacker or DB stuck on a blocker gets off it much sooner (blocks feel endless in first person)
      const humanBack7 = this.isHuman(r) && r.role !== 'DE' && r.role !== 'DT';
      pair.meter += dt * ratio * rand(0.55, 1.45) * (1 + pair.t * 0.3) * (humanBack7 ? 3.4 : this.isHuman(r) ? 1.5 : 1);
      const thr = pair.threshold * (pair.type === 'pass' && r.role === 'DE' ? 0.92 : 1);
      if (pair.meter > thr || (this.thrown && pair.type === 'pass' && pair.t > 0.5 && Math.random() < dt * 1.5) || (c && c !== qb && pair.type === 'pass')) {
        // defender beats the block (swim / rip) or disengages to pursue
        const px = -uz * pair.side, pz = ux * pair.side;
        const real = pair.meter > thr;
        if (real) { r.x += px * 0.55; r.z += pz * 0.55; }
        this.release(pair, real);
        if (real) this.emit({ type: 'shed', who: r.key });
        continue;
      }
      // move the pair
      const mx = (b.x + r.x) / 2 + ux * v * dt, mz = (b.z + r.z) / 2 + uz * v * dt;
      const sway = Math.sin(pair.t * 2.3 + pair.seed) * 0.18 + pair.side * (pair.meter / thr) * 0.5;
      const px = -uz, pz = ux;
      // blocker stays between the defender and where he wants to go
      const nbx = mx + ux * 0.47, nbz = mz + uz * 0.47;
      const nrx = mx - ux * 0.47 + px * sway * 0.6, nrz = mz - uz * 0.47 + pz * sway * 0.6;
      b.vx = (nbx - b.x) / dt; b.vz = (nbz - b.z) / dt;
      r.vx = (nrx - r.x) / dt; r.vz = (nrz - r.z) / dt;
      b.x = nbx; b.z = nbz; r.x = nrx; r.z = nrz;
      b.face = Math.atan2(r.x - b.x, r.z - b.z);
      r.face = Math.atan2(b.x - r.x, b.z - r.z);
      b.faceLock = r.faceLock = true;
      b.speed = r.speed = Math.abs(v);
      for (const h of pair.helpers) {
        const hx = nbx + px * (h.x > b.x ? 0.8 : -0.8), hz = nbz + 0.2;
        h.vx = (hx - h.x) / dt * 0.5; h.vz = (hz - h.z) / dt * 0.5;
        h.x += h.vx * dt; h.z += h.vz * dt;
        h.face = Math.atan2(r.x - h.x, r.z - h.z);
        h.faceLock = true;
      }
      if ((pair.type === 'run' || pair.type === 'drive') && pair.t > pair.threshold) this.release(pair, false);
    }
  }

  blockDownfield(p, c, dt) {
    if (p.isBlocker && dist(p.x, p.z, c.x, c.z) > 12) { this.moveTo(p, p.x, p.z - 1, dt, 0.4); return; }
    // find a defender between the carrier and the goal to block
    const dir = c.team === 'off' ? -1 : 1;
    let best = null, bestS = Infinity;
    const opp = c.team === 'off' ? this.defense : this.offense;
    for (const d of opp) {
      if (d.down || d.engaged || d === this.qb) continue;
      const dc = dist(d.x, d.z, c.x, c.z);
      if (dc > 14) continue;
      const ahead = (d.z - c.z) * dir > -2;
      if (!ahead) continue;
      const s = dist(d.x, d.z, p.x, p.z) + dc * 0.5;
      if (s < bestS) { bestS = s; best = d; }
    }
    if (!best) { this.moveTo(p, c.x + (p.x > c.x ? 3 : -3), c.z + dir * 4, dt, 0.8); return; }
    const tx = best.x + (c.x - best.x) * 0.3, tz = best.z + (c.z - best.z) * 0.3;
    this.moveTo(p, tx, tz, dt, 1, 0.2);
    if (dist(p.x, p.z, best.x, best.z) < 0.98 && !(best.noEngage[p.key] > this.t)) this.engage(p, best, 'run');
  }

  runWithBall(p, dt) {
    const dir = p.team === 'off' ? -1 : 1;
    let dx = 0, dz = dir;
    const opp = p.team === 'off' ? this.defense : this.offense;
    for (const d of opp) {
      if (d.down || d.engaged) continue;
      const rx = p.x - d.x, rz = p.z - d.z, dd = Math.hypot(rx, rz);
      if (dd > 9 || dd < 0.01) continue;
      const ahead = (d.z - p.z) * dir > -1.5;
      if (!ahead) continue;
      const w = 5 / (dd * dd + 1.2);
      dx += rx / dd * w;
      dz += rz / dd * w * 0.35;
    }
    // stay in bounds
    if (Math.abs(p.x) > HW - 3) dx -= Math.sign(p.x) * (Math.abs(p.x) - (HW - 3)) * 0.8;
    dz = dir * Math.max(Math.abs(dz), 0.45) * (Math.sign(dz) === dir ? 1 : 0.7);
    const l = Math.hypot(dx, dz) || 1;
    this.moveTo(p, p.x + dx / l * 5, p.z + dz / l * 5, dt, this.t < p.slowUntil ? 0.7 : 1, 0.1);
  }

  // ---------------------------------------------------------------- defense AI
  rushGoal(r) {
    const qb = this.qb;
    const d = dist(r.x, r.z, qb.x, qb.z);
    if (r.role === 'DE' && d > 2.5) {
      const off = clamp((d - 2) * 0.55, 0, 2.6);
      return { x: qb.x + r.rushSide * off, z: qb.z + 0.4 * Math.min(1, off) };
    }
    return { x: qb.x + qb.vx * 0.25, z: qb.z + qb.vz * 0.25 };
  }

  defenseAI(d, dt) {
    d.faceLock = false;
    d.reach = false;
    if (d.down) { steer(d, 0, 0, 0, dt); return; }
    if (d.engaged) return;
    const c = this.carrier;
    const qb = this.qb;
    if (this.turnover) {
      if (c === d) { this.runWithBall(d, dt); return; }
      if (c) { this.blockDownfield(d, c, dt); return; }
    }
    if (this.ball.state === 'loose') { this.moveTo(d, this.ball.pos.x, this.ball.pos.z, dt, 1, 0.2); return; }
    // ball carrier (not the QB in the pocket): pursue after reaction
    if (c && c.team === 'off' && (c !== qb || this.qbRunner)) {
      if (this.t >= d.breakAt || dist(d.x, d.z, c.x, c.z) < 4) { this.pursue(d, c, dt); return; }
    }
    if (this.ball.state === 'air') { this.defendBallInAir(d, dt); return; }
    if (this.ball.state === 'snap' && !d.assign.rush) { this.coverage(d, dt); return; }

    if (d.assign.rush || d.rushing) {
      const g = this.rushGoal(d);
      this.moveTo(d, g.x, g.z, dt, 1, 0.2);
      return;
    }
    this.coverage(d, dt);
  }

  defendBallInAir(d, dt) {
    const ti = this.throwInfo;
    const b = this.ball;
    if (this.t < d.breakAt) {
      // still reacting: keep doing the previous job
      if (d.assign.rush || d.rushing) { const g = this.rushGoal(d); this.moveTo(d, g.x, g.z, dt, 0.8); }
      else this.coverage(d, dt);
      return;
    }
    const tLeft = ti.T - (this.t - ti.tThrow);
    if (d.attack) {
      const tx = tLeft < 0.35 ? b.pos.x : ti.x, tz = tLeft < 0.35 ? b.pos.z : ti.z;
      this.moveTo(d, tx, tz, dt, 1, 0.2);
      if (tLeft < 0.6) { d.reach = true; this.facePoint(d, b.pos.x, b.pos.z); }
    } else if (ti.intended) {
      this.pursue(d, ti.intended, dt, 0.9);
    } else {
      this.moveTo(d, ti.x, ti.z, dt, 0.85, 1);
    }
  }

  coverage(d, dt) {
    const a = d.assign;
    const qb = this.qb;
    if (a.man) {
      const r = this.by[a.man];
      // the assigned back stayed in to block: turn into a rusher (green dog) or sit in the hook
      if (!r.route && this.t > 1.3) {
        if (d.role === 'LB' && Math.random() < 0.3 && !d.decided) { d.rushing = true; }
        d.decided = true;
        if (!d.rushing) { this.zoneDrop(d, ZONES.hookM, dt); }
        return;
      }
      const lag = this.diff.reaction;
      const L = this.lagged(r, lag);
      let px = L.x + L.vx * lag * 0.95, pz = L.z + L.vz * lag * 0.95;
      const cush = clamp(1.7 - this.t * 0.35, 0.55, 1.7);
      const inside = Math.sign(this.bx - px) || 1;
      let tx = px + inside * 0.45, tz = pz - cush;
      // stay underneath very shallow routes
      if (r.z > this.z0 - 3) tz = Math.min(tz, this.z0 - 1.3);
      const far = dist(d.x, d.z, tx, tz);
      // closing burst when beaten, otherwise mirror at roughly the receiver's speed
      this.moveTo(d, tx, tz, dt, this.diff.cover * (far > 2 ? 1.08 : 1.0), 0.5);
      if (far < 3) this.facePoint(d, r.x, r.z);
      return;
    }
    if (a.zone) this.zoneDrop(d, ZONES[a.zone], dt);
    else this.moveTo(d, d.x, d.z, dt);
  }

  zoneDrop(d, Z, dt) {
    const qb = this.qb;
    const z0 = this.z0;
    let cx = Z.rel ? this.bx * Z.rel + Z.x : Z.x;
    const cz = z0 - Z.d;
    // read the quarterback's eyes (and pump fakes)
    const eyeW = (Z.deep ? 0.45 : 0.3) * this.diff.ballSkill;
    const look = this.lookPoint;
    const pump = this.t < this.pumpUntil;
    if (this.t > 0.4) {
      const shift = clamp((look.x - cx) * eyeW * (pump ? 1.8 : 1), -7, 7);
      cx += shift;
    }
    // find the most threatening receiver in the zone
    let th = null, best = Infinity;
    for (const r of this.offense) {
      if (!ELIGIBLE.includes(r.key) || !r.route) continue;
      const inX = Math.abs(r.x - cx) < Z.w + 1.5;
      if (!inX) continue;
      if (Z.deep) {
        if (r.z > z0 - 7) continue;
        if (r.z < best) { best = r.z; th = r; }
      } else {
        if (r.z < cz - 7 || r.z > z0 + 1) continue;
        const s = dist(r.x, r.z, cx, cz);
        if (s < best) { best = s; th = r; }
      }
    }
    let tx = cx, tz = cz;
    if (th) {
      if (Z.deep) { tx = lerp(cx, th.x, 0.65); tz = Math.min(cz, th.z - 3.2); }
      else { tx = lerp(cx, th.x, 0.75); tz = clamp(th.z + 1.3, cz - 3.5, z0 - 1.5); }
    }
    if (pump && !Z.deep) tz = Math.max(tz, cz + 2); // bite on the pump fake
    if (this.t < this.paUntil) {                        // bite on play action
      if (Z.deep) tz = Math.max(tz, cz + 5);
      else { tz = z0 - 1.2; tx = lerp(tx, this.bx, 0.5); }
    }
    this.moveTo(d, tx, tz, dt, 0.95, 1.2);
    this.facePoint(d, qb.x, qb.z);
  }

  postPlayAI(p, dt) {
    p.faceLock = false;
    p.reach = false;
    if (p.engaged) { this.release(p.engaged, false); }
    if (p.down) { steer(p, 0, 0, 0, dt); return; }
    steer(p, Math.sin(p.heading), Math.cos(p.heading), Math.max(0, p.speed - 9 * dt), dt);
  }

  // ---------------------------------------------------------------- physics
  collide() {
    const A = this.all;
    for (const p of A) {
      if (!isFinite(p.x) || !isFinite(p.z)) { p.x = p.lx ?? 0; p.z = p.lz ?? 0; p.vx = p.vz = p.speed = 0; }
    }
    for (let i = 0; i < A.length; i++) {
      const a = A[i];
      if (a.down) continue;
      for (let j = i + 1; j < A.length; j++) {
        const b = A[j];
        if (b.down) continue;
        if (a.engaged && a.engaged === b.engaged) continue;
        const dx = b.x - a.x, dz = b.z - a.z;
        const rr = a.radius + b.radius;
        const d2 = dx * dx + dz * dz;
        if (d2 >= rr * rr || d2 < 1e-6) continue;
        const d = Math.sqrt(d2), o = rr - d;
        const wa = b.mass / (a.mass + b.mass), wb = 1 - wa;
        const nx = dx / d, nz = dz / d;
        a.x -= nx * o * wa; a.z -= nz * o * wa;
        b.x += nx * o * wb; b.z += nz * o * wb;
      }
    }
    for (const p of A) {
      // safety net: never let a bad number spread through collisions
      if (!isFinite(p.x) || !isFinite(p.z) || !isFinite(p.heading)) {
        p.x = p.lx ?? 0; p.z = p.lz ?? 0; p.vx = p.vz = p.speed = 0;
        p.heading = p.team === 'off' ? Math.PI : 0;
      }
      p.x = clamp(p.x, -HW - 6, HW + 6);
      p.z = clamp(p.z, -64, 64);
      p.lx = p.x; p.lz = p.z;
    }
  }

  updateBall(dt) {
    const b = this.ball;
    if (b.state === 'pre') return;
    if (b.state === 'snap') {
      const k = clamp(this.t / this.snapDur, 0, 1);
      const qb = this.qb;
      const to = new THREE.Vector3(qb.x + 0.15, 1.25, qb.z - 0.35);
      b.pos.lerpVectors(this.snapFrom, to, k);
      b.pos.y += Math.sin(k * Math.PI) * (this.play.form !== 'under' ? 0.6 : 0.1);
      if (k >= 1) {
        b.state = 'held';
        this.carrier = qb;
        this.emit({ type: 'received' });
      }
      return;
    }
    if (b.state === 'held') {
      if (this.carrier) b.pos.set(this.carrier.x, 1.25, this.carrier.z);
      return;
    }
    if (b.state === 'air') {
      b.vel.y -= G * dt;
      b.pos.addScaledVector(b.vel, dt);
      if (this.phase === 'live') this.checkCatch();
      if (b.state === 'air' && b.pos.y <= 0.12) {
        b.pos.y = 0.12;
        if (this.phase === 'live') this.endPlay({ kind: 'incomplete', reason: this.lastTouch ? 'broken up' : 'incomplete' });
        b.state = 'loose';
        b.vel.set(b.vel.x * 0.3, Math.abs(b.vel.y) * 0.35, b.vel.z * 0.3);
      }
      return;
    }
    if (b.state === 'loose') {
      b.vel.y -= G * dt;
      b.pos.addScaledVector(b.vel, dt);
      if (b.pos.y < 0.12) {
        b.pos.y = 0.12;
        if (Math.abs(b.vel.y) > 1) { b.vel.y = -b.vel.y * 0.45; b.vel.x *= 0.75; b.vel.z *= 0.75; }
        else { b.vel.y = 0; b.vel.x *= 1 - dt * 3; b.vel.z *= 1 - dt * 3; }
      }
      if (this.phase === 'live') this.checkRecovery(dt);
    }
  }

  checkCatch() {
    const b = this.ball;
    if (b.vel.y > 2 && this.t - this.throwInfo.tThrow < 0.25) return; // just released
    let cands = [];
    for (const p of this.all) {
      if (p === this.qb || p.down || p.attempted) continue;
      const h = Math.hypot(b.pos.x - p.x, b.pos.z - p.z);
      // humans get a generous catch radius (assisted), bigger still if they clicked to go up for it
      const human = this.isHuman(p), up = human && this.t < p.goUpUntil;
      const reachH = human ? 1.25 + (up ? 0.35 : 0) : p.attack ? 1.15 : 0.85;
      if (h > reachH) continue;
      const maxY = human ? 2.9 + (up ? 0.45 : 0) : p.attack ? 3.0 : 2.6;
      if (b.pos.y < 0.25 || b.pos.y > maxY) continue;
      cands.push({ p, h });
    }
    if (!cands.length) return;
    cands.sort((a, c) => a.h - c.h);
    for (const { p, h } of cands) {
      p.attempted = true;
      const speed = b.vel.length();
      if (p.team === 'off') {
        // contested?
        let contest = 0;
        for (const d of this.defense) {
          const dd = dist(d.x, d.z, p.x, p.z);
          if (dd < 1.4) contest = Math.max(contest, (1.4 - dd) / 1.4);
        }
        let pc = 0.42 + p.hands * 0.55 - contest * 0.42 - Math.max(0, speed - 24) * 0.025 - (h / 1.15) * 0.1;
        if (b.pos.y > 2.5) pc -= 0.12;
        if (this.isHuman(p) && this.t < p.goUpUntil) pc += 0.12;
        pc = clamp(pc, 0.12, 0.97);
        if (Math.random() < pc) { this.catchBy(p); return; }
        this.deflect(p, contest > 0.3 ? 'broken up' : 'dropped');
        this.emit({ type: contest > 0.3 ? 'breakup' : 'drop', who: p.key });
        return;
      } else {
        const intended = this.throwInfo.intended;
        const ahead = intended ? dist(intended.x, intended.z, b.pos.x, b.pos.z) > h + 0.3 : true;
        const human = this.isHuman(p), up = human && this.t < p.goUpUntil;
        // a human defender isn't scaled by difficulty; clicking to play the ball helps a lot
        let pi = (ahead ? 0.2 : human ? 0.08 : 0.05) * (human ? (up ? 1.8 : 1) : this.diff.ballSkill) * (0.6 + p.hands * 0.6);
        if (Math.random() < pi) { this.interceptBy(p); return; }
        const pd = (ahead ? 0.6 : 0.4) + (up ? 0.2 : 0);
        if (Math.random() < pd) { this.deflect(p, 'broken up'); this.emit({ type: 'breakup', who: p.key }); return; }
      }
    }
  }

  deflect(p, reason) {
    const b = this.ball;
    this.lastTouch = p;
    this.lastTouchReason = reason;
    b.vel.set(rand(-3, 3), rand(1.5, 4), -b.vel.z * rand(0.05, 0.25));
    for (const q of this.all) if (q !== p) q.attempted = false;
    for (const q of this.all) q.attack = false;
  }

  catchBy(p) {
    const b = this.ball;
    const oob = Math.abs(p.x) > HW || p.z < -60;
    if (oob) {
      this.endPlay({ kind: 'incomplete', reason: 'out of bounds' });
      b.state = 'loose';
      b.vel.set(0, 1, 0);
      return;
    }
    b.state = 'held';
    this.carrier = p;
    p.attack = false;
    p.slowUntil = this.t + 0.25;
    this.stats.completion = true;
    this.stats.receiver = p.key;
    this.stats.catchZ = p.z;
    for (const d of this.defense) d.breakAt = Math.min(d.breakAt, this.t + 0.15 + Math.random() * 0.2);
    this.emit({ type: 'catch', who: p.key, num: p.num });
    if (p.z < -50) this.endPlay({ kind: 'td', carrier: p });
  }

  interceptBy(d) {
    const b = this.ball;
    if (Math.abs(d.x) > HW) { this.endPlay({ kind: 'incomplete', reason: 'out of bounds' }); b.state = 'loose'; return; }
    b.state = 'held';
    this.carrier = d;
    this.turnover = true;
    this.stats.int = true;
    d.slowUntil = this.t + 0.2;
    for (const p of this.offense) p.attack = false;
    this.emit({ type: 'int', who: d.key, num: d.num });
  }

  checkRecovery(dt) {
    const b = this.ball;
    if (b.pos.y > 0.8) return;
    this.looseT = (this.looseT || 0) + dt;
    let best = null, bd = Infinity;
    for (const p of this.all) {
      if (p.down || p === this.qb && this.qb.down) continue;
      const d = dist(p.x, p.z, b.pos.x, b.pos.z);
      if (d < bd) { bd = d; best = p; }
    }
    if (!best) return;
    if ((bd < 0.75 && Math.random() < dt * 4) || this.looseT > 4) {
      const team = best.team;
      this.carrier = best;
      b.state = 'held';
      if (team === 'def') this.endPlay({ kind: 'fumbleLost', spotX: best.x, spotZ: best.z, who: best });
      else this.endPlay({ kind: 'tackle', spotX: best.x, spotZ: best.z, carrier: best, recovered: true });
    }
  }

  // ---------------------------------------------------------------- rules on the field
  checkRules(dt) {
    const c = this.carrier;
    if (!c || this.ball.state !== 'held') return;
    // touchdown
    if (c.team === 'off' && c.z < -50) { this.endPlay({ kind: 'td', carrier: c }); return; }
    if (c.team === 'def' && c.z > 50) { this.endPlay({ kind: 'defTD', carrier: c }); return; }
    // out of bounds
    if (Math.abs(c.x) > HW) {
      if (c.team === 'off' && c.z > 50) { this.endPlay({ kind: 'safety', carrier: c }); return; }
      this.endPlay({ kind: c.team === 'off' ? 'oob' : 'intDown', spotX: c.x, spotZ: c.z, carrier: c });
      return;
    }
    if (c.team === 'off' && c.z > 60) { this.endPlay({ kind: 'safety', carrier: c }); return; }
    // tackles
    const opp = c.team === 'off' ? this.defense : this.offense;
    let nearby = 0;
    for (const q of opp) {
      if (q.down || q.engaged) continue;
      const d = dist(q.x, q.z, c.x, c.z);
      if (d < 1.3) nearby++;
    }
    for (const q of opp) {
      if (q.down || q.engaged || this.t < q.stunUntil || this.t < q.tackleCd) continue;
      const d = dist(q.x, q.z, c.x, c.z);
      // human tacklers are assisted: from first person it's hard to judge contact exactly, so they
      // get a longer reach (more still mid-dive) and a much better chance to bring him down
      const human = this.isHuman(q), diving = this.t < (q.diveUntil || 0);
      const reach = q.radius + c.radius + 0.08 + (human ? (diving ? 1.1 : 0.55) : 0);
      if (d > reach) continue;
      q.tackleCd = this.t + (human ? 0.35 : 0.7);
      const pocketQB = c === this.qb && !this.qbRunner;
      let pt = pocketQB ? 0.9 : 0.5 + q.tackle * 0.38 + (nearby - 1) * 0.12;
      if (q === this.qb) pt = 0.68;
      if (this.t < c.slowUntil) pt += 0.1;
      if (human) pt = Math.max(pt, diving ? 0.95 : 0.85);
      if (Math.random() < clamp(pt, 0.3, 0.97)) { this.tackle(c, q); return; }
      q.stunUntil = this.t + (human ? 0.3 : 0.8);
      c.slowUntil = this.t + 0.35;
      this.emit({ type: 'brokenTackle', who: c.key });
    }
  }

  tackle(c, q) {
    const sack = c === this.qb && !this.qbRunner && c.z > this.z0;
    // fumble?
    const fumbleP = sack ? 0.06 : 0.015;
    c.down = true;
    c.anim.pose = 'down';
    c.anim.fallDir = (c.vz * (c.team === 'off' ? -1 : 1)) >= 0 ? 1 : -1;
    if (Math.random() < 0.5 && q.model) { q.down = true; q.anim.pose = 'down'; q.anim.fallDir = 1; }
    this.emit({ type: sack ? 'sack' : 'tackle', who: c.key, by: q.key, big: true });
    if (Math.random() < fumbleP && c.team === 'off') {
      this.ball.state = 'loose';
      this.carrier = null;
      this.ball.pos.set(c.x, 1.0, c.z);
      this.ball.vel.set(rand(-3, 3), 2.8, rand(-3, 3));
      this.looseT = 0;
      this.emit({ type: 'fumble' });
      return;
    }
    if (c.team === 'off' && c.z > 50) { this.endPlay({ kind: 'safety', carrier: c, sack }); return; }
    if (c.team === 'def') { this.endPlay({ kind: 'intDown', spotX: c.x, spotZ: c.z, carrier: c }); return; }
    this.endPlay({ kind: sack ? 'sack' : 'tackle', spotX: c.x, spotZ: c.z, carrier: c, by: q });
  }

  endPlay(res) {
    if (this.phase !== 'live') return;
    this.phase = 'dead';
    this.deadT = 0;
    res.spotX = res.spotX ?? (res.carrier ? res.carrier.x : this.bx);
    res.spotZ = res.spotZ ?? (res.carrier ? res.carrier.z : this.z0);
    res.stats = this.stats;
    res.coverage = this.covInfo.name;
    this.result = res;
    if (res.kind === 'td' && res.carrier) res.carrier.celebrate = true;
    for (const p of this.all) { p.attack = false; if (p.engaged) this.release(p.engaged, false); }
    this.emit({ type: 'whistle', result: res });
  }

  // label positions for HUD tags
  receivers() {
    return this.offense.filter((p) => ELIGIBLE.includes(p.key) && p.route && p.routeName !== 'stalk');
  }

  separation(p) {
    let m = Infinity;
    for (const d of this.defense) m = Math.min(m, dist(d.x, d.z, p.x, p.z));
    return m;
  }

  // ---------------------------------------------------------------- multiplayer
  // Dress the offense and defense in the given teams' uniforms (possession changed).
  setColors(offTeam, defTeam) {
    if (this.colorKey === offTeam.abbr) return;
    this.colorKey = offTeam.abbr;
    for (const p of this.all) {
      const old = p.model;
      p.model = createPlayerModel(p.team === 'off' ? offTeam : defTeam, p.num, p.role);
      p.model.position.copy(old.position);
      p.model.rotation.y = old.rotation.y;
      this.scene.remove(old);
      this.scene.add(p.model);
    }
  }

  // Compact snapshot of everything a remote viewer needs to draw this frame.
  netState() {
    const P = [];
    for (const p of this.all) P.push(+p.x.toFixed(2), +p.z.toFixed(2), +p.vx.toFixed(2), +p.vz.toFixed(2), +p.face.toFixed(3), POSES.indexOf(p.anim.pose), p.anim.fallDir);
    const m = this.ballMesh;
    const B = [+m.position.x.toFixed(2), +m.position.y.toFixed(2), +m.position.z.toFixed(2),
      +m.quaternion.x.toFixed(3), +m.quaternion.y.toFixed(3), +m.quaternion.z.toFixed(3), +m.quaternion.w.toFixed(3), m.visible ? 1 : 0];
    return { P, B, ph: this.phase, bs: this.ball.state, ct: this.canThrow() ? 1 : 0, qr: this.qbRunner ? 1 : 0,
      cq: this.carrier === this.qb ? 1 : 0, kneel: this.result && this.result.kneel ? 1 : 0,
      ti: this.ball.state === 'air' && this.throwInfo ? [+this.throwInfo.x.toFixed(1), +this.throwInfo.z.toFixed(1)] : null,
      Y: this.all.reduce((a, p, i) => { if (p.y > 0.01) a.push(i, +p.y.toFixed(2)); return a; }, []) };
  }

  // Guest side: take the host's snapshot as the target state.
  applyNet(n) {
    // the host's snapshot: drop malformed ones, force every number finite so nothing turns NaN
    if (!n || typeof n !== 'object' || !Array.isArray(n.P) || n.P.length < this.all.length * 7) return;
    const num = (v) => (typeof v === 'number' && isFinite(v) ? Math.max(-1e4, Math.min(1e4, v)) : 0);
    n = { ...n, P: n.P.slice(0, this.all.length * 7).map(num),
      B: Array.isArray(n.B) && n.B.length >= 8 ? n.B.slice(0, 8).map(num) : [0, 0, 0, 0, 0, 0, 1, 0],
      ti: Array.isArray(n.ti) && n.ti.length === 2 ? n.ti.map(num) : null,
      Y: Array.isArray(n.Y) ? n.Y.slice(0, this.all.length * 2).map(num) : [] };
    this.net = n;
    this.netAt = performance.now();
    this.phase = n.ph;
    this.ball.state = n.bs;
    this.qbRunner = !!n.qr;
    this.netCanThrow = !!n.ct;
    this.netCarrierQB = !!n.cq;
    this.netLanding = n.ti;
    this.result = n.kneel ? { kneel: true } : null;
    for (let i = 0; i < this.all.length; i++) {
      const p = this.all[i], o = i * 7;
      p.tx = n.P[o]; p.tz = n.P[o + 1];
      if (p.netInit !== true) { p.x = p.tx; p.z = p.tz; p.netInit = true; }
      p.vx = n.P[o + 2]; p.vz = n.P[o + 3]; p.face = n.P[o + 4];
      p.anim.pose = POSES[n.P[o + 5]] || 'idle';
      p.anim.fallDir = n.P[o + 6];
      p.speed = Math.hypot(p.vx, p.vz);
      p.ty = 0;
    }
    const Y = n.Y || [];
    for (let i = 0; i < Y.length; i += 2) if (this.all[Y[i]]) this.all[Y[i]].ty = Y[i + 1];
  }

  // Guest side: glide toward the latest snapshot and animate.
  animateNet(dt) {
    const n = this.net;
    if (!n) return;
    // Snapshots arrive ~30 times a second but unevenly over the internet. Chasing each one made the
    // view (you look out of your player's eyes) judder, so aim at where the player should be *now*
    // (last snapshot + velocity × its age, capped) and ease toward it.
    const age = Math.min(0.12, (performance.now() - (this.netAt || 0)) / 1000);
    const k = Math.min(1, dt * 12);
    for (const p of this.all) {
      const ex = p.tx + (p.down ? 0 : p.vx * age), ez = p.tz + (p.down ? 0 : p.vz * age);
      // snap instead of gliding across the field when a new play is set up
      if (Math.hypot(ex - p.x, ez - p.z) > 6) { p.x = ex; p.z = ez; }
      p.x += (ex - p.x) * k;
      p.z += (ez - p.z) * k;
      p.y = (p.y || 0) + ((p.ty || 0) - (p.y || 0)) * Math.min(1, dt * 20);
      animatePlayer(p, dt);
      p.model.visible = p.key !== this.fpKey;
    }
    const B = n.B, m = this.ballMesh;
    m.position.lerp(new THREE.Vector3(B[0], B[1], B[2]), Math.min(1, dt * 25));
    m.quaternion.set(B[3], B[4], B[5], B[6]);
    m.visible = !!B[7] && !(n.cq && this.fpKey === 'QB');
    if (n.cq && this.fpKey !== 'QB') { handWorldPos(this.qb, m.position); m.visible = true; }
  }

  // Replay playback: draw the play from two recorded snapshots (see netState), blended by f.
  playFrame(a, b, f, dt) {
    for (let i = 0; i < this.all.length; i++) {
      const p = this.all[i], o = i * 7;
      p.x = a.P[o] + (b.P[o] - a.P[o]) * f;
      p.z = a.P[o + 1] + (b.P[o + 1] - a.P[o + 1]) * f;
      p.vx = a.P[o + 2]; p.vz = a.P[o + 3];
      p.face = b.P[o + 4];
      p.anim.pose = POSES[a.P[o + 5]] || 'idle';
      p.anim.fallDir = a.P[o + 6];
      animatePlayer(p, dt);
      p.model.visible = true;
    }
    const m = this.ballMesh;
    if (a.cq) {                       // QB had it: put it in his hand (it was hidden in first person)
      handWorldPos(this.qb, m.position);
      m.visible = true;
    } else {
      m.position.set(a.B[0] + (b.B[0] - a.B[0]) * f, a.B[1] + (b.B[1] - a.B[1]) * f, a.B[2] + (b.B[2] - a.B[2]) * f);
      m.quaternion.set(a.B[3], a.B[4], a.B[5], a.B[6]);
      m.visible = !!a.B[7];
    }
  }

  hideAll(v) {
    for (const p of this.all) if (p.model) p.model.visible = v;
    this.ballMesh.visible = v;
  }
}
