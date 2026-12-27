// Sandskimmers client: menu, party lobby, networking, HUD and input.
// Rendering lives in renderer.js, prediction and interpolation in net.js.
import { Renderer, PRESETS } from './renderer.js';
import { Net } from './net.js';
import { sfx, setVolume, unlock } from './audio.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mini = $('minimap'), mctx = mini.getContext('2d');
const COLORS = ['#e8553d', '#3da5e8', '#5fd16a', '#e8c23d', '#b15fe8', '#e85fae', '#3de8d0', '#ff8f3d', '#8fa3ff', '#c8ff5f', '#ff5f5f', '#ffffff'];
const DEMO_SEED = 0x5a1d;

// ---------- settings (persisted)
const prefs = {
  name: localStorage.getItem('ss_name') || '',
  color: localStorage.getItem('ss_color') || COLORS[Math.floor(Math.random() * 8)],
  hull: Number(localStorage.getItem('ss_hull') || 0),
  gfx: localStorage.getItem('ss_gfx') || null,
  autoRes: localStorage.getItem('ss_autores') !== '0',
  volume: Number(localStorage.getItem('ss_volume') ?? 0.5),
  stats: localStorage.getItem('ss_stats') === '1',
};
const save = (k, v) => localStorage.setItem('ss_' + k, String(v));
setVolume(prefs.volume);

// ---------- renderer, with a live demo world behind the menu
let renderer = null;
try {
  renderer = new Renderer($('game'), $('labels'));
  renderer.setQuality(prefs.gfx || guessQuality());
  renderer.buildWorld(2600, window.SSWorld.generateMap(2600, DEMO_SEED));
} catch (e) {
  console.error(e);
  $('error').textContent = 'Your browser could not start WebGL 2. Try a recent Chrome, Edge or Firefox.';
  $('playNow').disabled = $('party').disabled = true;
}
function guessQuality() {
  // phones and integrated GPUs start lower; dynamic resolution handles the rest
  if (/Android|iPhone|iPad/i.test(navigator.userAgent)) return 'low';
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
    const name = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '';
    if (/Intel|UHD|Iris|Mali|Adreno|PowerVR|SwiftShader|llvmpipe/i.test(name)) return 'medium';
  } catch {}
  return 'high';
}

// ---------- menu: name, colour, hull
$('name').value = prefs.name;
$('colors').innerHTML = COLORS.map(c => `<button role="radio" data-c="${c}" style="background:${c}" aria-label="Colour ${c}"></button>`).join('');
function syncPickers() {
  for (const b of $('colors').children) b.setAttribute('aria-checked', b.dataset.c === prefs.color);
  for (const b of $('hulls').children) b.setAttribute('aria-checked', Number(b.dataset.hull) === prefs.hull);
}
$('colors').onclick = e => { const c = e.target.dataset.c; if (c) { prefs.color = c; save('color', c); syncPickers(); sfx.click(); } };
$('hulls').onclick = e => { const b = e.target.closest('button'); if (b) { prefs.hull = Number(b.dataset.hull); save('hull', prefs.hull); syncPickers(); sfx.click(); } };
syncPickers();

const pathParty = location.pathname.match(/^\/r\/([A-Za-z0-9]{1,8})/);
let invitedTo = pathParty ? pathParty[1].toUpperCase() : null;
function showInvite() {
  $('partyInvite').classList.toggle('hidden', !invitedTo);
  $('inviteCode').textContent = invitedTo || '';
  $('party').firstChild.textContent = invitedTo ? 'Join party' : 'Party';
  $('party').querySelector('small').textContent = invitedTo ? 'Your friends are waiting in the lobby.' : 'Make a private lobby for friends. You choose the bots.';
}
showInvite();
const myName = () => { const n = $('name').value.trim() || 'Skimmer'; save('name', n); return n; };
$('name').addEventListener('keydown', e => { if (e.key === 'Enter') (invitedTo ? $('party') : $('playNow')).click(); });
$('playNow').onclick = () => { unlock(); connect({ t: 'quickplay' }); };
$('party').onclick = () => { unlock(); connect(invitedTo ? { t: 'party:join', code: invitedTo } : { t: 'party:create' }); };
$('openHowto').onclick = () => $('howto').showModal();
$('openSettings').onclick = () => $('settings').showModal();

