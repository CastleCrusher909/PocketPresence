// Keyboard + mouse with pointer lock. Look deltas only accumulate while the pointer is locked.
// On touch screens (see js/touch.js) there's no pointer lock: the input counts as always "locked",
// and the on-screen controls feed the same keys, look deltas and button presses through the
// virtual* methods below, so the game code doesn't need to know which one you're using.
export const IS_TOUCH = (() => {
  try {
    const q = new URLSearchParams(location.search).get('touch');
    if (q === '1') return true;
    if (q === '0') return false;
    return matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
  } catch (e) { return false; }
})();

export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.touch = IS_TOUCH;
    this.stick = null;                 // { x, y } from the touch joystick, -1..1 (pushing up = negative y)
    this.keys = new Set();
    this.dx = 0; this.dy = 0;
    this.lmb = false;
    this.locked = false;
    this.handlers = { key: [], down: [], up: [], lock: [] };
    if (this.touch) this.locked = true;
    window.addEventListener('keydown', (e) => {
      // typing in a text box (chat, your name): the game ignores those keys entirely
      const t = e.target;
      if (t && (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && !['checkbox', 'range', 'radio', 'button'].includes(t.type)))) return;
      if (e.code === 'Tab' || e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      if (!e.repeat) this.handlers.key.forEach((f) => f(e.code, e));
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => { this.keys.clear(); this.lmb = false; });
    document.addEventListener('mousemove', (e) => {
      if (!this.locked || this.touch) return;
      // ignore the occasional giant spike some browsers emit on lock
      if (Math.abs(e.movementX) > 400 || Math.abs(e.movementY) > 400) return;
      this.dx += e.movementX; this.dy += e.movementY;
    });
    canvas.addEventListener('mousedown', (e) => {
      if (e.button === 0) this.lmb = true;
      this.handlers.down.forEach((f) => f(e.button, e));
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.lmb = false;
      this.handlers.up.forEach((f) => f(e.button, e));
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      if (this.touch) return;
      this.locked = document.pointerLockElement === canvas;
      // byGame: the game released the mouse itself (not the player pressing Esc)
      const byGame = !this.locked && this.selfUnlock;
      this.selfUnlock = false;
      this.handlers.lock.forEach((f) => f(this.locked, byGame));
    });
  }
  on(type, fn) { this.handlers[type].push(fn); }
  // on-screen controls (js/touch.js)
  virtualKey(code, down) {
    if (down) { if (!this.keys.has(code)) this.handlers.key.forEach((f) => f(code, null)); this.keys.add(code); }
    else this.keys.delete(code);
  }
  tapKey(code) { this.handlers.key.forEach((f) => f(code, null)); }
  virtualButton(button, down) {
    if (button === 0) this.lmb = down;
    this.handlers[down ? 'down' : 'up'].forEach((f) => f(button, null));
  }
  addLook(dx, dy) { this.dx += dx; this.dy += dy; }
  lock() {
    if (this.touch) return;            // always "locked" on touch
    if (this.locked) return;
    try {
      const p = this.canvas.requestPointerLock({ unadjustedMovement: true });
      if (p && p.catch) p.catch(() => { try { const q = this.canvas.requestPointerLock(); if (q && q.catch) q.catch(() => {}); } catch (e) { /* ignore */ } });
    } catch (e) { /* ignore */ }
  }
  unlock() { if (this.touch) return; if (this.locked) { this.selfUnlock = true; document.exitPointerLock(); } }
  consumeMouse() { const d = [this.dx, this.dy]; this.dx = 0; this.dy = 0; return d; }
  down(code) { return this.keys.has(code); }
}
