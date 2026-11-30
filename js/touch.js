// On-screen controls for phones and tablets (landscape). They feed the same Input object the
// keyboard and mouse use: a floating joystick on the left half moves you (push it all the way to
// sprint), dragging anywhere on the right half looks around, and buttons stand in for the keys.
// The big action button is THROW for the QB: hold to charge, slide your thumb to fine-tune the
// aim, let go to throw. main.js calls update() every frame with what the buttons should show.
const STICK_R = 54;          // px the knob can travel from the center
const LOOK_GAIN = 1.8;       // drag pixels -> "mouse" pixels (a half-screen swipe turns about 90°)
const AIM_GAIN = 0.55;       // slower look while charging a throw, for fine aim

export class TouchControls {
  constructor(input) {
    this.input = input;
    this.stick = null;       // { id, cx, cy }
    this.look = null;        // { id, x, y }
    this.aim = null;         // { id, x, y } finger holding the action button
    this.ctx = {};
    document.body.classList.add('touch');

    const root = this.root = document.createElement('div');
    root.id = 'touchUI';
    root.innerHTML = `
      <div class="t-zone t-left"></div>
      <div class="t-zone t-right"></div>
      <div class="t-stick"><div class="t-knob"></div></div>
      <button class="t-btn t-pause" aria-label="Pause"><svg viewBox="0 0 12 14" width="12" height="14"><rect x="1" y="1" width="3.5" height="12" rx="1" fill="currentColor"/><rect x="7.5" y="1" width="3.5" height="12" rx="1" fill="currentColor"/></svg></button>
      <button class="t-btn t-main"><span>THROW</span></button>
      <button class="t-btn t-pump">PUMP</button>
      <button class="t-btn t-dive">DIVE</button>
      <button class="t-btn t-snap">SNAP</button>
      <button class="t-btn t-audible">AUDIBLE</button>
      <button class="t-btn t-routes">ROUTES</button>`;
    document.body.appendChild(root);
    const $ = (s) => root.querySelector(s);
    this.el = {
      left: $('.t-left'), right: $('.t-right'), stick: $('.t-stick'), knob: $('.t-knob'),
      pause: $('.t-pause'), main: $('.t-main'), mainLabel: $('.t-main span'), pump: $('.t-pump'), dive: $('.t-dive'),
      snap: $('.t-snap'), audible: $('.t-audible'), routes: $('.t-routes'),
    };

    const opt = { passive: false };
    // joystick
    this.el.left.addEventListener('touchstart', (e) => {
      e.preventDefault();
      if (this.stick) return;
      const t = e.changedTouches[0];
      this.stick = { id: t.identifier, cx: t.clientX, cy: t.clientY };
      this.el.stick.classList.add('on');
      this.el.stick.style.left = `${t.clientX}px`; this.el.stick.style.top = `${t.clientY}px`;
      this.setStick(0, 0);
    }, opt);
    // look
    this.el.right.addEventListener('touchstart', (e) => {
      e.preventDefault();
      if (this.ctx.state === 'replay') { input.virtualButton(0, true); input.virtualButton(0, false); return; }
      if (this.look) return;
      const t = e.changedTouches[0];
      this.look = { id: t.identifier, x: t.clientX, y: t.clientY };
    }, opt);
    // action button: hold, slide to aim, release
    this.el.main.addEventListener('touchstart', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (this.aim) return;
      const t = e.changedTouches[0];
      this.aim = { id: t.identifier, x: t.clientX, y: t.clientY };
      this.el.main.classList.add('down');
      input.virtualButton(0, true);
    }, opt);
    const tap = (el, fn) => el.addEventListener('touchstart', (e) => { e.preventDefault(); e.stopPropagation(); fn(); }, opt);
    tap(this.el.pump, () => { input.virtualButton(2, true); input.virtualButton(2, false); });
    tap(this.el.dive, () => input.tapKey('KeyC'));
    tap(this.el.snap, () => input.tapKey('Space'));
    tap(this.el.audible, () => input.tapKey('Tab'));
    tap(this.el.routes, () => input.tapKey('KeyR'));
    tap(this.el.pause, () => input.tapKey('Escape'));

