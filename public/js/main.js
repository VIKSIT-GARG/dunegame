// The Hunger client: menu, party lobby, networking, HUD and input.
// Rendering lives in renderer.js and lite.js, prediction and interpolation in net.js.
import { GlassRun, courseMap, drawRun, readRecord, RECORD_KEY, seconds } from './glass-run.js';
import { SandMotion } from './sand.js';
import { LiteRenderer } from './lite.js';
import { Steering, glassHeading, glassObstacles, nearestGlass } from './steering.js';
import { Renderer, PRESETS, GROUND_SCALE_Y } from './renderer.js';
import { Net } from './net.js';
import { sfx, setVolume, unlock } from './audio.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const COLORS = ['#e8553d', '#3da5e8', '#5fd16a', '#e8c23d', '#b15fe8', '#e85fae', '#3de8d0', '#ff8f3d', '#8fa3ff', '#c8ff5f', '#ff5f5f', '#ffffff'];
const DEMO_SEED = 0x5a1d;
const SIM = window.SSSim;
// rule constants mirrored from docs/hunger-spec.md (HUD only; the server is authoritative)
const RULES = { DASH_COST: SIM.K.DASH_COST, DASH_CD: SIM.K.DASH_CD, ERUPT_CD: 2.2, ERUPT_R: SIM.K.ERUPT_RADIUS, FLARE_RADIUS: 260, FLARE_BLIND: 3, FUEL_LOW: 20 };
const NOISE = { cruise: 0.25, boost: 0.7, dash: 1.0, pick: 0.6, pickBig: 0.9, flare: 1.0, empty: 0.1 };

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
let renderer, lite, webgl;
function selectGraphics(quality) {
  if (quality !== 'lite') {
    try {
      webgl ??= new Renderer($('game'), $('labels'));
      webgl.setQuality(quality);
      if (renderer !== webgl) webgl.buildWorld(2600, window.SSWorld.generateMap(2600, DEMO_SEED));
      renderer = webgl;
    } catch (e) {
      console.warn('WebGL unavailable, using Lite', e);
      quality = 'lite';
    }
  }
  if (quality === 'lite') {
    lite ??= new LiteRenderer($('lite'), GROUND_SCALE_Y);
    lite.buildWorld(2600, window.SSWorld.generateMap(2600, DEMO_SEED));
    renderer = lite;
  }
  $('lite').classList.toggle('hidden', renderer !== lite);
  $('autoRes').disabled = renderer === lite;
  $('gfx').value = renderer.quality;
}
selectGraphics(prefs.gfx || guessQuality());
const hudOptions = renderer === lite ? { willReadFrequently: true } : {};
const mini = $('minimap'), mctx = mini.getContext('2d', hudOptions);
// renderer one-shots are new; call them only if this renderer build has them
const R = (method, ...args) => { if (renderer && typeof renderer[method] === 'function') { try { return renderer[method](...args); } catch (e) { console.error(e); } } };
function guessQuality() {
  // phones and integrated GPUs start lower; dynamic resolution handles the rest
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
    const name = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '';
    if (!gl || /SwiftShader|llvmpipe|software/i.test(name)) return 'lite';
    if (/Android|iPhone|iPad/i.test(navigator.userAgent)) return 'low';
    if (/Intel|UHD|Iris|Mali|Adreno|PowerVR/i.test(name)) return 'medium';
  } catch {}
  return 'high';
}

// ---------- menu: name, colour, hull
$('name').value = prefs.name;
$('colors').innerHTML = COLORS.map(c => `<button role="radio" data-c="${c}" style="background:${c}" aria-label="Colour ${c}"></button>`).join('');
const perks = [
  'Dash recharges in 2 seconds',
  'Collect crystals from 50% farther away',
  'Make 36% less noise while boosting',
];
if (!SIM.HULLS[prefs.hull]) prefs.hull = 0;
function syncPickers() {
  const i = prefs.hull;
  $('craft').style.color = prefs.color;
  $('craft').dataset.hull = i;
  $('shipTitle').textContent = SIM.HULLS[i].name;
  $('hullPerk').textContent = SIM.HULLS[i].name + ' · ' + perks[i];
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
  $('party').querySelector('small').textContent = invitedTo ? 'Your friends are waiting in the lobby.' : 'Invite friends and set your own rules.';
}
showInvite();
const myName = () => { const n = $('name').value.trim() || 'Skimmer'; save('name', n); return n; };
$('name').addEventListener('keydown', e => { if (e.key === 'Enter') (invitedTo ? $('party') : $('playNow')).click(); });
$('playNow').onclick = () => { unlock(); connect({ t: 'quickplay' }); };
$('party').onclick = () => { unlock(); connect(invitedTo ? { t: 'party:join', code: invitedTo } : { t: 'party:create' }); };
$('openHowto').onclick = () => $('howto').showModal();
$('openSettings').onclick = () => $('settings').showModal();

// ---------- settings dialog
$('gfx').onchange = () => {
  selectGraphics($('gfx').value);
  prefs.gfx = renderer.quality;
  save('gfx', prefs.gfx);
};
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
    resetControls();
    $('results').classList.add('hidden'); $('blindOut').classList.add('hidden'); $('moment').classList.add('hidden');
    for (const el of $('labels').children) el.style.display = 'none';
  }
  current = screen;
}

// ---------- networking
const net = new Net();
let ws = null, myId = null, mode = null, roomCode = null, WORLD = 2600, map = null;
let lobbyState = null, latest = null, leaving = false;
const roster = new Map();

// per-match client state (reset on welcome / disconnect)
let G = freshGame();
function freshGame() {
  return {
    ph: null, ll: 0, role: 0, rd: 0, rn: 0, huntAt: -1e9, eatenAt: -1e9,
    roundEnd: null, matchEnd: null, blindUntil: 0, prevBlindFlag: false,
    sand: new SandMotion(), guide: null, danger: 0, warns: [], ripples: [], lastRippleK: -1, rpView: [], rpTick: 0,
    dusk: 0, duskSent: -1, noise: 0, noiseRaw: 0, dashNoise: 0, pickNoise: 0, pickNoiseV: 0, flareNoise: 0,
    prevDashT: 0, maxThumpers: 0, lowWarned: 0, lastCount: -1, view: [],
  };
}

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
    myId = null; latest = null; lobbyState = null; mode = null; net.reset(); roster.clear(); G = freshGame();
    show('menu');
    if (wasIn && !leaving) $('error').textContent = 'Lost connection to the server. Pick a mode to play again.';
    leaving = false;
    R('setDusk', 0);
    if (renderer) renderer.buildWorld(2600, window.SSWorld.generateMap(2600, DEMO_SEED));
    history.replaceState(null, '', invitedTo ? `/r/${invitedTo}` : '/');
  };
}
function leave() {
  if (run) {
    run = null;
    $('hud').classList.remove('racing');
    $('raceMessage').classList.add('hidden');
    show('menu');
    renderer.buildWorld(WORLD, window.SSWorld.generateMap(WORLD, DEMO_SEED));
    return;
  }
  leaving = true; invitedTo = null; showInvite(); if (ws) ws.close();
}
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
      myId = m.id; mode = m.mode; roomCode = m.room; WORLD = m.world; map = m.map;
      net.reset(); net.myId = myId; net.map = map; net.setShards(m.shards || []);
      G = freshGame();
      renderer.buildWorld(WORLD, map);
      if (mode === 'party') { invitedTo = roomCode; history.replaceState(null, '', `/r/${roomCode}`); }
      $('copyLink2').classList.toggle('hidden', mode !== 'party');
      show(mode === 'party' ? 'lobby' : 'game');
      return;
    case 'map': map = m.map; net.map = map; renderer.buildWorld(WORLD, map); return;
    case 'roster': roster.clear(); for (const p of m.players) roster.set(p.id, p); updateCount(); return;
    case 'shards': net.setShards(m.all); return;
    case 'lobby': lobbyState = m; renderLobby(); return;
    case 's': onState(m); return;
  }
}

