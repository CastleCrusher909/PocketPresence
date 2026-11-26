import { TEAMS, FIELD } from '../config.js';
import { clamp, rand, randInt, gauss, weighted, zToYard, yardToZ, ordinal, fmtClock, fieldPosLabel } from '../util.js';

// Game state. `off` is the team with the ball. In single player it is always "home" (the user);
// in multiplayer possessions alternate between the two human QBs.
export class Game {
  constructor(settings) {
    this.settings = settings;
    this.quarterLen = settings.quarterMinutes * 60;
    this.score = { home: 0, away: 0 };
    this.quarter = 1;
    this.clock = this.quarterLen;
    this.clockRunning = false;
    this.playClock = 40;
    this.ballYard = 25;        // yards from our own goal line
    this.ballX = 0;
    this.down = 1;
    this.toGo = 10;
    this.firstDownYard = 35;
    this.drive = { plays: 0, yards: 0, start: 25 };
    this.log = [];
    const mk = () => ({ att: 0, comp: 0, yds: 0, td: 0, int: 0, sacks: 0, rushYds: 0 });
    this.statsBy = { home: mk(), away: mk() };
    this.off = 'home';
    this.mode = 'normal';      // normal | conversion
    this.over = false;
    this.receivedOpening = true;
  }

  get def() { return this.off === 'home' ? 'away' : 'home'; }
  get stats() { return this.statsBy[this.off]; }   // the team currently on offense
  scoreLine() { return `${TEAMS.home.abbr} ${this.score.home} – ${TEAMS.away.abbr} ${this.score.away}`; }
  // multiplayer: the other team takes over at `yard` (from their own goal line)
  switchPossession(yard) { this.off = this.def; this.startPossession(yard); this.clockRunning = false; }

  get losZ() { return yardToZ(this.ballYard); }
  get fdZ() { return this.firstDownYard >= 100 ? null : yardToZ(this.firstDownYard); }
  get goalToGo() { return this.firstDownYard >= 100; }

  downText() {
    if (this.mode === 'conversion') return '2-PT TRY';
    const dist = this.goalToGo ? 'GOAL' : (this.toGo < 1 ? 'INCHES' : String(Math.round(this.toGo)));
    return `${ordinal(this.down)} & ${dist}`;
  }
  spotText() { return fieldPosLabel(this.ballYard, TEAMS[this.off].abbr, TEAMS[this.def].abbr); }
  quarterText() { return this.quarter > 4 ? 'OT' : ordinal(this.quarter); }
  clockText() { return fmtClock(this.clock); }

  startPossession(yard) {
    this.ballYard = clamp(yard, 1, 99);
    this.ballX = 0;
    this.down = 1;
    this.setFirstDown();
    this.drive = { plays: 0, yards: 0, start: this.ballYard };
    this.mode = 'normal';
  }
  setFirstDown() {
    this.firstDownYard = Math.min(100, this.ballYard + 10);
    this.toGo = this.firstDownYard - this.ballYard;
  }

  tick(dt, live) {
    if (this.over) return { quarterOver: false };
    if (live || this.clockRunning) this.clock = Math.max(0, this.clock - dt);
    return { quarterOver: this.clock <= 0 };
  }

