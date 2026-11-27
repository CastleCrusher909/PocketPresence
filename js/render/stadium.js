import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { TEAMS, FIELD } from '../config.js';
import { IS_TOUCH } from '../input.js';

const HW = FIELD.halfWidth;

// ---------- rounded-rectangle path around the field ----------
// Returns a dense polyline (with outward normals) of the bowl's inner edge.
function basePath(ax, az, R) {
  const pts = [];
  const straight = (x0, z0, x1, z1, nx, nz) => {
    const len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.ceil(len / 3));
    for (let i = 0; i < n; i++) {
      const t = i / n;
      pts.push({ x: x0 + (x1 - x0) * t, z: z0 + (z1 - z0) * t, nx, nz });
    }
  };
  const corner = (cx, cz, a0) => {
    const n = 10;
    for (let i = 0; i < n; i++) {
      const a = a0 + (i / n) * Math.PI / 2;
      pts.push({ x: cx + Math.cos(a) * R, z: cz + Math.sin(a) * R, nx: Math.cos(a), nz: Math.sin(a) });
    }
  };
  // go counter-clockwise viewed from above starting at +x side
  straight(ax, -(az - R), ax, az - R, 1, 0);
  corner(ax - R, az - R, 0);
  straight(ax - R, az, -(ax - R), az, 0, 1);
  corner(-(ax - R), az - R, Math.PI / 2);
  straight(-ax, az - R, -ax, -(az - R), -1, 0);
  corner(-(ax - R), -(az - R), Math.PI);
  straight(-(ax - R), -az, ax - R, -az, 0, -1);
  corner(ax - R, -(az - R), Math.PI * 1.5);
  return pts;
}

function offsetPath(base, d) {
  return base.map((p) => ({ x: p.x + p.nx * d, z: p.z + p.nz * d, nx: p.nx, nz: p.nz }));
}

function resample(path, spacing) {
  const out = [];
  let carry = 0;
  for (let i = 0; i < path.length; i++) {
    const a = path[i], b = path[(i + 1) % path.length];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    let t = carry;
    while (t < len) {
      const f = t / len;
      out.push({ x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f, nx: a.nx + (b.nx - a.nx) * f, nz: a.nz + (b.nz - a.nz) * f });
      t += spacing;
    }
    carry = t - len;
  }
  return out;
}

