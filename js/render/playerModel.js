import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { clamp, lerp, angleLerp } from '../util.js';

// Procedural, slightly exaggerated football player. Model faces +z; feet at y=0. Units: yards.

const SKIN_TONES = ['#8a5636', '#6a3f26', '#c48c62', '#a36c49', '#e1b18c', '#4c2c1a', '#b67b55'];
const geoCache = new Map();
const matCache = new Map();
const G = (key, make) => { if (!geoCache.has(key)) geoCache.set(key, make()); return geoCache.get(key); };
const M = (color, r = 0.65, m = 0, extra = {}) => {
  const k = `${color}|${r}|${m}|${JSON.stringify(extra)}`;
  if (!matCache.has(k)) matCache.set(k, new THREE.MeshStandardMaterial({ color, roughness: r, metalness: m, ...extra }));
  return matCache.get(k);
};

function numberTexture(num, team) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.font = '900 200px "Arial Black", "Helvetica Neue", Impact, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  g.lineWidth = 18;
  g.strokeStyle = team.numberTrim;
  g.strokeText(String(num), 128, 140);
  g.fillStyle = team.numbers;
  g.fillText(String(num), 128, 140);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function mesh(geo, mat, shadow = true) {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = shadow;
  m.receiveShadow = false;
  return m;
}

