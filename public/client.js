// Sandskimmers browser client: menu, networking, rendering, input.
(() => {
  const $ = id => document.getElementById(id);
  const canvas = $('game'), ctx = canvas.getContext('2d');
  const mini = $('minimap'), mctx = mini.getContext('2d');

  // ---------- menu / room ----------
  const pathMatch = location.pathname.match(/^\/r\/([A-Za-z0-9]{1,8})/);
  let roomCode = pathMatch ? pathMatch[1].toUpperCase() : null;
  $('name').value = localStorage.getItem('ss_name') || '';
  if (roomCode) showRoom();

  function showRoom() {
    $('roomInfo').classList.remove('hidden');
    $('roomCode').textContent = roomCode;
    $('play').textContent = 'Join room';
    $('copyLink').classList.remove('hidden');
  }
  const inviteLink = () => `${location.origin}/r/${roomCode}`;
  function copyLink(btn) {
    const done = () => { const t = btn.textContent; btn.textContent = 'Copied!'; setTimeout(() => btn.textContent = t, 1200); };
    if (navigator.clipboard) navigator.clipboard.writeText(inviteLink()).then(done, () => prompt('Invite link:', inviteLink()));
    else prompt('Invite link:', inviteLink());
  }
  $('copyLink').onclick = () => copyLink($('copyLink'));
  $('copyLink2').onclick = () => copyLink($('copyLink2'));
  $('name').addEventListener('keydown', e => { if (e.key === 'Enter') $('play').click(); });
  $('play').onclick = () => {
    if (!roomCode) {
      const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
      roomCode = Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
      history.replaceState(null, '', `/r/${roomCode}`);
      showRoom();
    }
    const name = $('name').value.trim() || 'Skimmer';
    localStorage.setItem('ss_name', name);
    connect(name);
  };

  // ---------- networking ----------
  let ws = null, myId = null, WORLD = 3200;
  let state = null;
  const roster = new Map();
  const disp = new Map(); // smoothed positions by player id
  const trails = [];      // burrower trails, by index
  let shake = 0, lastCause = 'burrower';

  function connect(name) {
    $('error').textContent = '';
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}`);
    ws.onopen = () => ws.send(JSON.stringify({ t: 'join', room: roomCode, name }));
    ws.onmessage = e => handle(JSON.parse(e.data));
    ws.onclose = () => {
      $('hud').classList.add('hidden');
      $('menu').classList.remove('hidden');
      $('death').classList.add('hidden');
      $('results').classList.add('hidden');
      if (myId !== null) $('error').textContent = 'Disconnected. Join again to keep playing.';
      myId = null; state = null;
    };
  }

  function handle(m) {
    if (m.t === 'error') { $('error').textContent = m.msg; ws.close(); return; }
    if (m.t === 'welcome') {
      myId = m.id; WORLD = m.world;
      $('menu').classList.add('hidden');
      $('hud').classList.remove('hidden');
      return;
    }
    if (m.t === 'roster') { roster.clear(); for (const p of m.players) roster.set(p.id, p); return; }
    if (m.t === 'state') {
      state = m;
      for (const ev of m.events || []) onEvent(ev);
      updateHud();
    }
  }

  function onEvent(ev) {
    let text = null;
    if (ev.k === 'kill') {
      if (ev.cause === 'eaten') text = `<b>${esc(ev.by)}</b> ate <b>${esc(ev.v)}</b>`;
      else if (ev.cause === 'burrower') text = `<b>${esc(ev.v)}</b> was swallowed by the burrower`;
      else text = `<b>${esc(ev.v)}</b> was lost in the storm`;
      if (ev.vid === myId) lastCause = ev.cause === 'eaten' ? `Eaten by ${ev.by}` : ev.cause === 'burrower' ? 'Swallowed by the sand' : 'Lost in the storm';
    } else if (ev.k === 'join') text = `${esc(ev.name)} joined`;
    else if (ev.k === 'leave') text = `${esc(ev.name)} left`;
    else if (ev.k === 'burrower') text = `<b style="color:#ff7a4a">Another burrower wakes…</b>`;
    else if (ev.k === 'round') text = `<b style="color:#ffcf7a">New round!</b>`;
    else if (ev.k === 'erupt') {
      const me = myDisp();
      if (me) { const d = Math.hypot(ev.x - me.x, ev.y - me.y); if (d < 900) shake = Math.max(shake, 14 * (1 - d / 900)); }
    }
    if (text) {
      const div = document.createElement('div');
      div.innerHTML = text;
      $('feed').prepend(div);
      while ($('feed').children.length > 6) $('feed').lastChild.remove();
      setTimeout(() => div.remove(), 6000);
    }
  }
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------- HUD ----------
  function updateHud() {
    const s = state;
    const mm = Math.floor(s.time / 60), ss = String(s.time % 60).padStart(2, '0');
    $('timer').textContent = s.phase === 'playing' ? `${mm}:${ss}` : '';
    const storming = s.phase === 'playing' && s.storm < WORLD * 0.72 - 1;
    $('timer').classList.toggle('urgent', storming);
    $('stormWarn').classList.toggle('hidden', !storming);

    const me = s.players.find(p => p[0] === myId);
    $('myShards').textContent = me ? me[4] : 0;

    const sorted = [...s.players].sort((a, b) => b[4] - a[4]).slice(0, 8);
    $('leaderboard').innerHTML = sorted.map((p, i) => {
      const r = roster.get(p[0]) || { name: '?', color: '#fff' };
      return `<div class="row ${p[0] === myId ? 'me' : ''}"><span><span class="dot" style="background:${r.color}"></span>${i + 1}. ${esc(r.name)}</span><span>${p[4]}</span></div>`;
    }).join('');

    const dead = me && !me[5] && s.phase === 'playing';
    $('death').classList.toggle('hidden', !dead);
    if (dead) { $('deathMsg').textContent = lastCause; $('respawn').textContent = me[8]; }

    $('results').classList.toggle('hidden', s.phase !== 'intermission');
    if (s.phase === 'intermission' && s.results) {
      $('nextRound').textContent = s.time;
      $('resultsTable').innerHTML = s.results.map((r, i) =>
        `<tr><td>${i === 0 ? '🏆' : i + 1}</td><td><span class="dot" style="background:${r.color}"></span>${esc(r.name)}${r.bot ? ' <span class="dim">(bot)</span>' : ''}</td><td class="n">${r.shards}</td><td class="n dim">${r.kills} ${r.kills === 1 ? 'eat' : 'eats'}</td></tr>`
      ).join('');
    }
  }

  // ---------- input ----------
  let mouseX = innerWidth / 2, mouseY = innerHeight / 2, mouseDown = false, spaceDown = false, touchBoost = false;
  addEventListener('mousemove', e => { mouseX = e.clientX; mouseY = e.clientY; });
  canvas.addEventListener('mousedown', () => mouseDown = true);
  addEventListener('mouseup', () => mouseDown = false);
  addEventListener('keydown', e => { if (e.code === 'Space' && document.activeElement !== $('name')) { spaceDown = true; e.preventDefault(); } });
  addEventListener('keyup', e => { if (e.code === 'Space') spaceDown = false; });
  canvas.addEventListener('touchstart', touch, { passive: false });
  canvas.addEventListener('touchmove', touch, { passive: false });
  canvas.addEventListener('touchend', touch, { passive: false });
  function touch(e) {
    e.preventDefault();
    if (e.touches.length) { mouseX = e.touches[0].clientX; mouseY = e.touches[0].clientY; }
    touchBoost = e.touches.length >= 2;
  }
  setInterval(() => {
    if (!ws || ws.readyState !== 1 || myId === null) return;
    const me = myDisp();
    if (!me) return;
    const a = Math.atan2(mouseY - innerHeight / 2, mouseX - innerWidth / 2);
    ws.send(JSON.stringify({ t: 'input', a: +a.toFixed(3), b: mouseDown || spaceDown || touchBoost }));
  }, 50);

  // ---------- rendering ----------
  const radiusFor = s => 16 + Math.sqrt(Math.max(0, s)) * 2.3;
  function myDisp() { return disp.get(myId); }

  let dpr = 1;
  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr;
  }
  addEventListener('resize', resize); resize();

  // sand tile with dune ridges
  const tile = document.createElement('canvas');
  tile.width = tile.height = 512;
  (() => {
    const t = tile.getContext('2d');
    t.fillStyle = '#d9a35f'; t.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 14; i++) {
      t.strokeStyle = i % 2 ? 'rgba(160,100,45,0.22)' : 'rgba(255,225,170,0.25)';
      t.lineWidth = 3 + (i % 3) * 2;
      t.beginPath();
      for (let x = -10; x <= 522; x += 8) {
        const y = i * 37 + Math.sin((x / 512) * Math.PI * 2 * 2 + i) * 14 + Math.sin((x / 512) * Math.PI * 2 * 3 + i * 2) * 6;
        x < 0 ? t.moveTo(x, y) : t.lineTo(x, y);
      }
      t.stroke();
    }
    for (let i = 0; i < 900; i++) {
      t.fillStyle = Math.random() < 0.5 ? 'rgba(120,70,30,0.12)' : 'rgba(255,240,200,0.15)';
      t.fillRect(Math.random() * 512, Math.random() * 512, 2, 2);
    }
  })();
  const sandPattern = ctx.createPattern(tile, 'repeat');

  let last = performance.now(), time = 0;
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now; time += dt;
    draw(dt);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  function draw(dt) {
    const W = canvas.width, H = canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#1a120b'; ctx.fillRect(0, 0, W, H);
    if (!state) { drawIdle(W, H); return; }

    // smooth player positions
    const k = 1 - Math.exp(-dt * 14);
    const seen = new Set();
    for (const p of state.players) {
      seen.add(p[0]);
      let d = disp.get(p[0]);
      if (!d || Math.hypot(d.x - p[1], d.y - p[2]) > 400) { d = { x: p[1], y: p[2], a: p[3], s: p[4] }; disp.set(p[0], d); }
      d.x += (p[1] - d.x) * k; d.y += (p[2] - d.y) * k;
      let da = p[3] - d.a; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI;
      d.a += da * k; d.s += (p[4] - d.s) * k;
    }
    for (const id of disp.keys()) if (!seen.has(id)) disp.delete(id);

    const me = myDisp() || { x: WORLD / 2, y: WORLD / 2, s: 0 };
    const myR = radiusFor(me.s);
    const base = Math.min(W, H) / 950;
    const scale = base * Math.max(0.55, Math.min(1, 1.12 - myR / 260));
    shake *= Math.exp(-dt * 6);
    const sx = (Math.random() - 0.5) * shake * dpr, sy = (Math.random() - 0.5) * shake * dpr;
    ctx.setTransform(scale, 0, 0, scale, W / 2 - me.x * scale + sx, H / 2 - me.y * scale + sy);

    // ground
    ctx.fillStyle = sandPattern;
    ctx.fillRect(0, 0, WORLD, WORLD);
    ctx.strokeStyle = 'rgba(60,30,10,0.6)'; ctx.lineWidth = 12;
    ctx.strokeRect(0, 0, WORLD, WORLD);

    drawBurrowersUnder();

    // shards
    const sh = state.shards;
    for (let i = 0; i < sh.length; i += 3) {
      const x = sh[i], y = sh[i + 1], v = sh[i + 2];
      const big = v >= 5, sz = big ? 9 : v >= 2 ? 7 : 5;
      const tw = 0.75 + 0.25 * Math.sin(time * 4 + x * 0.05 + y * 0.03);
      ctx.fillStyle = big ? `rgba(255,120,220,${0.25 * tw})` : `rgba(120,240,255,${0.22 * tw})`;
      ctx.beginPath(); ctx.arc(x, y, sz * 2.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = big ? '#ff9ae6' : '#bff7ff';
      ctx.beginPath(); ctx.moveTo(x, y - sz); ctx.lineTo(x + sz * 0.7, y); ctx.lineTo(x, y + sz); ctx.lineTo(x - sz * 0.7, y); ctx.closePath(); ctx.fill();
    }

    // players (smallest first so big ones draw on top)
    const order = [...state.players].filter(p => p[5]).sort((a, b) => a[4] - b[4]);
    for (const p of order) drawSkimmer(p, disp.get(p[0]));

    drawBurrowersOver();
    drawStorm(me, W, H, scale);
    drawMinimap();
  }

  function drawIdle(W, H) {
    ctx.save();
    ctx.translate(-(time * 20) % 512, -(time * 8) % 512);
    ctx.fillStyle = sandPattern;
    ctx.fillRect(0, 0, W + 512, H + 512);
    ctx.restore();
    ctx.fillStyle = 'rgba(20,10,4,0.35)'; ctx.fillRect(0, 0, W, H);
  }

  function drawSkimmer(p, d) {
    const r = roster.get(p[0]) || { name: '', color: '#fff' };
    const R = radiusFor(d.s);
    ctx.save();
    ctx.translate(d.x, d.y);
    // shadow
    ctx.fillStyle = 'rgba(60,30,10,0.25)';
    ctx.beginPath(); ctx.ellipse(6, 8, R * 1.05, R * 0.8, 0, 0, Math.PI * 2); ctx.fill();
    ctx.rotate(d.a);
    // boost flame
    if (p[7]) {
      const f = 0.7 + Math.random() * 0.5;
      ctx.fillStyle = 'rgba(255,170,60,0.85)';
      ctx.beginPath(); ctx.moveTo(-R * 0.7, -R * 0.35); ctx.lineTo(-R * (1.5 + f), 0); ctx.lineTo(-R * 0.7, R * 0.35); ctx.fill();
    }
    // sand wake
    ctx.strokeStyle = 'rgba(255,235,200,0.35)'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(-R * 0.6, -R * 0.75); ctx.lineTo(-R * 1.6, -R * 1.05); ctx.moveTo(-R * 0.6, R * 0.75); ctx.lineTo(-R * 1.6, R * 1.05); ctx.stroke();
    // hull
    ctx.fillStyle = r.color;
    ctx.strokeStyle = 'rgba(30,15,5,0.8)'; ctx.lineWidth = Math.max(2, R * 0.1);
    ctx.beginPath();
    ctx.moveTo(R * 1.15, 0);
    ctx.quadraticCurveTo(R * 0.2, -R * 1.0, -R * 0.8, -R * 0.75);
    ctx.lineTo(-R * 0.55, 0);
    ctx.lineTo(-R * 0.8, R * 0.75);
    ctx.quadraticCurveTo(R * 0.2, R * 1.0, R * 1.15, 0);
    ctx.closePath(); ctx.fill(); ctx.stroke();
    // canopy
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.beginPath(); ctx.ellipse(R * 0.25, 0, R * 0.32, R * 0.2, 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    // spawn shield
    if (p[6]) {
      ctx.strokeStyle = `rgba(190,240,255,${0.4 + 0.3 * Math.sin(time * 10)})`; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(d.x, d.y, R * 1.35, 0, Math.PI * 2); ctx.stroke();
    }
    // name tag
    ctx.font = `700 ${Math.max(13, R * 0.55)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(30,15,5,0.7)'; ctx.fillStyle = p[0] === myId ? '#fff' : '#fff4e0';
    const label = `${r.name} · ${p[4]}`;
    ctx.strokeText(label, d.x, d.y - R * 1.45); ctx.fillText(label, d.x, d.y - R * 1.45);
  }

  // burrower layer drawn beneath skimmers: ripples, trails, warning zones
  function drawBurrowersUnder() {
    state.burrowers.forEach((b, i) => {
      const [x, y, st, rad] = b;
      const tr = trails[i] || (trails[i] = []);
      const lastPt = tr[tr.length - 1];
      if (!lastPt || Math.hypot(lastPt.x - x, lastPt.y - y) > 18) tr.push({ x, y, t: time });
      while (tr.length && time - tr[0].t > 2.5) tr.shift();
      if (lastPt && Math.hypot(lastPt.x - x, lastPt.y - y) > 600) tr.length = 0;

      // raised sand trail
      for (const pt of tr) {
        const age = (time - pt.t) / 2.5;
        ctx.fillStyle = `rgba(150,90,40,${0.35 * (1 - age)})`;
        ctx.beginPath(); ctx.ellipse(pt.x, pt.y, 34 * (1 - age * 0.5), 26 * (1 - age * 0.5), 0, 0, Math.PI * 2); ctx.fill();
      }
      if (st === 'roam' || st === 'warn') {
        // ripples at the head
        for (let j = 0; j < 3; j++) {
          const ph = ((time * 1.4 + j / 3) % 1);
          ctx.strokeStyle = `rgba(110,60,20,${0.5 * (1 - ph)})`; ctx.lineWidth = 4;
          ctx.beginPath(); ctx.arc(x, y, 30 + ph * 90, 0, Math.PI * 2); ctx.stroke();
        }
      }
      if (st === 'warn') {
        const urgency = 1 - b[6] / 1.9;
        ctx.fillStyle = `rgba(200,40,20,${0.12 + 0.18 * urgency + 0.08 * Math.sin(time * (10 + urgency * 20))})`;
        ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(255,80,40,0.9)'; ctx.lineWidth = 5; ctx.setLineDash([22, 14]);
        ctx.beginPath(); ctx.arc(x, y, rad, time * 0.8, time * 0.8 + Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
        // closing countdown ring
        ctx.strokeStyle = 'rgba(255,220,180,0.8)'; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(x, y, rad * (1 - urgency) + 8, 0, Math.PI * 2); ctx.stroke();
        // cracks
        ctx.strokeStyle = 'rgba(70,25,10,0.6)'; ctx.lineWidth = 3;
        for (let c = 0; c < 8; c++) {
          const a = c * 0.785 + 0.3;
          ctx.beginPath(); ctx.moveTo(x, y);
          ctx.lineTo(x + Math.cos(a) * rad * 0.5 * urgency, y + Math.sin(a + 0.2) * rad * 0.5 * urgency);
          ctx.lineTo(x + Math.cos(a + 0.15) * rad * 0.9 * urgency, y + Math.sin(a) * rad * 0.9 * urgency);
          ctx.stroke();
        }
      }
    });
    trails.length = state.burrowers.length;
  }

  // the burrower itself, drawn above skimmers when it surfaces
  function drawBurrowersOver() {
    for (const b of state.burrowers) {
      const [x, y, st, rad, , , timer] = b;
      if (st !== 'erupt' && st !== 'rest') continue;
      const t = st === 'erupt' ? 1 - timer / 0.9 : 1 + (1 - timer / 1.2);
      const rise = st === 'erupt' ? Math.min(1, t * 3) : Math.max(0, 1 - (t - 1) * 1.2);
      if (rise <= 0) continue;
      const R = rad * rise;
      // churned sand ring
      ctx.fillStyle = `rgba(120,70,30,${0.6 * rise})`;
      ctx.beginPath(); ctx.arc(x, y, R * 1.08, 0, Math.PI * 2); ctx.fill();
      // body
      const g = ctx.createRadialGradient(x, y, R * 0.2, x, y, R);
      g.addColorStop(0, '#2a0f08'); g.addColorStop(0.55, '#5a2a18'); g.addColorStop(1, '#8a5a3a');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, R * 0.95, 0, Math.PI * 2); ctx.fill();
      // segment rings
      ctx.strokeStyle = 'rgba(40,15,5,0.6)'; ctx.lineWidth = 6;
      for (let s = 0.75; s > 0.4; s -= 0.15) { ctx.beginPath(); ctx.arc(x, y, R * s, 0, Math.PI * 2); ctx.stroke(); }
      // teeth
      ctx.fillStyle = '#f3e6c8';
      const n = 18;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + time * 0.6;
        const ox = x + Math.cos(a) * R * 0.42, oy = y + Math.sin(a) * R * 0.42;
        ctx.beginPath();
        ctx.moveTo(ox + Math.cos(a + 1.57) * 8, oy + Math.sin(a + 1.57) * 8);
        ctx.lineTo(ox - Math.cos(a + 1.57) * 8, oy - Math.sin(a + 1.57) * 8);
        ctx.lineTo(x + Math.cos(a) * R * 0.22, y + Math.sin(a) * R * 0.22);
        ctx.fill();
      }
      ctx.fillStyle = '#0d0402';
      ctx.beginPath(); ctx.arc(x, y, R * 0.2, 0, Math.PI * 2); ctx.fill();
    }
  }

  function drawStorm(me, W, H, scale) {
    const c = WORLD / 2, r = state.storm;
    if (r >= WORLD * 0.72 - 1) return; // storm hasn't started closing in
    const halfW = W / 2 / scale + 200, halfH = H / 2 / scale + 200;
    if (Math.hypot(me.x - c, me.y - c) + Math.hypot(halfW, halfH) < r) return; // storm not on screen
    ctx.save();
    ctx.beginPath();
    ctx.rect(me.x - halfW, me.y - halfH, halfW * 2, halfH * 2);
    ctx.moveTo(c + r, c);
    ctx.arc(c, c, r, 0, Math.PI * 2, true);
    ctx.fillStyle = `rgba(190,90,30,${0.45 + 0.05 * Math.sin(time * 3)})`;
    ctx.fill('evenodd');
    ctx.strokeStyle = 'rgba(255,170,80,0.9)'; ctx.lineWidth = 8;
    ctx.beginPath(); ctx.arc(c, c, r, 0, Math.PI * 2); ctx.stroke();
    // blowing grit
    ctx.fillStyle = 'rgba(255,220,170,0.35)';
    for (let i = 0; i < 90; i++) {
      const gx = me.x - halfW + ((i * 263 + time * 420) % (halfW * 2));
      const gy = me.y - halfH + ((i * 151 + time * 90 + Math.sin(i) * 40) % (halfH * 2));
      if (Math.hypot(gx - c, gy - c) > r) ctx.fillRect(gx, gy, 16, 2);
    }
    ctx.restore();
  }

  function drawMinimap() {
    const S = mini.width, k = S / WORLD;
    mctx.clearRect(0, 0, S, S);
    mctx.save();
    mctx.beginPath(); mctx.arc(S / 2, S / 2, S / 2, 0, Math.PI * 2); mctx.clip();
    mctx.fillStyle = 'rgba(217,163,95,0.35)'; mctx.fillRect(0, 0, S, S);
    mctx.strokeStyle = 'rgba(255,150,60,0.9)'; mctx.lineWidth = 2;
    mctx.beginPath(); mctx.arc(S / 2, S / 2, state.storm * k, 0, Math.PI * 2); mctx.stroke();
    for (const b of state.burrowers) {
      mctx.fillStyle = b[2] === 'warn' || b[2] === 'erupt' ? '#ff3a1a' : 'rgba(90,40,15,0.9)';
      mctx.beginPath(); mctx.arc(b[0] * k, b[1] * k, b[2] === 'warn' ? 6 : 4, 0, Math.PI * 2); mctx.fill();
    }
    for (const p of state.players) {
      if (!p[5]) continue;
      const r = roster.get(p[0]) || { color: '#fff' };
      mctx.fillStyle = r.color;
      const s = p[0] === myId ? 5 : 3;
      mctx.beginPath(); mctx.arc(p[1] * k, p[2] * k, s, 0, Math.PI * 2); mctx.fill();
      if (p[0] === myId) { mctx.strokeStyle = '#fff'; mctx.lineWidth = 1.5; mctx.stroke(); }
    }
    mctx.restore();
  }
})();
