import * as THREE from 'three';
import { TEAMS } from '../config.js';
import { ROUTES, offenseFormation, buildRoute, FORMATIONS } from '../sim/playbook.js';

const $ = (s) => document.querySelector(s);

export class HUD {
  constructor() {
    this.el = {
      hud: $('#hud'), crosshair: $('#crosshair'), meterFill: $('#meterFill'), meterLabel: $('#meterLabel'),
      tags: $('#tags'), banner: $('#banner'), notice: $('#notice'), prompt: $('#prompt'), toast: $('#toast'),
      scorebug: $('#scorebug'), pcStats: $('#pcStats'), playcall: $('#playcall'), pcallCards: $('#pcallCards'),
      pcallTitle: $('#pcallTitle'), vignette: $('#vignette'), fade: $('#fade'), modal: $('#modal'),
    };
    const sb = this.el.scorebug;
    sb.querySelector('.home .sb-abbr').textContent = TEAMS.home.abbr;
    sb.querySelector('.away .sb-abbr').textContent = TEAMS.away.abbr;
    this.tagEls = new Map();
    this.callEls = new Map();
    this.bannerTimer = null;
    this.toastTimer = null;
    this._v = new THREE.Vector3();
    this.meterCirc = 2 * Math.PI * 34;
  }

  show(v) { this.el.hud.classList.toggle('hidden', !v); }

  // team: whose QB stats to show on the player card (the local player's team)
  scorebug(game, team = 'home') {
    const sb = this.el.scorebug;
    sb.querySelector('.home .sb-score').textContent = game.score.home;
    sb.querySelector('.away .sb-score').textContent = game.score.away;
    sb.querySelector('.home').classList.toggle('poss', (game.off || 'home') === 'home');
    sb.querySelector('.away').classList.toggle('poss', game.off === 'away');
    sb.querySelector('.sb-qtr').textContent = game.quarter > 4 ? 'OT' : `${game.quarterText()} QTR`;
    sb.querySelector('.sb-clock').textContent = game.clockText();
    sb.querySelector('.sb-down').textContent = game.downText();
    sb.querySelector('.sb-spot').textContent = game.spotText();
    const pc = sb.querySelector('.sb-pc');
    pc.textContent = `:${String(Math.max(0, Math.ceil(game.playClock))).padStart(2, '0')}`;
    pc.classList.toggle('low', game.playClock <= 5);
    const s = game.statsBy ? game.statsBy[team] : game.stats;
    this.el.pcStats.textContent = `${s.comp}/${s.att}, ${s.yds} YDS, ${s.td} TD, ${s.int} INT`;
  }

  // power: 0..1 held so far; yards: where the ball would come down if released now
  meter(active, power = 0, canThrow = true, yards = 0) {
    const ch = this.el.crosshair;
    ch.classList.toggle('charging', active);
    ch.classList.toggle('nothrow', !canThrow);
    const tick = document.getElementById('meterNeed');
    if (tick) tick.style.display = 'none';
    if (!active) {
      this.el.meterFill.style.strokeDasharray = `0 999`;
      this.el.meterLabel.textContent = '';
      return;
    }
    const c = Math.min(1, power);
    this.el.meterFill.style.strokeDasharray = `${this.meterCirc * c} 999`;
    const color = c < 0.4 ? '#ffffff' : c < 0.75 ? '#f5c518' : '#ff8a3d';
    this.el.meterFill.style.stroke = color;
    this.el.meterLabel.textContent = `${Math.round(c * 100)}% · ${Math.round(yards)} YDS`;
    this.el.meterLabel.style.color = color;
  }

  crosshair(v) { this.el.crosshair.classList.toggle('hidden', !v); }