// ---------- settings dialog
$('gfx').value = renderer ? renderer.quality : 'high';
$('gfx').onchange = () => { prefs.gfx = $('gfx').value; save('gfx', prefs.gfx); if (renderer) renderer.setQuality(prefs.gfx); };
$('autoRes').checked = prefs.autoRes;
$('autoRes').onchange = () => {
  prefs.autoRes = $('autoRes').checked; save('autores', prefs.autoRes ? 1 : 0);
  if (!prefs.autoRes && renderer) { renderer.resScale = 1; renderer.resize(); }
};
$('volume').value = prefs.volume;
$('volume').oninput = () => { prefs.volume = Number($('volume').value); save('volume', prefs.volume); setVolume(prefs.volume); };
$('showStats').checked = prefs.stats;
$('showStats').onchange = () => { prefs.stats = $('showStats').checked; save('stats', prefs.stats ? 1 : 0); };

// ---------- screens
let current = 'menu';
function show(screen) {
  $('menu').classList.toggle('hidden', screen !== 'menu');
  $('lobby').classList.toggle('hidden', screen !== 'lobby');
  $('hud').classList.toggle('hidden', screen !== 'game');
  if (screen !== 'game') {
    $('death').classList.add('hidden'); $('results').classList.add('hidden'); $('perks').classList.add('hidden');
    for (const el of $('labels').children) el.style.display = 'none';
  }
  current = screen;
}

// ---------- networking
const net = new Net();
let ws = null, myId = null, mode = null, roomCode = null, WORLD = 2600, map = null, perkInfo = {};
let lobbyState = null, latest = null, leaving = false;
const roster = new Map();
let lastCause = '', deathFollow = null;

function connect(first) {
  $('error').textContent = '';
  if (ws) { ws.onclose = null; ws.close(); }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const sock = ws = new WebSocket(`${proto}://${location.host}`);
  sock.onopen = () => sock.send(JSON.stringify({ ...first, name: myName(), color: prefs.color, hull: prefs.hull }));
  sock.onmessage = e => handle(JSON.parse(e.data));
  sock.onerror = () => { if (myId === null) $('error').textContent = 'Could not reach the game server. Check your connection and try again.'; };
  sock.onclose = () => {
    if (sock !== ws) return;
    const wasIn = myId !== null;
    myId = null; latest = null; lobbyState = null; mode = null; net.reset(); roster.clear();
    show('menu');
    if (wasIn && !leaving) $('error').textContent = 'Lost connection to the server. Pick a mode to play again.';
    leaving = false;
    if (renderer) renderer.buildWorld(2600, window.SSWorld.generateMap(2600, DEMO_SEED));
    history.replaceState(null, '', invitedTo ? `/r/${invitedTo}` : '/');
  };
}
function leave() { leaving = true; invitedTo = null; showInvite(); if (ws) ws.close(); }
$('leaveLobby').onclick = leave;
$('leaveGame').onclick = leave;
const send = m => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };
setInterval(() => send({ t: 'ping', c: performance.now() }), 2000);

