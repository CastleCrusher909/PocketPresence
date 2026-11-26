import { FIELD } from '../config.js';
import { clamp, weighted, rand } from '../util.js';

const HW = FIELD.halfWidth;

// Route tree. Points are [out, down] in yards relative to the receiver's alignment.
// "out" is toward the receiver's own sideline; negative = toward the middle. "down" = downfield.
export const ROUTES = {
  go:       { name: 'Go',       pts: [[0.4, 4], [0.8, 50]] },
  seam:     { name: 'Seam',     pts: [[0, 4], [0, 50]] },
  fade:     { name: 'Fade',     pts: [[1.6, 3], [3, 12], [3.4, 50]] },
  slant:    { name: 'Slant',    pts: [[0, 2.2], [-4.5, 6.5], [-18, 19]] },
  out:      { name: 'Out',      pts: [[0, 9], [0.6, 10], [16, 10.4]] },
  dig:      { name: 'Dig',      pts: [[0, 11], [-0.6, 12], [-26, 12.6]] },
  in:       { name: 'In',       pts: [[0, 7], [-0.6, 8], [-24, 8.5]] },
  curl:     { name: 'Curl',     pts: [[0, 11.5], [-1.2, 9.6]], settle: true },
  comeback: { name: 'Comeback', pts: [[0, 14], [2.2, 11.6]], settle: true },
  hitch:    { name: 'Hitch',    pts: [[0, 5.5], [-0.3, 4.6]], settle: true },
  stick:    { name: 'Stick',    pts: [[0, 5.5], [-1.4, 5.7]], settle: true },
  spot:     { name: 'Spot',     pts: [[-1.5, 4.5], [-2.6, 6]], settle: true },
  post:     { name: 'Post',     pts: [[0, 11], [-1, 12.5], [-11, 26], [-15, 48]] },
  corner:   { name: 'Corner',   pts: [[0, 10], [1, 11.5], [9, 20], [13, 32]] },
  sail:     { name: 'Sail',     pts: [[0, 7], [1, 9], [6, 15], [16, 18.5]] },
  flat:     { name: 'Flat',     pts: [[1.2, 1.2], [5, 2.8], [13, 3.6], [17, 3.8]] },
  whip:     { name: 'Whip',     pts: [[-2, 3.5], [-2.6, 4.6], [2, 4.4], [16, 4.6]] },
  drag:     { name: 'Drag',     pts: [[0, 1.5], [-5, 3.2], [-34, 3.8]] },
  shallow:  { name: 'Shallow',  pts: [[0, 3], [-6, 5.6], [-34, 6.2]] },
  over:     { name: 'Over',     pts: [[0, 4], [-4, 10], [-16, 16], [-36, 18]] },
  wheel:    { name: 'Wheel',    pts: [[3, 1.5], [7, 3], [9, 9], [9.5, 50]] },
  angle:    { name: 'Angle',    pts: [[2.5, 1.5], [1.2, 4], [-6, 7], [-22, 8]] },
  outUp:    { name: 'Out & Up', pts: [[0, 6], [2.6, 6.3], [3.6, 7.4], [4, 50]] },
  sluggo:   { name: 'Sluggo',   pts: [[0, 2.5], [-2.6, 4.8], [-2.4, 8], [-2, 50]] },
  stalk:    { name: 'Stalk',    pts: [[0, 3], [0, 4]], settle: true },
  block:    { name: 'Block' },
};

export const FORMATIONS = [
  { id: 'gun', name: 'Gun Doubles' },
  { id: 'under', name: 'Under Center' },
  { id: 'pistol', name: 'Pistol' },
  { id: 'trips', name: 'Gun Trips Rt' },
  { id: 'bunch', name: 'Gun Bunch Rt' },
  { id: 'empty', name: 'Gun Empty' },
];

