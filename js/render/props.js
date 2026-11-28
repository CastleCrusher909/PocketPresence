import * as THREE from 'three';
import { FIELD } from '../config.js';
import { clamp, lerp } from '../util.js';

const HW = FIELD.halfWidth;

// ---------- football ----------
export function createBallModel(scale = 1) {
  const g = new THREE.Group();
  const leather = new THREE.MeshStandardMaterial({ color: '#7b3a18', roughness: 0.55, metalness: 0.05 });
  const body = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 18), leather);
  body.scale.set(0.095 * scale, 0.095 * scale, 0.158 * scale);
  body.castShadow = true;
  g.add(body);
  const laceM = new THREE.MeshStandardMaterial({ color: '#f3efe6', roughness: 0.6 });
  const seam = new THREE.Mesh(new THREE.BoxGeometry(0.012 * scale, 0.01 * scale, 0.11 * scale), laceM);
  seam.position.y = 0.094 * scale;
  g.add(seam);
  for (let i = -3; i <= 3; i++) {
    const l = new THREE.Mesh(new THREE.BoxGeometry(0.04 * scale, 0.012 * scale, 0.009 * scale), laceM);
    l.position.set(0, 0.095 * scale, i * 0.016 * scale);
    g.add(l);
  }
  return g;
}

// ---------- first-person arms ----------
function limb(mat, r0, r1) {
  const geo = new THREE.CylinderGeometry(r1, r0, 1, 12, 1, false);
  geo.translate(0, 0.5, 0);
  return new THREE.Mesh(geo, mat);
}
const UP = new THREE.Vector3(0, 1, 0);
function placeLimb(m, a, b) {
  const d = new THREE.Vector3().subVectors(b, a);
  const len = d.length();
  m.position.copy(a);
  m.quaternion.setFromUnitVectors(UP, d.normalize());
  m.scale.set(1, len, 1);
}