function handle(m) {
  switch (m.t) {
    case 'error': $('error').textContent = m.msg; leaving = true; ws.close(); return;
    case 'kicked': $('error').textContent = 'The host removed you from the party.'; leaving = true; invitedTo = null; showInvite(); return;
    case 'pong': net.ping = performance.now() - m.c; return;
    case 'welcome':
      myId = m.id; mode = m.mode; roomCode = m.room; WORLD = m.world; map = m.map; perkInfo = m.perks || {};
      net.reset(); net.myId = myId; net.map = map; net.setShards(m.shards || []);
      renderer.buildWorld(WORLD, map);
      if (mode === 'party') { invitedTo = roomCode; history.replaceState(null, '', `/r/${roomCode}`); }
      $('copyLink2').classList.toggle('hidden', mode !== 'party');
      show(mode === 'party' ? 'lobby' : 'game');
      return;
    case 'map': map = m.map; net.map = map; renderer.buildWorld(WORLD, map); return;
    case 'roster': roster.clear(); for (const p of m.players) roster.set(p.id, p); updateCount(); return;
    case 'shards': net.setShards(m.all); return;
    case 'lobby': lobbyState = m; renderLobby(); return;
    case 's':
      net.onState(m, performance.now() / 1000);
      latest = m;
      if (m.ph === 'lobby' && current === 'game') show('lobby');
      if (m.ph !== 'lobby' && current === 'lobby') show('game');
      for (const ev of m.ev || []) onEvent(ev);
      updateHud();
  }
}

function updateCount() {
  const humans = [...roster.values()].filter(p => !p.bot).length, bots = roster.size - humans;
  $('count').textContent = `${humans} ${humans === 1 ? 'player' : 'players'}${bots ? `, ${bots} ${bots === 1 ? 'bot' : 'bots'}` : ''}`;
}

// ---------- lobby
function renderLobby() {
  const L = lobbyState; if (!L) return;
  const isHost = L.host === myId, s = L.settings;
  $('lobbyCode').textContent = L.code;
  $('lobbyCount').textContent = `${L.players.length} of ${s.maxPlayers}`;
  $('lobbyPlayers').innerHTML = L.players.map(p => `<li><span class="dot" style="background:${p.color}"></span>
      <span class="name">${esc(p.name)}${p.id === myId ? ' <span class="tag">(you)</span>' : ''}</span>
      ${p.id === L.host ? '<span class="tag">host</span>' : ''}${p.ready ? '<span class="ready">ready</span>' : ''}
      ${isHost && p.id !== myId ? `<button data-kick="${p.id}" aria-label="Remove ${esc(p.name)}">Remove</button>` : ''}</li>`).join('')
    + (s.bots && s.botCount ? `<li><span class="dot" style="background:#7a7a8a"></span><span class="name">${s.botCount} ${s.botCount === 1 ? 'bot' : 'bots'}</span><span class="tag">${s.difficulty}</span></li>` : '');
  $('setBots').checked = s.bots;
  $('setBotCount').value = s.botCount; $('botCountOut').textContent = s.botCount;
  $('setDifficulty').value = s.difficulty;
  $('setRound').value = s.roundSeconds;
  $('setMax').value = s.maxPlayers; $('maxOut').textContent = s.maxPlayers;
  for (const el of $('settingsForm').querySelectorAll('input,select,button')) el.disabled = !isHost;
  $('setBotCount').disabled = $('setDifficulty').disabled = !isHost || !s.bots;
  $('hostNote').textContent = isHost ? '' : '(the host decides)';
  $('startBtn').classList.toggle('hidden', !isHost);
  $('readyBtn').classList.toggle('hidden', isHost);
  $('lobby').querySelector('.lobbyActions').style.gridTemplateColumns = '1fr';
  const me = L.players.find(p => p.id === myId);
  $('readyBtn').textContent = me && me.ready ? 'Not ready' : "I'm ready";
  const notReady = L.players.filter(p => !p.ready && p.id !== L.host).length;
  $('lobbyWait').textContent = isHost
    ? (L.players.length === 1 ? 'Send the invite link to your friends, or start now to play with bots.' : notReady ? `${notReady} still getting ready. You can start any time.` : 'Everyone is ready.')
    : 'Waiting for the host to start the match.';
}
$('lobbyPlayers').onclick = e => { const id = e.target.dataset.kick; if (id) send({ t: 'party:kick', id: Number(id) }); };
const pushSettings = extra => send({ t: 'party:settings', s: {
  bots: $('setBots').checked, botCount: Number($('setBotCount').value), difficulty: $('setDifficulty').value,
  roundSeconds: Number($('setRound').value), maxPlayers: Number($('setMax').value), ...extra } });