// Madden-style play-call tree: category -> sub-category -> plays.
export const PLAY_CATEGORIES = [
  { id: 'run', name: 'RUN', subs: [{ id: 'inside', name: 'Inside Run' }, { id: 'outside', name: 'Outside Run' }, { id: 'qb', name: 'QB Run' }] },
  { id: 'pass', name: 'PASS', subs: [{ id: 'quick', name: 'Quick Pass' }, { id: 'short', name: 'Short Pass' }, { id: 'deep', name: 'Deep Pass' }] },
  { id: 'pa', name: 'PLAY ACTION', subs: [{ id: 'short', name: 'PA Short' }, { id: 'deep', name: 'PA Deep' }] },
  { id: 'st', name: 'SPECIAL TEAMS', subs: [{ id: 'kick', name: 'Kicking' }, { id: 'clock', name: 'Clock' }] },
];

const P = (cat, sub, id, name, form, routes, tip, rbSide) => ({ cat, sub, id, name, form, routes, tip, rbSide });
const RUN = (sub, id, name, form, type, side, tip) => ({ cat: 'run', sub, id, name, form, routes: {}, run: { type, side }, tip });
const PA = (sub, id, name, form, routes, tip) => ({ ...P('pa', sub, id, name, form, routes, tip), pa: true });
export const PLAYS = [
  // ---------------- RUN ----------------
  RUN('inside', 'inside-zone', 'Inside Zone', 'under', 'inside', 1, 'Hand off and watch the back find a crease.'),
  RUN('inside', 'hb-dive', 'HB Dive', 'pistol', 'inside', -1, 'Quick hitter straight downhill.'),
  RUN('inside', 'gun-zone', 'Gun Inside Zone', 'gun', 'inside', -1, 'Zone run from the shotgun.'),
  RUN('inside', 'trips-iz', 'Trips Inside Zone', 'trips', 'inside', 1, 'Spread them out, then run inside.'),
  RUN('outside', 'stretch-rt', 'Stretch Right', 'under', 'outside', 1, 'Get to the edge, then cut upfield.'),
  RUN('outside', 'stretch-lt', 'Stretch Left', 'under', 'outside', -1, 'Get to the edge, then cut upfield.'),
  RUN('outside', 'pistol-sweep', 'Pistol Sweep', 'pistol', 'outside', 1, 'Outside run to the tight end side.'),
  RUN('outside', 'gun-stretch', 'Gun Stretch', 'gun', 'outside', -1, 'Outside zone from the gun.'),
  RUN('outside', 'bunch-toss', 'Bunch Sweep', 'bunch', 'outside', 1, 'The bunch receivers block the edge.'),
  RUN('qb', 'qb-sneak', 'QB Sneak', 'under', 'qb', 1, 'You keep it. Push straight ahead behind the center (W).'),
  RUN('qb', 'qb-draw', 'QB Draw', 'gun', 'qb', 1, 'Line pass-sets, then you run it up the middle.'),
  RUN('qb', 'empty-draw', 'Empty QB Draw', 'empty', 'qb', 1, 'Five wide spreads the box. Run it yourself.'),
  // ---------------- PASS: quick ----------------
  P('pass', 'quick', 'slant-flat', 'Slant Flat', 'gun', { X: 'slant', H: 'flat', Z: 'slant', Y: 'shallow', RB: 'block' }, 'Quick throw. Hit the slant before the linebacker gets under it.'),
  P('pass', 'quick', 'stick', 'Stick', 'gun', { X: 'fade', H: 'stick', Z: 'slant', Y: 'flat', RB: 'block' }, 'Read the flat defender: if he widens, hit the stick.'),
  P('pass', 'quick', 'snag', 'Snag', 'trips', { X: 'slant', Y: 'flat', H: 'spot', Z: 'corner', RB: 'block' }, 'Triangle read: corner, spot, flat.'),
  P('pass', 'quick', 'trips-slants', 'Trips Slants', 'trips', { X: 'slant', Y: 'slant', H: 'slant', Z: 'slant', RB: 'flat' }, 'Hot answer against the blitz.', -1),
  P('pass', 'quick', 'bunch-drag', 'Bunch Drag', 'bunch', { X: 'go', Z: 'hitch', H: 'out', Y: 'drag', RB: 'flat' }, 'The drag runs away from traffic.', -1),
  P('pass', 'quick', 'bunch-spot', 'Bunch Spot', 'bunch', { X: 'slant', Z: 'spot', H: 'flat', Y: 'corner', RB: 'block' }, 'Snag from a bunch: high-low the corner.'),
  P('pass', 'quick', 'empty-quick', 'Empty Quick', 'empty', { X: 'slant', RB: 'whip', Y: 'stick', H: 'flat', Z: 'slant' }, 'Five out, ball out fast. No one stays in to block.'),
  // ---------------- PASS: short ----------------
  P('pass', 'short', 'curl-flat', 'Curl Flats', 'under', { X: 'curl', H: 'flat', Z: 'curl', Y: 'flat', RB: 'block' }, 'High-low the flat defender: if he sits, throw the flat.'),
  P('pass', 'short', 'smash', 'Smash', 'gun', { X: 'hitch', H: 'corner', Z: 'hitch', Y: 'corner', RB: 'flat' }, 'Beats Cover 2: the corner sits on the hitch, so throw the corner.', 1),
  P('pass', 'short', 'mesh', 'Mesh', 'gun', { X: 'go', H: 'drag', Z: 'comeback', Y: 'shallow', RB: 'wheel' }, 'Crossers rub off each other. Great against man coverage.', 1),
  P('pass', 'short', 'double-outs', 'Double Outs', 'under', { X: 'out', H: 'in', Z: 'out', Y: 'seam', RB: 'block' }, 'Throw the out before the break. Lead him to the sideline.'),
  P('pass', 'short', 'drive', 'Drive', 'under', { X: 'go', H: 'shallow', Z: 'dig', Y: 'flat', RB: 'block' }, 'Shallow underneath, dig over the top.'),
  P('pass', 'short', 'levels', 'Levels', 'pistol', { X: 'dig', H: 'in', Z: 'go', Y: 'shallow', RB: 'angle' }, 'Three in-breakers at different depths.', 1),
  P('pass', 'short', 'choice', 'Choice', 'trips', { X: 'dig', Y: 'block', H: 'whip', Z: 'fade', RB: 'angle' }, 'The slot fakes in, then whips out.', 1),
  P('pass', 'short', 'bunch-corner', 'Bunch Corner', 'bunch', { X: 'dig', Z: 'corner', H: 'flat', Y: 'in', RB: 'block' }, 'Bunch releases create natural rubs vs. man.'),
  P('pass', 'short', 'empty-outs', 'Empty Outs', 'empty', { X: 'comeback', RB: 'out', Y: 'stick', H: 'out', Z: 'outUp' }, 'Attack the sidelines.'),
  P('pass', 'short', 'empty-cross', 'Empty Cross', 'empty', { X: 'post', RB: 'shallow', Y: 'over', H: 'drag', Z: 'comeback' }, 'Crossers in both directions. Tough on man.'),
  // ---------------- PASS: deep ----------------
  P('pass', 'deep', 'four-verts', 'Four Verticals', 'gun', { X: 'go', H: 'seam', Z: 'go', Y: 'seam', RB: 'block' }, 'Look the safety off, then throw the seam away from him.'),
  P('pass', 'deep', 'sluggo-seam', 'Sluggo Seam', 'gun', { X: 'sluggo', H: 'seam', Z: 'outUp', Y: 'block', RB: 'block' }, 'Double moves. Pump fake (right click) to sell them.'),
  P('pass', 'deep', 'hitch-seam', 'Hitch Seam', 'under', { X: 'hitch', H: 'seam', Z: 'hitch', Y: 'seam', RB: 'flat' }, 'Hitches vs. off coverage, seams vs. two-high.', -1),
  P('pass', 'deep', 'flood', 'Flood', 'pistol', { X: 'post', H: 'over', Z: 'go', Y: 'sail', RB: 'flat' }, 'Three levels to the right: go, sail, flat.', 1),
  P('pass', 'deep', 'dagger', 'Dagger', 'pistol', { X: 'dig', H: 'seam', Z: 'curl', Y: 'block', RB: 'block' }, 'The seam clears the safety; the dig comes open behind it.'),
  P('pass', 'deep', 'y-cross', 'Y Cross', 'pistol', { X: 'post', H: 'flat', Z: 'comeback', Y: 'over', RB: 'block' }, 'The tight end crosses deep. Great on 3rd and long.'),
  P('pass', 'deep', 'trips-flood', 'Trips Flood', 'trips', { X: 'post', Y: 'flat', H: 'sail', Z: 'go', RB: 'block' }, 'Overload one side. The sail usually pops open.'),
  P('pass', 'deep', 'trips-verts', 'Trips Verts', 'trips', { X: 'go', Y: 'seam', H: 'seam', Z: 'go', RB: 'flat' }, 'Four deep against three deep defenders.', -1),
  P('pass', 'deep', 'bunch-verts', 'Bunch Verts', 'bunch', { X: 'fade', Z: 'seam', H: 'go', Y: 'post', RB: 'block' }, 'Stack release, then everyone goes deep.'),
  P('pass', 'deep', 'empty-verts', 'Empty Verts', 'empty', { X: 'go', RB: 'seam', Y: 'seam', H: 'seam', Z: 'go' }, 'Spread them thin and find the open seam.'),
  // ---------------- PLAY ACTION ----------------
  PA('short', 'pa-flat', 'PA Flat', 'under', { X: 'comeback', H: 'flat', Z: 'in', Y: 'shallow', RB: 'block' }, 'Linebackers bite on the fake; the shallow and flat open up.'),
  PA('short', 'pa-slants', 'PA Slants', 'pistol', { X: 'slant', H: 'slant', Z: 'curl', Y: 'flat', RB: 'block' }, 'Fake freezes the backers, slant opens behind them.'),
  PA('short', 'pa-drag', 'PA Drag', 'under', { X: 'dig', H: 'drag', Z: 'go', Y: 'flat', RB: 'block' }, 'Sell the run, hit the drag underneath.'),
  PA('deep', 'deep-shot', 'PA Deep Shot', 'under', { X: 'post', H: 'go', Z: 'corner', Y: 'block', RB: 'block' }, 'Seven-man protection. Let it rip.'),
  PA('deep', 'post-dig', 'PA Post Dig', 'under', { X: 'post', H: 'out', Z: 'dig', Y: 'block', RB: 'block' }, 'Safety bites on the fake; the post is behind him.'),
  PA('deep', 'pa-cross', 'PA Crossers', 'under', { X: 'post', H: 'over', Z: 'dig', Y: 'flat', RB: 'block' }, 'Deep crosser runs into the vacated middle.'),
  PA('deep', 'pa-seams', 'PA Seams', 'pistol', { X: 'go', H: 'seam', Z: 'curl', Y: 'seam', RB: 'block' }, 'Linebackers step up, seams run right past them.'),
  // ---------------- SPECIAL: clock ----------------
  { cat: 'st', sub: 'clock', id: 'kneel', name: 'QB Kneel', form: 'under', routes: {}, special: 'kneel', tip: 'Take a knee: lose a yard, keep the clock running.' },
  { cat: 'st', sub: 'clock', id: 'spike', name: 'Spike', form: 'under', routes: {}, special: 'spike', tip: 'Spike it to stop the clock. Costs a down.' },
];