function onState(m) {
  const now = performance.now() / 1000;
  if (m.me?.alive && (!latest?.me?.alive || (m.ph === 'drop' && G.ph !== 'drop'))) resetControls(m.me.a);
  net.onState(m, now);
  latest = m;
  G.sand.sample(m, now, pansNow(), WORLD);
  if (m.ph === 'lobby' && current === 'game') show('lobby');
  if (m.ph !== 'lobby' && current === 'lobby') show('game');
  const me = m.me || {};
  const role = me.role | 0;
  // ripples for the renderer (burrower view only)
  G.rpView = (m.rp || []).map(r => ({ x: r[0], y: r[1], s: r[2] / 9 }));
  G.rpTick = m.k;
  if (role === 1 && m.rp && m.k !== G.lastRippleK) { G.lastRippleK = m.k; onRipples(m.rp, now); }

  G.rd = m.rd; G.rn = m.rn;
  // events first (they carry the context: eaten, round end...), then derived transitions
  for (const ev of m.ev || []) onEvent(ev, m);
  if (G.role !== role) onRoleChange(G.role, role, m);
  G.role = role;
  if (G.ph !== m.ph) onPhase(G.ph, m.ph, m);
  G.ph = m.ph;
  if (!G.ll && m.ll && m.ph === 'hunt') onLastLight();
  G.ll = m.ll | 0;
  // blinded: our own row carries flag 16 in the burrower view
  const myRow = (m.p || []).find(r => r[0] === myId);
  const blindFlag = !!(myRow && myRow[5] & 16);
  const meBlind = role === 1 ? Number(me.blind) || 0 : 0;
  if ((blindFlag || meBlind > 0) && !G.prevBlindFlag && now > G.blindUntil - 0.5) onBlind(meBlind || RULES.FLARE_BLIND);
  else if (meBlind > 0) G.blindUntil = now + meBlind;   // keep the countdown honest to the server
  G.prevBlindFlag = blindFlag || meBlind > 0;
  if (m.ph === 'drop' && me.thumpers > G.maxThumpers) G.maxThumpers = me.thumpers;
  updateHud();
}

function updateCount() {
  const humans = [...roster.values()].filter(p => !p.bot).length, bots = roster.size - humans;
  $('count').textContent = `${humans} ${humans === 1 ? 'player' : 'players'}${bots ? `, ${bots} ${bots === 1 ? 'bot' : 'bots'}` : ''}`;
}

// ---------- lobby
const segVal = id => Number(($(id).querySelector('[aria-checked=true]') || {}).dataset?.v);
function setSeg(id, v) { for (const b of $(id).children) b.setAttribute('aria-checked', Number(b.dataset.v) === Number(v)); }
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
  setSeg('setRounds', s.rounds ?? 3);
  setSeg('setHunters', s.startHunters ?? 1);
  $('setSabotage').checked = !!s.sabotage;
  $('setBots').checked = s.bots;
  $('setBotCount').value = s.botCount; $('botCountOut').textContent = s.botCount;
  $('setDifficulty').value = s.difficulty;
  $('setRound').value = s.roundSeconds;
  $('setMax').value = s.maxPlayers; $('maxOut').textContent = s.maxPlayers;
  for (const el of $('settingsForm').querySelectorAll('input,select,button')) el.disabled = !isHost;
  $('setBotCount').disabled = $('setDifficulty').disabled = !isHost || !s.bots;
  $('settingsForm').classList.toggle('locked', !isHost);
  $('hostNote').textContent = isHost ? '' : '(locked by the host)';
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
  roundSeconds: Number($('setRound').value), maxPlayers: Number($('setMax').value),
  rounds: segVal('setRounds') || 3, startHunters: segVal('setHunters') || 1, sabotage: $('setSabotage').checked, ...extra } });
for (const id of ['setBots', 'setBotCount', 'setDifficulty', 'setRound', 'setMax', 'setSabotage']) $(id).onchange = () => pushSettings();
for (const id of ['setRounds', 'setHunters']) $(id).onclick = e => {
  const b = e.target.closest('button'); if (!b || b.disabled) return;
  setSeg(id, b.dataset.v); sfx.click(); pushSettings();
};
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

// ---------- banners, big moments, feed, floaters
let bannerTimer = 0, bannerEnd = 0;
function banner(text, cls = '', secs = 4) {
  const b = $('banner');
  b.textContent = text; b.className = cls;
  b.style.animation = 'none'; void b.offsetWidth; b.style.animation = '';
  bannerTimer = secs; bannerEnd = performance.now() / 1000 + secs;
}
let momentTimer = 0, momentPrio = 0, momentEnd = 0;
function moment(cls, kicker, big, sub, secs = 3, prio = 1) {
  if (momentTimer > 0 && prio < momentPrio) return;
  const el = $('moment');
  el.querySelector('.kicker').textContent = kicker || '';
  el.querySelector('.big').textContent = big || '';
  el.querySelector('.sub').textContent = sub || '';
  el.className = cls; void el.offsetWidth; el.classList.add('show');
  momentTimer = secs; momentPrio = prio; momentEnd = performance.now() / 1000 + secs;
}
function feed(html, cls = '') {
  const div = document.createElement('div');
  div.innerHTML = html; if (cls) div.className = cls;
  $('feed').prepend(div);
  while ($('feed').children.length > 6) $('feed').lastChild.remove();
  setTimeout(() => div.remove(), 6000);
}
function floater(x, y, text, cls) {
  const p = renderer && renderer.toScreen(x, y, 40);
  if (!p) return;
  const el = document.createElement('div');
  el.className = 'floater ' + cls; el.textContent = text;
  el.style.left = `${p.x | 0}px`; el.style.top = `${p.y | 0}px`;
  el.style.transform = 'translate(-50%, -100%)';
  $('floaters').appendChild(el);
  setTimeout(() => el.remove(), 900);
}
const info = id => roster.get(id) || { name: id === myId ? myName() : 'Someone', color: '#ffffff' };
const nameOf = id => info(id).name;
const myPos = () => {
  if (net.pred) return { x: net.pred.x, y: net.pred.y };
  const p = G.view.find(v => v.id === myId);
  return p ? { x: p.x, y: p.y } : (latest && latest.me && latest.me.x !== undefined ? { x: latest.me.x, y: latest.me.y } : null);
};
const distTo = (x, y) => { const m = myPos(); return m ? Math.hypot(m.x - x, m.y - y) : Infinity; };
const panOf = x => { const m = myPos(); return m ? Math.max(-1, Math.min(1, (x - m.x) / 700)) : 0; };
const fall = (d, r) => Math.max(0, 1 - d / r);
const roundLabel = () => (G.rn ? `Round ${G.rd} of ${G.rn}` : G.rd ? `Round ${G.rd}` : '');

// ---------- events
function onEvent(ev, m) {
  const now = performance.now() / 1000;
  switch (ev.k) {
    case 'warn': {
      const duration = ev.duration || SIM.K.ERUPT_WINDUP;
      R('warn', ev.x, ev.y, duration);
      G.warns.push({ duration, id: ev.id, x: ev.x, y: ev.y, t: now });
      const d = distTo(ev.x, ev.y), p = ev.id === myId ? 0.8 : fall(d, 1100);
      if (p > 0.05 && !(ev.id === myId && net.strike)) { sfx.warn(p, panOf(ev.x)); R('shake', 4 * p); }
      if (G.role === 0 && d < 260 && ev.id !== myId) banner(m.me?.flares ? 'Strike incoming! Dash or flare!' : 'Strike incoming! Get clear!', 'hot', 0.8);
      return;
    }
    case 'blink':
      if (ev.id !== myId && m.me?.role === 0) R('blink', ev.x, ev.y, ev.tx, ev.ty);
      return;
    case 'block':
      if (ev.id === myId) {
        sfx.hit();
        banner('Shield broke · Dash ready!', 'cool', 1.6);
      } else if (ev.by === myId) banner('Shield shattered', 'hot', 1.4);
      return;
    case 'interrupt':
      G.warns = G.warns.filter(w => w.id !== ev.id);
      R('interrupt', ev.x, ev.y);
      if (ev.by === myId) banner('Eruption canceled · +2', 'cool', 1.6);
      return;
    case 'erupt': {
      for (const w of G.warns) if (w.id === ev.id) w.done = true;
      R('erupt', ev.x, ev.y, !!ev.hit);
      const d = distTo(ev.x, ev.y), p = ev.id === myId ? 1 : fall(d, 1200);
      if (p > 0.03) { sfx.erupt(p, panOf(ev.x)); R('shake', 26 * p); R('flashOnce', 0.5 * p); }
      if (ev.id === myId && !ev.hit) banner('Missed. You are exposed for a moment.', 'hot', 1.6);
      return;
    }
    case 'eaten': {
      const v = info(ev.id);
      R('eaten', ev.x, ev.y, v.color);
      G.warns.push({ x: ev.x, y: ev.y, t: now, eat: true });
      if (ev.id === myId) {
        G.eatenAt = now; bannerTimer = 0; $('banner').classList.add('hidden');
        moment('eaten', nameOf(ev.by) ? `Swallowed by ${nameOf(ev.by)}` : '', 'You were eaten', 'Now you hunt', 3.4, 3);
        $('hud').classList.remove('eatenFx'); void $('hud').offsetWidth; $('hud').classList.add('eatenFx');
        setTimeout(() => $('hud').classList.remove('eatenFx'), 2700);
        sfx.eaten(); R('shake', 30); R('flashOnce', 0.9);
        feed(`You were eaten by <b>${esc(nameOf(ev.by))}</b>`, 'bad');
      } else if (ev.by === myId) {
        sfx.feast(); R('shake', 10); floater(ev.x, ev.y, `Ate ${v.name} +3`, 'eat');
        feed(`You ate <b>${esc(v.name)}</b>`);
      } else {
        feed(`<b>${esc(v.name)}</b> was eaten${ev.by != null ? ` by <b>${esc(nameOf(ev.by))}</b>` : ''}`, 'bad');
      }
      return;
    }
    case 'flare': {
      R('flare', ev.x, ev.y);
      const d = distTo(ev.x, ev.y);
      if (ev.id === myId) G.flareNoise = now + 0.4;
      const p = ev.id === myId ? 1 : fall(d, 1400);
      if (p > 0.03) sfx.flare(p, panOf(ev.x));
      if (G.role === 1 && d < RULES.FLARE_RADIUS + 20 && now > G.blindUntil) onBlind(RULES.FLARE_BLIND);
      else if (p > 0.2) R('flashOnce', 0.35 * p);
      if (ev.id !== myId && G.role === 0) feed(`<b>${esc(nameOf(ev.id))}</b> fired a flare`);
      return;
    }
    case 'thump': {
      R('thump', ev.x, ev.y);
      const p = ev.id === myId ? 1 : fall(distTo(ev.x, ev.y), 900);
      if (p > 0.05) { sfx.thump(p, panOf(ev.x)); R('shake', 3 * p); }
      return;
    }
    case 'pick':
      R('pickup', ev.x, ev.y, !!ev.big);
      if (ev.id === myId) { sfx.pickup(!!ev.big); G.pickNoise = now + 0.3; G.pickNoiseV = ev.big ? NOISE.pickBig : NOISE.pick; }
      return;
    case 'roundEnd': G.roundEnd = { ...ev, rd: m.rd, rn: m.rn }; onRoundEnd(G.roundEnd, m); return;
    case 'matchEnd': G.matchEnd = { ...ev, standings: normStandings(ev.standings || (m.res)) }; onMatchEnd(G.matchEnd); return;
    case 'join': if (ev.name) feed(`${esc(ev.name)} joined`); return;
    case 'leave': if (ev.name) feed(`${esc(ev.name)} left`); return;
    // 'phase' and 'lastlight' are handled from the state fields (ph, ll) so they can't double-fire
  }
}