export class ViewModel {
  constructor(camera, team) {
    this.group = new THREE.Group();
    camera.add(this.group);
    const skin = new THREE.MeshStandardMaterial({ color: '#a36c49', roughness: 0.7 });
    const sleeve = new THREE.MeshStandardMaterial({ color: team.jersey, roughness: 0.75 });
    const glove = new THREE.MeshStandardMaterial({ color: team.gloves, roughness: 0.55 });
    this.teamMats = { sleeve, glove };
    const band = new THREE.MeshStandardMaterial({ color: '#f2f2f2', roughness: 0.8 });
    this.parts = {};
    for (const side of ['L', 'R']) {
      const arm = limb(sleeve, 0.06, 0.055);
      const fore = limb(skin, 0.045, 0.038);
      const wb = new THREE.Mesh(new THREE.CylinderGeometry(0.043, 0.043, 0.05, 12), band);
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.04, 14, 10), glove);
      hand.scale.set(1, 0.8, 1.3);
      for (const m of [arm, fore, wb, hand]) { m.renderOrder = 10; this.group.add(m); }
      this.parts[side] = { arm, fore, wb, hand };
    }
    this.ball = createBallModel(0.5);
    this.ball.renderOrder = 10;
    this.group.add(this.ball);
    this.state = 'hidden';   // hidden | ready | holding | throwing | pump
    this.t = 0;
    this.visible = false;
    this.charge = 0;
    this.group.visible = false;
    // keep the arms from being clipped by the scene
    this.group.traverse((o) => { if (o.isMesh) { o.frustumCulled = false; } });
  }

  setTeam(team) { this.teamMats.sleeve.color.set(team.jersey); this.teamMats.glove.color.set(team.gloves); }

  set(state) { if (this.state !== state) { this.state = state; this.t = 0; } }

  update(dt, bob) {
    this.t += dt;
    const s = this.state;
    this.group.visible = s !== 'hidden';
    if (!this.group.visible) return;
    // anchor poses (camera space)
    let rh = new THREE.Vector3(0.27, -0.35, -0.62);
    let lh = new THREE.Vector3(0.12, -0.34, -0.58);
    let ballVisible = s === 'holding' || s === 'pump' || (s === 'throwing' && this.t < 0.07);
    if (s === 'ready') { rh.set(0.2, -0.4, -0.6); lh.set(-0.08, -0.41, -0.6); }
    if (s === 'holding') {
      // cock the ball back as the throw charges
      const c = this.charge;
      rh.set(0.27 + c * 0.1, -0.35 + c * 0.15, -0.62 + c * 0.24);
      lh.set(0.12 - c * 0.14, -0.34 - c * 0.06, -0.58);
    }
    if (s === 'throwing') {
      const t = clamp(this.t / 0.32, 0, 1);
      const p0 = new THREE.Vector3(0.3, -0.13, -0.28), p1 = new THREE.Vector3(0.12, -0.05, -0.72), p2 = new THREE.Vector3(-0.05, -0.5, -0.55);
      rh = t < 0.35 ? p0.clone().lerp(p1, t / 0.35) : p1.clone().lerp(p2, (t - 0.35) / 0.65);
      lh.set(-0.15, -0.45, -0.4);
      if (t >= 1) this.set('hidden');
    }
    if (s === 'pump') {
      const t = clamp(this.t / 0.35, 0, 1);
      const f = Math.sin(t * Math.PI);
      rh.set(0.28 - f * 0.08, -0.22 + f * 0.04, -0.48 - f * 0.25);
      lh.set(0.05, -0.37, -0.58);
      if (t >= 1) this.set('holding');
    }
    rh.y += bob; lh.y += bob;
    const rElbow = new THREE.Vector3(rh.x + 0.14, rh.y - 0.2, rh.z + 0.22);
    const rShoulder = new THREE.Vector3(0.32, -0.55, 0.05);
    const lElbow = new THREE.Vector3(lh.x - 0.12, lh.y - 0.22, lh.z + 0.24);
    const lShoulder = new THREE.Vector3(-0.3, -0.58, 0.05);
    const P = this.parts;
    placeLimb(P.R.arm, rShoulder, rElbow);
    placeLimb(P.R.fore, rElbow, rh);
    P.R.wb.position.copy(rElbow.clone().lerp(rh, 0.82));
    P.R.wb.quaternion.copy(P.R.fore.quaternion);
    P.R.hand.position.copy(rh);
    P.R.hand.quaternion.copy(P.R.fore.quaternion);
    placeLimb(P.L.arm, lShoulder, lElbow);
    placeLimb(P.L.fore, lElbow, lh);
    P.L.wb.position.copy(lElbow.clone().lerp(lh, 0.82));
    P.L.wb.quaternion.copy(P.L.fore.quaternion);
    P.L.hand.position.copy(lh);
    P.L.hand.quaternion.copy(P.L.fore.quaternion);
    this.ball.visible = ballVisible;
    this.ball.position.set(rh.x - 0.04, rh.y + 0.045, rh.z - 0.02);
    this.ball.rotation.set(-0.5, 0.45, 0.25);
  }
}

// ---------- field markers ----------
function ribbon(points, width, y) {
  const pos = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [ax, az] = points[i], [bx, bz] = points[i + 1];
    const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz) || 1;
    const nx = -dz / l * width / 2, nz = dx / l * width / 2;
    pos.push(ax + nx, y, az + nz, bx + nx, y, bz + nz, bx - nx, y, bz - nz);
    pos.push(ax + nx, y, az + nz, bx - nx, y, bz - nz, ax - nx, y, az - nz);
    // round joints
    if (i > 0) {
      for (let k = 0; k < 8; k++) {
        const a0 = (k / 8) * Math.PI * 2, a1 = ((k + 1) / 8) * Math.PI * 2, r = width / 2;
        pos.push(ax, y, az, ax + Math.cos(a1) * r, y, az + Math.sin(a1) * r, ax + Math.cos(a0) * r, y, az + Math.sin(a0) * r);
      }
    }
  }
  return pos;
}