// Offensive personnel: label -> roster info.
export const OFFENSE_ROSTER = [
  { key: 'QB', role: 'QB', arche: 'QB', num: 7 },
  { key: 'C', role: 'C', arche: 'OL', num: 65 },
  { key: 'LG', role: 'LG', arche: 'OL', num: 71 },
  { key: 'RG', role: 'RG', arche: 'OL', num: 72 },
  { key: 'LT', role: 'LT', arche: 'OL', num: 78 },
  { key: 'RT', role: 'RT', arche: 'OL', num: 77 },
  { key: 'Y', role: 'TE', arche: 'TE', num: 87 },
  { key: 'X', role: 'WR', arche: 'WR', num: 11 },
  { key: 'Z', role: 'WR', arche: 'WR', num: 3 },
  { key: 'H', role: 'WR', arche: 'WR', num: 13 },
  { key: 'RB', role: 'RB', arche: 'RB', num: 28 },
];

export const DEFENSE_ROSTER = [
  { key: 'DE_L', role: 'DE', arche: 'DE', num: 94 },
  { key: 'DT_L', role: 'DT', arche: 'DT', num: 99 },
  { key: 'DT_R', role: 'DT', arche: 'DT', num: 92 },
  { key: 'DE_R', role: 'DE', arche: 'DE', num: 90 },
  { key: 'WLB', role: 'LB', arche: 'LB', num: 54 },
  { key: 'MLB', role: 'LB', arche: 'LB', num: 52 },
  { key: 'SLB', role: 'LB', arche: 'LB', num: 56 },
  { key: 'CB_L', role: 'CB', arche: 'CB', num: 24 },
  { key: 'CB_R', role: 'CB', arche: 'CB', num: 21 },
  { key: 'FS', role: 'S', arche: 'S', num: 31 },
  { key: 'SS', role: 'S', arche: 'S', num: 33 },
];