export function createPlayerModel(team, number, role) {
  const lineman = ['C', 'LG', 'RG', 'LT', 'RT', 'DT', 'DE'].includes(role);
  const bulk = lineman ? 1.24 : (role === 'TE' || role === 'LB') ? 1.1 : (role === 'RB' ? 1.05 : 1.0);
  const skin = SKIN_TONES[(number * 7 + role.length) % SKIN_TONES.length];

  const jerseyM = M(team.jersey, 0.7);
  const pantsM = M(team.pants, 0.55, 0.05);
  const skinM = M(skin, 0.75);
  const sockM = M(team.socks, 0.8);
  const gloveM = M(team.gloves, 0.6);
  const cleatM = M('#121316', 0.5);
  const helmetM = M(team.helmet, 0.22, 0.25);
  const stripeM = M(team.helmetStripe, 0.3, 0.1);
  const maskM = M(team.facemask, 0.4, 0.6);

  const root = new THREE.Group();
  const body = new THREE.Group(); root.add(body);
  const hips = new THREE.Group(); hips.position.y = 0.95; body.add(hips);

  // pelvis
  hips.add(mesh(G(`pelvis${bulk}`, () => new RoundedBoxGeometry(0.46 * bulk, 0.28, 0.32 * bulk, 2, 0.08)), pantsM));

  // torso (pivot at the waist)
  const torso = new THREE.Group(); torso.position.y = 0.1; hips.add(torso);
  const chest = mesh(G(`chest${bulk}`, () => new RoundedBoxGeometry(0.58 * bulk, 0.6, 0.36 * bulk, 3, 0.12)), jerseyM);
  chest.position.y = 0.3;
  torso.add(chest);
  const pads = mesh(G(`pads${bulk}`, () => new RoundedBoxGeometry(0.9 * bulk, 0.22, 0.5 * bulk, 3, 0.1)), jerseyM);
  pads.position.y = 0.6;
  torso.add(pads);
  for (const s of [-1, 1]) {
    const cap = mesh(G(`cap${bulk}`, () => new THREE.SphereGeometry(0.16 * bulk, 14, 10)), jerseyM);
    cap.position.set(s * 0.39 * bulk, 0.58, 0);
    cap.scale.set(1, 0.85, 1.05);
    torso.add(cap);
  }
  // jersey numbers (back + front) and small TV numbers on the shoulder caps
  const numTex = numberTexture(number, team);
  const numMat = new THREE.MeshStandardMaterial({ map: numTex, transparent: true, alphaTest: 0.3, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -1 });
  const numGeo = G(`num${bulk}`, () => new THREE.PlaneGeometry(0.46 * bulk, 0.46 * bulk));
  const back = new THREE.Mesh(numGeo, numMat);
  back.position.set(0, 0.36, -0.18 * bulk - 0.012);
  back.rotation.y = Math.PI;
  torso.add(back);
  const backHi = new THREE.Mesh(G(`numPad${bulk}`, () => new THREE.PlaneGeometry(0.5 * bulk, 0.26 * bulk)), numMat);
  backHi.visible = false;
  const front = new THREE.Mesh(numGeo, numMat);
  front.position.set(0, 0.33, 0.18 * bulk + 0.012);
  torso.add(front);
  // a little number on the back of the shoulder pads too, for readability from behind
  const padNum = new THREE.Mesh(G(`padnum${bulk}`, () => new THREE.PlaneGeometry(0.3 * bulk, 0.3 * bulk)), numMat);
  padNum.position.set(0, 0.6, -0.25 * bulk - 0.012);
  padNum.rotation.y = Math.PI;
  padNum.visible = false;
  torso.add(padNum);

  // neck + head
  const neck = mesh(G('neck', () => new THREE.CylinderGeometry(0.085, 0.1, 0.16, 10)), skinM);
  neck.position.y = 0.76;
  torso.add(neck);
  const head = new THREE.Group(); head.position.y = 0.92; torso.add(head);
  const R = 0.2;
  const face = mesh(G('face', () => new THREE.SphereGeometry(0.14, 14, 10)), skinM, false);
  face.position.set(0, -0.02, 0.05);
  face.scale.set(0.95, 1.05, 1);
  head.add(face);
  const shellTop = mesh(G('shellTop', () => new THREE.SphereGeometry(R, 24, 12, 0, Math.PI * 2, 0, 1.25)), helmetM);
  const shellLow = mesh(G('shellLow', () => new THREE.SphereGeometry(R, 24, 10, Math.PI / 2 + 0.8, Math.PI * 2 - 1.6, 1.25, 0.95)), helmetM);
  for (const s of [shellTop, shellLow]) { s.scale.set(1, 1, 1.12); head.add(s); }
  shellLow.material = helmetM;
  const inner = mesh(G('shellIn', () => new THREE.SphereGeometry(R * 0.97, 18, 10, 0, Math.PI * 2, 0, 2.2)), M('#111317', 0.9, 0, { side: THREE.BackSide }), false);
  inner.scale.set(1, 1, 1.12);
  head.add(inner);
  const stripe = mesh(G('stripe', () => new THREE.TorusGeometry(R + 0.004, 0.022, 6, 28, Math.PI)), stripeM, false);
  stripe.rotation.y = Math.PI / 2;
  stripe.scale.set(1.12, 1, 1);
  head.add(stripe);
  // facemask: horizontal bars wrapping the front + a center bar
  for (const [y, rr] of [[-0.03, 0.215], [-0.1, 0.2]]) {
    const bar = mesh(G(`mask${y}`, () => new THREE.TorusGeometry(rr, 0.013, 6, 18, Math.PI * 0.8)), maskM, false);
    bar.rotation.x = Math.PI / 2;
    bar.rotation.z = Math.PI / 2 - Math.PI * 0.4;
    bar.position.set(0, y, 0.03);
    bar.scale.set(1, 1.18, 1);
    head.add(bar);
  }
  const cbar = mesh(G('cbar', () => new THREE.CylinderGeometry(0.012, 0.012, 0.16, 6)), maskM, false);
  cbar.position.set(0, -0.06, R * 1.12 + 0.05);
  head.add(cbar);
  for (const s of [-1, 1]) {
    const ear = mesh(G('ear', () => new THREE.CylinderGeometry(0.045, 0.045, 0.02, 12)), stripeM, false);
    ear.rotation.z = Math.PI / 2;
    ear.position.set(s * (R + 0.003), -0.03, 0.0);
    head.add(ear);
  }

  // arms
  const makeArm = (s) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(s * 0.4 * bulk, 0.56, 0);
    torso.add(shoulder);
    const sleeve = mesh(G(`sleeve${bulk}`, () => new THREE.CapsuleGeometry(0.095 * bulk, 0.12, 4, 10)), jerseyM);
    sleeve.position.y = -0.1;
    shoulder.add(sleeve);
    const upper = mesh(G(`upper${bulk}`, () => new THREE.CapsuleGeometry(0.075 * bulk, 0.16, 4, 10)), skinM);
    upper.position.y = -0.2;
    shoulder.add(upper);
    const elbow = new THREE.Group();
    elbow.position.y = -0.31;
    shoulder.add(elbow);
    const fore = mesh(G(`fore${bulk}`, () => new THREE.CapsuleGeometry(0.068 * bulk, 0.18, 4, 10)), skinM);
    fore.position.y = -0.13;
    elbow.add(fore);
    const band = mesh(G('band', () => new THREE.CylinderGeometry(0.075, 0.075, 0.06, 10)), M('#f4f4f4', 0.8), false);
    band.position.y = -0.24;
    elbow.add(band);
    const hand = mesh(G('glove', () => new RoundedBoxGeometry(0.11, 0.14, 0.07, 2, 0.03)), gloveM);
    hand.position.y = -0.33;
    elbow.add(hand);
    return { shoulder, elbow, hand };
  };
  const armL = makeArm(-1), armR = makeArm(1);

  // legs
  const makeLeg = (s) => {
    const hip = new THREE.Group();
    hip.position.set(s * 0.13 * bulk, -0.06, 0);
    hips.add(hip);
    const thigh = mesh(G(`thigh${bulk}`, () => new THREE.CapsuleGeometry(0.12 * bulk, 0.24, 4, 10)), pantsM);
    thigh.position.y = -0.2;
    hip.add(thigh);
    const knee = new THREE.Group();
    knee.position.y = -0.44;
    hip.add(knee);
    const kneePad = mesh(G('kneepad', () => new THREE.SphereGeometry(0.1, 10, 8)), pantsM, false);
    kneePad.position.set(0, 0.0, 0.03);
    knee.add(kneePad);
    const shin = mesh(G(`shin${bulk}`, () => new THREE.CapsuleGeometry(0.08 * bulk, 0.26, 4, 10)), sockM);
    shin.position.y = -0.2;
    knee.add(shin);
    const cleat = mesh(G('cleat', () => new RoundedBoxGeometry(0.14, 0.08, 0.3, 2, 0.03)), cleatM);
    cleat.position.set(0, -0.42, 0.05);
    knee.add(cleat);
    return { hip, knee, cleat };
  };
  const legL = makeLeg(-1), legR = makeLeg(1);

  root.userData.rig = { body, hips, torso, head, armL, armR, legL, legR, bulk };
  return root;
}

