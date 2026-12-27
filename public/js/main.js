// Sandskimmers client: menu, networking, HUD and input. Rendering lives in renderer.js.
import { Renderer } from './renderer.js';

const $ = id => document.getElementById(id);
const mini = $('minimap'), mctx = mini.getContext('2d');

// ---------- renderer (procedural textures are generated here, behind the menu)
let renderer = null;
try {
  renderer = new Renderer($('game'), $('labels'));
} catch (e) {
  console.error(e);
  $('error').textContent = 'Your browser could not start WebGL 2. Try a recent Chrome, Edge or Firefox.';
  $('play').disabled = true;
}
const savedQ = localStorage.getItem('ss_quality');
if (renderer && savedQ) renderer.setQuality(savedQ);
updateQualityButton();

// ---------- menu / room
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
$('quality').onclick = () => {
  if (!renderer) return;
  renderer.setQuality(renderer.quality === 'high' ? 'low' : 'high');
  localStorage.setItem('ss_quality', renderer.quality);
  updateQualityButton();
};
function updateQualityButton() { if (renderer) $('quality').textContent = `Graphics: ${renderer.quality === 'high' ? 'High' : 'Low'}`; }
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

// ---------- networking
let ws = null, myId = null, WORLD = 2600, map = null, maxHumans = 8;
let state = null;
const roster = new Map();
let lastCause = 'Swallowed by the sand';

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
    myId = m.id; WORLD = m.world; map = m.map; maxHumans = m.maxHumans || 8;
    renderer.buildWorld(WORLD, map);
    $('menu').classList.add('hidden');
    $('hud').classList.remove('hidden');
    startAutoQuality();
    return;
  }
  if (m.t === 'roster') { roster.clear(); for (const p of m.players) roster.set(p.id, p); updateCount(); return; }
  if (m.t === 'state') {
    state = m;
    for (const ev of m.events || []) onEvent(ev);
    updateHud();
  }
}

function updateCount() {
  const humans = [...roster.values()].filter(p => !p.bot).length;
  $('count').textContent = `${humans}/${maxHumans} players`;
}

function onEvent(ev) {
  let text = null;
  if (ev.k === 'kill') {
    if (ev.cause === 'eaten') text = `<b>${esc(ev.by)}</b> ate <b>${esc(ev.v)}</b>`;
    else if (ev.cause === 'burrower') text = `<b>${esc(ev.v)}</b> was swallowed by the burrower`;
    else text = `<b>${esc(ev.v)}</b> was lost in the storm`;
    if (ev.vid === myId) lastCause = ev.cause === 'eaten' ? `Eaten by ${ev.by}` : ev.cause === 'burrower' ? 'Swallowed by the sand' : 'Lost in the storm';
    const victim = renderer.players.get(ev.vid), info = roster.get(ev.vid);
    if (victim) renderer.burst(victim.x, victim.z, info ? info.color : '#ffffff', 45, 0.9);
  } else if (ev.k === 'join') text = `${esc(ev.name)} joined`;
  else if (ev.k === 'leave') text = `${esc(ev.name)} left`;
  else if (ev.k === 'burrower') text = `<b style="color:#ff7a4a">Another burrower wakes…</b>`;
  else if (ev.k === 'round') text = `<b style="color:#ffcf7a">New round!</b>`;
  else if (ev.k === 'erupt') {
    const me = renderer.players.get(myId);
    if (me) {
      const d = Math.hypot(ev.x - me.x, ev.y - me.z);
      if (d < 1000) { renderer.shake(26 * (1 - d / 1000)); renderer.flashOnce(0.6 * (1 - d / 1000)); }
    }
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

// ---------- HUD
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

function drawMinimap() {
  if (!state || !map) return;
  const S = mini.width, k = S / WORLD;
  mctx.clearRect(0, 0, S, S);
  mctx.save();
  mctx.beginPath(); mctx.arc(S / 2, S / 2, S / 2, 0, Math.PI * 2); mctx.clip();
  mctx.fillStyle = 'rgba(217,163,95,0.35)'; mctx.fillRect(0, 0, S, S);
  mctx.fillStyle = 'rgba(120,220,235,0.55)';
  for (const p of map.pans) { mctx.beginPath(); mctx.arc(p.x * k, p.y * k, p.r * k, 0, Math.PI * 2); mctx.fill(); }
  mctx.fillStyle = 'rgba(70,40,25,0.8)';
  for (const o of map.obstacles) { mctx.beginPath(); mctx.arc(o.x * k, o.y * k, Math.max(1.2, o.r * k), 0, Math.PI * 2); mctx.fill(); }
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

// ---------- input
let mouseX = innerWidth / 2, mouseY = innerHeight / 3, mouseDown = false, spaceDown = false, touchBoost = false;
addEventListener('mousemove', e => { mouseX = e.clientX; mouseY = e.clientY; });
$('game').addEventListener('mousedown', () => mouseDown = true);
addEventListener('mouseup', () => mouseDown = false);
addEventListener('keydown', e => { if (e.code === 'Space' && document.activeElement !== $('name')) { spaceDown = true; e.preventDefault(); } });
addEventListener('keyup', e => { if (e.code === 'Space') spaceDown = false; });
const touch = e => {
  e.preventDefault();
  if (e.touches.length) { mouseX = e.touches[0].clientX; mouseY = e.touches[0].clientY; }
  touchBoost = e.touches.length >= 2;
};
for (const t of ['touchstart', 'touchmove', 'touchend']) $('game').addEventListener(t, touch, { passive: false });
setInterval(() => {
  if (!ws || ws.readyState !== 1 || myId === null || !renderer) return;
  const me = renderer.players.get(myId);
  const hit = renderer.screenToGround(mouseX, mouseY);
  if (!me || !hit) return;
  const a = Math.atan2(hit.y - me.z, hit.x - me.x);
  ws.send(JSON.stringify({ t: 'input', a: +a.toFixed(3), b: mouseDown || spaceDown || touchBoost }));
}, 50);

// ---------- auto quality: drop to Low if the first seconds run slowly
let frames = 0, autoStart = 0, autoDone = !!savedQ;
function startAutoQuality() { if (!autoDone) { frames = 0; autoStart = performance.now(); } }
function checkAutoQuality(now) {
  if (autoDone || !autoStart) return;
  frames++;
  const elapsed = now - autoStart;
  if (elapsed > 4000) {
    autoDone = true;
    if (frames / (elapsed / 1000) < 38 && renderer.quality === 'high') { renderer.setQuality('low'); updateQualityButton(); }
  }
}

// ---------- main loop
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  if (renderer) {
    const f = window.__ssFake;   // staged scenes for automated screenshots
    renderer.render(dt, f ? f : { state, myId, roster });
    checkAutoQuality(now);
  }
  drawMinimap();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// for automated checks
window.__ss = { get renderer() { return renderer; }, get state() { return state; } };
