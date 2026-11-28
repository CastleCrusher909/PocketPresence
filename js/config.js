// Central configuration. Units: 1 world unit = 1 yard. Offense always drives toward -z.
// x = across the field (+x is to the QB's right), y = up, z = along the field.

export const TEAMS = {
  home: {
    name: 'Harbor Hawks', short: 'HAWKS', abbr: 'HAW',
    jersey: '#18294b', numbers: '#ffffff', numberTrim: '#8fa6c4',
    pants: '#b9c0c9', helmet: '#15233f', helmetStripe: '#d7dee8', facemask: '#a7b0ba',
    socks: '#18294b', gloves: '#15233f', accent: '#4f9dff', endzone: '#18294b',
  },
  away: {
    name: 'Prairie Blaze', short: 'BLAZE', abbr: 'BLZ',
    jersey: '#f3f3f1', numbers: '#c81f2e', numberTrim: '#1b1b1b',
    pants: '#efefed', helmet: '#c81f2e', helmetStripe: '#ffffff', facemask: '#ececec',
    socks: '#c81f2e', gloves: '#f3f3f1', accent: '#ff4d3d', endzone: '#b51b29',
  },
};

export const FIELD = {
  halfWidth: 160 / 6,        // 26.667 yd (53 1/3 wide)
  halfLength: 50,            // goal line to goal line = 100
  endZone: 10,
  hashX: 3.0833,             // NFL hashes: 18'6" apart
  goalZ: -50,                // the goal line the offense attacks
  ownGoalZ: 50,
};

export const PHYS = {
  g: 10.73,                  // 9.81 m/s^2 in yd/s^2
  catchHeight: 1.3,
};

export const DIFFICULTY = {
  rookie: { label: 'Rookie', reaction: 0.42, rush: 0.78, cover: 0.9, ballSkill: 0.6, accuracy: 0.7 },
  pro:    { label: 'Pro',    reaction: 0.32, rush: 0.95, cover: 0.96, ballSkill: 1.0, accuracy: 1.0 },
  allpro: { label: 'All-Pro', reaction: 0.24, rush: 1.1, cover: 1.0, ballSkill: 1.35, accuracy: 1.25 },
};

export const DEFAULT_SETTINGS = {
  quarterMinutes: 2,
  difficulty: 'pro',
  sensitivity: 1.0,
  showTags: true,
  music: true,
  sfx: true,
  replays: true,
  oppDrives: 'play',        // single player: 'play' the computer's drives on defense, or 'sim' them
};

// Player archetypes: speed in yd/s, accel yd/s^2.
export const ARCHETYPES = {
  QB:  { speed: 7.4, accel: 11, decel: 20, block: 0.3, rush: 0.3, hands: 0.6, tackle: 0.5, big: false },
  RB:  { speed: 9.7, accel: 10, decel: 22, block: 0.72, rush: 0.5, hands: 0.82, tackle: 0.55, big: false },
  WR:  { speed: 10.2, accel: 10, decel: 24, block: 0.45, rush: 0.4, hands: 0.92, tackle: 0.5, big: false },
  TE:  { speed: 8.9, accel: 8.5, decel: 20, block: 0.9, rush: 0.6, hands: 0.86, tackle: 0.6, big: false },
  OL:  { speed: 6.7, accel: 7, decel: 16, block: 1.0, rush: 0.7, hands: 0.3, tackle: 0.55, big: true },
  DT:  { speed: 7.1, accel: 7.5, decel: 16, block: 0.7, rush: 1.0, hands: 0.35, tackle: 0.85, big: true },
  DE:  { speed: 8.3, accel: 8.5, decel: 18, block: 0.7, rush: 0.95, hands: 0.4, tackle: 0.85, big: true },
  LB:  { speed: 9.0, accel: 9.5, decel: 21, block: 0.7, rush: 0.75, hands: 0.6, tackle: 0.88, big: false },
  CB:  { speed: 10.0, accel: 10.5, decel: 24, block: 0.4, rush: 0.5, hands: 0.7, tackle: 0.72, big: false },
  S:   { speed: 9.6, accel: 10, decel: 23, block: 0.5, rush: 0.6, hands: 0.72, tackle: 0.82, big: false },
};