// ---------- procedural animation ----------
// pose: 'stance3' | 'stance2' | 'stanceQB' | 'run' | 'block' | 'reach' | 'carry' | 'down' | 'celebrate' | 'idle'
const tmp = {};
export function animatePlayer(p, dt) {
  const rig = p.model.userData.rig;
  const a = p.anim;
  const speed = Math.hypot(p.vx, p.vz);
  const amp = clamp(speed / 8, 0, 1);
  a.phase += dt * speed * (Math.PI * 2 / 2.3);
  const ph = a.phase;
  const k = clamp(dt * 12, 0, 1);

  // targets
  let bodyY = 0, bodyRX = 0, torsoX = 0;
  let hipL = 0, hipR = 0, kneeL = 0, kneeR = 0;
  let shL = 0, shR = 0, elL = -0.25, elR = -0.25, shLz = 0.08, shRz = -0.08;
  const run = () => {
    hipL = Math.sin(ph) * 0.95 * amp; hipR = -hipL;
    kneeL = (0.2 + Math.max(0, Math.sin(ph + 1.6)) * 1.4) * amp;
    kneeR = (0.2 + Math.max(0, Math.sin(ph + 1.6 + Math.PI)) * 1.4) * amp;
    shL = -Math.sin(ph) * 0.9 * amp; shR = -shL;
    elL = -0.4 - 1.0 * amp; elR = elL;
    torsoX = 0.22 * amp;
    bodyY = Math.abs(Math.sin(ph)) * 0.06 * amp - 0.03 * amp;
  };

  switch (a.pose) {
    case 'stance3':
      bodyY = -0.36; torsoX = 1.12;
      hipL = -1.45; hipR = -1.15; kneeL = 2.0; kneeR = 1.6;
      shR = -1.05; elR = 0; shL = -0.55; elL = -0.6; shLz = 0.25;
      break;
    case 'stance2':
      bodyY = -0.13; torsoX = 0.42; hipL = -0.55; hipR = -0.35; kneeL = 0.95; kneeR = 0.7;
      shL = -0.35; shR = -0.35; elL = -0.7; elR = -0.7;
      if (speed > 0.6) run();
      break;
    case 'block':
      run();
      bodyY -= 0.12; torsoX = 0.55;
      shL = -1.45; shR = -1.45; elL = -0.25; elR = -0.25; shLz = 0.2; shRz = -0.2;
      hipL = hipL * 0.5 - 0.35; hipR = hipR * 0.5 - 0.35;
      kneeL = Math.max(kneeL, 0.6); kneeR = Math.max(kneeR, 0.6);
      break;
    case 'reach':
      run();
      shL = -2.75; shR = -2.75; elL = -0.15; elR = -0.15; shLz = 0.15; shRz = -0.15;
      torsoX = 0.05;
      break;
    case 'carry':
      run();
      shR = -0.25; elR = -1.9; shRz = -0.25;
      break;
    case 'celebrate':
      bodyY = Math.abs(Math.sin(a.t * 6)) * 0.28;
      shL = -2.9; shR = -2.9; elL = -0.2; elR = -0.2; shLz = 0.35; shRz = -0.35;
      hipL = -0.2; hipR = -0.2; kneeL = 0.3; kneeR = 0.3;
      break;
    case 'down':
      bodyRX = a.fallDir * 1.48; bodyY = 0.24;
      shL = -2.4; shR = -2.4; hipL = 0.1; hipR = -0.1; kneeL = 0.3; kneeR = 0.2;
      break;
    case 'idle':
    default:
      if (speed > 0.3) run();
      else { shLz = 0.12; shRz = -0.12; elL = -0.35; elR = -0.35; }
  }
  a.t += dt;

  rig.body.position.y = lerp(rig.body.position.y, bodyY, k);
  rig.body.rotation.x = lerp(rig.body.rotation.x, bodyRX, a.pose === 'down' ? clamp(dt * 7, 0, 1) : k);
  rig.torso.rotation.x = lerp(rig.torso.rotation.x, torsoX, k);
  rig.legL.hip.rotation.x = lerp(rig.legL.hip.rotation.x, hipL, k);
  rig.legR.hip.rotation.x = lerp(rig.legR.hip.rotation.x, hipR, k);
  rig.legL.knee.rotation.x = lerp(rig.legL.knee.rotation.x, kneeL, k);
  rig.legR.knee.rotation.x = lerp(rig.legR.knee.rotation.x, kneeR, k);
  rig.armL.shoulder.rotation.x = lerp(rig.armL.shoulder.rotation.x, shL, k);
  rig.armR.shoulder.rotation.x = lerp(rig.armR.shoulder.rotation.x, shR, k);
  rig.armL.shoulder.rotation.z = lerp(rig.armL.shoulder.rotation.z, -shLz, k);
  rig.armR.shoulder.rotation.z = lerp(rig.armR.shoulder.rotation.z, -shRz, k);
  rig.armL.elbow.rotation.x = lerp(rig.armL.elbow.rotation.x, elL, k);
  rig.armR.elbow.rotation.x = lerp(rig.armR.elbow.rotation.x, elR, k);

  // head tracks the ball / QB a little
  if (a.lookYaw !== undefined) rig.head.rotation.y = lerp(rig.head.rotation.y, clamp(a.lookYaw, -1, 1), k);

  p.model.position.set(p.x, p.y || 0, p.z);
  p.model.rotation.y = angleLerp(p.model.rotation.y, p.face, clamp(dt * 10, 0, 1));
}

// world position of the right hand (for carrying the ball)
const _v = new THREE.Vector3();
export function handWorldPos(p, out) {
  p.model.userData.rig.armR.hand.getWorldPosition(out || _v);
  return out || _v;
}