  // receiver tags positioned over each eligible receiver
  tags(sim, camera, visible, w, h, aiming = false) {
    const box = this.el.tags;
    const seen = new Set();
    if (visible) {
      for (const p of sim.receivers()) {
        seen.add(p.key);
        let el = this.tagEls.get(p.key);
        if (!el) {
          el = document.createElement('div');
          el.className = 'tag';
          el.innerHTML = `<span class="dot"></span><span class="nm"></span><span class="rt"></span>`;
          box.appendChild(el);
          this.tagEls.set(p.key, el);
        }
        const v = this._v.set(p.x, 2.55, p.z).project(camera);
        if (v.z > 1 || v.z < -1) { el.style.display = 'none'; continue; }
        el.style.display = '';
        el.style.left = `${(v.x * 0.5 + 0.5) * w}px`;
        el.style.top = `${(-v.y * 0.5 + 0.5) * h}px`;
        const sep = sim.separation(p);
        const px = (v.x * 0.5 + 0.5) * w, py = (-v.y * 0.5 + 0.5) * h;
        const nearAim = aiming && Math.hypot(px - w / 2, py - h / 2) < 110;
        el.className = `tag ${sep > 3 ? 'open' : sep > 1.6 ? 'mid' : 'covered'}${nearAim ? ' dim' : ''}`;
        el.children[0].textContent = p.key === 'RB' ? 'RB' : p.key;
        el.children[1].textContent = `#${p.num}`;
        el.children[2].textContent = (ROUTES[p.routeName]?.name || '').toUpperCase();
      }
    }
    for (const [k, el] of this.tagEls) if (!seen.has(k)) el.style.display = 'none';
  }

  // the keys you can press during a play: [{ k: 'E', label: 'Call for it', st: '' | 'off' | 'on' | 'hot' }]
  actionKeys(list) {
    const el = this.el.actkeys || (this.el.actkeys = document.getElementById('actkeys'));
    if (!el) return;
    const html = list && list.length ? list.map((a) => `<div class="ak ${a.st || ''}"><kbd>${a.k}</kbd>${a.label}</div>`).join('') : '';
    el.classList.toggle('hidden', !html);
    if (el.innerHTML !== html) el.innerHTML = html;
  }

  // "I'M OPEN" bubbles over receivers who just called for the ball (calls: key -> time heard)
  callouts(sim, camera, calls, now, w, h) {
    const seen = new Set();
    if (calls) {
      for (const [key, at] of Object.entries(calls)) {
        const p = sim.by[key];
        if (!p || now - at > 1.4) continue;
        let el = this.callEls.get(key);
        if (!el) {
          el = document.createElement('div');
          el.className = 'callout';
          el.innerHTML = `<b>I'M OPEN</b><span></span>`;
          this.el.tags.appendChild(el);
          this.callEls.set(key, el);
        }
        const v = this._v.set(p.x, 3.4, p.z).project(camera);
        if (v.z > 1 || v.z < -1) continue;
        seen.add(key);
        if (el.dataset.at !== String(at)) {          // restart the pop for a fresh call
          el.dataset.at = String(at);
          el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
        }
        el.style.display = '';
        el.style.left = `${(v.x * 0.5 + 0.5) * w}px`;
        el.style.top = `${(-v.y * 0.5 + 0.5) * h}px`;
        el.children[1].textContent = `#${p.num}`;
      }
    }
    for (const [k, el] of this.callEls) if (!seen.has(k)) el.style.display = 'none';
  }

  // Big moments get the full broadcast slab; routine results get a small lower-third notice.
  banner(head, sub = '', note = '', big = false, ms = 2600) {
    const H = head.toUpperCase();
    const major = big || /TOUCHDOWN|INTERCEPT|PICK SIX|FUMBLE|SAFETY|TURNOVER|TAKEAWAY|DEFENSIVE|TWO-POINT TRY GOOD/.test(H);
    clearTimeout(this.bannerTimer);
    clearTimeout(this.noticeTimer);
    if (major) {
      this.el.notice?.classList.add('hidden');
      const b = this.el.banner;
      const td = /TOUCHDOWN|TWO-POINT TRY GOOD/.test(H) && !/DEFENSIVE|PICK SIX/.test(H);
      const theirs = /INTERCEPT|PICK SIX|FUMBLE|SAFETY|TURNOVER|DEFENSIVE/.test(H);
      b.className = `${td ? 'td team-home' : theirs ? 'team-away' : ''}`;
      b.querySelector('.b-kicker').textContent = td ? TEAMS.home.name : theirs ? TEAMS.away.name : '';
      b.querySelector('.b-head').textContent = head;
      b.querySelector('.b-sub').textContent = sub;
      b.querySelector('.b-note').textContent = note;
      b.style.animation = 'none'; void b.offsetWidth; b.style.animation = '';
      if (ms) this.bannerTimer = setTimeout(() => b.classList.add('hidden'), ms);
      return;
    }
    this.el.banner.classList.add('hidden');
    const n = this.el.notice;
    const bad = /SACK|INCOMPLETE|LOSS|NO GOOD|DELAY|FAILED|INTERCEPT|BLOCKED/.test(H);
    const gold = /FIRST DOWN/.test(sub.toUpperCase()) || /GOOD/.test(H);
    const good = /GAIN/.test(H);
    n.className = gold ? 'gold' : bad ? 'bad' : good ? 'good' : '';
    n.querySelector('.n-head').textContent = head;
    n.querySelector('.n-sub').textContent = [sub, note].filter(Boolean).join(' · ');
    n.style.animation = 'none'; void n.offsetWidth; n.style.animation = '';
    if (ms) this.noticeTimer = setTimeout(() => n.classList.add('hidden'), ms);
  }
  hideBanner() { this.el.banner.classList.add('hidden'); this.el.notice?.classList.add('hidden'); }