function onPhase(prev, ph, m) {
  const me = m.me || {};
  if (ph === 'drop') {
    G.danger = 0;
    G.roundEnd = null; G.matchEnd = null; G.maxThumpers = me.thumpers || 0; G.warns.length = 0; G.ripples.length = 0; G.lowWarned = 0;
    $('results').classList.add('hidden');
    const controls = matchMedia('(pointer: coarse)').matches ? 'Drag to steer · Two fingers boost · Hold Brake to turn' : 'WASD, arrows or mouse · Space boosts · X brakes';
    moment('skim', roundLabel(), 'Grab crystals to shield up', controls, 3.2);
  } else if (ph === 'hunt') {
    G.huntAt = performance.now() / 1000;
    $('results').classList.add('hidden');
    huntMoment(me.role | 0);
  } else if (ph === 'final' && !G.matchEnd && m.res) {
    G.matchEnd = { k: 'matchEnd', standings: normStandings(m.res) }; onMatchEnd(G.matchEnd);
  } else if (ph === 'intermission' && !G.roundEnd) {
    onRoundEnd({ winner: (m.sk | 0) > 0 ? 'skimmers' : 'burrowers', survivors: [], crown: null, rd: m.rd, rn: m.rn }, m);
  }
}
function huntMoment(role) {
  if (role === 1) { moment('hunger', roundLabel(), 'You are the Hunger', 'Follow the ripples. Click or Space to erupt.', 3.6, 2); sfx.hungerRise(); }
  else { moment('skim', 'You are a skimmer', 'Watch the moving sand', 'Double-tap Dash to teleport · Two jumps per round', 3.4, 2); sfx.tick(true); }
}
function showCoach() {
  const n = Number(localStorage.getItem('hunger_coach') || 0);
  if (n >= 3) return;
  localStorage.setItem('hunger_coach', String(n + 1));
  const el = $('coach');
  el.classList.remove('hidden', 'fade');
  clearTimeout(showCoach.t1); clearTimeout(showCoach.t2);
  showCoach.t1 = setTimeout(() => el.classList.add('fade'), 9000);
  showCoach.t2 = setTimeout(() => el.classList.add('hidden'), 9700);
}
function hideCoach() { $('coach').classList.add('fade'); setTimeout(() => $('coach').classList.add('hidden'), 700); }
function onRoleChange(prev, role, m) {
  const now = performance.now() / 1000;
  if (role === 1 && m && m.ph === 'hunt') showCoach();
  if (role === 0) $('coach').classList.add('hidden');
  // hunters chosen at the end of drop may switch a tick after the phase does
  if (role === 1 && now - G.huntAt < 1.5 && now - G.eatenAt > 2) huntMoment(1);
  if (role === 0) { G.blindUntil = 0; $('blindOut').classList.add('hidden'); }
}
function onLastLight() {
  sfx.lastLight();
  if (G.role === 1) moment('hunger', 'Last light', 'One minute', 'You are faster now. Feed.', 2.8, 1);
  else moment('skim', 'Last light', 'One minute', 'The glass is cracking. Hold on.', 2.8, 1);
}
function onBlind(secs) {
  const now = performance.now() / 1000;
  G.blindUntil = now + secs;
  R('blind', secs); sfx.blind();
  banner('Flared! You can\'t hear anything.', 'hot', secs);
}
function onRipples(rp, now) {
  const m = myPos();
  for (const r of rp) {
    G.ripples.push({ x: r[0], y: r[1], s: r[2] / 9, t: now });
    if (m && now > G.blindUntil && r[2] >= 6) {
      const d = Math.hypot(r[0] - m.x, r[1] - m.y);
      if (d < 1100) sfx.ping((r[2] / 9) * (0.4 + 0.6 * fall(d, 1100)), panOf(r[0]));
    }
  }
  if (G.ripples.length > 400) G.ripples.splice(0, G.ripples.length - 400);
}

// ---------- round / match results
function rosterRows() {
  const rows = [...roster.values()].map(p => ({ ...p, score: p.id === myId && latest && latest.me && latest.me.score != null ? latest.me.score : (p.score || 0), eats: p.eats || 0 }));
  return rows.sort((a, b) => b.score - a.score || b.eats - a.eats);
}
function nameCell(p) {
  return `<span class="dot" style="background:${p.color || '#fff'}"></span> ${esc(p.name || '?')}${p.bot ? ' <span class="muted">bot</span>' : ''}${p.crown ? ' <span class="crown" title="Crowned: most eats last round">crown</span>' : ''}`;
}
function onRoundEnd(ev, m) {
  const meSurvived = (ev.survivors || []).includes(myId);
  const won = ev.winner === 'skimmers' ? meSurvived : G.role === 1;
  const surv = ev.survivors || [];
  let title, sub;
  if (ev.winner === 'skimmers') {
    title = surv.length === 1 ? `${surv[0] === myId ? 'You' : nameOf(surv[0])} saw last light` : 'The skimmers held out';
    sub = meSurvived ? (surv.length === 1 ? 'Last light survivor. Nobody else made it.' : `You survived with ${surv.length - 1} other${surv.length === 2 ? '' : 's'}.`)
      : G.role === 1 ? 'They slipped away. Next round, listen closer.' : 'You did not make it.';
  } else {
    title = 'The Hunger fed';
    sub = G.role === 1 ? 'Nobody is left on the sand.' : 'Every skimmer was swallowed.';
  }
  if (ev.crown != null) sub += ` ${ev.crown === myId ? 'You' : nameOf(ev.crown)} earned the crown for most eats.`;
  const el = $('results');
  el.className = ev.winner === 'skimmers' ? 'skimmers' : 'burrowers';
  $('resultsKicker').textContent = ev.rd ? `Round ${ev.rd}${ev.rn ? ` of ${ev.rn}` : ''}` : 'Round over';
  $('resultsTitle').textContent = title;
  $('resultsSub').textContent = sub;
  const rows = rosterRows();
  $('resultsTable').innerHTML = `<tr class="head"><td></td><td></td><td class="n">eats</td><td class="n">score</td></tr>` + rows.map(p => {
    const s = surv.includes(p.id);
    return `<tr class="${p.id === myId ? 'me' : ''}"><td>${nameCell({ ...p, crown: p.id === ev.crown })}</td><td>${s ? '<span class="role s">survived</span>' : ev.winner === 'burrowers' || !surv.length ? '' : '<span class="role h">hunger</span>'}</td><td class="n muted">${p.eats}</td><td class="n">${p.score}</td></tr>`;
  }).join('');
  if (won) sfx.win(); else if (ev.winner === 'burrowers') sfx.feed(); else sfx.lose();
}
function onMatchEnd(ev) {
  const st = ev.standings || [];
  const top = st[0];
  const el = $('results');
  el.className = 'final';
  $('resultsKicker').textContent = 'Match over';
  $('resultsTitle').textContent = top ? (top[0] === myId ? 'You win the match' : `${nameOf(top[0])} wins the match`) : 'Match over';
  const myRank = st.findIndex(s => s[0] === myId);
  $('resultsSub').textContent = myRank >= 0 ? `You finished ${ordinal(myRank + 1)} of ${st.length} with ${st[myRank][1]} points.` : '';
  $('resultsTable').innerHTML = `<tr class="head"><td></td><td></td><td class="n">eats</td><td class="n">points</td></tr>` + st.map(([id, score], i) => {
    const p = info(id);
    return `<tr class="${i === 0 ? 'top' : ''} ${id === myId ? 'me' : ''}"><td class="muted">${i + 1}</td><td>${nameCell(p)}</td><td class="n muted">${p.eats || 0}</td><td class="n">${score}</td></tr>`;
  }).join('');
  if (top && top[0] === myId) sfx.win(); else sfx.lose();
}
// standings may come as [[id, score]] or [{id, score}]
const normStandings = res => (Array.isArray(res) ? res : []).map(r => Array.isArray(r) ? r : [r.id, r.score | 0]);
const ordinal = n => n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th');