export const RECEIVER_LABELS = { X: 'WR', Z: 'WR', H: 'SLOT', Y: 'TE', RB: 'RB' };

// QB depth behind the line for each formation.
export const QB_DEPTH = { gun: 5, under: 1.15, pistol: 3.8, trips: 5, bunch: 5, empty: 5 };

// Offensive alignment. bx = ball x, z0 = line of scrimmage z.
export function offenseFormation(form, bx, z0) {
  const lin = z0 + 0.75;
  const xX = clamp(Math.min(bx - 11, -17.5), -HW + 3.2, 0);
  const xZ = clamp(Math.max(bx + 11, 17.5), 0, HW - 3.2);
  const S = 'stance2';
  const P = {
    C: { x: bx, z: z0 + 0.5, stance: 'stance3' },
    LG: { x: bx - 1.45, z: lin, stance: 'stance3' },
    RG: { x: bx + 1.45, z: lin, stance: 'stance3' },
    LT: { x: bx - 2.9, z: lin + 0.15, stance: 'stance3' },
    RT: { x: bx + 2.9, z: lin + 0.15, stance: 'stance3' },
    Y: { x: bx + 4.4, z: lin, stance: 'stance3' },
    X: { x: xX, z: z0 + 0.7, stance: S },
    Z: { x: xZ, z: z0 + 1.5, stance: S },
    H: { x: (xX + bx - 2.9) / 2, z: z0 + 1.5, stance: S },
  };
  const qd = QB_DEPTH[form] ?? 5;
  P.QB = { x: bx, z: z0 + qd, stance: 'idle' };
  P.RB = { x: bx + 1.5, z: z0 + 5.2, stance: S };
  switch (form) {
    case 'under': P.RB = { x: bx, z: z0 + 6.8, stance: S }; break;
    case 'pistol': P.RB = { x: bx, z: z0 + 6.6, stance: S }; break;
    case 'trips':
      P.H = { x: (bx + 4.4 + xZ) / 2, z: z0 + 1.5, stance: S };
      P.RB = { x: bx - 1.5, z: z0 + 5.2, stance: S };
      break;
    case 'bunch': {
      const bxc = Math.min(bx + 8.5, HW - 6);
      P.Z = { x: bxc, z: z0 + 0.7, stance: S };          // point man, on the line
      P.Y = { x: bxc - 1.5, z: z0 + 1.7, stance: S };    // inside, off the ball
      P.H = { x: bxc + 1.5, z: z0 + 1.7, stance: S };    // outside, off the ball
      P.RB = { x: bx - 1.5, z: z0 + 5.2, stance: S };
      break;
    }
    case 'empty':
      P.RB = { x: (xX + bx - 2.9) / 2, z: z0 + 1.5, stance: S };  // RB split into the left slot
      P.H = { x: (bx + 4.4 + xZ) / 2, z: z0 + 1.5, stance: S };
      break;
  }
  return P;
}