for (const id of ['setBots', 'setBotCount', 'setDifficulty', 'setRound', 'setMax']) $(id).onchange = () => pushSettings();
$('setBotCount').oninput = () => $('botCountOut').textContent = $('setBotCount').value;
$('setMax').oninput = () => $('maxOut').textContent = $('setMax').value;
$('reroll').onclick = () => pushSettings({ reroll: true });
$('readyBtn').onclick = () => { const me = lobbyState && lobbyState.players.find(p => p.id === myId); send({ t: 'party:ready', v: !(me && me.ready) }); };
$('startBtn').onclick = () => send({ t: 'party:start' });
const inviteLink = () => `${location.origin}/r/${roomCode}`;
function copyInvite(btn) {
  const done = () => { const t = btn.textContent; btn.textContent = 'Link copied'; setTimeout(() => btn.textContent = t, 1400); };
  if (navigator.clipboard) navigator.clipboard.writeText(inviteLink()).then(done, () => prompt('Invite link:', inviteLink()));
  else prompt('Invite link:', inviteLink());
}
$('copyInvite').onclick = () => copyInvite($('copyInvite'));
$('copyLink2').onclick = () => copyInvite($('copyLink2'));

// ---------- events
const EVENT_TEXT = {
  relic: ['A relic surfaced. Carry it to a glass pan for +60.', 'hot'],
  meteor: ['Glass meteors incoming. The craters are full of shards.', 'hot'],
  frenzy: ['Burrower frenzy. Keep moving.', 'hot'],
};
let bannerTimer = 0;
function banner(text, cls = '', secs = 4) {
  const b = $('banner');
  b.textContent = text; b.className = cls;
  b.style.animation = 'none'; void b.offsetWidth; b.style.animation = '';
  bannerTimer = secs;
}
function feed(html) {
  const div = document.createElement('div');
  div.innerHTML = html;
  $('feed').prepend(div);
  while ($('feed').children.length > 6) $('feed').lastChild.remove();
  setTimeout(() => div.remove(), 6000);
}
function floater(x, y, text, cls) {
  const p = renderer.toScreen(x, y, 40);
  if (!p) return;
  const el = document.createElement('div');
  el.className = 'floater ' + cls; el.textContent = text;
  el.style.left = `${p.x | 0}px`; el.style.top = `${p.y | 0}px`;
  el.style.transform = 'translate(-50%, -100%)';
  $('floaters').appendChild(el);
  setTimeout(() => el.remove(), 900);
}
const nameOf = id => (roster.get(id) || { name: '?' }).name;
const myPos = () => { const s = renderer.players.get(myId); return s ? { x: s.x, y: s.z } : null; };
const near = (x, y, r = 900) => { const m = myPos(); return m && Math.hypot(m.x - x, m.y - y) < r; };