  prompt(html) {
    const p = this.el.prompt;
    if (!html) { p.classList.add('hidden'); return; }
    p.classList.remove('hidden');
    if (p.innerHTML !== html) p.innerHTML = html;
  }

  toast(text, ms = 1200) {
    const t = this.el.toast;
    t.textContent = text;
    t.classList.remove('hidden');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
  }

  hit() {
    this.el.vignette.classList.add('hit');
    setTimeout(() => this.el.vignette.classList.remove('hit'), 380);
  }

  fade(on) { this.el.fade.classList.toggle('on', on); }

  // ---- play call (Madden-style: category -> sub-category -> plays) ----
  // cats: PLAY_CATEGORIES; cat/sub: selected indices; plays: plays in the selected sub;
  // items: special-teams actions to show instead of plays (kicking).
  showPlaycall({ cats, cat, sub, game, plays, items, onPick, onCat, onSub, positions, title }) {
    const pc = this.el.playcall;
    pc.classList.remove('hidden');
    this.el.pcallTitle.textContent = title || (game.mode === 'conversion' ? 'TWO-POINT PLAY' : `CALL A PLAY · ${game.downText()} · ${game.spotText()}`);
    const tabs = document.getElementById('pcallTabs');
    tabs.innerHTML = '';
    const row1 = document.createElement('div'); row1.className = 'pcat-row';
    row1.innerHTML = '<span class="kb">Q</span>';
    cats.forEach((c, i) => {
      const t = document.createElement('button');
      t.className = `pcat ${i === cat ? 'sel' : ''} ${c.disabled ? 'off' : ''}`;
      t.textContent = c.name;
      if (!c.disabled) t.addEventListener('click', (e) => { e.stopPropagation(); onCat(i); });
      row1.appendChild(t);
    });
    row1.insertAdjacentHTML('beforeend', '<span class="kb">E</span>');
    const row2 = document.createElement('div'); row2.className = 'psub-row';
    row2.innerHTML = '<span class="kb sm">A</span>';
    cats[cat].subs.forEach((sb, i) => {
      const t = document.createElement('button');
      t.className = `ptab ${i === sub ? 'sel' : ''}`;
      t.textContent = sb.name;
      t.addEventListener('click', (e) => { e.stopPropagation(); onSub(i); });
      row2.appendChild(t);
    });
    row2.insertAdjacentHTML('beforeend', '<span class="kb sm">D</span>');
    tabs.append(row1, row2);
    if (positions) {
      // "You play" chips: pick your position for this play
      const row3 = document.createElement('div'); row3.className = 'ppos-row';
      row3.innerHTML = '<span class="ppos-label">YOU PLAY</span><span class="kb sm">[</span>';
      for (const [key, label] of positions.list) {
        const b = document.createElement('button');
        b.className = `ppos ${key === positions.sel ? 'sel' : ''}`;
        b.textContent = label;
        b.addEventListener('click', (e) => { e.stopPropagation(); positions.onPick(key); });
        row3.appendChild(b);
      }
      row3.insertAdjacentHTML('beforeend', '<span class="kb sm">]</span>');
      tabs.appendChild(row3);
    }

    const cards = this.el.pcallCards;
    cards.innerHTML = '';
    const keyOf = (i) => (i < 9 ? String(i + 1) : i === 9 ? '0' : '');
    if (items) {
      items.forEach((it, i) => {
        const c = document.createElement('button');
        c.className = `pcard special ${it.disabled ? 'off' : ''}`;
        c.innerHTML = `<span class="kb k">${keyOf(i)}</span><div class="big">${it.label}</div><div class="sm">${it.sub}</div>`;
        if (!it.disabled) c.addEventListener('click', (e) => { e.stopPropagation(); it.action(); });
        cards.appendChild(c);
      });
      if (!items.length) cards.innerHTML = '<div class="pempty">Nothing available here right now.</div>';
      return;
    }
    plays.forEach((play, idx) => {
      const c = document.createElement('button');
      c.className = 'pcard';
      c.innerHTML = `<div class="pc-top"><span class="kb k">${keyOf(idx)}</span><span class="nm">${play.name}</span></div><div class="fm">${FORMATIONS.find((f) => f.id === play.form)?.name || ''}</div>${playSVG(play)}`;
      c.title = play.tip || '';
      c.addEventListener('click', (e) => { e.stopPropagation(); onPick(play); });
      cards.appendChild(c);
    });
  }
  playcallOpen() { return !this.el.playcall.classList.contains('hidden'); }
  // the player card shows the position you're playing right now
  playerCard(label, num, side) {
    const key = `${label}|${num}|${side}`;
    if (this._pc === key) return;
    this._pc = key;
    const badge = document.querySelector('#playercard .pc-badge');
    badge.textContent = label.length > 4 ? label.slice(0, 4) : label;
    badge.classList.toggle('def', side === 'def');
    const name = document.querySelector('#playercard .pc-name'), span = document.createElement('span');
    span.textContent = `${label} #${num}`;
    name.replaceChildren('YOU ', span);
  }
  hidePlaycall() { this.el.playcall.classList.add('hidden'); }