// ---------- HUD (per state message)
const fmt = t => `${Math.floor(Math.max(0, t) / 60)}:${String(Math.max(0, t) % 60).padStart(2, '0')}`;
$('charge').innerHTML = '<i></i>'.repeat(SIM.K.SHIELD_CHARGE);
const MAP_PAD = 11;
function glide(point) {
  const p = net.pred;
  if (run || !p || p.role !== 0) return;
  if (!point && G.guide) { G.guide = null; return; }
  const pans = pansNow().pans;
  const index = nearestGlass(point || p, pans);
  if (index < 0) return;
  G.guide = { index, rocks: glassObstacles(map.obstacles, SIM.K.SKIM_RADIUS) };
}
$('compass').onclick = () => glide();
mini.addEventListener('click', e => {
  const bounds = mini.getBoundingClientRect();
  const world = f => (f * mini.width - MAP_PAD) * WORLD / (mini.width - MAP_PAD * 2);
  glide({ x: world((e.clientX - bounds.left) / bounds.width), y: world((e.clientY - bounds.top) / bounds.height) });
});
$('noiseSegs').innerHTML = '<i></i>'.repeat(10);
let liveKey = '';
const liveLast = new Map();
function updateLive() {
  const rows = rosterRows();
  if (!rows.length) return;
  const meIdx = rows.findIndex(p => p.id === myId);
  const show = rows.slice(0, 5).map((p, i) => [p, i]);
  if (meIdx >= 5) show.push(null, [rows[meIdx], meIdx]);
  const key = show.map(r => r ? `${r[0].id}:${r[0].score}:${roleOf(r[0].id)}:${r[1]}` : '-').join('|');
  if (key === liveKey) return;
  liveKey = key;
  $('liveRank').textContent = meIdx >= 0 ? `you are #${meIdx + 1} of ${rows.length}` : '';
  $('liveList').innerHTML = show.map(r => {
    if (!r) return '<li class="gap">⋯</li>';
    const [p, i] = r, h = roleOf(p.id) === 1;
    const bump = liveLast.has(p.id) && liveLast.get(p.id) < p.score;
    liveLast.set(p.id, p.score);
    return `<li class="${p.id === myId ? 'me' : ''}"><span class="rk">${i + 1}</span><span class="dt" style="background:${p.color || '#fff'}"></span>` +
      `<span class="nm${h ? ' h' : ''}">${esc(p.name || '?')}${p.crown ? ' ♛' : ''}</span><span class="ic">${p.eats ? `ate ${p.eats}` : h ? 'hunger' : ''}</span>` +
      `<span class="sc${bump ? ' bump' : ''}">${p.score}</span></li>`;
  }).join('');
}

function updateHud() {
  updateLive();
  const s = latest;
  if (!s || current !== 'game') return;
  const me = s.me || {}, role = me.role | 0, alive = me.alive !== false;
  const hunt = s.ph === 'hunt', drop = s.ph === 'drop';
  const spectating = !alive && s.ph !== 'lobby' && s.ph !== 'final' && s.ph !== 'intermission';
  $('roundInfo').textContent = roundLabel() + (spectating ? ' · spectating until the next round' : drop ? ' · the hunt begins soon' : '');
  $('timer').textContent = hunt || drop ? fmt(s.tm | 0) : '';
  $('timer').classList.toggle('urgent', hunt && !!s.ll);
  $('timer').classList.toggle('drop', drop);
  $('cSk').textContent = s.sk ?? '-';
  $('skLabel').textContent = s.sk === 1 ? 'skimmer' : 'skimmers';
  $('cBw').textContent = s.bw ?? '-';
  $('counter').classList.toggle('hidden', !(hunt || drop));
  $('lastLight').classList.toggle('hidden', !(hunt && s.ll));
  $('lastLight').textContent = role === 1 ? 'Last light. You are faster now.' : 'Last light. The glass is cracking.';
  if (drop && s.tm <= 3 && s.tm > 0 && s.tm !== G.lastCount) { G.lastCount = s.tm; moment('count', 'The hunt begins in', String(s.tm), '', 0.95, 1); sfx.tick(false); }

  const showSkim = alive && role === 0 && (hunt || drop), showBurrow = alive && role === 1 && hunt;
  $('skimHud').classList.toggle('hidden', !showSkim);
  $('burrowHud').classList.toggle('hidden', !showBurrow);
  mini.classList.toggle('blind', role === 1);
  $('compass').classList.toggle('hidden', !showSkim);
  if (!showSkim) G.guide = null;
  mini.classList.toggle('selectable', showSkim);
  $('compass').setAttribute('aria-pressed', !!G.guide);
  $('guideLabel').textContent = G.guide ? 'Cancel' : 'To glass';
  if (showSkim) {
    const shield = me.shield ?? 0;
    $('shieldLabel').textContent = me.guard ? 'Guard' : shield < 0 ? 'Spent' : shield === SIM.K.SHIELD_CHARGE ? 'Armed' : 'Shield';
    $('shield').classList.toggle('armed', !!me.guard || shield === SIM.K.SHIELD_CHARGE);
    for (const [i, dot] of [...$('charge').children].entries()) dot.classList.toggle('charged', i < shield);
    if (me.danger === 2 && G.danger !== 2 && performance.now() / 1000 >= (G.nextPulse || 0)) {
      sfx.rumble(0.45); G.nextPulse = performance.now() / 1000 + 2;
    }
    G.danger = me.danger || 0;
    const safe = net.pred && SIM.onPan(pansNow(), net.pred.x, net.pred.y);
    $('proximity').textContent = safe ? 'On glass' : ['Clear', 'Tremors', 'Very close'][G.danger];
    $('proximity').dataset.level = G.danger;
    const fuel = net.pred ? net.pred.fuel : me.fuel || 0;
    setFuel(fuel);
    const dashOk = (me.dcd || 0) <= 0 && fuel >= RULES.DASH_COST && (hunt || drop);
    setCooldown($('abDash'), me.dcd || 0, SIM.HULLS[prefs.hull].dashCD || RULES.DASH_CD, !dashOk && (me.dcd || 0) <= 0);
    updateBlinks(net.pred?.blinks ?? me.blinks ?? 0);
    setCharges($('abFlare'), me.flares | 0, hunt);
    const thumpers = me.thumpers | 0;
    const sabotage = lobbyState ? !!lobbyState.settings.sabotage : G.maxThumpers > 0 || thumpers > 0;
    $('abThump').classList.toggle('hidden', !sabotage);
    setCharges($('abThump'), thumpers, hunt);
  }
  if (showBurrow) {
    updateErupt(me);
    const pack = s.bw | 0;
    $('packN').textContent = pack;
    $('packTxt').textContent = pack <= 1 ? 'alone in the dark' : `hunting as a pack of ${pack}`;
    $('burrowHint').textContent = me.crown ? 'You wear the crown: you swim a little faster.' : s.ll ? 'Last light: you swim faster. Feed.' : 'Ripples are noise. Loud ones sit right on top of the prey.';
  }
  // results stay up through intermission / final
  const res = (s.ph === 'intermission' && G.roundEnd) || (s.ph === 'final' && (G.matchEnd || G.roundEnd));
  $('results').classList.toggle('hidden', !res);
  if (res) {
    const t = s.tm | 0;
    $('resultsNext').textContent = s.ph === 'final' ? (mode === 'party' ? `Back to the lobby in ${t}s` : `New match in ${t}s`) : `Next round in ${t}s`;
  }
  if (sbOpen) renderScoreboard();
}
function setFuel(fuel) {
  const f = Math.max(0, Math.min(1, fuel / SIM.K.FUEL_MAX));
  $('fuelBar').style.width = `${(f * 100).toFixed(1)}%`;
  $('fuelN').textContent = Math.round(fuel);
  const low = fuel < RULES.FUEL_LOW;
  $('fuel').classList.toggle('low', low);
  $('fuel').classList.toggle('empty', fuel <= 0.01);
  if (latest && latest.ph === 'hunt') {
    const lvl = fuel <= 0.01 ? 3 : fuel < 8 ? 2 : low ? 1 : 0;
    if (lvl > G.lowWarned) { sfx.lowFuel(); if (lvl === 1) banner('Fuel low. Follow the gold diamond.', 'hot', 2.2); if (lvl === 3) banner('Out of fuel. You are crawling.', 'hot', 2.5); }
    G.lowWarned = lvl ? Math.max(G.lowWarned, lvl) : 0;
  }
}
function updateErupt(me) {
  const btn = $('abErupt'), rising = !!(net.strike || me.windup);
  const cd = Math.max(me.ecd || 0, me.stun || 0);
  setCooldown(btn, cd, RULES.ERUPT_CD, false);
  btn.classList.toggle('rising', rising);
  btn.classList.toggle('stunned', !rising && me.stun > 0);
  btn.querySelector('b').textContent = rising ? 'Rising' : me.stun > 0 ? 'Stuck'
    : cd > 0 ? (Math.ceil(cd * 10) / 10).toFixed(1) + 's' : 'Erupt';
}
function setCooldown(btn, cd, max, blocked) {
  const f = max > 0 ? Math.max(0, Math.min(1, cd / max)) : 0;
  btn.querySelector('.cd').style.strokeDashoffset = (119.4 * f).toFixed(1);
  btn.classList.toggle('cooling', f > 0);
  btn.classList.toggle('ready', f === 0 && !blocked);
  btn.classList.toggle('spent', !!blocked);
}
function setCharges(btn, n, live) {
  btn.querySelector('.charges').textContent = n;
  btn.querySelector('.cd').style.strokeDashoffset = n > 0 ? '0' : '119.4';
  btn.classList.toggle('spent', n <= 0);
  btn.classList.toggle('ready', n > 0 && live);
  btn.classList.remove('cooling');
}