function onEvent(ev) {
  const me = myPos();
  switch (ev.k) {
    case 'kill': {
      const victim = renderer.players.get(ev.vid), info = roster.get(ev.vid);
      if (victim) renderer.burst(victim.x, victim.z, info ? info.color : '#ffffff', 45, 0.9);
      if (ev.cause === 'eaten') feed(`<b>${esc(ev.by)}</b> ate <b>${esc(ev.v)}</b>`);
      else if (ev.cause === 'burrower') feed(`<b>${esc(ev.v)}</b> was swallowed by a burrower`);
      else feed(`<b>${esc(ev.v)}</b> was lost in the storm`);
      if (ev.vid === myId) {
        lastCause = ev.cause === 'eaten' ? `Eaten by ${ev.by}` : ev.cause === 'burrower' ? 'Swallowed by the sand' : 'Lost in the storm';
        sfx.die(); renderer.shake(18);
        deathFollow = ev.kid || null;
      } else if (ev.kid === myId) { sfx.eat(); renderer.shake(8); floater(ev.x, ev.y, `Ate ${ev.v}`, 'gain'); }
      return;
    }
    case 'join': feed(`${esc(ev.name)} joined`); return;
    case 'leave': feed(`${esc(ev.name)} left`); return;
    case 'burrower': feed('<b style="color:#ff9a6a">Another burrower wakes</b>'); return;
    case 'round': banner('New round. Bank your shards on the glass.', 'cool', 3); return;
    case 'erupt':
      if (me) {
        const d = Math.hypot(ev.x - me.x, ev.y - me.y);
        if (d < 1000) { renderer.shake(26 * (1 - d / 1000)); renderer.flashOnce(0.6 * (1 - d / 1000)); sfx.rumble(1 - d / 1000); }
      }
      return;
    case 'dash': {
      const s = renderer.players.get(ev.id);
      if (s) renderer.ring(s.x, s.z, 40 + s.grp.scale.x, '#ffb070', 0.35, 0.3);
      if (ev.id === myId) sfx.dash();
      return;
    }
    case 'pulse':
      renderer.ring(ev.x, ev.y, ev.r, '#9cf2ff', 0.55, 0.1);
      renderer.burst(ev.x, ev.y, '#d8a868', 24, 0.6);
      if (ev.id === myId || near(ev.x, ev.y, 600)) { sfx.pulse(); renderer.shake(ev.id === myId ? 6 : 10); }
      return;
    case 'bank': {
      const s = renderer.players.get(ev.id);
      if (s) { renderer.ring(s.x, s.z, 90, '#6fe3ee', 0.7, 0.15); floater(s.x, s.z, `+${ev.n + ev.bonus} banked`, 'bank'); }
      if (ev.id === myId) sfx.bank(ev.n);
      if (ev.bonus) feed(`<b>${esc(nameOf(ev.id))}</b> delivered the relic for +${ev.bonus}`);
      return;
    }
    case 'perk': if (ev.id === myId) sfx.perk(); return;
    case 'event': {
      const [text, cls] = EVENT_TEXT[ev.e] || ['Something stirs under the sand', ''];
      banner(text, cls, 5); sfx.event();
      return;
    }
    case 'relic': banner(ev.id === myId ? 'You have the relic. Get to a glass pan.' : `${ev.name} grabbed the relic`, ev.id === myId ? 'cool' : 'hot', 4); return;
    case 'relicDrop': feed(`${esc(ev.name)} dropped the relic`); return;
    case 'meteor':
      renderer.ring(ev.x, ev.y, 140, '#ff9040', 0.6, 0.2);
      renderer.burst(ev.x, ev.y, '#ffb060', 40, 1.2);
      if (near(ev.x, ev.y, 800)) { sfx.meteor(); renderer.shake(14); renderer.flashOnce(0.3); }
      return;
  }
}