// Build world-space waypoints for a receiver's route.
export function buildRoute(routeName, sx, sz, bx, rbSide = 1, key = '') {
  const def = ROUTES[routeName];
  if (!def || !def.pts) return null;
  let outSign = sx < bx - 0.5 ? -1 : sx > bx + 0.5 ? 1 : rbSide;
  // a back lined up in the backfield releases to the play's chosen side
  if (key === 'RB' && Math.abs(sx - bx) < 3) outSign = rbSide;
  const pts = def.pts.map(([o, d]) => [
    clamp(sx + o * outSign, -HW + 1.0, HW - 1.0),
    Math.max(sz - d, -59),
  ]);
  return { pts, settle: !!def.settle };
}

// ---------- defense ----------
// Zones: x in field coords (or relative to ball when rel=true), d = depth past LOS, w = half width.
export const ZONES = {
  deepHalfL: { x: -11, d: 17, w: 14, deep: true },
  deepHalfR: { x: 11, d: 17, w: 14, deep: true },
  deep3L: { x: -17, d: 15, w: 9, deep: true },
  deep3M: { x: 0, d: 17, w: 9, deep: true, rel: 0.4 },
  deep3R: { x: 17, d: 15, w: 9, deep: true },
  deepMid: { x: 0, d: 16, w: 15, deep: true, rel: 0.4 },
  flatL: { x: -19, d: 4.5, w: 7 },
  flatR: { x: 19, d: 4.5, w: 7 },
  curlFlatL: { x: -15, d: 7, w: 8 },
  curlFlatR: { x: 15, d: 7, w: 8 },
  curlL: { x: -10, d: 9, w: 6 },
  curlR: { x: 10, d: 9, w: 6 },
  hookM: { x: 0, d: 8, w: 5, rel: 1 },
  hookL: { x: -5.5, d: 8, w: 5, rel: 1 },
  hookR: { x: 5.5, d: 8, w: 5, rel: 1 },
};