// noise estimate (local, mirrors the server's noise levels): stealth feedback for skimmers
function updateNoise(dt, now) {
  const s = latest; if (!s || !net.pred || net.pred.role !== 0) return;
  const p = net.pred;
  if (p.dashT > 0 && G.prevDashT <= 0) { G.dashNoise = now + 0.4; sfx.dash(); }
  G.prevDashT = p.dashT;
  // local estimate reacts on the same frame; the server's me.noise (when sent) is the truth
  let n = p.fuel <= 0 || input.brake ? NOISE.empty : net.boosting ? (SIM.HULLS[prefs.hull].boostNoise || NOISE.boost) : NOISE.cruise;
  if (now < G.dashNoise) n = Math.max(n, NOISE.dash);
  if (now < G.pickNoise) n = Math.max(n, G.pickNoiseV);
  if (now < G.flareNoise) n = Math.max(n, NOISE.flare);
  const glass = map && SIM.onPan(pansNow(), p.x, p.y);
  if (glass) n *= 0.5;
  const sn = s.me && typeof s.me.noise === 'number' ? s.me.noise : null;
  if (sn !== null) n = Math.max(sn, now < G.dashNoise || now < G.flareNoise ? n : 0);
  if (s.ph !== 'hunt') n = 0;
  G.noise += (n - G.noise) * (1 - Math.exp(-dt * (n > G.noise ? 30 : 4)));
  const lit = Math.round(G.noise * 10);
  const segs = $('noiseSegs').children;
  for (let i = 0; i < 10; i++) segs[i].className = i < lit ? `on${i >= 6 ? ' hi' : i >= 3 ? ' mid' : ''}` : '';
  $('noiseTxt').textContent = G.noise < 0.16 ? 'Whisper' : G.noise < 0.4 ? 'Quiet' : G.noise < 0.75 ? 'Heard' : 'Loud';
  $('noise').classList.toggle('glass', !!glass);
  $('noise').classList.toggle('loud', G.noise >= 0.75);
}
// pans with their current (cracking) radii
let pansCache = null, pansKey = null;
function pansNow() {
  if (!map) return { pans: [], obstacles: [] };
  const pr = latest && latest.pr;
  if (!pr) return map;
  if (pansKey !== pr) { pansKey = pr; pansCache = { ...map, pans: map.pans.map((p, i) => ({ ...p, r: pr[i] ?? p.r })) }; }
  return pansCache;
}

// ---------- scoreboard (hold Tab)
let sbOpen = false;
function roleOf(id) {
  const s = latest; if (!s) return 0;
  if (id === myId) return G.role;
  const row = (s.p || []).find(r => r[0] === id);
  if (row) return row[4];
  if (s.ph !== 'hunt') return 0;
  // skimmer view lists every skimmer, burrower view every burrower: a missing row is the other role
  return G.role === 0 ? 1 : 0;
}
function renderScoreboard() {
  $('sbRound').textContent = roundLabel();
  const rows = rosterRows();
  $('sbTable').innerHTML = `<tr class="head"><td></td><td></td><td class="n">eats</td><td class="n">score</td></tr>` + rows.map(p => {
    const r = roleOf(p.id);
    return `<tr class="${p.id === myId ? 'me' : ''}"><td>${nameCell(p)}</td><td>${r ? '<span class="role h">hunger</span>' : '<span class="role s">skimmer</span>'}</td><td class="n muted">${p.eats}</td><td class="n">${p.score}</td></tr>`;
  }).join('');
}
function setScoreboard(v) { sbOpen = v; $('scoreboard').classList.toggle('hidden', !v); if (v) renderScoreboard(); }

// ---------- minimap
function drawMinimap(players, now) {
  if (!latest || !map) return;
  const S = mini.width, pad = MAP_PAD, k = (S - pad * 2) / WORLD, s = latest, blind = G.role === 1;
  const pans = pansNow().pans;
  mctx.clearRect(0, 0, S, S);
  mctx.save();
  // The playable area is square. Leave room for the heading marker at all four corners.
  mctx.translate(pad, pad);
  mctx.strokeStyle = 'rgba(255,230,190,0.5)';
  mctx.strokeRect(0, 0, WORLD * k, WORLD * k);
  const dot = (x, y, r, fill) => { mctx.fillStyle = fill; mctx.beginPath(); mctx.arc(x * k, y * k, r, 0, Math.PI * 2); mctx.fill(); };
  if (!blind) {
    mctx.fillStyle = 'rgba(217,163,95,0.28)'; mctx.fillRect(0, 0, WORLD * k, WORLD * k);
    for (const p of pans) dot(p.x, p.y, p.r * k, 'rgba(111,227,238,0.6)');
    for (const o of map.obstacles) dot(o.x, o.y, Math.max(1.2, o.r * k), 'rgba(40,24,30,0.85)');
    // fuel: tiny embers, the big ones brighter
    for (const [, sh] of net.shards) dot(sh[0], sh[1], sh[2] >= 5 ? 1.6 : 0.9, sh[2] >= 5 ? 'rgba(255,214,140,0.95)' : 'rgba(255,170,90,0.55)');
    for (const t of s.th || []) {
      const r = 4 + 3 * ((now * 3) % 1);
      mctx.strokeStyle = 'rgba(111,227,238,0.9)'; mctx.lineWidth = 1.2; mctx.beginPath(); mctx.arc(t[0] * k, t[1] * k, r, 0, Math.PI * 2); mctx.stroke();
    }
    const goal = G.guide && pans[G.guide.index];
    if (goal && net.pred) {
      mctx.strokeStyle = '#adfffe'; mctx.lineWidth = 2; mctx.beginPath();
      mctx.moveTo(net.pred.x * k, net.pred.y * k); mctx.lineTo(goal.x * k, goal.y * k); mctx.stroke();
      mctx.beginPath(); mctx.arc(goal.x * k, goal.y * k, goal.r * k + 3, 0, Math.PI * 2); mctx.stroke();
    }
    // recent cracks and eruptions
    for (const w of G.warns) {
      const age = now - w.t; if (age > 3) continue;
      const pulse = 4 + 4 * ((age * 2) % 1);
      mctx.strokeStyle = `rgba(255,74,42,${(1 - age / 3).toFixed(2)})`; mctx.lineWidth = 2;
      mctx.beginPath(); mctx.arc(w.x * k, w.y * k, pulse, 0, Math.PI * 2); mctx.stroke();
    }
    for (const p of players) {
      if (p.role === 1) { if (p.flags & 4) { dot(p.x, p.y, 5, '#ff4a2a'); dot(p.x, p.y, 2, '#2a0a04'); } continue; }
      if (p.id === myId) continue;
      dot(p.x, p.y, 3, info(p.id).color);
    }
  } else {
    // blind: only the no-go glass, ripples and your pack
    for (const p of pans) {
      dot(p.x, p.y, p.r * k, 'rgba(0,0,0,0.85)');
      mctx.strokeStyle = 'rgba(224,87,59,0.55)'; mctx.lineWidth = 1; mctx.beginPath(); mctx.arc(p.x * k, p.y * k, p.r * k, 0, Math.PI * 2); mctx.stroke();
    }
    if (now > G.blindUntil) for (const r of G.ripples) {
      const age = now - r.t; if (age > 1.2) continue;
      const a = (1 - age / 1.2) * (0.35 + 0.65 * r.s);
      mctx.strokeStyle = `rgba(255,200,150,${a.toFixed(2)})`; mctx.lineWidth = 1;
      mctx.beginPath(); mctx.arc(r.x * k, r.y * k, 1.5 + age * 6 * (0.5 + r.s), 0, Math.PI * 2); mctx.stroke();
      if (age < 0.15) dot(r.x, r.y, 1.2 + r.s * 1.6, `rgba(255,230,200,${a.toFixed(2)})`);
    }
    for (const p of players) if (p.role === 1 && p.id !== myId) {
      dot(p.x, p.y, 5, 'rgba(255,138,61,0.25)'); dot(p.x, p.y, 2.5, '#ff8a3d');
    }
  }
  const m = players.find(p => p.id === myId);
  if (m && latest.me?.alive) {
    mctx.translate(m.x * k, m.y * k);
    mctx.rotate(m.a);
    mctx.fillStyle = blind ? '#ffd0a8' : '#8ffaff';
    mctx.strokeStyle = '#131329'; mctx.lineWidth = 2; mctx.lineJoin = 'round';
    mctx.beginPath(); mctx.moveTo(9, 0); mctx.lineTo(-6, -6);
    mctx.lineTo(-3, 0); mctx.lineTo(-6, 6); mctx.closePath();
    mctx.stroke(); mctx.fill();
  }
  mctx.restore();
}