// ---------- HUD
let prevCarried = null, perkShown = '';
function updateHud() {
  const s = latest;
  if (!s || current !== 'game') return;
  const mm = Math.floor(s.tm / 60), ss = String(s.tm % 60).padStart(2, '0');
  $('timer').textContent = s.ph === 'playing' ? `${mm}:${ss}` : '';
  const storming = s.ph === 'playing' && s.st < WORLD * 0.72 - 1;
  $('timer').classList.toggle('urgent', storming);
  if (storming && bannerTimer <= 0) banner('The storm is closing in. Stay inside the ring.', 'hot', 1);

  const me = s.p.find(p => p[0] === myId), pm = s.me;
  if (me) {
    $('myCarried').textContent = me[4];
    $('myBanked').textContent = me[9];
    if (prevCarried !== null && me[4] > prevCarried && me[5]) sfx.pickup(me[4] - prevCarried >= 5);
    prevCarried = me[4];
  }
  if (pm) {
    setCooldown($('abDash'), pm.dcd, pm.dmax);
    setCooldown($('abPulse'), pm.pcd, pm.pmax);
    const key = pm.choices ? pm.choices.join() : '';
    if (key !== perkShown) {
      perkShown = key;
      $('perks').classList.toggle('hidden', !pm.choices);
      if (pm.choices) {
        $('perks').innerHTML = `<span class="timer"></span>` + pm.choices.map((id, i) => {
          const info = perkInfo[id] || { name: id, desc: '' };
          const lvl = (pm.perks[id] || 0) + 1;
          return `<button data-pk="${i}"><kbd>${i + 1}</kbd><h3>${esc(info.name)}${lvl > 1 ? ' ' + 'I'.repeat(lvl) : ''}</h3><p>${esc(info.desc)}</p></button>`;
        }).join('');
        sfx.perk();
      }
    }
    if (pm.choices) $('perks').querySelector('.timer').textContent = `Pick a perk. Auto-pick in ${pm.ptime}s`;
    const owned = Object.entries(pm.perks).map(([id, n]) => `<span>${esc((perkInfo[id] || { name: id }).name)}${n > 1 ? ' ×' + n : ''}</span>`).join('');
    const prog = Math.max(0, Math.min(1, 1 - (pm.next - pm.got) / 40));
    $('perkLine').innerHTML = owned + `<span class="next" title="Next perk"><i style="width:${(prog * 100) | 0}%"></i></span>`;
  }

  const rows = [...s.p].sort((a, b) => (b[9] + b[4]) - (a[9] + a[4])).slice(0, 8);
  $('leaderboard').innerHTML = rows.map((p, i) => {
    const r = roster.get(p[0]) || { name: '?', color: '#fff' };
    return `<div class="row ${p[0] === myId ? 'me' : ''}"><span class="pos">${i + 1}</span><span class="dot" style="background:${r.color}"></span><span class="nm">${p[6] & 2 ? '◆ ' : ''}${esc(r.name)}</span><span class="bk" title="banked">${p[9] || ''}</span><span class="sc">${p[9] + p[4]}</span></div>`;
  }).join('');

  const dead = me && !me[5] && s.ph === 'playing';
  $('death').classList.toggle('hidden', !dead);
  if (dead) { $('deathMsg').textContent = lastCause || 'Swallowed by the sand'; $('respawn').textContent = me[7]; }
  else deathFollow = null;

  $('results').classList.toggle('hidden', s.ph !== 'intermission');
  if (s.ph === 'intermission' && s.res) {
    const win = s.res[0];
    $('resultsTitle').textContent = win && win.id === myId ? 'You won the round' : `${win ? win.name : 'Nobody'} won the round`;
    $('resultsNext').textContent = mode === 'party' ? `Back to the lobby in ${s.tm}s` : `Next round in ${s.tm}s`;
    $('resultsTable').innerHTML = `<tr class="muted"><td></td><td></td><td class="n">score</td><td class="n">banked</td><td class="n">eats</td></tr>` +
      s.res.map((r, i) => `<tr class="${r.id === myId ? 'me' : ''}"><td>${i + 1}</td><td><span class="dot" style="background:${r.color}"></span> ${esc(r.name)}${r.bot ? ' <span class="muted">bot</span>' : ''}</td><td class="n">${r.score}</td><td class="n muted">${r.banked}</td><td class="n muted">${r.kills}</td></tr>`).join('');
  }
}
function setCooldown(btn, cd, max) {
  const f = max > 0 ? Math.max(0, Math.min(1, cd / max)) : 0;
  btn.querySelector('.cd').style.strokeDashoffset = (119.4 * f).toFixed(1);
  btn.classList.toggle('cooling', f > 0);
  btn.classList.toggle('ready', f === 0);
}