    window.addEventListener('touchmove', (e) => {
      for (const t of e.changedTouches) {
        if (this.stick && t.identifier === this.stick.id) {
          this.setStick(t.clientX - this.stick.cx, t.clientY - this.stick.cy);
        } else if (this.look && t.identifier === this.look.id) {
          input.addLook((t.clientX - this.look.x) * LOOK_GAIN, (t.clientY - this.look.y) * LOOK_GAIN);
          this.look.x = t.clientX; this.look.y = t.clientY;
        } else if (this.aim && t.identifier === this.aim.id) {
          input.addLook((t.clientX - this.aim.x) * AIM_GAIN, (t.clientY - this.aim.y) * AIM_GAIN);
          this.aim.x = t.clientX; this.aim.y = t.clientY;
        }
      }
      if (this.stick || this.look || this.aim) e.preventDefault();
    }, opt);
    const end = (e) => {
      for (const t of e.changedTouches) {
        if (this.stick && t.identifier === this.stick.id) { this.stick = null; this.setStick(0, 0); this.el.stick.classList.remove('on'); this.el.stick.style.left = ''; this.el.stick.style.top = ''; }
        if (this.look && t.identifier === this.look.id) this.look = null;
        if (this.aim && t.identifier === this.aim.id) { this.aim = null; this.el.main.classList.remove('down'); input.virtualButton(0, false); }
      }
    };
    window.addEventListener('touchend', end);
    window.addEventListener('touchcancel', end);
  }

  setStick(dx, dy) {
    const d = Math.hypot(dx, dy);
    if (d > STICK_R) { dx *= STICK_R / d; dy *= STICK_R / d; }
    this.el.knob.style.transform = `translate(${dx}px, ${dy}px)`;
    const x = dx / STICK_R, y = dy / STICK_R;
    this.input.stick = d > 6 ? { x, y } : null;
    this.input.virtualKey('ShiftLeft', Math.hypot(x, y) > 0.92);
  }

  // ctx: { state, show, isQB, def, presnap, live, mainLabel, canAct, canPump, canAudible }
  update(ctx) {
    this.ctx = ctx;
    const show = (el, on) => { if (el.hidden === on) el.hidden = !on; };
    this.root.classList.toggle('active', !!ctx.show);
    show(this.el.main, !!ctx.mainLabel);
    if (ctx.mainLabel && this.el.mainLabel.textContent !== ctx.mainLabel) this.el.mainLabel.textContent = ctx.mainLabel;
    this.el.main.classList.toggle('dim', !ctx.canAct);
    show(this.el.pump, !!ctx.canPump);
    const pumpLabel = ctx.pumpLabel || 'PUMP';     // receivers get CALL (call for the ball) here
    if (this.el.pump.textContent !== pumpLabel) this.el.pump.textContent = pumpLabel;
    show(this.el.dive, !!ctx.canDive);
    show(this.el.snap, !!ctx.snapLabel);
    if (ctx.snapLabel && this.el.snap.textContent !== ctx.snapLabel) this.el.snap.textContent = ctx.snapLabel;
    show(this.el.audible, !!ctx.canAudible);
    show(this.el.routes, !!ctx.canRoutes);
    this.el.routes.classList.toggle('off', !ctx.routesOn);
    show(this.el.pause, !!ctx.pausable);
    // let go of everything when the controls hide (a modal or the play call opened mid-touch)
    if (!ctx.show && (this.stick || this.aim || this.look)) {
      if (this.aim) { this.aim = null; this.el.main.classList.remove('down'); this.input.virtualButton(0, false); }
      if (this.stick) { this.stick = null; this.setStick(0, 0); this.el.stick.classList.remove('on'); }
      this.look = null;
    }
  }
}