// ---------- input
const input = { a: 0, brake: false, b: false, dash: false, blink: false, flare: false, thump: false, erupt: false };
const steering = new Steering(GROUND_SCALE_Y);
let brakeKey = false, brakePointer = false, mouseDown = false, spaceDown = false, touchBoost = false;
// The first press fires immediately. A second press can teleport even
// during dash cooldown. Never wait out the double-tap window to move.
let dashUntil = 0;
function pressErupt() {
  if (!burrowing() || !net.eruptReady || !net.pred || current !== 'game' || document.hidden) return;
  input.erupt = true;
  pumpInput();
}
function pressDash(e) {
  if (run ? run.ticks < 0 || run.done : !net.pred || burrowing()) return;
  // Use when the finger landed, even if rendering delayed dispatch.
  const now = e.timeStamp;
  const charges = (run ? run.p : net.pred).blinks;
  if (charges > 0 && dashUntil > 0 && now <= dashUntil) {
    input.blink = true;
    dashUntil = 0;
  } else {
    input.dash = true;
    dashUntil = charges > 0 ? now + 440 : 0;
  }
  updateBlinks(charges);
}
function updateBlinks(charges) {
  const btn = $('abDash'), badge = $('blinkCount');
  const primed = charges > 0 && performance.now() < dashUntil;
  if (btn.classList.contains('primed') !== primed) {
    btn.classList.toggle('primed', primed);
    btn.querySelector('b').textContent = primed ? 'Jump' : 'Dash';
  }
  const label = 'TP ' + charges;
  if (badge.textContent !== label) badge.textContent = label;
  badge.classList.toggle('empty', !charges);
}
function showJump(jump) {
  R('blink', jump.x, jump.y, jump.tx, jump.ty);
  sfx.dash();
}
function resetControls(angle = steering.angle) {
  dashUntil = 0;
  G.guide = null;
  steering.reset(angle);
  stick = null;
  brakeKey = brakePointer = input.brake = mouseDown = spaceDown = touchBoost = false;
  input.b = input.dash = input.blink = input.flare = input.thump = input.erupt = false;
  setScoreboard(false);
}
const typing = () => ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement && document.activeElement.tagName);
const burrowing = () => !run && G.role === 1;
function point(e) {
  G.guide = null;
  steering.point(e.clientX - innerWidth / 2, e.clientY - innerHeight / 2);
}
$('game').addEventListener('mousemove', point);
$('game').addEventListener('mousedown', e => {
  if (e.button === 2) { if (burrowing()) pressErupt(); else pressDash(e); }
  else { mouseDown = true; if (burrowing()) pressErupt(); }
});
$('game').addEventListener('contextmenu', e => e.preventDefault());
addEventListener('mouseup', e => { if (e.button !== 2) mouseDown = false; });
addEventListener('blur', () => resetControls());
addEventListener('keydown', e => {
  if (e.code === 'F3') { prefs.stats = !prefs.stats; save('stats', prefs.stats ? 1 : 0); $('showStats').checked = prefs.stats; e.preventDefault(); return; }
  if (current !== 'game' || typing()) return;
  if (steering.key(e.code, true)) { G.guide = null; e.preventDefault(); return; }
  if (run && e.code === 'KeyR' && !e.repeat) { startRun(); return; }
  if (run && e.code === 'Tab') { e.preventDefault(); return; }
  if (e.code === 'KeyX') brakeKey = true;
  if (e.code === 'Tab') { e.preventDefault(); setScoreboard(true); return; }
  if (e.code === 'Space') { e.preventDefault(); spaceDown = true; if (!e.repeat && burrowing()) pressErupt(); }
  if (e.repeat) return;
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') pressDash(e);
  if (e.code === 'KeyG') glide();
  if (e.code === 'KeyF') input.flare = true;
  if (e.code === 'KeyQ') input.thump = true;
  if (e.code === 'KeyE' && burrowing()) pressErupt();
});
addEventListener('keyup', e => {
  if (e.code === 'KeyX') brakeKey = false;
  if (e.code === 'Space') spaceDown = false; if (e.code === 'Tab') setScoreboard(false);
  steering.key(e.code, false);
});
$('abBrake').addEventListener('pointerdown', e => {
  $('abBrake').setPointerCapture(e.pointerId);
  brakePointer = true;
});
$('abBrake').addEventListener('lostpointercapture', () => brakePointer = false);
// A second thumb is a non-primary pointer and may never synthesize a click.
function onAbility(id, apply) {
  const button = $(id);
  button.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    apply(e);
  });
  button.addEventListener('click', e => { if (e.detail === 0) apply(e); }); // keyboard / assistive technology
}
onAbility('abDash', pressDash);
onAbility('abFlare', () => input.flare = true);
onAbility('abThump', () => input.thump = true);
onAbility('abErupt', pressErupt);
setInterval(() => { if (G.role === 1 && latest && latest.me && latest.me.windup > 0 && !$('coach').classList.contains('hidden')) hideCoach(); }, 250);
// Tap to point, or drag from a floating thumbstick. A second finger boosts
// without changing the first finger's course, even when fingers lift out of order.
let stick = null;
const touch = e => {
  if (e.cancelable) e.preventDefault();
  const fingers = [...e.targetTouches];
  touchBoost = fingers.length >= 2;
  if (e.type === 'touchstart' && fingers.length === 2 && burrowing()) pressErupt();
  if (e.type === 'touchstart' && fingers.length === 1) {
    const f = fingers[0];
    stick = { id: f.identifier, x: f.clientX, y: f.clientY, dx: 0, dy: 0 };
    point(f);
  }
  if (!stick) return;
  const finger = fingers.find(f => f.identifier === stick.id);
  if (!finger) { stick = null; return; }
  const dx = finger.clientX - stick.x, dy = finger.clientY - stick.y;
  const len = Math.hypot(dx, dy);
  const k = 34 / Math.max(34, len);
  stick.dx = dx * k; stick.dy = dy * k;
  if (len >= 9) { G.guide = null; steering.point(dx * 2, dy * 2); }
};
for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) $('game').addEventListener(t, touch, { passive: false });

// Keep sending inputs when GPU frames arrive slower than the simulation.
// Also sample immediately before drawing so each frame sees the latest turn.
function pumpInput() {
  if (current !== 'game' || (!run && !net.pred) || document.hidden) return;
  input.b = !burrowing() && (mouseDown || spaceDown || touchBoost);
  if (G.guide) {
    const pan = pansNow().pans[G.guide.index];
    const angle = glassHeading(net.pred, pan, G.guide.rocks, SIM.K.SKIM_RADIUS);
    if (angle === null || steering.keys.size) G.guide = null;
    else steering.angle = angle;
  }
  input.a = steering.angle;
  input.brake = !burrowing() && !input.b && (brakeKey || brakePointer);
  $('abBrake').classList.toggle('pressed', input.brake);
  if (run) { advanceRun(); return; }
  for (const inp of net.update(performance.now() / 1000, input)) {
    if (inp.jump) showJump(inp.jump);
    else if (inp.w && net.pred.blinks) banner('No room to teleport. Turn away from the edge.', 'cool', 1.2);
    send({ t: 'input', s: inp.s, a: inp.a, b: inp.b, brake: inp.brake, d: inp.d, w: inp.w, f: inp.f, h: inp.h, e: inp.e });
    if (inp.pe) {
      updateErupt(net.me);
      sfx.warn(0.8, 0);
      R('shake', 3.2);
    }
  }
}
setInterval(pumpInput, 1000 / (2 * SIM.K.TICK_RATE));