  // Apply the result of a live play. Returns an outcome descriptor for the UI/flow.
  applyResult(res) {
    const prevYard = this.ballYard;
    const out = { headline: '', sub: '', next: 'playcall', big: false, sound: null };
    const st = res.stats || {};
    if (st.attempt) this.stats.att++;
    if (st.completion) this.stats.comp++;
    if (st.int) this.stats.int++;
    this.drive.plays++;

    // ---- two-point try ----
    if (this.mode === 'conversion') {
      this.mode = 'normal';
      if (res.kind === 'td') {
        this.score[this.off] += 2;
        Object.assign(out, { headline: 'TWO-POINT TRY GOOD', sub: `${this.scoreLine()}`, big: true, sound: 'roar' });
      } else if (res.kind === 'defTD') {
        this.score[this.def] += 2;
        Object.assign(out, { headline: 'DEFENSIVE 2 POINTS', sub: 'Returned all the way', sound: 'groan' });
      } else {
        Object.assign(out, { headline: 'TRY FAILED', sub: 'No good on the two-point conversion', sound: 'groan' });
      }
      out.next = 'kickoff';
      return out;
    }

    const spotYard = res.spotZ !== undefined ? zToYard(res.spotZ) : prevYard;
    switch (res.kind) {
      case 'td': {
        this.score[this.off] += 6;
        const gain = Math.round(100 - prevYard);
        if (st.completion) { this.stats.yds += gain; this.stats.td++; }
        else this.stats.rushYds += gain;
        Object.assign(out, { headline: 'TOUCHDOWN!', sub: `${st.completion ? `${gain}-yard pass to #${res.carrier?.num ?? ''}` : `${gain}-yard run`}`, big: true, sound: 'td', next: 'pat' });
        return out;
      }
      case 'defTD': {
        this.score[this.def] += 6;
        if (Math.random() < 0.95) this.score[this.def] += 1;
        Object.assign(out, { headline: st.int ? 'PICK SIX' : 'DEFENSIVE TOUCHDOWN', sub: `${TEAMS[this.def].name} return it all the way`, sound: 'groan', next: 'receive' });
        return out;
      }
      case 'safety': {
        this.score[this.def] += 2;
        Object.assign(out, { headline: 'SAFETY', sub: `Tackled in the end zone. ${TEAMS[this.def].abbr} +2`, sound: 'groan', next: 'oppDrive', oppStart: randInt(35, 45) });
        return out;
      }
      case 'intDown': {
        // the interception return ended; defense takes over at the spot (their perspective)
        let oppYard = 100 - spotYard;
        let sub = `Picked off by #${res.carrier?.num ?? ''}`;
        if (oppYard <= 0) { oppYard = 20; sub += ' (touchback)'; }
        Object.assign(out, { headline: 'INTERCEPTED', sub, sound: 'groan', next: 'oppDrive', oppStart: clamp(oppYard, 1, 99) });
        return out;
      }
      case 'fumbleLost': {
        Object.assign(out, { headline: 'FUMBLE — TURNOVER', sub: `${TEAMS[this.def].abbr} recover`, sound: 'groan', next: 'oppDrive', oppStart: clamp(100 - spotYard, 1, 99) });
        return out;
      }
      case 'incomplete': {
        this.clockRunning = false;
        out.headline = res.reason === 'spike' ? 'SPIKED' : 'INCOMPLETE';
        out.sub = res.reason === 'spike' ? 'Clock stopped' : res.reason === 'out of bounds' ? 'Out of bounds' : res.reason === 'broken up' ? 'Pass broken up' : res.reason === 'dropped' ? 'Dropped' : 'Pass falls incomplete';
        out.sound = 'groanSoft';
        return this.advanceDown(0, out, prevYard);
      }
      case 'oob':
      case 'tackle':
      case 'sack': {
        const newYard = clamp(spotYard, 0.5, 99.5);
        const gain = newYard - prevYard;
        this.clockRunning = res.kind !== 'oob';
        if (res.kind === 'sack') { this.stats.sacks++; this.clockRunning = true; }
        if (st.completion) this.stats.yds += Math.round(gain);
        else if (res.kind !== 'sack') this.stats.rushYds += Math.round(gain);
        this.ballYard = newYard;
        this.ballX = clamp(res.spotX ?? 0, -FIELD.hashX, FIELD.hashX);
        const g = Math.round(gain);
        if (res.kind === 'sack') { out.headline = 'SACKED'; out.sub = `Loss of ${Math.abs(g)}`; out.sound = 'groan'; }
        else {
          const who = res.carrier?.key;
          const what = st.completion ? `Pass to #${res.carrier?.num}` : res.kneel ? 'QB kneel' : who === 'QB' ? 'QB run' : `Run by #${res.carrier?.num}`;
          out.headline = g > 0 ? `GAIN OF ${g}` : g < 0 ? `LOSS OF ${-g}` : 'NO GAIN';
          out.sub = `${what}${res.kind === 'oob' ? ', out of bounds' : ''}`;
          out.sound = g >= 15 ? 'roar' : g > 0 ? 'cheer' : null;
          out.big = g >= 20;
        }
        return this.advanceDown(gain, out, prevYard);
      }
    }
    return out;
  }

  advanceDown(gain, out, prevYard) {
    this.drive.yards += gain;
    if (this.ballYard >= this.firstDownYard) {
      this.down = 1;
      this.setFirstDown();
      out.sub += out.sub ? ' — FIRST DOWN' : 'FIRST DOWN';
      out.firstDown = true;
      if (!out.sound) out.sound = 'cheer';
      return out;
    }
    this.down++;
    this.toGo = this.firstDownYard - this.ballYard;
    if (this.down > 4) {
      out.headline = 'TURNOVER ON DOWNS';
      out.sound = 'groan';
      out.next = 'oppDrive';
      out.oppStart = clamp(100 - this.ballYard, 1, 99);
    }
    return out;
  }

  // ---- special teams (simulated) ----
  fieldGoalDistance() { return Math.round(100 - this.ballYard + 17); }
  canKickFG() { return this.fieldGoalDistance() <= 62; }
  fgChance(d) { return clamp(1.08 - Math.pow(Math.max(0, d - 18) / 48, 2.2) * 0.85 - (d > 55 ? 0.12 : 0), 0.15, 0.99); }

  kickFieldGoal() {
    const d = this.fieldGoalDistance();
    const good = Math.random() < this.fgChance(d);
    this.clock = Math.max(0, this.clock - 5 * this.timeScale());
    if (good) {
      this.score[this.off] += 3;
      return { headline: `${d}-YARD FIELD GOAL IS GOOD`, sub: `${this.scoreLine()}`, sound: 'roar', next: 'kickoff' };
    }
    const opp = clamp(100 - (this.ballYard - 7), 20, 99);
    return { headline: `${d}-YARD ATTEMPT NO GOOD`, sub: 'Wide right', sound: 'groan', next: 'oppDrive', oppStart: opp };
  }

  punt() {
    const net = clamp(Math.round(41 + gauss() * 6), 25, 60);
    const land = this.ballYard + net;
    this.clock = Math.max(0, this.clock - 8 * this.timeScale());
    if (land >= 100) return { headline: 'PUNT — TOUCHBACK', sub: `${TEAMS[this.def].abbr} ball at their 20`, next: 'oppDrive', oppStart: 20 };
    const opp = clamp(100 - land, 1, 99);
    return { headline: `PUNT, ${net} YARDS NET`, sub: `${TEAMS[this.def].abbr} take over at their ${opp}`, next: 'oppDrive', oppStart: opp };
  }

  extraPoint() {
    const good = Math.random() < 0.94;
    if (good) this.score[this.off] += 1;
    return { headline: good ? 'EXTRA POINT GOOD' : 'EXTRA POINT NO GOOD', sub: `${this.scoreLine()}`, sound: good ? 'cheer' : 'groan', next: 'kickoff' };
  }

  startConversion() {
    this.mode = 'conversion';
    this.ballYard = 98;
    this.ballX = 0;
    this.down = 1;
    this.firstDownYard = 100;
    this.toGo = 2;
  }

  timeScale() { return this.quarterLen / 900; }

  // Simulate an opponent possession. Returns summary + where we get the ball.
  simulateOpponentDrive(oppStart) {
    const s = oppStart;
    const diffBoost = { rookie: -0.06, pro: 0, allpro: 0.06 }[this.settings.difficulty] || 0;
    const pTD = clamp(0.17 + 0.32 * (s / 100) + diffBoost, 0.1, 0.75);
    const pFG = clamp(0.14 + 0.1 * (s / 100), 0.05, 0.3);
    let outcome = weighted([['td', pTD], ['fg', pFG], ['turnover', 0.11], ['punt', Math.max(0.1, 1 - pTD - pFG - 0.11)]]);
    let plays = randInt(3, 6);
    let gained;
    if (outcome === 'td') { gained = 100 - s; plays = randInt(5, 12); }
    else if (outcome === 'fg') { gained = clamp(randInt(55, 80) - s, 5, 95 - s); plays = randInt(5, 10); }
    else if (outcome === 'turnover') { gained = clamp(randInt(0, 40), 0, 90 - s); plays = randInt(2, 7); }
    else { gained = clamp(randInt(-3, 25), -s + 1, 75 - s); plays = randInt(3, 6); }
    let time = (plays * rand(24, 38)) * this.timeScale();
    const lines = [];
    let endedByClock = false;
    if (time >= this.clock) {
      time = this.clock;
      endedByClock = true;
      if (outcome === 'td' && Math.random() < 0.5) outcome = 'fg';
      else if (outcome !== 'td' && outcome !== 'fg') outcome = 'clock';
    }
    this.clock -= time;
    let ourStart = 25;
    let headline;
    const endYard = s + gained;
    switch (outcome) {
      case 'td': {
        this.score.away += 6;
        const xp = Math.random() < 0.95;
        if (xp) this.score.away += 1;
        headline = `${TEAMS.away.abbr} TOUCHDOWN`;
        lines.push(`${plays} plays, ${gained} yards, ${fmtClock(time)}`, xp ? 'Extra point good' : 'Extra point missed');
        ourStart = Math.random() < 0.75 ? 25 : randInt(18, 40);
        break;
      }
      case 'fg': {
        const d = 100 - endYard + 17;
        const good = Math.random() < this.fgChance(d);
        if (good) this.score.away += 3;
        headline = good ? `${TEAMS.away.abbr} FIELD GOAL` : `${TEAMS.away.abbr} MISS A FIELD GOAL`;
        lines.push(`${plays} plays, ${gained} yards, ${fmtClock(time)}`, `${d}-yard attempt ${good ? 'good' : 'no good'}`);
        ourStart = good ? (Math.random() < 0.75 ? 25 : randInt(18, 40)) : clamp(100 - (endYard - 7), 20, 99);
        break;
      }
      case 'turnover': {
        const how = Math.random() < 0.55 ? 'INTERCEPTION' : 'FUMBLE';
        headline = `TAKEAWAY — ${how}!`;
        lines.push(`${TEAMS.home.name} defense forces a turnover`, `${plays} plays, ${gained} yards`);
        ourStart = clamp(100 - endYard, 5, 70);
        break;
      }
      case 'clock': {
        headline = 'TIME EXPIRES';
        lines.push(`${TEAMS.away.abbr} run out the clock`, `${plays} plays, ${gained} yards`);
        ourStart = 25;
        break;
      }
      default: {
        const net = clamp(Math.round(42 + gauss() * 6), 28, 58);
        const land = endYard + net;
        headline = `${TEAMS.away.abbr} PUNT`;
        lines.push(`${plays} plays, ${gained} yards, ${fmtClock(time)}`);
        if (land >= 100) { ourStart = 20; lines.push('Touchback'); }
        else { ourStart = clamp(100 - land + randInt(0, 9), 3, 50); lines.push(`Punt ${net} yards, returned to the ${ourStart}`); }
      }
    }
    return { headline, lines, ourStart, endedByClock, outcome };
  }

  // Quarter transitions. Returns a description of what happens next.
  endQuarter() {
    const q = this.quarter;
    if (q === 4 || q > 4) {
      if (this.score.home === this.score.away && q === 4) {
        this.quarter = 5;
        this.clock = Math.min(this.quarterLen, 600 * this.timeScale() * 1.5);
        return { type: 'overtime' };
      }
      this.over = true;
      return { type: 'final' };
    }
    this.quarter++;
    this.clock = this.quarterLen;
    this.clockRunning = false;
    if (q === 2) return { type: 'half' };
    return { type: 'quarter' };
  }
}
