import * as THREE from 'three';
import { TEAMS, FIELD } from '../config.js';

const HW = FIELD.halfWidth;      // 26.667
const PX = 19.2;                 // canvas pixels per yard

// Turf texture: mowed stripes, grain, end zones, midfield logo.
function makeTurfTexture(renderer) {
  const W = Math.round(HW * 2 * PX), H = Math.round(120 * PX);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const toY = (z) => (z + 60) * PX;

  // base stripes (5-yard mow pattern)
  for (let z = -50; z < 50; z += 5) {
    const i = Math.round((z + 50) / 5);
    g.fillStyle = i % 2 ? '#3f8a37' : '#4b9a40';
    g.fillRect(0, toY(z), W, 5 * PX + 1);
  }
  // end zones
  const ez = (z0, team) => {
    g.fillStyle = team.endzone;
    g.fillRect(0, toY(z0), W, 10 * PX);
  };
  ez(-60, TEAMS.away);
  ez(50, TEAMS.home);

  // grass grain
  const img = g.getImageData(0, 0, W, H);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * 22;
    const streak = Math.sin((i / 4 % W) * 0.9) * 3;
    d[i] = Math.max(0, Math.min(255, d[i] + n * 0.6 + streak));
    d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n + streak));
    d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n * 0.5));
  }
  g.putImageData(img, 0, 0);

  // end zone wordmarks
  const word = (text, zc, flip, color, trim) => {
    g.save();
    g.translate(W / 2, toY(zc));
    if (flip) g.rotate(Math.PI);
    g.font = `900 ${Math.round(6.2 * PX)}px "Arial Black", Impact, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 0.35 * PX;
    g.strokeStyle = trim;
    g.fillStyle = color;
    const sp = text.split('').join(String.fromCharCode(8202));
    g.strokeText(sp, 0, 0);
    g.fillText(sp, 0, 0);
    g.restore();
  };
  word(TEAMS.away.short, -55, false, '#ffffff', '#1b1b1b');
  word(TEAMS.home.short, 55, true, '#ffffff', TEAMS.home.accent);

  // midfield logo
  g.save();
  g.translate(W / 2, toY(0));
  g.globalAlpha = 0.92;
  g.fillStyle = TEAMS.home.jersey;
  g.beginPath(); g.arc(0, 0, 5.2 * PX, 0, Math.PI * 2); g.fill();
  g.lineWidth = 0.45 * PX; g.strokeStyle = '#ffffff'; g.stroke();
  g.lineWidth = 0.25 * PX; g.strokeStyle = TEAMS.home.accent;
  g.beginPath(); g.arc(0, 0, 4.5 * PX, 0, Math.PI * 2); g.stroke();
  // stylised hawk chevron
  g.fillStyle = '#ffffff';
  g.beginPath();
  g.moveTo(-3.4 * PX, -0.8 * PX); g.lineTo(0, -3.0 * PX); g.lineTo(3.4 * PX, -0.8 * PX);
  g.lineTo(2.2 * PX, -0.3 * PX); g.lineTo(0, -1.7 * PX); g.lineTo(-2.2 * PX, -0.3 * PX);
  g.closePath(); g.fill();
  g.font = `900 ${Math.round(2.6 * PX)}px "Arial Black", Impact, sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(TEAMS.home.abbr, 0, 1.3 * PX);
  g.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}