// ---------- worm senses
const noTremors = [];
function wormSense(players) {
  const me = latest && latest.me;
  if (G.role !== 1 || !me || !me.tr || !me.alive) { $('strike').classList.add('hidden'); return { tremors: noTremors, inRange: false }; }
  const m = myPos() || me;
  let inRange = false;
  const tremors = me.tr.map(t => {
    const d = Math.hypot(t[1] - m.x, t[2] - m.y);
    if (d < RULES.ERUPT_R - 8) inRange = true;
    return { id: t[0], x: t[1], y: t[2], s: t[3] / 9 };
  });
  const ready = inRange && (me.ecd || 0) <= 0 && (me.stun || 0) <= 0 && latest.ph === 'hunt';
  $('strike').classList.toggle('hidden', !ready);
  if (ready && !G.strikeCued) { G.strikeCued = true; sfx.tick && sfx.tick(false); }
  if (!inRange) G.strikeCued = false;
  return { tremors, inRange };
}

// The cyan chevron tracks the requested course even while the hull is turning.
// When fuel is low a gold diamond points to the closest visible pickup.
function drawCourse(w, h, now) {
  const p = net.pred;
  if (!p) return;
  const me = latest.me;
  const radius = Math.max(38, Math.min(86, h * 0.09, w * 0.14));
  const a = Math.atan2(Math.sin(input.a) * GROUND_SCALE_Y, Math.cos(input.a));
  rctx.save();
  rctx.translate(w / 2, h / 2);
  if (me.shield === SIM.K.SHIELD_CHARGE || me.guard) {
    // A broken shield expands into a brief, clearly visible grace period.
    const r = radius * (me.guard ? 1.5 - me.guard * 0.85 : 0.68);
    rctx.save();
    rctx.lineWidth = 2.5;
    rctx.strokeStyle = me.guard ? '#fff1af' : '#96fff4';
    rctx.fillStyle = 'rgba(82,252,224,0.12)';
    rctx.shadowColor = '#42fbff'; rctx.shadowBlur = 8;
    rctx.beginPath(); rctx.arc(0, 0, r, 0, Math.PI * 2); rctx.fill(); rctx.stroke();
    rctx.restore();
  }
  if (G.danger || G.guide) {
    const pans = pansNow().pans;
    const pan = pans[G.guide?.index ?? nearestGlass(p, pans)];
    const distance = pan && Math.hypot(pan.x - p.x, pan.y - p.y) - pan.r;
    if (pan && distance > 0) {
      const angle = Math.atan2((pan.y - p.y) * GROUND_SCALE_Y, pan.x - p.x);
      rctx.save();
      rctx.translate(Math.cos(angle) * (radius + 54), Math.sin(angle) * (radius + 42));
      rctx.fillStyle = 'rgba(10,22,42,.85)'; rctx.strokeStyle = '#85f3f6'; rctx.lineWidth = 1;
      rctx.beginPath(); rctx.roundRect(-39, -11, 78, 22, 10); rctx.fill(); rctx.stroke();
      rctx.fillStyle = '#affcff'; rctx.font = 'bold 11px system-ui'; rctx.textAlign = 'center';
      rctx.fillText('GLASS ' + Math.ceil(distance), 0, 4);
      rctx.restore();
    }
  }
  if (G.danger && !SIM.onPan(pansNow(), p.x, p.y)) {
    rctx.save();
    rctx.strokeStyle = G.danger === 2 ? '#ff5739' : '#ffb569';
    rctx.globalAlpha = 0.65 + 0.3 * Math.sin(now * 8);
    rctx.lineWidth = 3;
    for (let i = 0; i < 4; i++) {
      rctx.rotate(Math.PI / 2);
      rctx.beginPath(); rctx.arc(0, 0, radius + 8, 0.44, 1.13); rctx.stroke();
    }
    rctx.restore();
  }
  rctx.strokeStyle = '#142338'; rctx.lineWidth = 2; rctx.lineJoin = 'round';
  rctx.save();
  rctx.rotate(a); rctx.translate(radius, 0);
  rctx.fillStyle = input.brake ? '#ffce65' : '#95f9ff';
  rctx.beginPath(); rctx.moveTo(7, 0); rctx.lineTo(-4, -10); rctx.lineTo(-1, 0);
  rctx.lineTo(-4, 10); rctx.closePath(); rctx.stroke(); rctx.fill();
  rctx.restore();
  if (p.fuel < RULES.FUEL_LOW) {
    let best = Infinity, target;
    for (const shard of net.shards.values()) {
      const d = (shard[0] - p.x) ** 2 + (shard[1] - p.y) ** 2;
      if (d < best) { best = d; target = shard; }
    }
    if (target) {
      const angle = Math.atan2((target[1] - p.y) * GROUND_SCALE_Y, target[0] - p.x);
      rctx.translate(Math.cos(angle) * (radius + 22), Math.sin(angle) * (radius + 22));
      rctx.rotate(Math.PI / 4);
      rctx.fillStyle = '#ffce65';
      rctx.fillRect(-5, -5, 10, 10); rctx.strokeRect(-5, -5, 10, 10);
    }
  }
  rctx.restore();
  // Only public windup events can draw a strike location.
  for (const q of G.warns) {
    if (q.done || q.eat || now - q.t > 0.5 || Math.hypot(q.x - p.x, q.y - p.y) > 260) continue;
    const at = renderer.toScreen(q.x, q.y, 0);
    const rim = renderer.toScreen(q.x + RULES.ERUPT_R, q.y, 0);
    if (!at || !rim) continue;
    const r = Math.abs(rim.x - at.x);
    rctx.save(); rctx.translate(at.x, at.y); rctx.scale(1, GROUND_SCALE_Y);
    rctx.strokeStyle = '#ff553a'; rctx.lineWidth = 3;
    rctx.beginPath(); rctx.arc(0, 0, r, 0, Math.PI * 2); rctx.stroke();
    rctx.strokeStyle = '#ffe9a9';
    rctx.beginPath(); rctx.arc(0, 0, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.max(0, 1 - (now - q.t) / q.duration)); rctx.stroke();
    rctx.restore();
  }
}

// Arrows at the screen edge toward noise you can't see yet (worm only).
const radar = $('radar'), rctx = radar.getContext('2d', hudOptions);
function drawStick() {
  if (stick) {
    rctx.save(); rctx.translate(stick.x, stick.y);
    rctx.fillStyle = 'rgba(16,17,35,.4)'; rctx.strokeStyle = '#b4faff'; rctx.lineWidth = 1.5;
    rctx.beginPath(); rctx.arc(0, 0, 44, 0, Math.PI * 2); rctx.fill(); rctx.stroke();
    rctx.fillStyle = '#93faff'; rctx.beginPath(); rctx.arc(stick.dx, stick.dy, 13, 0, Math.PI * 2); rctx.fill();
    rctx.restore();
  }
}
function drawRadar(now) {
  const W = innerWidth, H = innerHeight, dpr = Math.min(2, devicePixelRatio || 1);
  if (radar.width !== Math.round(W * dpr) || radar.height !== Math.round(H * dpr)) { radar.width = Math.round(W * dpr); radar.height = Math.round(H * dpr); }
  rctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  rctx.clearRect(0, 0, W, H);
  drawStick();
  if (G.role === 0) return drawCourse(W, H, now);
  if (!latest || latest.ph !== 'hunt' || now < G.blindUntil) return;
  const m = myPos(); if (!m) return;
  const c = renderer.toScreen(m.x, m.y, 0); if (!c) return;
  // strongest recent noise per direction sector, so a crowd doesn't become an arrow wall
  const best = new Map();
  for (const r of G.ripples) {
    const age = now - r.t; if (age > 1.6) continue;
    const p = renderer.toScreen(r.x, r.y, 0);
    if (p && p.x > 36 && p.x < W - 36 && p.y > 110 && p.y < H - 110) continue;   // on screen: the ring shows it
    const ang = Math.atan2(r.y - m.y, r.x - m.x);
    const sec = Math.round(ang / (Math.PI / 8));
    const w = r.s * (1 - age / 1.6);
    const prev = best.get(sec);
    if (!prev || prev.w < w) best.set(sec, { r, w, d: Math.hypot(r.x - m.x, r.y - m.y) });
  }
  // keep the arrows inside a frame clear of the top banner, bottom HUD and minimap
  const L = 36, T = 130, Rr = W - 36, B = H - 150;
  for (const { r, w, d } of [...best.values()].sort((x, y) => y.w - x.w).slice(0, 3)) {
    // direction on screen: project a point a little way toward the ripple
    const k = Math.min(1, 300 / Math.max(1, d));
    const q = renderer.toScreen(m.x + (r.x - m.x) * k, m.y + (r.y - m.y) * k, 0);
    if (!q) continue;
    let dx = q.x - c.x, dy = q.y - c.y; const n = Math.hypot(dx, dy) || 1; dx /= n; dy /= n;
    // walk from the centre to the screen edge
    const tx = dx > 0 ? (Rr - c.x) / dx : dx < 0 ? (L - c.x) / dx : Infinity;
    const ty = dy > 0 ? (B - c.y) / dy : dy < 0 ? (T - c.y) / dy : Infinity;
    const t = Math.min(tx, ty), x = c.x + dx * t, y = c.y + dy * t;
    const size = 9 + w * 10, a = 0.35 + w * 0.65;
    rctx.save(); rctx.translate(x, y); rctx.rotate(Math.atan2(dy, dx));
    rctx.fillStyle = `rgba(120,235,240,${a.toFixed(2)})`;
    rctx.shadowColor = 'rgba(120,235,240,0.8)'; rctx.shadowBlur = 10;
    rctx.beginPath(); rctx.moveTo(size, 0); rctx.lineTo(-size * 0.7, size * 0.75); rctx.lineTo(-size * 0.35, 0); rctx.lineTo(-size * 0.7, -size * 0.75); rctx.closePath(); rctx.fill();
    rctx.restore();
    rctx.fillStyle = `rgba(200,245,245,${(a * 0.8).toFixed(2)})`; rctx.font = '600 11px system-ui, sans-serif'; rctx.textAlign = 'center';
    rctx.fillText(`${Math.round(d / 10) * 10}`, x - dx * 22, y - dy * 22 + 4);
  }
}