export const COVERAGES = {
  cover1: { name: 'Cover 1', shell: 1, a: { CB_L: { man: 'X' }, CB_R: { man: 'Z' }, WLB: { man: 'H' }, SS: { man: 'Y' }, MLB: { man: 'RB' }, SLB: { zone: 'hookR' }, FS: { zone: 'deepMid' } } },
  cover1rob: { name: 'Cover 1 Robber', shell: 1, a: { CB_L: { man: 'X' }, CB_R: { man: 'Z' }, WLB: { man: 'H' }, SLB: { man: 'Y' }, MLB: { man: 'RB' }, SS: { zone: 'hookM' }, FS: { zone: 'deepMid' } } },
  cover2: { name: 'Cover 2', shell: 2, a: { CB_L: { zone: 'flatL' }, CB_R: { zone: 'flatR' }, FS: { zone: 'deepHalfL' }, SS: { zone: 'deepHalfR' }, WLB: { zone: 'curlL' }, MLB: { zone: 'hookM' }, SLB: { zone: 'curlR' } } },
  cover3: { name: 'Cover 3', shell: 1, a: { CB_L: { zone: 'deep3L' }, CB_R: { zone: 'deep3R' }, FS: { zone: 'deep3M' }, SS: { zone: 'curlFlatR' }, WLB: { zone: 'curlFlatL' }, MLB: { zone: 'hookM' }, SLB: { zone: 'hookR' } } },
  twoMan: { name: '2 Man', shell: 2, a: { CB_L: { man: 'X' }, CB_R: { man: 'Z' }, WLB: { man: 'H' }, SLB: { man: 'Y' }, MLB: { man: 'RB' }, FS: { zone: 'deepHalfL' }, SS: { zone: 'deepHalfR' } } },
  cover0: { name: 'Cover 0 Blitz', shell: 0, a: { CB_L: { man: 'X' }, CB_R: { man: 'Z' }, FS: { man: 'H' }, SS: { man: 'Y' }, SLB: { man: 'RB' }, WLB: { rush: true }, MLB: { rush: true } } },
  fireZone: { name: 'Fire Zone', shell: 1, a: { CB_L: { zone: 'deep3L' }, CB_R: { zone: 'deep3R' }, FS: { zone: 'deep3M' }, SS: { zone: 'curlFlatR' }, WLB: { rush: true }, MLB: { zone: 'hookM' }, SLB: { zone: 'curlFlatL' }, DE_R: { zone: 'hookR' } } },
};