  // ---- modal ----
  modal({ kicker = '', title = '', body = '', actions = [] }) {
    const m = this.el.modal;
    m.classList.remove('hidden');
    m.querySelector('.m-kicker').textContent = kicker;
    m.querySelector('.m-title').textContent = title;
    m.querySelector('.m-body').innerHTML = body;
    const a = m.querySelector('.m-actions');
    a.innerHTML = '';
    actions.forEach((act, idx) => {
      const b = document.createElement('button');
      b.className = `btn ${idx === 0 ? 'primary' : ''}`;
      b.innerHTML = `${act.label}${act.key ? `<kbd>${act.key}</kbd>` : ''}`;
      b.addEventListener('click', (e) => { e.stopPropagation(); act.run(); });
      a.appendChild(b);
    });
    this.modalActions = actions;
  }
  // Pre-snap play map (route lines from above), so you can read the play from first person.
  showPlaymap(play, you) {
    const el = $('#playmap');
    const id = play.id + '|' + you;
    if (el.dataset.id !== id) {
      el.dataset.id = id;
      el.innerHTML = `<div class="pm-head"><span>${play.name}</span><span class="pm-you">${you === 'QB' ? '' : 'YOU = ◯'}</span></div>${playSVG(play, you)}`;
    }
    el.classList.remove('hidden');
  }
  hidePlaymap() { $('#playmap').classList.add('hidden'); }
  hideModal() { this.el.modal.classList.add('hidden'); this.modalActions = null; }
  modalOpen() { return !this.el.modal.classList.contains('hidden'); }
}

