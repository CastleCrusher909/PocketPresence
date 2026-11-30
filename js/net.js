// Peer-to-peer multiplayer over WebRTC, using PeerJS's free public broker to exchange the
// initial handshake. The host's browser runs the real game; every guest connects to the host
// (a star, not a mesh), sends inputs and draws the host's snapshots. No game server needed.

const PEERJS_URL = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js';
const PREFIX = 'pocket-presence-qb-';
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no 0/O/1/I/L to avoid typos

function loadPeerJS() {
  if (window.Peer) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = PEERJS_URL;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not load the multiplayer library (are you online?)'));
    document.head.appendChild(s);
  });
}

const randomCode = () => Array.from({ length: 4 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join('');

// Wraps a PeerJS data connection with a tiny message API.
class Link {
  constructor(peer, conn) {
    this.peer = peer;
    this.conn = conn;
    this.handlers = [];
    this.closeHandlers = [];
    // Messages that arrive before anyone listens are queued, not dropped: the host's welcome can
    // land in the gap between the connection opening and the game attaching its handler.
    this.queue = [];
    conn.on('data', (d) => { if (this.handlers.length) this.handlers.forEach((h) => h(d)); else if (this.queue.length < 50) this.queue.push(d); });
    const closed = () => { if (this.closed) return; this.closed = true; this.closeHandlers.forEach((h) => h()); };
    conn.on('close', closed);
    conn.on('error', closed);
  }
  send(msg) { if (!this.closed && this.conn.open) this.conn.send(msg); }
  onMessage(fn) { this.handlers.push(fn); this.queue.splice(0).forEach((d) => fn(d)); }
  onClose(fn) { this.closeHandlers.push(fn); }
  // the host shares one peer between all its guests, so only a guest's own link destroys its peer
  close() { this.closed = true; try { this.conn.close(); } catch (e) { /* ignore */ } if (this.ownsPeer) { try { this.peer.destroy(); } catch (e) { /* ignore */ } } }
}

// Host: get a room code, then accept any number of friends.
// Returns { code, onGuest(fn(link)), cancel() }.
export async function hostRoom() {
  await loadPeerJS();
  for (let attempt = 0; attempt < 4; attempt++) {
    const code = randomCode();
    const peer = new window.Peer(PREFIX + code, { debug: 0 });
    const ok = await new Promise((resolve, reject) => {
      peer.on('open', () => resolve(true));
      peer.on('error', (e) => { if (e.type === 'unavailable-id') resolve(false); else reject(new Error(friendly(e))); });
    });
    if (!ok) { peer.destroy(); continue; }
    peer.on('disconnected', () => { try { peer.reconnect(); } catch (e) { /* ignore */ } });
    const fns = [], early = [], connections = new Set();
    peer.on('connection', (conn) => {
      // Bound pending transports too, before the application's hello/roster checks.
      if (connections.size >= 24) { conn.close(); return; }
      connections.add(conn);
      let link;
      const release = () => {
        clearTimeout(timer);
        connections.delete(conn);
        const i = early.indexOf(link);
        if (i !== -1) early.splice(i, 1);
      };
      const timer = setTimeout(() => { release(); conn.close(); }, 10000);
      conn.on('close', release);
      conn.on('error', () => { release(); conn.close(); });
      conn.on('open', () => {
        if (!connections.has(conn)) { conn.close(); return; }
        clearTimeout(timer);
        link = new Link(peer, conn);
        if (fns.length) fns.forEach((f) => f(link)); else early.push(link);
      });
    });
    return {
      code,
      onGuest: (fn) => { fns.push(fn); early.splice(0).forEach((l) => fn(l)); },
      cancel: () => { for (const conn of connections) conn.close(); try { peer.destroy(); } catch (e) { /* ignore */ } },
    };
  }
  throw new Error('Could not get a room code. Try again.');
}

// Guest: connect to a host's room code. Returns a Link.
export async function joinRoom(code) {
  await loadPeerJS();
  code = code.trim().toUpperCase();
  const peer = new window.Peer({ debug: 0 });
  await new Promise((resolve, reject) => {
    peer.on('open', resolve);
    peer.on('error', (e) => reject(new Error(friendly(e))));
  });
  return new Promise((resolve, reject) => {
    const conn = peer.connect(PREFIX + code, { serialization: 'json' });
    const t = setTimeout(() => reject(new Error('No game found with that code.')), 12000);
    peer.on('error', (e) => { clearTimeout(t); reject(new Error(e.type === 'peer-unavailable' ? 'No game found with that code.' : friendly(e))); });
    peer.on('disconnected', () => { try { peer.reconnect(); } catch (e) { /* ignore */ } });
    const l = new Link(peer, conn); l.ownsPeer = true;   // listening from the start, before 'open'
    conn.on('open', () => { clearTimeout(t); resolve(l); });
  });
}

function friendly(e) {
  switch (e.type) {
    case 'network': case 'server-error': case 'socket-error': return 'Could not reach the matchmaking service. Check your internet connection.';
    case 'browser-incompatible': return 'This browser does not support peer-to-peer connections.';
    case 'peer-unavailable': return 'No game found with that code.';
    default: return e.message || String(e.type);
  }
}