// Sweep a (d, h) profile along the base path.
function sweep(base, profile, { uScale = 0, closed = true } = {}) {
  const pos = [], uv = [];
  const n = base.length;
  let cum = [0];
  for (let i = 1; i <= n; i++) {
    const a = base[i - 1], b = base[i % n];
    cum.push(cum[i - 1] + Math.hypot(b.x - a.x, b.z - a.z));
  }
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = base[i], b = base[(i + 1) % n];
    for (let j = 0; j < profile.length - 1; j++) {
      const [d0, h0] = profile[j], [d1, h1] = profile[j + 1];
      const A = [a.x + a.nx * d0, h0, a.z + a.nz * d0];
      const B = [b.x + b.nx * d0, h0, b.z + b.nz * d0];
      const C = [b.x + b.nx * d1, h1, b.z + b.nz * d1];
      const D = [a.x + a.nx * d1, h1, a.z + a.nz * d1];
      pos.push(...A, ...B, ...C, ...A, ...C, ...D);
      const u0 = cum[i] * uScale, u1 = cum[i + 1] * uScale;
      uv.push(u0, 0, u1, 0, u1, 1, u0, 0, u1, 1, u0, 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

// ---------- LED board textures ----------
function ledTexture(messages, w = 2048, h = 64, bg = '#05070d') {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  const seg = w / messages.length;
  messages.forEach((m, i) => {
    g.fillStyle = m.bg; g.fillRect(i * seg + 2, 2, seg - 4, h - 4);
    g.fillStyle = m.fg;
    g.font = `900 ${Math.round(h * 0.62)}px "Arial Black", Impact, sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(m.text, i * seg + seg / 2, h / 2 + 2);
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  return t;
}

const AD_MESSAGES = [
  { text: 'HARBOR HAWKS', bg: '#14274c', fg: '#ffffff' },
  { text: 'GAME DAY', bg: '#0b2a6b', fg: '#7fc4ff' },
  { text: 'PRAIRIE BLAZE', bg: '#a01824', fg: '#ffffff' },
  { text: 'GRIDIRON COLA', bg: '#f2f2f2', fg: '#c01c28' },
  { text: 'TURBO TIRES', bg: '#101010', fg: '#ffd400' },
  { text: 'FIRST DOWN', bg: '#0e5c2f', fg: '#ffffff' },
  { text: 'BAYSIDE BANK', bg: '#1c3f8f', fg: '#ffffff' },
  { text: 'LOUD HOUSE', bg: '#14274c', fg: '#4f9dff' },
];

// ---------- crowd ----------
function crowdGeometry() {
  const parts = [];
  const add = (w, h, d, x, y, z, part) => {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    const n = g.attributes.position.count;
    g.setAttribute('aPart', new THREE.Float32BufferAttribute(new Array(n).fill(part), 1));
    parts.push(g);
  };
  add(0.42, 0.62, 0.28, 0, 0.55, 0, 0);       // torso
  add(0.24, 0.24, 0.24, 0, 1.0, 0.01, 1);     // head
  add(0.62, 0.14, 0.16, 0, 0.78, 0.02, 2);    // arms (raised when excited)
  return mergeGeometries(parts);
}

function makeCrowdMaterial(uniforms) {
  const mat = new THREE.MeshLambertMaterial({ color: '#ffffff' });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uExcite = uniforms.uExcite;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform float uTime; uniform float uExcite; attribute float aPart;
        float hash12(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453); }`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec2 ip = vec2(instanceMatrix[3][0], instanceMatrix[3][2]);
        float ph = hash12(ip);
        float ex = clamp(uExcite, 0.0, 1.0);
        float bounce = (sin(uTime * (3.0 + ph * 4.0) + ph * 6.283) * 0.5 + 0.5);
        transformed.y += bounce * (0.025 + ex * 0.22 * step(0.35, ph));
        if (aPart > 1.5) {
          float up = ex * step(0.25, ph) * (0.35 + 0.25 * bounce);
          transformed.y += up;
          transformed.x *= 1.0 - up * 0.6;
        }`)
      .replace('#include <color_vertex>', `#include <color_vertex>
        {
          vec2 ipc = vec2(instanceMatrix[3][0], instanceMatrix[3][2]);
          float s = hash12(ipc + 7.13);
          vec3 skin = mix(vec3(0.33,0.2,0.13), vec3(0.93,0.74,0.6), s);
          if (aPart > 0.5 && aPart < 1.5) vColor.xyz = skin;
        }`);
  };
  return mat;
}

function addCrowdRows(list, base, rows) {
  // rows: [{d, h, spacing}]
  for (const r of rows) {
    const pts = resample(offsetPath(base, r.d), r.spacing);
    for (const p of pts) {
      if (Math.random() < 0.05) continue; // empty seats
      list.push({ x: p.x + (Math.random() - 0.5) * 0.12, y: r.h, z: p.z, rot: Math.atan2(-p.nx, -p.nz) });
    }
  }
}

function crowdColor(col) {
  const r = Math.random();
  if (r < 0.5) col.set(['#18294b', '#1d3566', '#2b4f8f', '#4f9dff', '#14213d'][Math.floor(Math.random() * 5)]);
  else if (r < 0.62) col.set(['#c81f2e', '#a81a26', '#e14b3b'][Math.floor(Math.random() * 3)]);
  else if (r < 0.75) col.set(['#d9dde3', '#ffffff', '#b9c0c9'][Math.floor(Math.random() * 3)]);
  else col.set(['#222428', '#3a3d44', '#5a4d3c', '#2f5d3a', '#c9a227', '#6b6f78'][Math.floor(Math.random() * 6)]);
  return col;
}

// ---------- simple sideline people ----------
function sidelinePersonGeometry() {
  const parts = [];
  const torso = new THREE.CapsuleGeometry(0.26, 0.6, 4, 8); torso.translate(0, 1.15, 0); parts.push(torso);
  const legs = new THREE.BoxGeometry(0.42, 0.85, 0.26); legs.translate(0, 0.43, 0); parts.push(legs);
  const head = new THREE.SphereGeometry(0.19, 12, 8); head.translate(0, 1.82, 0); parts.push(head);
  return mergeGeometries(parts);
}

// ---------- scoreboard ----------
export class Scoreboard {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 1024; this.canvas.height = 384;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.lastKey = '';
  }
  draw(s) {
    const key = JSON.stringify(s);
    if (key === this.lastKey) return;
    this.lastKey = key;
    const g = this.canvas.getContext('2d');
    const W = 1024, H = 384;
    const grad = g.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, '#0c1a38'); grad.addColorStop(0.5, '#1c3b7a'); grad.addColorStop(1, '#0c1a38');
    g.fillStyle = grad; g.fillRect(0, 0, W, H);
    // diagonal accents
    g.fillStyle = 'rgba(255,255,255,0.08)';
    for (let i = -2; i < 8; i++) { g.beginPath(); g.moveTo(i * 160, 0); g.lineTo(i * 160 + 60, 0); g.lineTo(i * 160 - 60, H); g.lineTo(i * 160 - 120, H); g.fill(); }
    if (s.message) {
      g.fillStyle = '#ffffff';
      g.font = '900 120px "Arial Black", Impact, sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(s.message, W / 2, H / 2);
    } else {
      g.textAlign = 'center'; g.textBaseline = 'middle';
      const team = (x, t, score) => {
        g.fillStyle = t.endzone; g.fillRect(x - 200, 40, 400, 70);
        g.fillStyle = '#fff'; g.font = '900 56px "Arial Black", Impact, sans-serif';
        g.fillText(t.short, x, 78);
        g.font = '900 170px "Arial Black", Impact, sans-serif';
        g.fillText(String(score), x, 210);
      };
      team(240, TEAMS.home, s.home);
      team(784, TEAMS.away, s.away);
      g.fillStyle = '#ffd34d';
      g.font = '900 64px "Arial Black", Impact, sans-serif';
      g.fillText(s.clock, W / 2, 150);
      g.fillStyle = '#ffffff';
      g.font = '700 40px Arial, sans-serif';
      g.fillText(s.quarter, W / 2, 80);
      g.fillText(s.down, W / 2, 330);
    }
    this.tex.needsUpdate = true;
  }
}

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.2, 'rgba(255,250,235,0.65)');
  r.addColorStop(0.5, 'rgba(255,245,220,0.15)');
  r.addColorStop(1, 'rgba(255,245,220,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------- build ----------
export function buildStadium(scene) {
  const group = new THREE.Group();
  scene.add(group);
  const uniforms = { uTime: { value: 0 }, uExcite: { value: 0 } };

  const AX = 37, AZ = 71, R = 14;
  const base = basePath(AX, AZ, R);

  // ----- lower bowl -----
  const lowerRows = 24, rowD = 0.95, rise = 0.42, h0 = 2.3;
  const lowerProfile = [[0, 0], [0, h0]];
  for (let i = 0; i < lowerRows; i++) {
    const h = h0 + i * rise;
    lowerProfile.push([i * rowD, h], [(i + 1) * rowD, h]);
    if (i < lowerRows - 1) lowerProfile.push([(i + 1) * rowD, h + rise]);
  }
  const lowerTopD = lowerRows * rowD, lowerTopH = h0 + (lowerRows - 1) * rise;
  lowerProfile.push([lowerTopD, lowerTopH + 3.5]);
  const standMat = new THREE.MeshStandardMaterial({ color: '#3a3f4a', roughness: 0.9 });
  const lower = new THREE.Mesh(sweep(base, lowerProfile), standMat);
  lower.receiveShadow = true;
  group.add(lower);

  // field-level wall with LED boards
  const wallTex = ledTexture(AD_MESSAGES);
  const wallLen = base.reduce((s, p, i) => s + Math.hypot(base[(i + 1) % base.length].x - p.x, base[(i + 1) % base.length].z - p.z), 0);
  wallTex.repeat.set(1, 1);
  const wall = new THREE.Mesh(
    sweep(offsetPath(base, -0.05), [[0, 0.35], [0, 1.6]], { uScale: 1 / 70 }),
    new THREE.MeshBasicMaterial({ map: wallTex, side: THREE.DoubleSide })
  );
  group.add(wall);
  const wallPad = new THREE.Mesh(sweep(offsetPath(base, -0.06), [[0, 0], [0, 0.35]]), new THREE.MeshStandardMaterial({ color: '#10182a', roughness: 0.8, side: THREE.DoubleSide }));
  group.add(wallPad);

  // ----- upper deck -----
  const upD0 = 20.5, upH0 = 15.2, upRows = 20, upRise = 0.62;
  const upperProfile = [[upD0 + 3, upH0 - 1.4], [upD0, upH0 - 1.4], [upD0, upH0]];
  for (let i = 0; i < upRows; i++) {
    const h = upH0 + i * upRise;
    upperProfile.push([upD0 + i * rowD, h], [upD0 + (i + 1) * rowD, h]);
    if (i < upRows - 1) upperProfile.push([upD0 + (i + 1) * rowD, h + upRise]);
  }
  const upTopD = upD0 + upRows * rowD, upTopH = upH0 + (upRows - 1) * upRise;
  upperProfile.push([upTopD, upTopH + 4.5], [upTopD + 1, upTopH + 4.5]);
  const upper = new THREE.Mesh(sweep(base, upperProfile), standMat);
  group.add(upper);

  // ribbon board on the upper-deck fascia
  const ribbonTex = ledTexture([...AD_MESSAGES].reverse(), 2048, 64);
  const ribbon = new THREE.Mesh(
    sweep(offsetPath(base, upD0 - 0.04), [[0, upH0 - 1.35], [0, upH0 - 0.05]], { uScale: 1 / 90 }),
    new THREE.MeshBasicMaterial({ map: ribbonTex, side: THREE.DoubleSide })
  );
  group.add(ribbon);

  // roof canopy ring
  const roof = new THREE.Mesh(
    sweep(base, [[upTopD + 1, upTopH + 4.5], [upTopD - 6, upTopH + 7.5], [upTopD - 6, upTopH + 8.3], [upTopD + 2, upTopH + 5.4]]),
    new THREE.MeshStandardMaterial({ color: '#1f232b', roughness: 0.7, side: THREE.DoubleSide })
  );
  group.add(roof);

  // ----- crowd -----
  const seats = [];
  const lowerRowsSpec = [];
  for (let i = 0; i < lowerRows; i++) lowerRowsSpec.push({ d: i * rowD + rowD * 0.55, h: h0 + i * rise, spacing: 0.64 });
  const upperRowsSpec = [];
  for (let i = 0; i < upRows; i++) upperRowsSpec.push({ d: upD0 + i * rowD + rowD * 0.55, h: upH0 + i * upRise, spacing: 0.7 });
  addCrowdRows(seats, base, lowerRowsSpec);
  addCrowdRows(seats, base, upperRowsSpec);
  const crowd = new THREE.InstancedMesh(crowdGeometry(), makeCrowdMaterial(uniforms), seats.length);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), col = new THREE.Color();
  const sc = new THREE.Vector3();
  seats.forEach((s, i) => {
    q.setFromEuler(e.set(0, s.rot, 0));
    const k = 0.92 + Math.random() * 0.18;
    m4.compose(new THREE.Vector3(s.x, s.y, s.z), q, sc.set(k, k, k));
    crowd.setMatrixAt(i, m4);
    crowd.setColorAt(i, crowdColor(col));
  });
  crowd.frustumCulled = false;
  group.add(crowd);

  // ----- light towers -----
  const glow = glowTexture();
  const panelMat = new THREE.MeshBasicMaterial({ color: '#fffdf4' });
  const towerMat = new THREE.MeshStandardMaterial({ color: '#30343c', roughness: 0.6, metalness: 0.4 });
  const glowMat = new THREE.SpriteMaterial({ map: glow, color: '#fff6e0', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const towerTop = upTopH + 16;
  const towerSpots = [];
  // sideline roof banks
  for (const sx of [-1, 1]) for (const z of [-48, -16, 16, 48]) towerSpots.push([sx * (AX + upTopD - 4), z, sx > 0 ? -Math.PI / 2 : Math.PI / 2, 9]);
  // end banks
  for (const sz of [-1, 1]) for (const x of [-22, 22]) towerSpots.push([x, sz * (AZ + upTopD - 4), sz > 0 ? Math.PI : 0, 9]);
  for (const [x, z, rot, w] of towerSpots) {
    const t = new THREE.Group();
    t.position.set(x, towerTop - 6, z);
    t.rotation.y = rot;
    const back = new THREE.Mesh(new THREE.BoxGeometry(w + 0.6, 3.4, 0.4), towerMat);
    back.position.z = -0.25;
    t.add(back);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 6; c++) {
      const p = new THREE.Mesh(new THREE.PlaneGeometry(w / 6 - 0.25, 0.85), panelMat);
      p.position.set(-w / 2 + (c + 0.5) * (w / 6), -1.05 + r * 1.05, 0);
      t.add(p);
    }
    const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.5, 6, 8), towerMat);
    strut.position.set(0, -4.5, -0.5);
    t.add(strut);
    const sp = new THREE.Sprite(glowMat);
    sp.scale.set(w * 3.2, w * 2.2, 1);
    sp.position.z = 0.8;
    t.add(sp);
    t.lookAt(0, 0, 0);
    t.rotation.x = 0; // keep upright, face field horizontally
    t.rotation.y = Math.atan2(-x, -z);
    // tilt panels down toward the field
    t.children.forEach((ch) => { if (ch.isMesh && ch.geometry.type === 'PlaneGeometry') ch.rotation.x = -0.35; });
    group.add(t);
  }

  // ----- scoreboards -----
  const scoreboard = new Scoreboard();
  const boardMat = new THREE.MeshBasicMaterial({ map: scoreboard.tex });
  const frameMat = new THREE.MeshStandardMaterial({ color: '#15181e', roughness: 0.5, metalness: 0.5 });
  for (const sz of [-1, 1]) {
    const b = new THREE.Group();
    const w = 44, h = 16.5;
    const frame = new THREE.Mesh(new THREE.BoxGeometry(w + 1.6, h + 1.6, 1.2), frameMat);
    b.add(frame);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(w, h), boardMat);
    screen.position.z = 0.62;
    b.add(screen);
    const post = new THREE.Mesh(new THREE.BoxGeometry(2, 18, 2), frameMat);
    post.position.y = -h / 2 - 9;
    b.add(post);
    b.position.set(0, upTopH + 20, sz * (AZ + upTopD - 2));
    b.rotation.y = sz < 0 ? 0 : Math.PI;
    group.add(b);
  }

  // ----- goal posts -----
  const gpMat = new THREE.MeshStandardMaterial({ color: '#f2d11a', emissive: '#3d3200', roughness: 0.35, metalness: 0.3 });
  for (const sz of [-1, 1]) {
    const gp = new THREE.Group();
    const endZ = sz * 60;
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 3.33, 12), gpMat);
    base.position.set(0, 1.66, endZ + sz * 1.6);
    gp.add(base);
    const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 2, 12), new THREE.MeshStandardMaterial({ color: sz < 0 ? TEAMS.away.endzone : TEAMS.home.endzone, roughness: 0.8 }));
    pad.position.copy(base.position); pad.position.y = 1.0;
    gp.add(pad);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 1.6, 10), gpMat);
    neck.rotation.x = Math.PI / 2;
    neck.position.set(0, 3.33, endZ + sz * 0.8);
    gp.add(neck);
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 6.17, 10), gpMat);
    bar.rotation.z = Math.PI / 2;
    bar.position.set(0, 3.33, endZ);
    gp.add(bar);
    for (const sx of [-1, 1]) {
      const up = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 11.7, 10), gpMat);
      up.position.set(sx * 3.085, 3.33 + 5.85, endZ);
      gp.add(up);
      const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.25, 1.2), new THREE.MeshBasicMaterial({ color: '#ff8c1a', side: THREE.DoubleSide }));
      flag.position.set(sx * 3.085 + 0.13, 3.33 + 11.7 - 0.5, endZ);
      gp.add(flag);
    }
    gp.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    group.add(gp);
  }

  // ----- sidelines: benches, players, staff -----
  const benchMat = new THREE.MeshStandardMaterial({ color: '#2b3442', roughness: 0.6 });
  const personGeo = sidelinePersonGeometry();
  const sideline = [];
  for (const sx of [-1, 1]) {
    const team = sx < 0 ? TEAMS.home : TEAMS.away;
    const bench = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.6, 34), benchMat);
    bench.position.set(sx * (HW + 8.2), 0.3, 0);
    group.add(bench);
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.15, 12), new THREE.MeshStandardMaterial({ color: team.endzone, roughness: 0.6 }));
    canopy.position.set(sx * (HW + 8.2), 2.6, -6);
    group.add(canopy);
    for (let i = 0; i < 46; i++) {
      sideline.push({ x: sx * (HW + 4.2 + Math.random() * 3.4), z: -20 + Math.random() * 40, color: Math.random() < 0.85 ? team.jersey : '#22252b', sx });
    }
    for (let i = 0; i < 8; i++) sideline.push({ x: sx * (HW + 3.4 + Math.random() * 1.4), z: -40 + Math.random() * 80, color: '#202329', sx });
  }
  const sideMesh = new THREE.InstancedMesh(personGeo, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.6 }), sideline.length);
  sideline.forEach((p, i) => {
    q.setFromEuler(e.set(0, p.sx > 0 ? -Math.PI / 2 : Math.PI / 2, 0));
    m4.compose(new THREE.Vector3(p.x, 0, p.z), q, sc.set(1, 0.95 + Math.random() * 0.1, 1));
    sideMesh.setMatrixAt(i, m4);
    sideMesh.setColorAt(i, col.set(p.color));
  });
  sideMesh.castShadow = true;
  group.add(sideMesh);

  // ----- lighting -----
  const hemi = new THREE.HemisphereLight('#b8c8ff', '#26401f', 0.9);
  scene.add(hemi);
  const key = new THREE.DirectionalLight('#fff6e6', 2.6);
  key.position.set(-35, 80, 30);
  key.castShadow = true;
  key.shadow.mapSize.set(IS_TOUCH ? 1024 : 2048, IS_TOUCH ? 1024 : 2048);   // smaller on phones
  key.shadow.camera.left = -45; key.shadow.camera.right = 45;
  key.shadow.camera.top = 45; key.shadow.camera.bottom = -45;
  key.shadow.camera.near = 10; key.shadow.camera.far = 220;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.02;
  scene.add(key);
  scene.add(key.target);
  const fill = new THREE.DirectionalLight('#dfe8ff', 1.1);
  fill.position.set(40, 60, -40);
  scene.add(fill);
  const back = new THREE.DirectionalLight('#fff0d8', 0.7);
  back.position.set(0, 50, -90);
  scene.add(back);

  return {
    group, scoreboard, uniforms, keyLight: key,
    update(time, excite, focusZ) {
      uniforms.uTime.value = time;
      uniforms.uExcite.value = excite;
      wallTex.offset.x = (time * 0.02) % 1;
      ribbonTex.offset.x = (-time * 0.015) % 1;
      // keep shadow frustum centred on the action
      key.target.position.set(0, 0, focusZ);
      key.position.set(-35, 80, focusZ + 30);
    },
  };
}