// Mini play diagram for the play-call cards.
function playSVG(play, you = null) {
  const W = 200, H = 120;
  const F = offenseFormation(play.form, 0, 0);
  const sx = (x) => ((x + 26.7) / 53.4) * W;
  const sy = (z) => ((z + 26) / 34) * H;
  let s = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
  s += `<line x1="0" y1="${sy(0)}" x2="${W}" y2="${sy(0)}" stroke="#5aa9ff" stroke-width="2"/>`;
  for (let z = -25; z <= 5; z += 5) s += `<line x1="0" y1="${sy(z)}" x2="${W}" y2="${sy(z)}" stroke="rgba(255,255,255,.18)" stroke-width="1"/>`;
  for (const k of ['X', 'H', 'Y', 'Z', 'RB']) {
    let r = play.routes[k];
    const p = F[k];
    if (play.run && k !== 'RB') r = k === 'Y' ? 'block' : 'stalk';
    if (play.run && k === 'RB' && play.run.type !== 'qb') {
      const side = play.run.side, qb = F.QB;
      const m = play.form === 'under' ? [side * 0.9, 2.4] : [qb.x + side * 0.65, qb.z - 0.4];
      const hx = side * (play.run.type === 'outside' ? 6.8 : 2.2);
      const pts = (play.run.type === 'outside' ? [[p.x, p.z], m, [hx, 0.8], [hx + side * 0.6, -6]] : [[p.x, p.z], m, [hx, -6]]).map(([x, z]) => [sx(x), sy(z)]);
      s += `<polyline points="${pts.map((q) => q.join(',')).join(' ')}" fill="none" stroke="#ff5a4a" stroke-width="2.6" stroke-linejoin="round"/>`;
      const [ax, ay] = pts[pts.length - 2], [bx, by] = pts[pts.length - 1];
      const ang = Math.atan2(by - ay, bx - ax);
      const ah = (a) => `${bx + Math.cos(a) * 6},${by + Math.sin(a) * 6}`;
      s += `<polygon points="${bx + Math.cos(ang) * 2},${by + Math.sin(ang) * 2} ${ah(ang + 2.6)} ${ah(ang - 2.6)}" fill="#ff5a4a"/>`;
      continue;
    }
    if (play.run && k === 'RB') r = 'block';
    if (play.special) r = 'block';
    if (r === 'stalk') {
      s += `<line x1="${sx(p.x)}" y1="${sy(p.z)}" x2="${sx(p.x)}" y2="${sy(p.z - 3)}" stroke="#4aa3ff" stroke-width="2"/>`;
      s += `<line x1="${sx(p.x) - 4}" y1="${sy(p.z - 3)}" x2="${sx(p.x) + 4}" y2="${sy(p.z - 3)}" stroke="#4aa3ff" stroke-width="2"/>`;
      continue;
    }
    if (!r || r === 'block') {
      s += `<line x1="${sx(p.x)}" y1="${sy(p.z)}" x2="${sx(p.x)}" y2="${sy(p.z - 1.6)}" stroke="#4aa3ff" stroke-width="2"/>`;
      s += `<line x1="${sx(p.x) - 4}" y1="${sy(p.z - 1.6)}" x2="${sx(p.x) + 4}" y2="${sy(p.z - 1.6)}" stroke="#4aa3ff" stroke-width="2"/>`;
      continue;
    }
    const rt = buildRoute(r, p.x, p.z, 0, play.rbSide || 1, k);
    const pts = [[p.x, p.z], ...rt.pts].map(([x, z]) => [sx(x), sy(Math.max(z, -25.5))]);
    s += `<polyline points="${pts.map((q) => q.join(',')).join(' ')}" fill="none" stroke="#ffd21f" stroke-width="2.6" stroke-linejoin="round"/>`;
    const [ax, ay] = pts[pts.length - 2], [bx, by] = pts[pts.length - 1];
    const ang = Math.atan2(by - ay, bx - ax);
    const ah = (a) => `${bx + Math.cos(a) * 6},${by + Math.sin(a) * 6}`;
    s += `<polygon points="${bx + Math.cos(ang) * 2},${by + Math.sin(ang) * 2} ${ah(ang + 2.6)} ${ah(ang - 2.6)}" fill="#ffd21f"/>`;
  }
  if (play.run && play.run.type === 'qb') {
    const q = F.QB;
    s += `<line x1="${sx(q.x)}" y1="${sy(q.z)}" x2="${sx(q.x)}" y2="${sy(-6)}" stroke="#ff5a4a" stroke-width="2.6"/>`;
    s += `<polygon points="${sx(q.x)},${sy(-6) - 4} ${sx(q.x) - 5},${sy(-6) + 4} ${sx(q.x) + 5},${sy(-6) + 4}" fill="#ff5a4a"/>`;
  }
  for (const [k, p] of Object.entries(F)) {
    const isLine = ['C', 'LG', 'RG', 'LT', 'RT'].includes(k);
    if (isLine) s += `<rect x="${sx(p.x) - 3.5}" y="${sy(p.z) - 3.5}" width="7" height="7" fill="#fff"/>`;
    else s += `<circle cx="${sx(p.x)}" cy="${sy(p.z)}" r="4" fill="${k === 'QB' ? '#ffd21f' : '#fff'}"/>`;
  }
  if (you && F[you]) {        // circle your own spot on the pre-snap map
    const p = F[you];
    s += `<circle cx="${sx(p.x)}" cy="${sy(p.z)}" r="8" fill="none" stroke="#ffd21f" stroke-width="2.4"/>`;
  }
  s += '</svg>';
  return s;
}