export function chooseCoverage(down, toGo, yardLine) {
  const long = toGo >= 8, short = toGo <= 3;
  const redZone = yardLine >= 80;
  const w = [
    ['cover1', 16], ['cover1rob', 8], ['cover2', long ? 18 : 12], ['cover3', 20],
    ['twoMan', long ? 12 : 7], ['cover0', short || redZone ? 9 : 4], ['fireZone', down === 3 ? 10 : 6],
  ];
  return weighted(w);
}

// Pre-snap defensive alignment.
export function defenseAlignment(covKey, off, bx, z0) {
  const cov = COVERAGES[covKey];
  const A = {};
  A.DE_L = { x: bx - 3.9, z: z0 - 1.0, stance: 'stance3' };
  A.DT_L = { x: bx - 0.75, z: z0 - 0.95, stance: 'stance3' };
  A.DT_R = { x: bx + 2.05, z: z0 - 0.95, stance: 'stance3' };
  A.DE_R = { x: bx + 5.6, z: z0 - 1.0, stance: 'stance3' };
  A.WLB = { x: bx - 4.2, z: z0 - 4.6, stance: 'stance2' };
  A.MLB = { x: bx + 0.4, z: z0 - 4.9, stance: 'stance2' };
  A.SLB = { x: bx + 4.4, z: z0 - 4.6, stance: 'stance2' };
  const disguise = Math.random() < 0.35;
  const shell = disguise ? (cov.shell === 2 ? 1 : 2) : cov.shell;
  if (shell === 2) {
    A.FS = { x: -10.5 + bx * 0.3, z: z0 - 13, stance: 'stance2' };
    A.SS = { x: 10.5 + bx * 0.3, z: z0 - 13, stance: 'stance2' };
  } else if (shell === 1) {
    A.FS = { x: bx * 0.4, z: z0 - 14, stance: 'stance2' };
    A.SS = { x: off.Y.x + 1.5, z: z0 - 7.5, stance: 'stance2' };
  } else {
    A.FS = { x: off.H.x + 0.6, z: z0 - 6, stance: 'stance2' };
    A.SS = { x: off.Y.x + 1.0, z: z0 - 5.5, stance: 'stance2' };
  }
  const press = Math.random() < (covKey === 'cover0' ? 0.8 : 0.35);
  for (const [k, rec] of [['CB_L', 'X'], ['CB_R', 'Z']]) {
    const r = off[rec];
    const inside = Math.sign(bx - r.x) || 1;
    const asg = cov.a[k];
    let depth = press && asg.man ? 1.3 : asg.zone && ZONES[asg.zone].deep ? rand(6.5, 8) : rand(4.5, 6.5);
    if (asg.zone === 'flatL' || asg.zone === 'flatR') depth = rand(2.5, 4.5);
    A[k] = { x: r.x + inside * (asg.zone && asg.zone.startsWith('flat') ? -0.9 : 0.6), z: z0 - depth, stance: 'stance2', press: press && !!asg.man };
  }
  // linebackers / safeties lining up over man assignments or showing blitz
  for (const k of ['WLB', 'MLB', 'SLB', 'FS', 'SS', 'DE_R']) {
    const asg = cov.a[k];
    if (!asg) continue;
    // man defenders walk out over a receiver who is split away from the box
    if (asg.man && k !== 'DE_R') {
      const r = off[asg.man];
      const split = Math.abs(r.x - bx) > 5.5;
      if (split || ((k === 'WLB' || k === 'SLB') && asg.man !== 'RB')) {
        A[k] = { x: r.x + Math.sign(bx - r.x) * 0.9, z: z0 - (k === 'FS' || k === 'SS' ? 5 : 4.2), stance: 'stance2' };
      }
    }
    if (asg.rush && k !== 'DE_R') {
      A[k] = { x: A[k].x * 0.6 + bx * 0.4, z: z0 - (Math.random() < 0.5 ? 2.2 : 4.5), stance: 'stance2' };
    }
  }
  return { align: A, assign: cov.a, name: cov.name };
}