function drawMinimap(players) {
  if (!latest || !map) return;
  const S = mini.width, k = S / WORLD, s = latest;
  mctx.clearRect(0, 0, S, S);
  mctx.save();
  mctx.beginPath(); mctx.arc(S / 2, S / 2, S / 2, 0, Math.PI * 2); mctx.clip();
  mctx.fillStyle = 'rgba(217,163,95,0.28)'; mctx.fillRect(0, 0, S, S);
  mctx.fillStyle = 'rgba(111,227,238,0.6)';
  for (const p of map.pans) { mctx.beginPath(); mctx.arc(p.x * k, p.y * k, p.r * k, 0, Math.PI * 2); mctx.fill(); }
  mctx.fillStyle = 'rgba(40,24,30,0.85)';
  for (const o of map.obstacles) { mctx.beginPath(); mctx.arc(o.x * k, o.y * k, Math.max(1.2, o.r * k), 0, Math.PI * 2); mctx.fill(); }
  mctx.strokeStyle = 'rgba(255,138,61,0.95)'; mctx.lineWidth = 2;
  mctx.beginPath(); mctx.arc(S / 2, S / 2, s.st * k, 0, Math.PI * 2); mctx.stroke();
  const seismic = s.me && s.me.perks && s.me.perks.seismic;
  for (const b of s.b || []) {
    const active = b[2] === 'warn' || b[2] === 'erupt';
    mctx.fillStyle = active ? '#ff4a2a' : 'rgba(90,40,15,0.9)';
    mctx.beginPath(); mctx.arc(b[0] * k, b[1] * k, active ? 6 : 4, 0, Math.PI * 2); mctx.fill();
    if (seismic && b[2] === 'roam') { mctx.strokeStyle = '#ff4a2a'; mctx.lineWidth = 1; mctx.beginPath(); mctx.arc(b[4] * k, b[5] * k, b[3] * k, 0, Math.PI * 2); mctx.stroke(); }
  }
  for (const m of s.met || []) { mctx.strokeStyle = '#ffb060'; mctx.lineWidth = 1.5; mctx.beginPath(); mctx.arc(m[0] * k, m[1] * k, 5, 0, Math.PI * 2); mctx.stroke(); }
  if (s.rel) {
    const z = 6 + Math.sin(performance.now() / 300) * 1.2;
    mctx.fillStyle = '#ffd27a'; mctx.save(); mctx.translate(s.rel[0] * k, s.rel[1] * k); mctx.rotate(Math.PI / 4);
    mctx.fillRect(-z / 2, -z / 2, z, z); mctx.restore();
  }
  for (const p of players) {
    if (!p.alive) continue;
    const r = roster.get(p.id) || { color: '#fff' };
    mctx.fillStyle = r.color;
    mctx.beginPath(); mctx.arc(p.x * k, p.y * k, p.id === myId ? 5 : 3, 0, Math.PI * 2); mctx.fill();
    if (p.id === myId) { mctx.strokeStyle = '#fff'; mctx.lineWidth = 1.5; mctx.stroke(); }
  }
  mctx.restore();
}

