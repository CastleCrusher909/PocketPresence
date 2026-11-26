// Keyboard + mouse with pointer lock. Look deltas only accumulate while the pointer is locked.
export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();
    this.dx = 0; this.dy = 0;
    this.lmb = false;
    this.locked = false;
    this.handlers = { key: [], down: [], up: [], lock: [] };
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Tab' || e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      if (!e.repeat) this.handlers.key.forEach((f) => f(e.code, e));
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => { this.keys.clear(); this.lmb = false; });
    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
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
      this.locked = document.pointerLockElement === canvas;
      // byGame: the game released the mouse itself (not the player pressing Esc)
      const byGame = !this.locked && this.selfUnlock;
      this.selfUnlock = false;
      this.handlers.lock.forEach((f) => f(this.locked, byGame));
    });
  }
  on(type, fn) { this.handlers[type].push(fn); }
  lock() {
    if (this.locked) return;
    try {
      const p = this.canvas.requestPointerLock({ unadjustedMovement: true });
      if (p && p.catch) p.catch(() => { try { const q = this.canvas.requestPointerLock(); if (q && q.catch) q.catch(() => {}); } catch (e) { /* ignore */ } });
    } catch (e) { /* ignore */ }
  }
  unlock() { if (this.locked) { this.selfUnlock = true; document.exitPointerLock(); } }
  consumeMouse() { const d = [this.dx, this.dy]; this.dx = 0; this.dy = 0; return d; }
  down(code) { return this.keys.has(code); }
}