function numberTexture(label, arrow) {
  // arrow: 'left' | 'right' | null (position on canvas)
  const c = document.createElement('canvas');
  c.width = 512; c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff';
  g.font = '700 230px "Arial Narrow", "Helvetica Neue", Arial, sans-serif';
  g.textBaseline = 'middle';
  g.textAlign = 'center';
  const digits = label.split('');
  g.fillText(digits[0], 150, 140);
  g.fillText(digits[1], 362, 140);
  if (arrow) {
    g.beginPath();
    const x = arrow === 'left' ? 22 : 490, dir = arrow === 'left' ? -1 : 1;
    g.moveTo(x + dir * 18, 60);
    g.lineTo(x - dir * 18, 40);
    g.lineTo(x - dir * 18, 80);
    g.closePath();
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export function buildField(scene, renderer) {
  const group = new THREE.Group();
  scene.add(group);

  // surrounding turf (sidelines / team area)
  const surround = new THREE.Mesh(
    new THREE.PlaneGeometry(76, 146),
    new THREE.MeshStandardMaterial({ color: '#2f6e2a', roughness: 0.95 })
  );
  surround.rotation.x = -Math.PI / 2;
  surround.position.y = -0.01;
  surround.receiveShadow = true;
  group.add(surround);

  // concrete beyond the walls
  const concrete = new THREE.Mesh(
    new THREE.PlaneGeometry(600, 600),
    new THREE.MeshStandardMaterial({ color: '#2a2c31', roughness: 1 })
  );
  concrete.rotation.x = -Math.PI / 2;
  concrete.position.y = -0.05;
  group.add(concrete);

  // playing surface
  const turf = new THREE.Mesh(
    new THREE.PlaneGeometry(HW * 2, 120),
    new THREE.MeshStandardMaterial({ map: makeTurfTexture(renderer), roughness: 0.92, metalness: 0 })
  );
  turf.rotation.x = -Math.PI / 2;
  turf.receiveShadow = true;
  group.add(turf);

  // white lines as merged quads (crisp at any distance)
  const verts = [];
  const quad = (x0, z0, x1, z1) => {
    const y = 0.012;
    verts.push(x0, y, z0, x0, y, z1, x1, y, z1, x0, y, z0, x1, y, z1, x1, y, z0);
  };
  const LW = 0.111; // 4 inches
  for (let z = -45; z <= 45; z += 5) quad(-HW, z - LW / 2, HW, z + LW / 2);
  quad(-HW, -50 - 0.111, HW, -50 + 0.111);   // goal lines (8")
  quad(-HW, 50 - 0.111, HW, 50 + 0.111);
  // 6-ft white border around the field
  quad(-HW - 2, -62, -HW, 62);
  quad(HW, -62, HW + 2, 62);
  quad(-HW, -62, HW, -60);
  quad(-HW, 60, HW, 62);
  // hash marks every yard
  for (let y = 1; y < 100; y++) {
    if (y % 5 === 0) continue;
    const z = 50 - y;
    for (const s of [-1, 1]) {
      const hx = FIELD.hashX;
      quad(s > 0 ? hx : -hx - 0.667, z - LW / 2, s > 0 ? hx + 0.667 : -hx, z + LW / 2);
      const sx = HW - 0.333;
      quad(s > 0 ? sx - 0.667 : -sx, z - LW / 2, s > 0 ? sx : -sx + 0.667, z + LW / 2);
    }
  }
  // two-point / PAT marks
  quad(-0.5, -48 - LW / 2, 0.5, -48 + LW / 2);
  quad(-0.5, 48 - LW / 2, 0.5, 48 + LW / 2);

  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  lineGeo.computeVertexNormals();
  const lines = new THREE.Mesh(lineGeo, new THREE.MeshStandardMaterial({
    color: '#f4f6f2', roughness: 0.85, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
  lines.receiveShadow = true;
  group.add(lines);

  // yard numbers
  const numGeo = new THREE.PlaneGeometry(3.8, 1.9);
  numGeo.rotateX(-Math.PI / 2);
  const texCache = {};
  for (let Y = 10; Y <= 90; Y += 10) {
    const z = 50 - Y;
    const label = String(Math.min(Y, 100 - Y));
    for (const side of [-1, 1]) {
      // Text "right" runs +z on the right side, -z on the left side.
      let arrow = null;
      if (label !== '50') {
        const goalDir = z < 0 ? -1 : 1;            // direction (in z) of the nearer goal
        const textRightDir = side > 0 ? 1 : -1;
        arrow = goalDir === textRightDir ? 'right' : 'left';
      }
      const key = label + arrow;
      texCache[key] ||= numberTexture(label, arrow);
      const m = new THREE.Mesh(numGeo, new THREE.MeshStandardMaterial({
        map: texCache[key], transparent: true, roughness: 0.85, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
      }));
      m.position.set(side * (HW - 10), 0.013, z);
      m.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
      m.receiveShadow = true;
      group.add(m);
    }
  }

  // pylons at the corners of each end zone
  const pylonGeo = new THREE.BoxGeometry(0.13, 0.5, 0.13);
  const pylonMat = new THREE.MeshStandardMaterial({ color: '#ff7a00', emissive: '#4a1e00', roughness: 0.5 });
  for (const sx of [-1, 1]) for (const z of [-60, -50, 50, 60]) {
    const p = new THREE.Mesh(pylonGeo, pylonMat);
    p.position.set(sx * (HW + 0.1), 0.25, z);
    p.castShadow = true;
    group.add(p);
  }
  return group;
}