// ---------- input
const input = { a: 0, b: false, dash: false, pulse: false, perk: -1 };
let mouseX = innerWidth / 2, mouseY = innerHeight / 3, mouseDown = false, spaceDown = false, touchBoost = false;
const typing = () => ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement && document.activeElement.tagName);
addEventListener('mousemove', e => { mouseX = e.clientX; mouseY = e.clientY; });
$('game').addEventListener('mousedown', e => { if (e.button === 2) input.dash = true; else mouseDown = true; });
$('game').addEventListener('contextmenu', e => e.preventDefault());
addEventListener('mouseup', e => { if (e.button !== 2) mouseDown = false; });
addEventListener('keydown', e => {
  if (e.code === 'F3') { prefs.stats = !prefs.stats; save('stats', prefs.stats ? 1 : 0); $('showStats').checked = prefs.stats; e.preventDefault(); return; }
  if (current !== 'game' || typing()) return;
  if (e.code === 'Space') { spaceDown = true; e.preventDefault(); }
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') input.dash = true;
  if (e.code === 'KeyE' || e.code === 'KeyQ') input.pulse = true;
  if (['Digit1', 'Digit2', 'Digit3'].includes(e.code)) input.perk = Number(e.code.slice(-1)) - 1;
});
addEventListener('keyup', e => { if (e.code === 'Space') spaceDown = false; });
$('perks').addEventListener('click', e => { const b = e.target.closest('[data-pk]'); if (b) input.perk = Number(b.dataset.pk); });
$('abDash').addEventListener('click', () => input.dash = true);
$('abPulse').addEventListener('click', () => input.pulse = true);
const touch = e => {
  e.preventDefault();
  if (e.touches.length) { mouseX = e.touches[0].clientX; mouseY = e.touches[0].clientY; }
  touchBoost = e.touches.length >= 2;
};
for (const t of ['touchstart', 'touchmove', 'touchend']) $('game').addEventListener(t, touch, { passive: false });

const aimHit = {};
function updateAim() {
  const s = renderer.players.get(myId);
  const hit = renderer.screenToGround(mouseX, mouseY, aimHit);
  input.b = mouseDown || spaceDown || touchBoost;
  if (!s || !hit) return;
  // aim from the predicted position, so steering responds on the very next frame
  const px = net.pred ? net.pred.x : s.x, py = net.pred ? net.pred.y : s.z;
  if (Math.hypot(hit.x - px, hit.y - py) > 6) input.a = Math.atan2(hit.y - py, hit.x - px);
}

// ---------- main loop
let last = performance.now(), avgMs = 16.7, fpsT = 0, frames = 0, fps = 60, warmup = 2;
const emptyMap = new Map();
function frame(now) {
  const rawMs = now - last;
  const dt = Math.min(0.05, rawMs / 1000); last = now;
  avgMs += (Math.min(rawMs, 100) - avgMs) * 0.05;
  frames++; fpsT += rawMs;
  if (fpsT > 500) { fps = Math.round(frames * 1000 / fpsT); frames = 0; fpsT = 0; }
  if (bannerTimer > 0) { bannerTimer -= dt; if (bannerTimer <= 0) $('banner').classList.add('hidden'); else $('banner').classList.remove('hidden'); }

  if (renderer) {
    const f = window.__ssFake;  // staged scenes for automated screenshots
    if (f) renderer.render(dt, f);
    else if (myId !== null && current === 'game') {
      updateAim();
      for (const inp of net.update(dt, input)) send({ t: 'input', ...inp });
      const players = net.view(now / 1000);
      let follow = null;
      if (deathFollow) { const kp = players.find(p => p.id === deathFollow); if (kp) follow = { x: kp.x, y: kp.y }; }
      renderer.render(dt, { players, shards: net.shards, state: latest, myId, roster, follow });
      drawMinimap(players);
    } else {
      // menu and lobby: slow cinematic drift over the dunes
      renderer.render(dt, { players: [], shards: emptyMap, state: null, myId: null, roster, cinematic: true });
    }
    warmup -= dt;
    if (prefs.autoRes && warmup <= 0) renderer.adaptResolution(avgMs);
  }
  const showStats = prefs.stats && current === 'game';
  $('stats').classList.toggle('hidden', !showStats);
  if (showStats && renderer) $('stats').textContent = `${fps} fps, ${Math.round(net.ping)} ms ping, ${renderer.quality} graphics at ${Math.round(renderer.resScale * 100)}% resolution`;
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// for automated checks
window.__ss = { get renderer() { return renderer; }, get state() { return latest; }, get net() { return net; }, get myId() { return myId; }, PRESETS };