export class Markers {
  constructor(scene) {
    this.scene = scene;
    const mk = (color, opacity) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    this.los = new THREE.Mesh(new THREE.PlaneGeometry(HW * 2, 0.22), mk('#2f7bff', 0.85));
    this.los.rotation.x = -Math.PI / 2; this.los.position.y = 0.02;
    this.fd = new THREE.Mesh(new THREE.PlaneGeometry(HW * 2, 0.22), mk('#ffd21f', 0.9));
    this.fd.rotation.x = -Math.PI / 2; this.fd.position.y = 0.021;
    scene.add(this.los, this.fd);
    this.routes = new THREE.Group();
    this.routes.renderOrder = 3;           // drawn over the players so linemen don't hide them
    scene.add(this.routes);
    // Route lines are drawn over everything, so a line passing right under your eyes (the back's or
    // tight end's) used to turn into a huge strip across the screen. Fade each pixel by its distance
    // from the camera: gone within ~4.5 yd, full strength by ~9.5 yd.
    const fadeNear = (mat) => {
      mat.onBeforeCompile = (sh) => {
        sh.vertexShader = 'varying float vFadeD;\n' + sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n  vFadeD = -mvPosition.z;');
        sh.fragmentShader = 'varying float vFadeD;\n' + sh.fragmentShader.replace(/}\s*$/, '  gl_FragColor.a *= smoothstep(4.5, 9.5, vFadeD);\n}');
      };
      return mat;
    };
    this.youMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 1, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
    this.routeHalo = new THREE.MeshBasicMaterial({ color: '#05080f', transparent: true, opacity: 0.4, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
    this.routeMat = new THREE.MeshBasicMaterial({ color: '#ffd21f', transparent: true, opacity: 0.92, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
    this.blockMat = new THREE.MeshBasicMaterial({ color: '#4aa3ff', transparent: true, opacity: 0.9, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
    this.hotMat = new THREE.MeshBasicMaterial({ color: '#ff4a3d', transparent: true, opacity: 0.92, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
    for (const m of [this.routeMat, this.blockMat, this.hotMat, this.youMat, this.routeHalo]) fadeNear(m);

    // landing marker: dark halo for contrast on turf, solid ring, tinted fill, tick marks,
    // a pulse, and a short beacon showing where the ball reaches catch height
    const flat = (g) => g.rotateX(-Math.PI / 2);
    const M = (color, opacity) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, depthTest: false });
    this.aim = new THREE.Group();
    this.aimSpot = new THREE.Group();          // scaled with distance
    this.aim.add(this.aimSpot);
    this.aimMats = { ring: M('#ffffff', 1), fill: M('#ffffff', 0.22), tick: M('#ffffff', 1), pulse: M('#ffffff', 0.6), beacon: M('#ffffff', 0.75) };
    const parts = [
      [flat(new THREE.RingGeometry(0.6, 1.14, 48)), M('#05080f', 0.6), 5],
      [flat(new THREE.CircleGeometry(0.7, 40)), this.aimMats.fill, 6],
      [flat(new THREE.RingGeometry(0.72, 1.0, 48)), this.aimMats.ring, 7],
      [flat(new THREE.CircleGeometry(0.15, 20)), M('#ffffff', 1), 8],
    ];
    for (const [g, m, o] of parts) { const mesh = new THREE.Mesh(g, m); mesh.renderOrder = o; this.aimSpot.add(mesh); }
    for (let i = 0; i < 4; i++) {
      const t = new THREE.Mesh(flat(new THREE.PlaneGeometry(0.16, 0.42)), this.aimMats.tick);
      const a = i * Math.PI / 2;
      t.position.set(Math.cos(a) * 1.36, 0, Math.sin(a) * 1.36);
      t.rotation.y = -a + Math.PI / 2;
      t.renderOrder = 7;
      this.aimSpot.add(t);
    }
    this.aimPulse = new THREE.Mesh(flat(new THREE.RingGeometry(0.92, 1.0, 48)), this.aimMats.pulse);
    this.aimPulse.renderOrder = 6;
    this.aimSpot.add(this.aimPulse);
    // soft glow on the turf under the ring, so the spot itself lights up
    const glowTex = (() => {
      const c = document.createElement('canvas'); c.width = c.height = 128;
      const g = c.getContext('2d');
      const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
      r.addColorStop(0, 'rgba(255,255,255,0.9)'); r.addColorStop(0.45, 'rgba(255,255,255,0.35)'); r.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = r; g.fillRect(0, 0, 128, 128);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
    })();
    this.aimMats.glow = new THREE.MeshBasicMaterial({ map: glowTex, color: '#ffffff', transparent: true, opacity: 0.5, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending });
    const glow = new THREE.Mesh(flat(new THREE.PlaneGeometry(3.6, 3.6)), this.aimMats.glow);
    glow.renderOrder = 4;
    this.aimSpot.add(glow);

    // light beam rising from the landing spot (deep throws): a vertical shape doesn't get squashed
    // by distance the way a flat ring does. Bright at the turf, fading upward, soft edges.
    const beamTex = (() => {
      const c = document.createElement('canvas'); c.width = 64; c.height = 256;
      const g = c.getContext('2d');
      const img = g.createImageData(64, 256);
      for (let y = 0; y < 256; y++) {
        const v = y / 255;                                   // 0 = top, 1 = bottom (turf)
        const fadeUp = Math.pow(v, 1.6);
        for (let x = 0; x < 64; x++) {
          const u = (x - 31.5) / 32;
          const across = Math.exp(-u * u * 5) * 0.55 + Math.exp(-u * u * 40) * 0.6;   // soft body + bright core
          const a = Math.min(1, across * fadeUp);
          const i = (y * 64 + x) * 4;
          img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
          img.data[i + 3] = Math.round(a * 255);
        }
      }
      g.putImageData(img, 0, 0);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
    })();
    this.aimMats.beam = new THREE.MeshBasicMaterial({ map: beamTex, color: '#ffffff', transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide });
    this.aimBeam = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0), this.aimMats.beam);
    this.aimBeam.renderOrder = 9;
    this.aim.add(this.aimBeam);
    // waypoint chevron at the top of the beam: constant size on screen, points down at the spot
    const chevTex = (() => {
      const c = document.createElement('canvas'); c.width = c.height = 128;
      const g = c.getContext('2d');
      const tri = () => { g.beginPath(); g.moveTo(20, 30); g.lineTo(108, 30); g.lineTo(64, 104); g.closePath(); };
      g.lineJoin = 'round';
      tri(); g.lineWidth = 16; g.strokeStyle = 'rgba(5,8,15,0.7)'; g.stroke();
      tri(); g.fillStyle = '#ffffff'; g.fill();
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
    })();
    this.aimMats.chev = new THREE.SpriteMaterial({ map: chevTex, color: '#ffffff', transparent: true, depthTest: false, depthWrite: false, sizeAttenuation: false });
    this.aimChev = new THREE.Sprite(this.aimMats.chev);
    this.aimChev.center.set(0.5, 0.1);          // anchor at the tip
    this.aimChev.renderOrder = 10;
    this.aim.add(this.aimChev);
    this.aim.visible = false;
    scene.add(this.aim);
  }
  setLOS(z) { this.los.position.z = z; }
  setFirstDown(z) { this.fd.visible = z !== null; if (z !== null) this.fd.position.z = z; }
  clearRoutes() {
    for (const c of [...this.routes.children]) { c.geometry.dispose(); this.routes.remove(c); }
  }
  // routes: [{points:[[x,z],...], kind:'route'|'block'|'hot'}]
  showRoutes(routes, you = null) {
    this.clearRoutes();
    for (const r of routes) {
      const pos = [], halo = [];
      const y = 0.03, mine = r.key === you, W = mine ? 0.8 : 0.6;
      if (r.kind === 'block') {
        const [x0, z0] = r.points[0], [x1, z1] = r.points[1];
        pos.push(...ribbon([[x0, z0], [x1, z1]], W * 0.8, y));
        halo.push(...ribbon([[x0, z0], [x1, z1]], W * 1.6, y));
        const dx = x1 - x0, dz = z1 - z0, l = Math.hypot(dx, dz) || 1;
        const px = -dz / l * 0.55, pz = dx / l * 0.55;
        pos.push(...ribbon([[x1 - px, z1 - pz], [x1 + px, z1 + pz]], W * 0.8, y));
      } else {
        pos.push(...ribbon(r.points, W, y));
        halo.push(...ribbon(r.points, W * 1.9, y));
        // arrow head
        const n = r.points.length;
        const [ax, az] = r.points[n - 2], [bx, bz] = r.points[n - 1];
        const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz) || 1;
        const ux = dx / l, uz = dz / l, px = -uz, pz = ux;
        pos.push(bx + ux * 1.4, y, bz + uz * 1.4, bx + px * 0.95, y, bz + pz * 0.95, bx - px * 0.95, y, bz - pz * 0.95);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      const m = new THREE.Mesh(geo, mine ? this.youMat : r.kind === 'block' ? this.blockMat : r.kind === 'hot' ? this.hotMat : this.routeMat);
      m.renderOrder = 4;
      // dark halo underneath so the line reads on bright turf and paint
      const hg = new THREE.BufferGeometry();
      hg.setAttribute('position', new THREE.Float32BufferAttribute(halo, 3));
      const h = new THREE.Mesh(hg, this.routeHalo);
      h.renderOrder = 3;
      this.routes.add(h, m);
    }
  }
  setRoutesOpacity(o) {
    const pulse = 0.82 + 0.18 * Math.sin(performance.now() / 260);   // a slow throb so the lines catch your eye
    this.routeMat.opacity = pulse * o; this.blockMat.opacity = 0.9 * pulse * o; this.hotMat.opacity = pulse * o; this.youMat.opacity = o; this.routeHalo.opacity = 0.4 * o;
    this.routes.visible = o > 0.01;
  }
  // Fade the chevron out when it sits near the crosshair (screen center) so it never covers your aim.
  fadeChevNearCrosshair(camera) {
    if (!this.aim.visible || !this.aimChev.visible) return;
    const v = this.aimChev.getWorldPosition(new THREE.Vector3()).project(camera);
    const d = Math.hypot(v.x * camera.aspect, v.y);           // distance from center, in screen-height units
    const k = Math.min(1, Math.max(0, (d - 0.14) / 0.12));    // gone within ~7% of screen height, full by ~13%
    this.aimMats.chev.opacity = (this.chevFade ?? 1) * k * k * (3 - 2 * k);
  }
  // dist: yards from the QB to the landing spot; fromX/fromZ: where the QB stands (beam faces him)
  setAim(x, z, visible, color = '#ffffff', scale = 1, dist = 20, fromX = x, fromZ = z + 10) {
    this.aim.visible = visible;
    if (!visible) return;
    this.aim.position.set(x, 0.05, z);
    for (const k of ['ring', 'fill', 'tick', 'pulse', 'glow', 'beam', 'chev']) this.aimMats[k].color.set(color);
    this.aimSpot.scale.setScalar(scale);
    // beam: off on short throws, fades in from ~15 to ~25 yds; grows with distance so it
    // stays a similar size on screen; always turned toward the QB
    const k = Math.min(1, Math.max(0, (dist - 15) / 10));
    const fade = k * k * (3 - 2 * k);
    this.aimBeam.visible = this.aimChev.visible = fade > 0.01;
    const bh = Math.min(6.5, Math.max(2, dist * 0.1));   // short enough that the chevron stays below the crosshair
    this.aimBeam.scale.set(Math.min(2.6, Math.max(0.5, dist * 0.042)), bh, 1);
    this.aimBeam.rotation.y = Math.atan2(fromX - x, fromZ - z);
    this.aimMats.beam.opacity = fade * (0.85 + 0.15 * Math.sin(performance.now() / 160));
    // chevron sits on top of the beam and bobs gently
    this.aimChev.position.y = bh + 0.4 + Math.sin(performance.now() / 260) * 0.25 * (bh / 6);
    this.aimChev.scale.setScalar(0.045);
    this.aimMats.chev.opacity = fade;
    this.chevFade = fade;
    const ph = (performance.now() / 900) % 1;   // expanding pulse
    this.aimPulse.scale.setScalar(1 + ph * 0.7);
    this.aimMats.pulse.opacity = 0.65 * (1 - ph);
  }
}
