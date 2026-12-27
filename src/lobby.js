// Room registry: Play Now matchmaking into public rooms, and private party lobbies.
const { Room, C } = require('./game');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function randomCode(len = 5) {
  let s = '';
  for (let i = 0; i < len; i++) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return s;
}
const cleanCode = code => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);

class Lobby {
  constructor() { this.rooms = new Map(); } // code -> { room, clients: Map<ws, id>, emptySince }

  entry(room) { const e = { room, clients: new Map(), emptySince: null }; this.rooms.set(room.code, e); return e; }

  newCode(prefix = '') {
    let code;
    do code = prefix + randomCode(prefix ? 4 : 5); while (this.rooms.has(code));
    return code;
  }

  // Play Now: the public room with the most humans that still has space,
  // preferring rooms in the drop or between rounds (joining mid-hunt means spectating until the next drop).
  quickplay() {
    let best = null, bestScore = -Infinity;
    for (const e of this.rooms.values()) {
      const r = e.room;
      if (r.mode !== 'public') continue;
      const humans = r.humanCount();
      if (humans >= C.MAX_PLAYERS) continue;
      const late = r.phase === 'hunt' || r.phase === 'final';
      const score = humans * 10 - (late ? 25 : 0) + (r.phase === 'intermission' || r.phase === 'drop' ? 5 : 0);
      if (score > bestScore) { bestScore = score; best = e; }
    }
    return best || this.entry(new Room(this.newCode('P'), { mode: 'public' }));
  }

  createParty() { return this.entry(new Room(this.newCode(), { mode: 'party' })); }

  // a party link /r/CODE: join it, or open a fresh lobby with that code if it's gone
  findParty(code) {
    code = cleanCode(code);
    if (!code) return null;
    const e = this.rooms.get(code);
    if (e) return e;
    return this.entry(new Room(code, { mode: 'party' }));
  }

  sweep(now = Date.now()) {
    for (const [code, e] of this.rooms) {
      if (e.clients.size === 0 && e.emptySince && now - e.emptySince > 60000) this.rooms.delete(code);
    }
  }
}

module.exports = { Lobby, cleanCode, randomCode };