// ---------- Glass Run: local solo circuit
let run = null;
const soloRoster = new Map();
$('glassRun').onclick = () => {
  if (ws && ws.readyState < 2) return;
  unlock();
  soloRoster.set(1, { id: 1, name: myName(), color: prefs.color, hull: prefs.hull });
  const course = courseMap(window.SSWorld);
  renderer.buildWorld(WORLD, course);
  startRun(course);
};
$('retryRun').onclick = () => startRun();
function startRun(course = run.map) {
  run = new GlassRun(course, readRecord(localStorage.getItem(RECORD_KEY)));
  resetControls(0);
  bannerTimer = momentTimer = 0;
  for (const id of ['banner', 'moment', 'coach', 'strike', 'raceMessage']) $(id).classList.add('hidden');
  $('feed').replaceChildren();
  $('hud').classList.add('racing');
  $('skimHud').classList.remove('hidden');
  $('abDash').classList.remove('spent');
  mini.classList.remove('blind', 'selectable');
  show('game');
  $('raceMessage').disabled = true;
  $('raceBest').textContent = run.best ? seconds(run.best.ticks) : '—';
}
document.addEventListener('visibilitychange', () => {
  if (run) run.last = null;
  if (document.hidden) resetControls();
});
function advanceRun() {
  if (run.done) return;
  const gate = run.index, dash = run.p.dashT;
  run.advance(performance.now() / 1000, input);
  if (run.jump) { showJump(run.jump); run.jump = null; }
  if (dash <= 0 && run.p.dashT > 0) sfx.dash();
  if (run.done) {
    if (run.record) {
      try { localStorage.setItem(RECORD_KEY, JSON.stringify(run.best)); }
      catch { banner('Record could not be saved on this device.', 'hot'); }
      $('raceBest').textContent = seconds(run.ticks);
    }
    // A slow 3D frame may still be in flight when the run finishes.
    const result = run.record ? 'Personal best!' : run.finished ? 'Course complete' : 'Time up';
    $('raceMessage').disabled = false;
    $('raceMessage').textContent = result + ' · ' + seconds(run.ticks) + ' · Tap to retry';
    $('raceMessage').classList.remove('hidden');
    if (run.finished) sfx.win(); else sfx.lose();
  } else if (gate !== run.index) {
    sfx.pickup(true);
    R('ring', ...run.gates[gate], 90, '#ffe589', 0.45, 0.4);
  }
}
function renderRun(dt) {
  pumpInput();
  const pilot = run.view(input);
  safeRender(dt, { players: [pilot], shards: emptyMap, state: null, myId: 1, myRole: 0,
    roster: soloRoster, ripples: noRipples, rippleTick: 0 });
  drawRun(run, renderer, rctx, mctx, pilot);
  drawStick();
  $('gateCount').textContent = run.index + ' / ' + run.gates.length;
  $('raceTime').textContent = seconds(Math.max(0, run.ticks));
  setFuel(run.p.fuel);
  updateBlinks(run.p.blinks);
  setCooldown($('abDash'), run.cooldown / SIM.K.TICK_RATE, RULES.DASH_CD, run.p.fuel < RULES.DASH_COST);
  const message = $('raceMessage');
  message.classList.toggle('hidden', !run.done && run.ticks >= 0);
  if (run.ticks < 0) {
    message.textContent = 'Follow the gold rings · ' + Math.ceil(-run.ticks / SIM.K.TICK_RATE);
  }
}
$('raceMessage').onclick = () => { if (run?.done) startRun(); };

// ---------- main loop
let last = performance.now(), avgMs = 16.7, fpsT = 0, frames = 0, fps = 60, nextAdapt = last + 1000;
const emptyMap = new Map(), noRipples = [];
// a renderer hiccup must never kill the loop (input, HUD and netcode keep running)
let renderErrors = 0;
function safeRender(dt, ctx) {
  try { renderer.render(dt, ctx); } catch (e) { if (renderErrors++ < 3) console.error(e); }
}
function frame(now) {
  const rawMs = Math.max(0, now - last);
  const dt = Math.min(0.05, rawMs / 1000); last = now;
  const tsec = now / 1000;
  avgMs += (Math.min(rawMs, 100) - avgMs) * 0.05;
  frames++; fpsT += rawMs;
  if (fpsT > 500) { fps = Math.round(frames * 1000 / fpsT); frames = 0; fpsT = 0; }
  // wall-clock timers: a slow frame rate must not stretch banners
  if (bannerTimer > 0) { bannerTimer = bannerEnd - tsec; $('banner').classList.toggle('hidden', bannerTimer <= 0); }
  if (momentTimer > 0) {
    momentTimer = momentEnd - tsec;
    const el = $('moment');
    el.classList.remove('hidden');
    if (momentTimer <= 0.6 && !el.classList.contains('out')) el.classList.add('out');
    if (momentTimer <= 0) el.classList.add('hidden');
  }

  if (renderer) {
    const f = window.__ssFake;  // staged scenes for automated screenshots (may carry myRole, ripples, rippleTick)
    if (f) safeRender(dt, { myRole: 0, ripples: noRipples, rippleTick: 0, ...f });
    else if (run) renderRun(dt);
    else if (myId !== null && current === 'game') {
      pumpInput();
      const players = net.view(tsec, input);
      G.view = players;
      updateNoise(dt, tsec);
      // last light: ease the dusk in over a few seconds
      const duskTarget = latest && latest.ll && latest.ph === 'hunt' ? 1 : 0;
      G.dusk += (duskTarget - G.dusk) * (1 - Math.exp(-dt * 0.8));
      if (Math.abs(duskTarget - G.dusk) < 0.003) G.dusk = duskTarget;
      if (Math.abs(G.dusk - G.duskSent) > 0.004) { G.duskSent = G.dusk; R('setDusk', G.dusk); }
      let follow = null;
      if (latest && latest.me && latest.me.alive === false) {
        const target = players.find(p => p.role === 0) || players[0];
        if (target) follow = { x: target.x, y: target.y };
      }
      const worm = wormSense(players);
      safeRender(dt, { players, sand: G.sand.frame(tsec), shards: net.shards, state: latest, myId, myRole: G.role, roster, ripples: G.rpView, recentRipples: G.ripples, rippleTick: G.rpTick, follow,
        tremors: worm.tremors, eruptR: RULES.ERUPT_R, inRange: worm.inRange, windup: net.windup(tsec) });
      drawRadar(tsec);
      drawMinimap(players, tsec);
      // blinded countdown
      const bl = G.blindUntil - tsec;
      $('blindOut').classList.toggle('hidden', !(bl > 0 && G.role === 1));
      if (bl > 0) { $('blindT').textContent = bl.toFixed(1); $('blindOut').style.opacity = Math.min(1, bl / RULES.FLARE_BLIND * 1.2).toFixed(2); }
    } else {
      // menu and lobby: slow cinematic drift over the dunes
      safeRender(dt, { players: [], shards: emptyMap, state: null, myId: null, myRole: 0, roster, ripples: noRipples, rippleTick: 0, cinematic: true });
    }
    // Use wall time even on a struggling GPU. Reallocating render targets
    // every frame can itself trigger another burst of slow frames.
    if (renderer !== lite && prefs.autoRes && now >= nextAdapt && !document.hidden) {
      renderer.adaptResolution(avgMs);
      nextAdapt = now + 350;
    }
  }
  const showStats = prefs.stats && current === 'game';
  $('stats').classList.toggle('hidden', !showStats);
  if (showStats && renderer) {
    const link = run ? 'solo' : Math.round(net.ping) + ' ms ping';
    $('stats').textContent = `${fps} fps, ${link}, ${renderer.quality} graphics at ${Math.round(renderer.resScale * 100)}% resolution`;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// for automated checks
window.__ss = {
  get renderer() { return renderer; }, get state() { return latest; }, get net() { return net; }, get myId() { return myId; },
  get run() { return run; }, get role() { return G.role; }, get game() { return G; }, get input() { return input; }, PRESETS,
};
