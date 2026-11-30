/* ============================================================================
   MinSonia — clean voice rooms for friends & community
   ----------------------------------------------------------------------------
   HOW IT WORKS (no server of our own, 100% free):
   - PRIMARY: Firestore signalling (30 Nov 2026) — offer/answer/ICE
     candidates Firestore docs mein (rooms/{code}/signals), audio + data
     channel seedhe RTCPeerConnection par (mesh). Firebase user ke phone par
     pehle se kaam karta hai (signup/chat), is liye rooms ab usi raste se
     bante hain. Room docs: rooms/{code} + participants + signals.
   - FALLBACK: PeerJS cloud (0.peerjs.com) — sirf tab jab Firestore
     signalling na chale (rules publish na hon, ya Firebase load na hua ho).
     PeerJS library is SELF-HOSTED (peerjs.min.js, v1.5.4) — voice rooms do
     not depend on a third-party CDN loading fast.
   - Voice is WebRTC mesh audio: every peer streams its mic directly to every
     other peer. Best for small rooms (4-8 people).
   - Discovery (PeerJS mode): the room creator's Peer ID IS the host ID
     ("minsonia-<CODE>-host"). A joiner first connects to the host, the host
     shares the participant list, and then everyone connects peer-to-peer.
     (Firestore mode): the room doc holds hostPid + participants list.
   - If the host leaves, the remaining peers elect a new host: PeerJS mode
     mein pehle claim karne wala; Firestore mode mein transaction se (jo
     pehle claim kare, wahi host).
   - Only one side of any pair initiates a connection/call: the peer whose
     ID is lexicographically greater. This prevents duplicate audio streams.
   - Nothing is recorded or saved. Leaving the room destroys all connections.
   ----------------------------------------------------------------------------
   PHASE 1a (29 Nov 2026):
   - FIX: original host never answered a joiner's "hello" (handleMessage had
     no 'hello' case — only the migration host peer did), so joining a room
     created by the original host never completed. Now handleHello() answers
     for ANY host peer, with lock/block checks.
   - Host controls: host can mute/kick a participant (control messages over
     the data connection), lock the room (friends-only join), and any
     signed-in user can report a participant (Firestore, via MinSoniaFB).
   ========================================================================== */

'use strict';

/* ---------------- Pure helpers (also unit-tested under Node) ---------------- */

var ROOM_WORDS = [
  'MEHFIL', 'MINSONIA', 'CHAI', 'DOSTI', 'GUP', 'SHAAM',
  'DOST', 'QISSA', 'SUNEHRI', 'CHANDNI', 'YARANA', 'SUKOON'
];

function randomDigits(n) {
  var out = '';
  for (var i = 0; i < n; i++) out += Math.floor(Math.random() * 10);
  return out;
}

function randomLetters(n) {
  var chars = 'abcdefghjkmnpqrstuvwxyz';
  var out = '';
  for (var i = 0; i < n; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

/* Room code like "MEHFIL-4821" — short, readable, easy to share on WhatsApp. */
function generateRoomCode() {
  var word = ROOM_WORDS[Math.floor(Math.random() * ROOM_WORDS.length)];
  return word + '-' + randomDigits(4);
}

function isValidRoomCode(code) {
  return /^[A-Z]{3,10}-\d{4}$/.test(code);
}

function hostPeerId(roomCode) {
  return 'minsonia-' + roomCode.toLowerCase() + '-host';
}

function makePeerId(roomCode) {
  return 'minsonia-' + roomCode.toLowerCase() + '-' + randomLetters(6);
}

function sanitizeName(name) {
  return (name || '').trim().replace(/\s+/g, ' ').slice(0, 24);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/* ---------------- App state ---------------- */

var peer = null;          // my main PeerJS peer
var hostPeer = null;      // extra Peer, only if I become host after migration
var isHost = false;
var roomCode = '';
var myName = '';
var myPeerId = '';
var topic = '';
var localStream = null;
var muted = false;
var currentHostId = '';   // Peer ID of the current host (for migration tracking)
var hostConn = null;      // my data connection to the current host
var myUid = '';           // Firebase uid ('' = guest, no account)
var myUsername = '';
var roomLocked = false;   // host ne lock kiya: sirf host ke friends join karein
var reportTarget = null;  // { peerId, uid, name } — report modal ke liye

var connections = {};     // peerId -> DataConnection (my side)
var participants = {};    // peerId -> { id, name }
var remoteStreams = {};   // peerId -> MediaStream
var tiles = {};           // peerId -> tile element
var analysers = {};       // peerId -> { analyser, buf, tile }
var audioCtx = null;

var SPEAKING_THRESHOLD = 0.08;

var joinCompleted = false;  // joiner ko host ka 'welcome' mila ya nahi
var reactionTimer = null;
var joinWatchdog = null;  // join ke baad host ka jawab na aaye to room se nikaalo
var lastRoomAction = null; // 'create' | 'join' — banner ke Retry button ke liye
var MIC_TIMEOUT_MS = 15000; // mic permission ka jawab na aaye to itne mein haar maano
var VOICE_PROBE_TIMEOUT_MS = 20000; // probe sirf early warning hai — slow net par 10s kam tha
var PEER_OPEN_TIMEOUT_MS = 30000; // FIX 30 Nov 2026: slow net (user ka 0.35 KB/s) par wss handshake 10s se zyada leta hai — server up tha, phir bhi room 10s timeout par fail hua
var JOIN_WELCOME_TIMEOUT_MS = 20000; // host ka 'welcome' slow net par der se aa sakta hai
var PEER_CONNECT_ATTEMPTS = 3; // FIX 30 Nov 2026: pehle Peer error par foran haar maan lete the — Cloudflare challenge / network blip / stale ID par fresh Peer se itni dafa dobara try karo
var PEER_RETRY_DELAY_MS = 2000; // koshishon ke beech ka waqfa
/* FIX 30 Nov 2026: PeerJS library ke default ICE config mein mare hue TURN
   hosts hain (turn.peerjs.com NXDOMAIN — PeerJS ne free TURN relay band kar
   diya; DoH se verify kiya). Dead TURN se calls ka ICE atak sakta hai. Sirf
   Google STUN rakho — TURN ki zaroorat ho to working TURN baad mein add hoga. */
var PEER_ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' }
  ],
  sdpSemantics: 'unified-plan'
};
var peerAttempts = 0;    // current create/join action mein Peer koshishen (1 se shuru)
var peerRetryTimer = null;
var peerRetryToken = 0;   // leave/create/join par badhta hai — purani retry radd karne ke liye

/* ---------------- Firestore signalling (voice via Firebase) ------------- */
/* FIX 30 Nov 2026: PeerJS cloud (0.peerjs.com) user ke mobile data se
   consistently unreachable hai — 3 retries bhi '(network)' par fail hote
   hain. Firebase user ke phone par pehle se kaam karta hai (signup/chat),
   is liye voice signalling ab Firestore se hoti hai: offer/answer/ICE
   Firestore docs mein, audio + data channel seedhe RTCPeerConnection par.
   PeerJS sirf fallback hai (jab Firestore rules publish na hon ya
   Firebase load na hua ho). */
var signalMode = null;      // 'firestore' | 'peerjs' — is room ka transport
var fsProbeResult = null;   // 'ok' | 'denied' | 'unavailable' | 'no-sdk'
var fsProbePromise = null;
var fsUnsubs = [];          // Firestore listeners (room chhodte hi band)
var rtcPeers = {};          // pid -> RTCPeerConnection (firestore mode)
var rtcChannels = {};       // pid -> RTCDataChannel (firestore mode)
var fsPendingCandidates = {}; // pid -> [candidate, ...] (remote desc se pehle aaye)
var fsSeen = {};            // participant pid -> lastSeen millis (stale prune)
var fsJoinedAt = {};        // participant pid -> joinedAt millis (host election)
var fsLastConnect = {};     // pid -> aakhri fsConnectTo ka waqt (audit retry)
var fsHeartbeat = null;
var fsPruneTimer = null;
var fsElectTimer = null;
var fsMyPid = '';           // Firestore mein meri participant id (== myPeerId)
var FS_HEARTBEAT_MS = 15000;
var FS_STALE_MS = 60000;    // itne purana lastSeen = chala gaya
var FS_SIGNAL_TTL_MS = 120000; // purane signal docs ignore karo
var FS_PROBE_TIMEOUT_MS = 5000;

/* ---------------- Room v2 — seats, themes, points ------------------------- */
var SEAT_COUNT = 8;         // mesh voice 4-8 logon ke liye best hai
var seatOf = {};            // peerId -> seat number (1..8)
var joinOrder = [];         // peerIds join hone ki order mein (seat assignment)
var roomTheme = 'chai';     // 'chai' | 'raat' | 'mehfil' | 'garage'
var selectedTheme = 'chai'; // create form mein chuna hua theme
var myPhoto = '';           // meri profile photo (Google photoURL)
var chatUnread = 0;
var pointsTimer = null;
var THEME_NAMES = { chai: 'Chai Shaam', raat: 'Raat', mehfil: 'Mehfil', garage: 'Garage' };

/* ---------------- DOM helpers ---------------- */

function $(id) { return document.getElementById(id); }

var ALL_SCREENS = ['landing', 'room', 'auth', 'friends', 'chats', 'chat-view'];

function showScreen(name) {
  ALL_SCREENS.forEach(function (s) {
    var el = $('screen-' + s);
    if (el) el.classList.toggle('hidden', s !== name);
  });
  /* Tabs bhi sync karo. */
  var tabMap = { landing: 'tab-rooms', room: 'tab-rooms', friends: 'tab-friends', chats: 'tab-chat', 'chat-view': 'tab-chat' };
  document.querySelectorAll('.tab').forEach(function (t) { t.classList.remove('active'); });
  var tab = tabMap[name] ? $(tabMap[name]) : null;
  if (tab) tab.classList.add('active');
}

function setLandingStatus(msg) { $('landing-status').textContent = msg || ''; }
/* Room status — chhoti line ke saath-saath toast bhi dikhao, kyunki line
   room ke upar hoti hai aur user neeche scroll kar ke baithe hote hain
   (Invite/Share dabane par "kuchh nahi hua" lagta tha — asal mein status
   upar badal gaya tha, nazar hi nahi aata tha). */
var roomToastTimer = null;
function setRoomStatus(msg) {
  $('room-status').textContent = msg || '';
  var toast = $('room-toast');
  if (!toast) return;
  if (msg) {
    toast.textContent = msg;
    toast.classList.remove('hidden');
    if (roomToastTimer) clearTimeout(roomToastTimer);
    roomToastTimer = setTimeout(function () { toast.classList.add('hidden'); }, 3500);
  } else {
    toast.classList.add('hidden');
  }
}

function setButtonsDisabled(disabled) {
  ['btn-create', 'btn-join'].forEach(function (id) { var b = $(id); if (b) b.disabled = disabled; });
  if (!disabled) resetActionButtons();
}

/* Room action ke waqt button par spinner + "ban raha hai…" — taaki user ko
   foran nazar aaye ke click kaam kar gaya. Sirf grey-out karne se lagta hai
   button marr gaya (SUGO rule: har tap par foran visible feedback). */
function setActionBusy(kind, busy) {
  var active = $(kind === 'create' ? 'btn-create' : 'btn-join');
  var other = $(kind === 'create' ? 'btn-join' : 'btn-create');
  if (active) {
    if (busy) {
      if (!active.dataset.label) active.dataset.label = active.textContent;
      active.innerHTML = '<span class="spinner"></span> ' + (kind === 'create' ? 'Room ban raha hai…' : 'Room dhoond rahe hain…');
    } else {
      active.textContent = active.dataset.label || (kind === 'create' ? 'Room Banao' : 'Join Karo');
    }
  }
  [active, other].forEach(function (b) { if (b) b.disabled = busy; });
}

function resetActionButtons() {
  setActionBusy('create', false);
  setActionBusy('join', false);
}

/* Bara, saaf banner — chhoti status line ke saath-saath. Progress (sunehri)
   ya error (laal). Error par Retry button bhi, taaki user ko dobara form
   bharna na pare. Banner dikhte hi scroll karo taaki phone par nazar aaye. */
function showActionBanner(msg, kind, showRetry) {
  var banner = $('action-banner');
  if (!banner) { setLandingStatus(msg); return; }
  /* FIX 30 Nov 2026: banner + status line mein ek hi message do baar dikhta
     tha (user ke screenshot mein error do jagah nazar aaya). Banner hi ek
     feedback channel hai — status line khaali kar do. */
  setLandingStatus('');
  var text = $('action-banner-text');
  if (text) text.textContent = msg || '';
  banner.classList.remove('hidden', 'error', 'progress');
  banner.classList.add(kind === 'error' ? 'error' : 'progress');
  var retry = $('btn-action-retry');
  if (retry) retry.classList.toggle('hidden', !showRetry);
  try { banner.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) { /* ignore */ }
}

function hideActionBanner() {
  var banner = $('action-banner');
  if (banner) banner.classList.add('hidden');
}

function roomActionFailed(kind, msg) {
  lastRoomAction = kind;
  resetActionButtons();
  showActionBanner(msg, 'error', true);
}

function retryRoomAction() {
  hideActionBanner();
  if (lastRoomAction === 'join') joinRoom();
  else if (lastRoomAction === 'create') createRoom();
}

/* Voice server (PeerJS cloud) reachable hai ya nahi — page khulte hi check
   karo, taaki user ko Room Banao dabane ke baad 10 second wait karke pata
   na chale. Sirf early warning hai: HTTPS reachable hona WSS ki guarantee
   nahi, is liye wording naram rakhi hai. */
function showVoiceBanner(msg) {
  var banner = $('voice-banner');
  if (!banner) return;
  var text = $('voice-banner-text');
  if (text) text.textContent = msg || '';
  banner.classList.remove('hidden');
}

function hideVoiceBanner() {
  var banner = $('voice-banner');
  if (banner) banner.classList.add('hidden');
}

function probeVoiceServer() {
  if (typeof fetch !== 'function' || typeof AbortController === 'undefined') return;
  var ctrl = new AbortController();
  var timer = setTimeout(function () { try { ctrl.abort(); } catch (e) { /* ignore */ } }, VOICE_PROBE_TIMEOUT_MS);
  fetch('https://0.peerjs.com/', { method: 'GET', mode: 'no-cors', cache: 'no-store', signal: ctrl.signal })
    .then(function () { clearTimeout(timer); hideVoiceBanner(); })
    .catch(function () {
      clearTimeout(timer);
      /* Firestore path par PeerJS probe ka fail hona koi masla nahi — rooms
         Firestore se banenge. Sirf tab warning dikhao jab Firestore bhi
         na chale (tabhi PeerJS fallback ki zaroorat paregi). */
      fsProbe().then(function (mode) {
        if (mode !== 'ok') showVoiceBanner('Voice server se connection slow ya band lag raha hai — room banane mein waqt lag sakta hai. Internet check karo.');
      });
    });
}

/* ---------------- Audio: mic + speaking detection ---------------- */

function ensureAudioCtx() {
  if (!audioCtx) {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (AC) audioCtx = new AC();
  }
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

function attachAnalyser(peerId, stream, tile) {
  var ctx = ensureAudioCtx();
  if (!ctx) return;
  try {
    var src = ctx.createMediaStreamSource(stream);
    var analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    src.connect(analyser);
    analysers[peerId] = {
      analyser: analyser,
      buf: new Uint8Array(analyser.frequencyBinCount),
      tile: tile
    };
  } catch (e) {
    /* Analyser is best-effort; voice still works without it. */
  }
}

/* Poll volumes ~5x per second and highlight whoever is talking. */
setInterval(function () {
  Object.keys(analysers).forEach(function (id) {
    var a = analysers[id];
    if (!a || !a.tile) return;
    try {
      a.analyser.getByteTimeDomainData(a.buf);
      var sum = 0;
      for (var i = 0; i < a.buf.length; i++) {
        var v = (a.buf[i] - 128) / 128;
        sum += v * v;
      }
      var rms = Math.sqrt(sum / a.buf.length);
      a.tile.classList.toggle('speaking', rms > SPEAKING_THRESHOLD);
      var bar = a.tile.querySelector('.vol');
      if (bar) bar.style.width = Math.min(100, rms * 400) + '%';
    } catch (e) { /* ignore */ }
  });
}, 180);

/* ---------------- Participants UI ---------------- */

function avatarLetter(name) {
  return (name || '?').trim().charAt(0).toUpperCase() || '?';
}

function addTile(peerId, name, isMe, photo) {
  if (tiles[peerId]) return tiles[peerId];
  var tile = document.createElement('div');
  tile.className = 'tile seat' + (isMe ? ' me' : '');
  tile.dataset.peerId = peerId;
  var avImg = photo
    ? '<img src="' + escapeHtml(photo) + '" alt="" onerror="this.remove()">'
    : '';
  tile.innerHTML =
    '<div class="crown" aria-hidden="true">👑</div>' +
    '<div class="avatar">' + avImg + '<span>' + escapeHtml(avatarLetter(name)) + '</span></div>' +
    '<div class="pname">' + escapeHtml(name) + (isMe ? ' (Tum)' : '') + '</div>' +
    '<div class="pstate">' + (isMe ? (muted ? 'Mic band hai' : 'Bol rahe ho') : 'Connected') + '</div>' +
    '<div class="vol-wrap"><div class="vol"></div></div>' +
    '<div class="seat-num"></div>';
  $('participants').appendChild(tile);
  tiles[peerId] = tile;
  refreshTileActions(tile, peerId);
  return tile;
}

/* Tile ke action buttons — Report har kisi ko (host ho ya na ho) milta hai,
   Mute/Kick sirf host ko. Report sirf host tak mehdood rakhna ghalat tha:
   tang karne wale ko har banda report kar sake. */
function tileActionsHtml(peerId) {
  var html = '<div class="tile-actions">';
  if (isHost) {
    html += '<button class="btn tiny" data-host-act="mute" data-peer="' + escapeHtml(peerId) + '">Mute</button>' +
      '<button class="btn tiny ghost" data-host-act="kick" data-peer="' + escapeHtml(peerId) + '">Nikaalo</button>';
  }
  html += '<button class="btn tiny danger" data-host-act="report" data-peer="' + escapeHtml(peerId) + '">Report</button></div>';
  return html;
}

function refreshTileActions(tile, peerId) {
  if (!tile) return;
  var existing = tile.querySelector('.tile-actions');
  if (existing) existing.remove();
  if (peerId === myPeerId) return;
  tile.insertAdjacentHTML('beforeend', tileActionsHtml(peerId));
}

/* Host bante hi (ya room khulte hi) buttons + lock button refresh karo. */
function refreshHostButtons() {
  Object.keys(tiles).forEach(function (pid) {
    refreshTileActions(tiles[pid], pid);
  });
  /* Lock sirf logged-in host kar sakta hai — guest host ko button dikha kar
     phir "login karo" kehna bekaar hai, is liye button hi chhupa do. */
  var fb = (typeof window !== 'undefined') ? window.MinSoniaFB : null;
  var canLock = isHost && fb && fb.user;
  var lockBtn = $('btn-lock');
  if (lockBtn) lockBtn.classList.toggle('hidden', !canLock);
  /* Theme sirf host badal sakta hai. */
  var themeRow = $('room-theme-row');
  if (themeRow) themeRow.classList.toggle('hidden', !isHost);
  updateLockBadge();
}

function updateLockBadge() {
  var b = $('lock-badge');
  if (b) b.classList.toggle('hidden', !roomLocked);
}

function removeTile(peerId) {
  if (tiles[peerId]) {
    tiles[peerId].remove();
    delete tiles[peerId];
  }
  delete analysers[peerId];
  delete remoteStreams[peerId];
}

/* ---------------- Room v2 — seat grid ------------------------------------- */
/* Seat assignment: host hamesha Seat 1 (takht), baaki join order mein 2..8.
   Khaali seats grid mein '+' (invite) ya lock dikhati hain — room kabhi
   khaali form nahi lagta. */
function reassignSeats() {
  joinOrder = joinOrder.filter(function (id) { return participants[id]; });
  var hostId = currentHostId || '';
  var seq = [];
  joinOrder.forEach(function (id) { if (id === hostId) seq.unshift(id); else seq.push(id); });
  seatOf = {};
  seq.forEach(function (id, i) { seatOf[id] = Math.min(i + 1, SEAT_COUNT); });
  renderSeats();
}

function renderSeats() {
  var box = $('participants');
  if (!box) return;
  var occupied = {};
  Object.keys(seatOf).forEach(function (id) { occupied[seatOf[id]] = id; });
  var frag = document.createDocumentFragment();
  for (var s = 1; s <= SEAT_COUNT; s++) {
    var pid = occupied[s];
    if (pid && tiles[pid]) {
      var tile = tiles[pid];
      var num = tile.querySelector('.seat-num');
      if (num) num.textContent = 'Seat ' + s;
      tile.classList.toggle('seat-host', pid === currentHostId);
      frag.appendChild(tile);
    } else {
      var ph = document.createElement('div');
      ph.className = 'tile seat ' + (roomLocked ? 'seat-locked' : 'seat-open');
      ph.dataset.seat = s;
      ph.innerHTML = roomLocked
        ? '<div class="seat-plus">🔒</div><div class="seat-state">Locked</div><div class="seat-num">Seat ' + s + '</div>'
        : '<div class="seat-plus">+</div><div class="seat-state">Khaali</div><div class="seat-num">Seat ' + s + '</div>';
      frag.appendChild(ph);
    }
  }
  /* innerHTML='' tile elements ko destroy nahi karta (tiles map mein
     references hain) — audio elements bhi salamat rehte hain. */
  box.innerHTML = '';
  box.appendChild(frag);
  updateRoomCount();
}

function renderRoomAvatars() {
  var box = $('room-avatars');
  if (!box) return;
  var ids = joinOrder.filter(function (id) { return participants[id]; }).slice(0, 5);
  box.innerHTML = ids.map(function (id) {
    var p = participants[id];
    var img = p.photo ? '<img src="' + escapeHtml(p.photo) + '" alt="" onerror="this.remove()">' : '';
    return '<span class="ravatar" title="' + escapeHtml(p.name) + '">' + img + '<span>' + escapeHtml(avatarLetter(p.name)) + '</span></span>';
  }).join('');
}

function updateRoomCount() {
  var el = $('room-count');
  if (!el) return;
  var n = Object.keys(participants).length;
  el.textContent = n + ' / ' + SEAT_COUNT;
  /* Akele ho to agla step saaf dikhao (SUGO rule: hamesha ek clear next
     action) — warna khaali room mein user sochta rehta hai "ab kya karun?" */
  var hint = $('room-empty-hint');
  if (hint) hint.classList.toggle('hidden', n !== 1);
  renderRoomAvatars();
}

function addParticipant(peerId, name, uid, photo) {
  var isNew = !participants[peerId];
  participants[peerId] = { id: peerId, name: name, uid: uid || '', photo: photo || '' };
  if (isNew) joinOrder.push(peerId);
  addTile(peerId, name, peerId === myPeerId, photo);
  reassignSeats();
}

function removeParticipant(peerId) {
  delete participants[peerId];
  delete connections[peerId];
  removeTile(peerId);
  reassignSeats();
}

/* ---------------- Room v2 — themes + Dosti Points ------------------------- */
function applyRoomTheme() {
  var sec = $('screen-room');
  if (sec) sec.setAttribute('data-theme', roomTheme);
  var label = $('room-theme-label');
  if (label) label.textContent = THEME_NAMES[roomTheme] || 'Chai Shaam';
  document.querySelectorAll('.theme-chip').forEach(function (c) {
    c.classList.toggle('selected', c.getAttribute('data-theme') === roomTheme);
  });
  document.querySelectorAll('.theme-pick-chip').forEach(function (c) {
    c.classList.toggle('selected', c.getAttribute('data-theme') === selectedTheme);
  });
}

function setRoomTheme(theme, broadcastIt) {
  if (!THEME_NAMES[theme]) return;
  roomTheme = theme;
  applyRoomTheme();
  if (broadcastIt) broadcast({ type: 'room-theme', theme: theme });
  /* Firestore mode: room doc bhi update karo — baad mein join karne
     walon ko sahi theme mile. */
  if (broadcastIt && signalMode === 'firestore') {
    var api = fsApi();
    if (api && roomCode) api.updateDoc(api.doc(api.db, 'rooms', roomCode), { theme: theme }).catch(function () { /* ignore */ });
  }
}

/* Dosti Points — sirf mazak ke liye, is phone par save. Kabhi khareede
   nahi ja sakte, kabhi koi feature unlock nahi karte (SUGO ke Points jaisa
   dikhe, coins jaisa kaam bilkul nahi). */
function getPoints() {
  try { return parseInt(localStorage.getItem('minsonia-points') || '0', 10) || 0; } catch (e) { return 0; }
}
function addPoints(n) {
  var p = getPoints() + n;
  try { localStorage.setItem('minsonia-points', String(p)); } catch (e) { /* ignore */ }
  var el = $('room-points');
  if (el) el.textContent = p;
}

function updateChatBadge() {
  var b = $('chat-badge');
  if (!b) return;
  b.classList.toggle('hidden', chatUnread === 0);
  b.textContent = chatUnread > 99 ? '99+' : String(chatUnread);
}

/* ---------------- Chat UI ---------------- */

function addChatMessage(name, text, mine) {
  var box = $('chat-messages');
  var div = document.createElement('div');
  div.className = 'chat-msg' + (mine ? ' mine' : '');
  var time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  div.innerHTML =
    '<span class="ctime">' + time + '</span>' +
    '<span class="cname">' + escapeHtml(name) + '</span>' +
    '<span>' + escapeHtml(text) + '</span>';
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
  /* Chat band ho to toolbar par badge dikhao (SUGO ka 99+ jaisa). */
  if (!mine) {
    var panel = $('chat-panel');
    if (panel && panel.classList.contains('hidden')) {
      chatUnread++;
      updateChatBadge();
    }
  }
}

/* Room khulte hi chat ke upar Saaf Baat + Share — SUGO ki tarah chat room
   ki jaan hai, chhupa hua option nahi. */
function addRoomSystemMessages() {
  var box = $('chat-messages');
  if (!box || box.querySelector('.chat-sys')) return;
  var sys = document.createElement('div');
  sys.className = 'chat-sys';
  sys.innerHTML = 'Saaf Baat: sirf dost, koi gandi baat nahi — tang kare to Report karo. Share the room to get more people to join <button id="btn-share-pill" class="btn small" type="button">Share</button>';
  box.appendChild(sys);
}

/* ---------------- PeerJS wiring ---------------- */

/* Wire one Peer object (main peer, or the extra host peer after migration). */
function setupPeer(p, isHostPeer) {
  p.on('connection', function (conn) {
    wireDataConnection(conn, isHostPeer);
  });

  p.on('call', function (call) {
    if (!localStream) return;
    call.answer(localStream);
    call.on('stream', function (stream) {
      attachRemoteStream(call.peer, stream);
    });
    call.on('close', function () { removeParticipant(call.peer); });
    call.on('error', function () { removeParticipant(call.peer); });
  });

  p.on('error', function (err) {
    if (err && err.type === 'peer-unavailable') {
      /* Join karte waqt host na mile aur 'welcome' bhi na aaya ho to user ko
         khaali room mein phansa kar mat chhodo — wapas landing par le jao. */
      if (!isHost && !joinCompleted && roomCode
          && $('screen-room') && !$('screen-room').classList.contains('hidden')) {
        leaveRoom('Room nahi mila — code dobara check karo.');
      } else {
        setLandingStatus('Room nahi mila — code dobara check karo.');
        setRoomStatus('Host se connect nahi ho saka. Code check karo ya room dobara banao.');
        setButtonsDisabled(false);
      }
    } else if (err && err.type === 'unavailable-id') {
      /* Only relevant when claiming the host ID during migration: someone
         else became host first. The caller handles reconnecting. */
    } else if (err) {
      setRoomStatus('Connection masla: ' + (err.type || 'unknown'));
      /* FIX 30 Nov 2026: pehle error par foran haar maan lete the. Retryable
         errors (socket/server/network) par peerOpenFailed dobara try karta
         hai (max 3 koshish); deterministic errors par foran fail hota hai.
         Transient drops ('disconnected'/'socket-closed'/'webrtc') par timeout
         ko faisla karne do, kyunke PeerJS khud reconnect karta hai. */
      if ($('screen-room') && $('screen-room').classList.contains('hidden')
          && err.type !== 'disconnected' && err.type !== 'socket-closed' && err.type !== 'webrtc') {
        var cur = peer;
        try { if (cur) { cur._msDead = true; cur.destroy(); } } catch (e) { /* ignore */ }
        peer = null;
        peerOpenFailed(err.type || 'unknown', cur);
      }
    }
  });
}

/* The host peer only does discovery: answer "hello" with the participant list. */
function setupHostPeer(p) {
  p.on('connection', function (conn) {
    conn.on('data', function (msg) {
      if (msg && msg.type === 'hello') handleHello(conn, msg);
    });
    conn.on('close', function () { onPeerLeft(conn.peer); });
    conn.on('error', function () { onPeerLeft(conn.peer); });
  });
  p.on('error', function () { /* host-claim errors handled by caller */ });
}

/* Host ka jawab: naye aane wale ko welcome + sab ko peer-joined.
   Lock/block checks yahin hote hain. (Phase 1a fix: pehle original host
   hello ka jawab hi nahi deta tha, is liye join kabhi complete nahi hota tha.) */
function handleHello(conn, msg) {
  if (!isHost) return;
  var name = (msg && msg.name) || 'Mehman';
  var uid = (msg && msg.uid) || '';
  var photo = (msg && msg.photo) || '';
  var fb = (typeof window !== 'undefined') ? window.MinSoniaFB : null;
  if (roomLocked) {
    var allowed = !!uid && fb && fb.isFriend && fb.isFriend(uid)
      && !(fb.isBlocked && fb.isBlocked(uid));
    if (!allowed) {
      try { conn.send({ type: 'join-denied', reason: 'locked' }); } catch (e) { /* ignore */ }
      return;
    }
  } else if (uid && fb && fb.isBlocked && fb.isBlocked(uid)) {
    try { conn.send({ type: 'join-denied', reason: 'blocked' }); } catch (e) { /* ignore */ }
    return;
  }
  addParticipant(conn.peer, name, uid, photo);
  try { conn.send({ type: 'welcome', peers: Object.values(participants), topic: topic, locked: roomLocked, theme: roomTheme }); } catch (e) { /* ignore */ }
  broadcast({ type: 'peer-joined', peer: { id: conn.peer, name: name, uid: uid, photo: photo } });
}

function wireDataConnection(conn, isHostPeer) {
  var id = conn.peer;
  conn.on('open', function () {
    connections[id] = conn;
    if (isHostPeer) return; // host-peer conns are discovery-only
    if (id === currentHostId) hostConn = conn;
  });
  conn.on('data', function (msg) {
    if (msg && msg.type === 'hello') { handleHello(conn, msg); return; }
    handleMessage(id, msg);
  });
  conn.on('close', function () {
    if (id === currentHostId) onHostLost();
    onPeerLeft(id);
  });
  conn.on('error', function () {
    if (id === currentHostId) onHostLost();
    onPeerLeft(id);
  });
}

function onPeerLeft(peerId) {
  if (!participants[peerId] && peerId !== myPeerId) return;
  removeParticipant(peerId);
  if (isHost) broadcast({ type: 'peer-left', peerId: peerId });
  setRoomStatus(Object.keys(participants).length + ' log room mein hain.');
}

/* ---------------- Message protocol ---------------- */

function handleMessage(fromId, msg) {
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'welcome') {
    /* I joined: host sent the full participant list. Connect to each. */
    joinCompleted = true;
    if (joinWatchdog) { clearTimeout(joinWatchdog); joinWatchdog = null; }
    if (typeof msg.topic === 'string' && msg.topic) {
      topic = msg.topic;
      var rt = $('room-topic');
      if (rt) rt.textContent = topic;
    }
    if (typeof msg.theme === 'string' && THEME_NAMES[msg.theme]) {
      roomTheme = msg.theme;
      applyRoomTheme();
    }
    roomLocked = !!msg.locked;
    updateLockBadge();
    (msg.peers || []).forEach(function (p) {
      if (p.id === myPeerId) return;
      addParticipant(p.id, p.name, p.uid, p.photo);
      maybeConnectTo(p.id);
    });
    setRoomStatus('Room mein aa gaye — ' + Object.keys(participants).length + ' log hain.');
  } else if (msg.type === 'bye') {
    removeParticipant(fromId);
  } else if (msg.type === 'reaction') {
    showReaction(msg.name || 'Kisi ne', msg.emoji || '👏');
  } else if (msg.type === 'peer-joined') {
    addParticipant(msg.peer.id, msg.peer.name, msg.peer.uid, msg.peer.photo);
    maybeConnectTo(msg.peer.id);
    setRoomStatus(msg.peer.name + ' room mein aa gaya — ' + Object.keys(participants).length + ' log hain.');
  } else if (msg.type === 'room-theme') {
    if (typeof msg.theme === 'string') setRoomTheme(msg.theme, false);
  } else if (msg.type === 'peer-left') {
    removeParticipant(msg.peerId);
    setRoomStatus(Object.keys(participants).length + ' log room mein hain.');
  } else if (msg.type === 'chat') {
    addChatMessage(msg.name, msg.text);
  } else if (msg.type === 'new-host') {
    currentHostId = msg.hostId;
    reassignSeats();
    refreshHostButtons();
    /* Firestore mode: naya host chhota pid ho to main initiate karun
       (bara pid initiate karta hai — dono taraf se ek hi koshish). */
    if (signalMode === 'firestore') maybeConnectTo(msg.hostId);
    else connectToHost();
  } else if (msg.type === 'join-denied') {
    leaveRoom(msg.reason === 'blocked'
      ? 'Host ne tumhe block kiya hua hai — tum is room mein join nahi kar sakte.'
      : 'Room locked hai — sirf host ke friends join kar sakte hain.');
  } else if (msg.type === 'host-mute') {
    if (msg.peerId === myPeerId) forceMuteByHost();
  } else if (msg.type === 'kick') {
    if (msg.peerId === myPeerId) leaveRoom('Host ne tumhe room se nikaal diya.');
  } else if (msg.type === 'room-lock') {
    roomLocked = !!msg.locked;
    updateLockBadge();
    renderSeats();
    setRoomStatus(msg.locked
      ? 'Host ne room lock kar diya — ab sirf friends join kar sakte hain.'
      : 'Host ne room unlock kar diya.');
  }
}

/* Only the lexicographically-greater peer initiates (data + media). */
function maybeConnectTo(peerId) {
  if (peerId === myPeerId) return;
  if (myPeerId > peerId) {
    if (signalMode === 'firestore') fsConnectTo(peerId);
    else { connectData(peerId); callPeer(peerId); }
  }
}

function connectData(peerId) {
  if (signalMode === 'firestore') return; // Firestore mode mein RTCPeerConnection use hota hai
  if (!peer || connections[peerId]) return;
  var conn = peer.connect(peerId, { reliable: true });
  wireDataConnection(conn, false);
}

function callPeer(peerId) {
  if (signalMode === 'firestore') return; // audio usi RTCPeerConnection par jata hai
  if (!peer || !localStream) return;
  var call = peer.call(peerId, localStream);
  if (!call) return;
  call.on('stream', function (stream) { attachRemoteStream(peerId, stream); });
  call.on('close', function () { removeParticipant(peerId); });
  call.on('error', function () { removeParticipant(peerId); });
}

function attachRemoteStream(peerId, stream) {
  remoteStreams[peerId] = stream;
  var tile = tiles[peerId];
  if (!tile) return;
  var audio = tile.querySelector('audio');
  if (!audio) {
    audio = document.createElement('audio');
    audio.autoplay = true;
    audio.playsInline = true;
    tile.appendChild(audio);
  }
  audio.srcObject = stream;
  audio.play().catch(function () { /* autoplay will retry after a tap */ });
  attachAnalyser(peerId, stream, tile);
}

function broadcast(msg) {
  if (signalMode === 'firestore') {
    var s;
    try { s = JSON.stringify(msg); } catch (e) { return; }
    Object.keys(rtcChannels).forEach(function (id) {
      var dc = rtcChannels[id];
      if (dc && dc.readyState === 'open') {
        try { dc.send(s); } catch (e) { /* ignore */ }
      }
    });
    return;
  }
  Object.keys(connections).forEach(function (id) {
    var conn = connections[id];
    if (conn && conn.open) {
      try { conn.send(msg); } catch (e) { /* ignore */ }
    }
  });
}

/* ---------------- Host discovery + migration ---------------- */

function connectToHost() {
  /* Firestore mode: host (bara pid) khud offer bhejta hai — joiner sirf
     wait karta hai (participants listener host ko 'added' dikhata hai). */
  if (signalMode === 'firestore') return;
  if (!peer || !currentHostId || currentHostId === myPeerId) return;
  if (hostConn && hostConn.open) return; // pehle se host se jure hue hain
  var conn = peer.connect(currentHostId, { reliable: true });
  wireDataConnection(conn, false);
  conn.on('open', function () {
    hostConn = conn;
    conn.send({ type: 'hello', name: myName, uid: myUid, username: myUsername, photo: myPhoto });
  });
}

/* The host left. Wait a short random delay, then try to claim the host ID.
   Whoever claims it first becomes the new host; the rest get
   "unavailable-id" and connect to the new host instead. */
function onHostLost() {
  if (isHost || !roomCode || !roomJoined()) return;
  setRoomStatus('Host chala gaya — naya host chuna ja raha hai…');
  var delay = 400 + Math.random() * 1200;
  setTimeout(function () {
    if (isHost || !roomCode || !roomJoined()) return;
    if (signalMode === 'firestore') fsClaimHost();
    else tryClaimHost();
  }, delay);
}

function tryClaimHost() {
  var hp;
  try {
    hp = new Peer(hostPeerId(roomCode), { config: PEER_ICE_CONFIG });
  } catch (e) {
    setRoomStatus('Naya host nahi ban saka — page dobara kholo ya room dobara banao.');
    return;
  }
  var opened = false;
  /* FIX: host claim atak jaye to user "naya host chuna ja raha hai…" par
     hamesha na phanse — 10 second mein timeout + saaf message. */
  var claimTimer = setTimeout(function () {
    if (!opened) {
      hp._msDead = true;
      try { hp.destroy(); } catch (e) { /* ignore */ }
      setRoomStatus('Naya host nahi ban saka — internet check karo aur dobara try karo.');
    }
  }, PEER_OPEN_TIMEOUT_MS);
  hp.on('open', function () {
    if (hp._msDead) return;
    opened = true;
    clearTimeout(claimTimer);
    hostPeer = hp;
    isHost = true;
    currentHostId = hostPeerId(roomCode);
    setupHostPeer(hp);
    $('host-badge').classList.remove('hidden');
    /* Naya host purane host ka lock nahi jaanta (lock purane host ke
       doston ke liye tha) — imaandaari se unlock kar do aur sab ko bata do. */
    var wasLocked = roomLocked;
    if (wasLocked) {
      roomLocked = false;
      var lockBtn = $('btn-lock');
      if (lockBtn) lockBtn.textContent = 'Room Lock Karo';
      updateLockBadge();
      broadcast({ type: 'room-lock', locked: false });
    }
    refreshHostButtons();
    reassignSeats();
    broadcast({ type: 'new-host', hostId: currentHostId });
    setRoomStatus(wasLocked
      ? 'Tum ab host ho — host badalte hi room unlock ho gaya hai, dobara lock kar sakte ho.'
      : 'Tum ab host ho — naye log tumse connect honge.');
  });
  hp.on('error', function (err) {
    if (err && err.type === 'unavailable-id') {
      clearTimeout(claimTimer);
      try { hp.destroy(); } catch (e) { /* ignore */ }
      /* Koi aur pehle host ban gaya — foran purane (mar chuke) host se
         connect karne ki koshish mat karo; naye host ke 'new-host'
         message ka thoda wait karo, phir connect karo. */
      setTimeout(function () {
        if (!isHost && roomCode && peer) connectToHost();
      }, 1500);
    } else if (err) {
      /* FIX: pehle ye error khamoshi se nigal liya jata tha (setupHostPeer
         ka no-op handler) — ab user ko wajah dikhao. */
      clearTimeout(claimTimer);
      setRoomStatus('Host badalne mein masla — dobara try karo.');
    }
  });
}

/* ---------------- Firestore signalling (voice via Firebase) -------------- */

/* Firestore room docs:
   rooms/{code}                     { topic, theme, locked, hostPid, createdAt, expiresAt }
   rooms/{code}/participants/{pid}  { name, uid, photo, isHost, joinedAt, lastSeen }
   rooms/{code}/signals/{id}        { from, to, type: offer|answer|candidate, sdp?, candidate?, createdAt }
   Audio + room messages (chat, reactions, host controls) RTCPeerConnection
   par chalte hain (audio track + RTCDataChannel) — Firestore sirf
   offer/answer/ICE ka postman hai. Existing message protocol (handleMessage,
   broadcast) waisa ka waisa reuse hota hai; sirf transport badalta hai. */

function fsApi() {
  var fb = (typeof window !== 'undefined') ? window.MinSoniaFB : null;
  return (fb && fb.fs && fb.fs.db) ? fb.fs : null;
}

/* Firestore rooms chal sakte hain ya nahi — ek chhoti read se pata karo.
   Probe doc 'probe-check' hai — kabhi asal room nahi banega (room codes
   CODE-1234 pattern par hote hain), is liye read hamesha 'not found'
   dega; farq sirf ye hai ke read ALLOWED hai ('ok') ya DENIED hai.
   ⚠️ Doc ID '__probe__' NAHI use karna — Firestore '__...__' IDs ko
   reserved kehta hai aur invalid-argument deta hai (live test se pakda
   gaya, 30 Nov 2026). */
function fsProbe() {
  if (fsProbeResult === 'ok' || fsProbeResult === 'denied') return Promise.resolve(fsProbeResult);
  if (fsProbePromise) return fsProbePromise;
  var api = fsApi();
  if (!api) { fsProbeResult = 'no-sdk'; return Promise.resolve('no-sdk'); }
  var probe = api.getDoc(api.doc(api.db, 'rooms', 'probe-check')).then(function () {
    return 'ok';
  }, function (e) {
    if (e && e.code === 'permission-denied') return 'denied';
    return 'unavailable';
  });
  var timeout = new Promise(function (resolve) {
    setTimeout(function () { resolve('unavailable'); }, FS_PROBE_TIMEOUT_MS);
  });
  fsProbePromise = Promise.race([probe, timeout]).then(function (r) {
    if (r === 'ok' || r === 'denied') fsProbeResult = r;
    fsProbePromise = null;
    return r;
  });
  return fsProbePromise;
}

function fsRoomRef(api) { return api.doc(api.db, 'rooms', roomCode); }
function fsPartsCol(api) { return api.collection(api.db, 'rooms', roomCode, 'participants'); }
function fsSignalsCol(api) { return api.collection(api.db, 'rooms', roomCode, 'signals'); }

function fsParticipantData(api, isHostFlag) {
  return {
    name: myName, uid: myUid || '', photo: myPhoto || '',
    isHost: !!isHostFlag,
    joinedAt: api.serverTimestamp(), lastSeen: api.serverTimestamp()
  };
}

/* Firestore na chale to PeerJS fallback (uske apne retry + timeout hain). */
function fsFallbackToPeerJs(kind) {
  signalMode = null;
  setRoomStatus('Firestore voice nahi mila — purane server se try kar rahe hain…');
  if (kind === 'join') {
    tryJoinPeer();
  } else {
    try { tryCreateHostPeer(); } catch (e) {
      stopLocalStream(); joinCompleted = false;
      roomActionFailed('create', 'Voice system nahi khul saka — Chrome update karo ya Chrome se kholo.');
    }
  }
}

function fsCreateRoom() {
  var api = fsApi();
  if (!api) { fsFallbackToPeerJs('create'); return; }
  roomCode = generateRoomCode();
  myPeerId = hostPeerId(roomCode);
  currentHostId = myPeerId;
  fsMyPid = myPeerId;
  isHost = true;
  joinCompleted = true;
  signalMode = 'firestore';
  var roomData = {
    topic: topic, theme: roomTheme, locked: false, hostPid: myPeerId,
    createdAt: api.serverTimestamp(), expiresAt: Date.now() + 24 * 3600 * 1000
  };
  api.setDoc(api.doc(api.db, 'rooms', roomCode), roomData).then(function () {
    return api.setDoc(api.doc(api.db, 'rooms', roomCode, 'participants', fsMyPid), fsParticipantData(api, true));
  }).then(function () {
    fsJoinedAt[fsMyPid] = Date.now();
    fsStartListeners();
    fsStartHeartbeat();
    setButtonsDisabled(false);
    hideActionBanner();
    saveRecentRoom(roomCode);
    setRoomStatus('Room ban gaya — link copy kar ke doston ko bhejo.');
    enterRoomUI();
  }).catch(function () {
    /* Room doc ya participant write fail (rules publish nahi hon, ya
       Firestore down) — PeerJS fallback. Orphan room doc reh jaye to
       expiresAt (+24h) usay khatam karne ke liye hai. */
    fsTeardown();
    signalMode = null;
    fsFallbackToPeerJs('create');
  });
}

function fsJoinRoom() {
  var api = fsApi();
  if (!api) { fsFallbackToPeerJs('join'); return; }
  myPeerId = makePeerId(roomCode);
  fsMyPid = myPeerId;
  isHost = false;
  joinCompleted = false;
  signalMode = 'firestore';
  api.getDoc(api.doc(api.db, 'rooms', roomCode)).then(function (snap) {
    if (!snap.exists()) {
      fsTeardown(); signalMode = null;
      stopLocalStream();
      roomActionFailed('join', 'Room nahi mila — code dobara check karo.');
      return null;
    }
    var d = snap.data() || {};
    topic = (typeof d.topic === 'string' && d.topic) ? d.topic : 'MinSonia Room';
    if (typeof d.theme === 'string' && THEME_NAMES[d.theme]) roomTheme = d.theme;
    roomLocked = !!d.locked;
    currentHostId = (typeof d.hostPid === 'string' && d.hostPid) ? d.hostPid : '';
    return api.setDoc(api.doc(api.db, 'rooms', roomCode, 'participants', fsMyPid), fsParticipantData(api, false));
  }).then(function (skipped) {
    if (!signalMode) return; // upar room-na-mila par fail ho chuka
    fsJoinedAt[fsMyPid] = Date.now();
    fsStartListeners();
    fsStartHeartbeat();
    setButtonsDisabled(false);
    hideActionBanner();
    saveRecentRoom(roomCode);
    enterRoomUI();
    setRoomStatus('Host se connect ho rahe hain…');
    /* Host (bara pid) khud offer bhejta hai — joiner sirf wait karta hai.
       Welcome na aaye to watchdog 20s mein room se nikaal dega. */
    if (joinWatchdog) clearTimeout(joinWatchdog);
    joinWatchdog = setTimeout(function () {
      if (!joinCompleted && signalMode === 'firestore') {
        leaveRoom('Host se jawab nahi mila — room band ho gaya ho sakta hai. Code dobara check karo ya dobara try karo.');
      }
    }, JOIN_WELCOME_TIMEOUT_MS);
  }).catch(function () {
    if (!signalMode) return;
    fsTeardown(); signalMode = null;
    fsFallbackToPeerJs('join');
  });
}

function fsStartListeners() {
  var api = fsApi(); if (!api) return;
  fsStopListeners();
  /* Room doc: topic/theme/lock/host — host badle ya lock lage to sab ko
     foran pata chale (welcome ka wait nahi). */
  fsUnsubs.push(api.onSnapshot(fsRoomRef(api), function (snap) {
    if (!snap.exists() || !roomCode) return;
    var d = snap.data() || {};
    if (typeof d.topic === 'string' && d.topic) {
      topic = d.topic;
      var rt = $('room-topic'); if (rt) rt.textContent = topic;
    }
    if (typeof d.theme === 'string' && THEME_NAMES[d.theme]) {
      roomTheme = d.theme; applyRoomTheme();
    }
    roomLocked = !!d.locked; updateLockBadge();
    if (typeof d.hostPid === 'string' && d.hostPid && d.hostPid !== currentHostId) {
      currentHostId = d.hostPid;
      reassignSeats(); refreshHostButtons();
    }
  }));
  /* Participants: join/leave + heartbeat (lastSeen) + stale prune. */
  fsUnsubs.push(api.onSnapshot(api.query(fsPartsCol(api), api.orderBy('joinedAt')), function (snap) {
    if (!roomCode) return;
    snap.docChanges().forEach(function (ch) {
      var pid = ch.doc.id, d = ch.doc.data() || {};
      var joinedMs = (d.joinedAt && d.joinedAt.toMillis) ? d.joinedAt.toMillis() : Date.now();
      fsJoinedAt[pid] = joinedMs;
      if (pid === fsMyPid) return;
      var seen = (d.lastSeen && d.lastSeen.toMillis) ? d.lastSeen.toMillis() : Date.now();
      if (ch.type === 'removed') {
        delete fsSeen[pid]; delete fsJoinedAt[pid];
        onPeerLeft(pid);
        if (pid === currentHostId) fsMaybeElectHost();
        return;
      }
      fsSeen[pid] = seen;
      addParticipant(pid, d.name, d.uid, d.photo);
      if (d.isHost) { currentHostId = pid; reassignSeats(); refreshHostButtons(); }
      /* Sirf 'added' par connect karo — heartbeat 'modified' par dobara
         connect karne se duplicate calls ban jati hain. */
      if (ch.type === 'added') maybeConnectTo(pid);
    });
    fsMaybeElectHost();
  }));
  /* Signals: sirf mere liye (to == myPid). orderBy NAHI — where+orderBy ko
     composite index chahiye hota hai; signals waise bhi aik-aik karke
     handle hote hain (offer → answer, candidate → queue). */
  fsUnsubs.push(api.onSnapshot(api.query(fsSignalsCol(api), api.where('to', '==', fsMyPid)), function (snap) {
    if (!roomCode) return;
    snap.docChanges().forEach(function (ch) {
      if (ch.type !== 'added') return;
      fsHandleSignal(ch.doc.id, ch.doc.data() || {});
    });
  }));
}

function fsStopListeners() {
  fsUnsubs.forEach(function (u) { try { u(); } catch (e) { /* ignore */ } });
  fsUnsubs = [];
}

function fsHandleSignal(docId, d) {
  var api = fsApi(); if (!api || !roomCode) return;
  var from = d.from;
  if (!from || from === fsMyPid) { fsDeleteSignal(docId); return; }
  /* Purana signal (dobara join / purana code) ignore karo. */
  var ts = (d.createdAt && d.createdAt.toMillis) ? d.createdAt.toMillis() : Date.now();
  if (Date.now() - ts > FS_SIGNAL_TTL_MS) { fsDeleteSignal(docId); return; }
  if (d.type === 'offer') {
    var pc = fsGetPC(from);
    var offer = { type: 'offer', sdp: d.sdp && d.sdp.sdp };
    if (!offer.sdp) { fsDeleteSignal(docId); return; }
    pc.setRemoteDescription(new RTCSessionDescription(offer)).then(function () {
      fsFlushCandidates(from);
      return pc.createAnswer();
    }).then(function (answer) {
      return pc.setLocalDescription(answer);
    }).then(function () {
      fsSendSignal(from, 'answer', pc.localDescription);
      fsDeleteSignal(docId);
    }).catch(function () { /* dobara offer aayega ya prune hoga */ });
  } else if (d.type === 'answer') {
    var pc2 = rtcPeers[from];
    if (pc2 && pc2.signalingState === 'have-local-offer' && d.sdp && d.sdp.sdp) {
      pc2.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: d.sdp.sdp })).then(function () {
        fsFlushCandidates(from);
      }).catch(function () { /* ignore */ });
    }
    fsDeleteSignal(docId);
  } else if (d.type === 'candidate') {
    var cand = d.candidate;
    if (cand && cand.candidate) {
      /* Offer se pehle aaya candidate bhi queue karo — PC abhi na ho to
         bana lo (offer aate hi wahi PC use hoga, aur queue flush ho
         jayega). Warna early candidates gum ho jate hain: initiator ke
         pehle candidates offer se pehle pahunch sakte hain, aur agar
         gathering jaldi khatam ho to receiver ke paas koi remote
         candidate nahi rehta — ICE kabhi connect nahi hota. */
      var pc3 = fsGetPC(from);
      if (pc3.remoteDescription) {
        pc3.addIceCandidate(new RTCIceCandidate(cand)).catch(function () { /* ignore */ });
      } else {
        (fsPendingCandidates[from] = fsPendingCandidates[from] || []).push(cand);
      }
    }
    fsDeleteSignal(docId);
  } else {
    fsDeleteSignal(docId);
  }
}

function fsFlushCandidates(pid) {
  var pc = rtcPeers[pid];
  var list = fsPendingCandidates[pid];
  if (!pc || !pc.remoteDescription || !list) return;
  delete fsPendingCandidates[pid];
  list.forEach(function (c) {
    if (c && c.candidate) pc.addIceCandidate(new RTCIceCandidate(c)).catch(function () { /* ignore */ });
  });
}

function fsSendSignal(toPid, type, sdp, candidate) {
  var api = fsApi(); if (!api || !roomCode) return;
  var data = { from: fsMyPid, to: toPid, type: type, createdAt: api.serverTimestamp() };
  if (sdp) data.sdp = { type: sdp.type, sdp: sdp.sdp };
  if (candidate) data.candidate = {
    candidate: candidate.candidate,
    sdpMid: (typeof candidate.sdpMid === 'string') ? candidate.sdpMid : null,
    sdpMLineIndex: (typeof candidate.sdpMLineIndex === 'number') ? candidate.sdpMLineIndex : null
  };
  api.addDoc(fsSignalsCol(api), data).catch(function () { /* ignore — audit dobara try karega */ });
}

function fsDeleteSignal(docId) {
  var api = fsApi(); if (!api || !roomCode) return;
  api.deleteDoc(api.doc(api.db, 'rooms', roomCode, 'signals', docId)).catch(function () { /* ignore */ });
}

function fsGetPC(pid) {
  if (rtcPeers[pid]) return rtcPeers[pid];
  var pc = new RTCPeerConnection(PEER_ICE_CONFIG);
  rtcPeers[pid] = pc;
  if (localStream) {
    try {
      localStream.getAudioTracks().forEach(function (t) { pc.addTrack(t, localStream); });
    } catch (e) { /* ignore */ }
  }
  pc.ontrack = function (ev) {
    if (ev.streams && ev.streams[0]) attachRemoteStream(pid, ev.streams[0]);
  };
  pc.onicecandidate = function (ev) {
    if (ev.candidate) {
      try { fsSendSignal(pid, 'candidate', null, ev.candidate.toJSON()); } catch (e) { /* ignore */ }
    }
  };
  pc.ondatachannel = function (ev) { fsWireChannel(pid, ev.channel); };
  pc.onconnectionstatechange = function () {
    if (pc.connectionState === 'failed') {
      fsClosePC(pid);
      removeParticipant(pid);
      if (pid === currentHostId) fsMaybeElectHost();
    }
  };
  return pc;
}

function fsClosePC(pid) {
  var pc = rtcPeers[pid];
  if (pc) { try { pc.close(); } catch (e) { /* ignore */ } delete rtcPeers[pid]; }
  delete rtcChannels[pid];
  delete fsPendingCandidates[pid];
}

/* Sirf bara pid initiate karta hai (lexicographic rule — duplicate
   connection/call na bane). Offer bhej kar data channel + audio ek saath
   negotiate hote hain. */
function fsConnectTo(pid) {
  if (!pid || pid === fsMyPid) return;
  var dc = rtcChannels[pid];
  if (dc && dc.readyState === 'open') return;
  var pc = rtcPeers[pid];
  if (pc && pc.signalingState !== 'stable') return; // negotiation chal rahi hai
  pc = fsGetPC(pid);
  fsLastConnect[pid] = Date.now();
  var channel;
  try { channel = pc.createDataChannel('minsonia'); } catch (e) { return; }
  fsWireChannel(pid, channel);
  pc.createOffer().then(function (offer) {
    return pc.setLocalDescription(offer);
  }).then(function () {
    fsSendSignal(pid, 'offer', pc.localDescription);
  }).catch(function () { /* offer fail — audit/prune handle karega */ });
}

function fsWireChannel(pid, dc) {
  rtcChannels[pid] = dc;
  dc.onopen = function () {
    if (pid === currentHostId && !isHost) {
      hostConn = dc;
      fsSendTo(pid, { type: 'hello', name: myName, uid: myUid, username: myUsername, photo: myPhoto });
    }
  };
  dc.onmessage = function (ev) {
    var msg = null;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (msg && msg.type === 'hello') {
      handleHello({ peer: pid, send: function (m) { fsSendTo(pid, m); } }, msg);
      return;
    }
    handleMessage(pid, msg);
  };
  dc.onclose = function () { fsOnChannelClosed(pid); };
  dc.onerror = function () { fsOnChannelClosed(pid); };
}

function fsSendTo(pid, msg) {
  var dc = rtcChannels[pid];
  if (!dc || dc.readyState !== 'open') return;
  try { dc.send(JSON.stringify(msg)); } catch (e) { /* ignore */ }
}

function fsOnChannelClosed(pid) {
  delete rtcChannels[pid];
  if (participants[pid]) {
    removeParticipant(pid);
    if (pid === currentHostId) fsMaybeElectHost();
  }
}

function fsStartHeartbeat() {
  fsStopHeartbeat();
  fsHeartbeat = setInterval(function () {
    var api = fsApi(); if (!api || !roomCode || !fsMyPid) return;
    api.updateDoc(api.doc(api.db, 'rooms', roomCode, 'participants', fsMyPid), { lastSeen: api.serverTimestamp() }).catch(function () { /* ignore */ });
  }, FS_HEARTBEAT_MS);
  fsPruneTimer = setInterval(function () { fsPruneStale(); fsAuditConnections(); }, FS_HEARTBEAT_MS);
}

function fsStopHeartbeat() {
  if (fsHeartbeat) { clearInterval(fsHeartbeat); fsHeartbeat = null; }
  if (fsPruneTimer) { clearInterval(fsPruneTimer); fsPruneTimer = null; }
  if (fsElectTimer) { clearTimeout(fsElectTimer); fsElectTimer = null; }
}

function fsPruneStale() {
  if (signalMode !== 'firestore' || !roomCode) return;
  var now = Date.now(), hostGone = false;
  Object.keys(fsSeen).forEach(function (pid) {
    if (pid === fsMyPid) return;
    if (now - fsSeen[pid] > FS_STALE_MS) {
      delete fsSeen[pid];
      if (pid === currentHostId) hostGone = true;
      removeParticipant(pid);
    }
  });
  if (hostGone) fsMaybeElectHost();
}

/* Khoya hua offer/answer dobara banao — flaky net par signal doc gum ho
   jaye to connection hamesha ke liye atki na rahe. Sirf bara pid retry
   karta hai (lexicographic rule). Data channel 'connecting' ho to ICE
   pehle se kaam kar raha hai — dobara offer bhejne se kuchh nahi hoga,
   sirf signal docs barhenge (Firestore quota jalegi). */
function fsAuditConnections() {
  if (signalMode !== 'firestore' || !roomCode) return;
  Object.keys(participants).forEach(function (pid) {
    if (pid === fsMyPid) return;
    var dc = rtcChannels[pid];
    if (dc && dc.readyState === 'open') return;
    if (dc && dc.readyState === 'connecting') return; // ICE already working — renegotiation bekaar hai
    var pc = rtcPeers[pid];
    var last = fsLastConnect[pid] || 0;
    if (pc && pc.signalingState === 'have-local-offer' && Date.now() - last > 30000) {
      fsClosePC(pid); pc = null; // jawab kabhi nahi aaya — saaf karke dobara
    } else if (pc && pc.signalingState !== 'stable') return; // negotiation chal rahi hai
    if (Date.now() - last < 10000) return;
    maybeConnectTo(pid);
  });
}

/* Host election — sirf sab se pehle join karne wala (joinedAt sab se
   purana) elect karta hai, 3s wait ke baad (taaki sab ko host-gone ka
   pata chal jaye aur race na ho). */
function fsMaybeElectHost() {
  if (signalMode !== 'firestore' || isHost || !roomCode || !fsMyPid) return;
  if (participants[currentHostId]) return; // host maujood hai
  var present = Object.keys(participants).filter(function (id) { return id !== fsMyPid; });
  var myJoined = fsJoinedAt[fsMyPid];
  if (!myJoined) return;
  for (var i = 0; i < present.length; i++) {
    var other = fsJoinedAt[present[i]];
    if (other && other < myJoined) return; // koi aur mujh se pehle ka — woh elect karega
  }
  if (fsElectTimer) return;
  fsElectTimer = setTimeout(function () {
    fsElectTimer = null;
    if (signalMode !== 'firestore' || isHost || !roomCode) return;
    if (participants[currentHostId]) return;
    fsClaimHost();
  }, 3000);
}

/* Host claim — transaction se: sirf tab jab purana host waqai gaya ho
   (uski participant doc na ho, ya lastSeen 60s+ purana ho). Do electors
   ki race mein transaction dobara chal kar ek ko 'taken' dega. */
function fsClaimHost() {
  var api = fsApi(); if (!api || !roomCode || !fsMyPid) return;
  var roomRef = api.doc(api.db, 'rooms', roomCode);
  var selfRef = api.doc(api.db, 'rooms', roomCode, 'participants', fsMyPid);
  var wasLocked = roomLocked;
  api.runTransaction(api.db, function (tx) {
    return tx.get(roomRef).then(function (roomSnap) {
      if (!roomSnap.exists()) throw new Error('no-room');
      var d = roomSnap.data() || {};
      var oldHost = d.hostPid || '';
      if (oldHost && oldHost !== currentHostId) throw new Error('taken');
      if (!oldHost) {
        var upd = { hostPid: fsMyPid };
        if (wasLocked) upd.locked = false;
        tx.update(roomRef, upd);
        tx.update(selfRef, { isHost: true });
        return;
      }
      var hostRef = api.doc(api.db, 'rooms', roomCode, 'participants', oldHost);
      return tx.get(hostRef).then(function (hostSnap) {
        if (hostSnap.exists()) {
          var hd = hostSnap.data() || {};
          var ms = (hd.lastSeen && hd.lastSeen.toMillis) ? hd.lastSeen.toMillis() : 0;
          if (Date.now() - ms < FS_STALE_MS) throw new Error('taken');
        }
        var upd2 = { hostPid: fsMyPid };
        if (wasLocked) upd2.locked = false;
        tx.update(roomRef, upd2);
        tx.update(selfRef, { isHost: true });
      });
    });
  }).then(function () {
    isHost = true;
    currentHostId = fsMyPid;
    var badge = $('host-badge');
    if (badge) badge.classList.remove('hidden');
    if (wasLocked) {
      roomLocked = false;
      var lockBtn = $('btn-lock');
      if (lockBtn) lockBtn.textContent = 'Room Lock Karo';
      updateLockBadge();
      broadcast({ type: 'room-lock', locked: false });
    }
    refreshHostButtons();
    reassignSeats();
    Object.keys(participants).forEach(function (pid) {
      if (pid !== fsMyPid) maybeConnectTo(pid);
    });
    broadcast({ type: 'new-host', hostId: currentHostId });
    setRoomStatus(wasLocked
      ? 'Tum ab host ho — host badalte hi room unlock ho gaya hai, dobara lock kar sakte ho.'
      : 'Tum ab host ho — naye log tumse connect honge.');
  }).catch(function (e) {
    if (e && e.message === 'taken') {
      setTimeout(function () { if (!isHost && roomCode && roomJoined()) connectToHost(); }, 1500);
    } else if (e && e.message !== 'no-room') {
      setRoomStatus('Host badalne mein masla — dobara try karo.');
    }
  });
}

function fsTeardown() {
  fsStopListeners();
  fsStopHeartbeat();
  Object.keys(rtcPeers).forEach(function (pid) {
    try { rtcPeers[pid].close(); } catch (e) { /* ignore */ }
  });
  rtcPeers = {}; rtcChannels = {}; fsPendingCandidates = {};
  fsSeen = {}; fsJoinedAt = {}; fsLastConnect = {};
  fsMyPid = '';
}

function fsLeaveCleanup() {
  /* Apni participant doc mitao (best effort — fail ho to stale-prune
     60s mein saaf kar dega). Signals chhod do — TTL + delete-on-process
     unhe saaf kar deta hai. */
  var api = fsApi();
  if (api && roomCode && fsMyPid) {
    api.deleteDoc(api.doc(api.db, 'rooms', roomCode, 'participants', fsMyPid)).catch(function () { /* ignore */ });
  }
  fsTeardown();
}

/* ---------------- Room lifecycle ---------------- */

function micAvailable() {
  return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
}

function getMic() {
  if (!micAvailable()) return Promise.reject({ name: 'NotSupportedError' });
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: false
  });
}

/* Mic stream band karo (room na ban sake to mic khula na rahe — pehle
   timeout path par stream leak hota tha). */
function stopLocalStream() {
  try { if (localStream) localStream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* ignore */ }
  localStream = null;
}

/* FIX 29 Nov 2026: getUserMedia ka koi timeout nahi hota — agar phone par
   permission prompt atak jaye / ignore ho jaye to promise kabhi settle nahi
   hota aur buttons hamesha ke liye disable rehte hain (user ki report:
   "click ho raha hai, koi movement nahi"). 15 second mein jawab na aaye to
   haar maano, buttons wapas on karo, aur saaf wajah batao. Late aane wala
   mic foran band kar do taaki mic khula na rahe. */
function getMicWithTimeout() {
  var timeoutErr = { name: 'MicTimeout' };
  var timer;
  var timeoutPromise = new Promise(function (_, reject) {
    timer = setTimeout(function () { reject(timeoutErr); }, MIC_TIMEOUT_MS);
  });
  var micPromise = getMic().then(function (stream) {
    clearTimeout(timer);
    return stream;
  }, function (err) {
    clearTimeout(timer);
    throw err;
  });
  return Promise.race([micPromise, timeoutPromise]).catch(function (err) {
    if (err === timeoutErr) {
      micPromise.then(function (stream) {
        try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* ignore */ }
      }).catch(function () { /* ignore */ });
    }
    throw err;
  });
}

function micErrorMessage(err) {
  if (!err) return 'Mic nahi mila — mic check karo aur dobara try karo.';
  if (err.name === 'NotAllowedError') return 'Mic ki permission allow karo — browser ke prompt mein Allow dabao.';
  if (err.name === 'NotSupportedError') return 'Mic ke liye secure connection (HTTPS) chahiye — link https se kholo.';
  if (err.name === 'NotFoundError') return 'Koi mic nahi mila — phone ka mic check karo.';
  if (err.name === 'NotReadableError') return 'Mic kisi aur app ne pakda hua hai — woh app band kar ke dobara try karo.';
  if (err.name === 'MicTimeout') return 'Mic ki permission ka jawab nahi mila — browser ke upar wale prompt mein Allow dabao, ya page dobara kholo.';
  return 'Mic nahi mila — mic check karo aur dobara try karo.';
}

function enterRoomUI() {
  $('room-topic').textContent = topic || 'MinSonia Room';
  $('room-code').textContent = roomCode;
  $('host-badge').classList.toggle('hidden', !isHost);
  applyRoomTheme();
  showScreen('room');
  addParticipant(myPeerId, myName, myUid, myPhoto);
  var myTile = tiles[myPeerId];
  if (myTile && localStream) attachAnalyser(myPeerId, localStream, myTile);
  refreshHostButtons();
  /* Room v2: chat hamesha khuli dikhao + Saaf Baat/Share + Dosti Points. */
  var panel = $('chat-panel');
  if (panel) panel.classList.remove('hidden');
  addRoomSystemMessages();
  addPoints(5);
  if (pointsTimer) clearInterval(pointsTimer);
  pointsTimer = setInterval(function () { if (roomJoined()) addPoints(1); }, 60000);
  var url = location.pathname + '?room=' + roomCode;
  history.replaceState(null, '', url);
}

/* Mic button ka label + rang — toolbar button mein label span hota hai. */
function setMuteBtn() {
  var btn = $('btn-mute');
  if (!btn) return;
  var label = btn.querySelector('.tb-label');
  if (label) label.textContent = muted ? 'Mic Chalu Karo' : 'Mic Band Karo';
  else btn.textContent = muted ? 'Mic Chalu Karo' : 'Mic Band Karo';
  btn.classList.toggle('muted-state', muted);
}

/* ---------------- Host controls (Phase 1a) ---------------- */

function readIdentityFromBridge() {
  var fb = (typeof window !== 'undefined') ? window.MinSoniaFB : null;
  myUid = (fb && fb.user) ? fb.user.uid : '';
  myUsername = (fb && fb.user) ? fb.user.username : '';
  myPhoto = (fb && fb.user && fb.user.photoURL) || '';
}

/* Host kisi ka mic band kare — target khud apna mic band karta hai
   (WebRTC mein doosre ka mic zabardasti band nahi ho sakta; client
   host ka hukum maanta hai). User khud dobara chalu kar sakta hai. */
function hostMute(peerId) {
  if (!isHost || peerId === myPeerId) return;
  broadcast({ type: 'host-mute', peerId: peerId });
  setRoomStatus((participants[peerId] ? participants[peerId].name : 'User') + ' ka mic band kar diya.');
}

function hostKick(peerId) {
  if (!isHost || peerId === myPeerId) return;
  var name = participants[peerId] ? participants[peerId].name : 'User';
  broadcast({ type: 'kick', peerId: peerId });
  removeParticipant(peerId);
  broadcast({ type: 'peer-left', peerId: peerId });
  /* Firestore mode: uski participant doc bhi mitao (warna dobara join
     par 'added' event use wapas la sakta hai) + connection band karo. */
  if (signalMode === 'firestore') {
    fsClosePC(peerId);
    var api = fsApi();
    if (api && roomCode) api.deleteDoc(api.doc(api.db, 'rooms', roomCode, 'participants', peerId)).catch(function () { /* ignore */ });
  }
  setRoomStatus(name + ' ko room se nikaal diya.');
}

function forceMuteByHost() {
  if (!localStream || muted) return;
  muted = true;
  localStream.getAudioTracks().forEach(function (t) { t.enabled = false; });
  setMuteBtn();
  var myTile = tiles[myPeerId];
  if (myTile) {
    var state = myTile.querySelector('.pstate');
    if (state) state.textContent = 'Host ne mic band kiya';
  }
  setRoomStatus('Host ne tumhara mic band kar diya — dobara bolne ke liye Mic Chalu Karo dabao.');
}

function toggleRoomLock() {
  if (!isHost) return;
  var fb = (typeof window !== 'undefined') ? window.MinSoniaFB : null;
  if (!fb || !fb.user) {
    setRoomStatus('Room lock ke liye pehle login karo (Dost tab se).');
    return;
  }
  roomLocked = !roomLocked;
  broadcast({ type: 'room-lock', locked: roomLocked });
  /* Firestore mode: room doc bhi update karo — join karne walon ko
     lock state seedha room doc se mile. */
  if (signalMode === 'firestore') {
    var api = fsApi();
    if (api && roomCode) api.updateDoc(api.doc(api.db, 'rooms', roomCode), { locked: roomLocked }).catch(function () { /* ignore */ });
  }
  updateLockBadge();
  renderSeats();
  var btn = $('btn-lock');
  if (btn) btn.textContent = roomLocked ? 'Room Unlock Karo' : 'Room Lock Karo';
  setRoomStatus(roomLocked
    ? 'Room lock ho gaya — ab sirf tumhare friends join kar sakte hain.'
    : 'Room unlock ho gaya.');
}

function openReportModal(peerId) {
  var p = participants[peerId] || {};
  var fb = (typeof window !== 'undefined') ? window.MinSoniaFB : null;
  if (!fb || !fb.user) {
    setRoomStatus('Report karne ke liye pehle login karo (Dost tab se).');
    return;
  }
  openReportForUser(p.uid || '', p.name || 'User', peerId);
}

/* DM se report — room ke participants list par depend nahi karta. */
function openReportForUser(uid, name, peerId) {
  reportTarget = { peerId: peerId || '', uid: uid || '', name: name || 'User' };
  var nameEl = $('report-target-name');
  if (nameEl) nameEl.textContent = reportTarget.name;
  var st = $('report-status');
  if (st) st.textContent = '';
  var modal = $('report-modal');
  if (modal) modal.classList.remove('hidden');
}

function closeReportModal() {
  reportTarget = null;
  var modal = $('report-modal');
  if (modal) modal.classList.add('hidden');
}

async function submitReport() {
  var fb = (typeof window !== 'undefined') ? window.MinSoniaFB : null;
  var st = $('report-status');
  if (!reportTarget || !fb || !fb.reportUser) return;
  var reason = ($('report-reason') || {}).value || 'Other';
  try {
    await fb.reportUser({
      reportedUid: reportTarget.uid,
      reportedPeerId: reportTarget.peerId,
      reportedName: reportTarget.name,
      roomCode: roomCode,
      reason: reason
    });
    if (st) st.textContent = 'Report bhej di — shukriya. Team dekhegi.';
    setTimeout(closeReportModal, 1200);
  } catch (e) {
    if (st) st.textContent = 'Report nahi bheji ja saki — login check karo aur dobara try karo.';
  }
}

function roomJoined() {
  return signalMode === 'firestore' ? !!fsMyPid : !!peer;
}

function peerJsReady() {
  if (typeof Peer !== 'undefined') return true;
  var msg = 'Voice system load nahi hua — page dobara kholo (internet slow ho sakta hai).';
  showActionBanner(msg, 'error', true);
  setButtonsDisabled(false);
  return false;
}

function createRoom() {
  lastRoomAction = 'create';
  peerAttempts = 1;
  peerRetryToken++;
  if (peerRetryTimer) { clearTimeout(peerRetryTimer); peerRetryTimer = null; }
  if (!micAvailable()) {
    roomActionFailed('create', 'Mic ke liye secure connection (HTTPS) chahiye — link https se kholo.');
    return;
  }
  myName = sanitizeName($('create-name').value) || 'Mehman';
  readIdentityFromBridge();
  if (myUid) myName = (window.MinSoniaFB.user.displayName || myName);
  topic = ($('create-topic').value || '').trim() || 'MinSonia Room';
  roomTheme = selectedTheme; // host ne jo theme chuna, wahi room ka theme
  localStorage.setItem('minsonia-name', myName);
  setActionBusy('create', true);
  showActionBanner('Mic ki permission maang rahe hain…', 'progress', false);

  getMicWithTimeout().then(function (stream) {
    localStream = stream;
    isHost = true;
    joinCompleted = true;
    showActionBanner('Room ban raha hai…', 'progress', false);
    /* Pehle Firestore signalling try karo (user ke phone par Firebase
       kaam karta hai); na chale to PeerJS fallback (uske apne retry +
       timeout hain). new Peer() sync throw bhi ho sakta hai (e.g. browser
       mein WebRTC hi nahi) — use yahin pakdo, warna ghalat "Mic nahi
       mila" message aata hai. */
    fsProbe().then(function (mode) {
      if (mode === 'ok') { fsCreateRoom(); return; }
      if (!peerJsReady()) { stopLocalStream(); joinCompleted = false; return; }
      try {
        tryCreateHostPeer();
      } catch (e) {
        stopLocalStream();
        joinCompleted = false;
        roomActionFailed('create', 'Voice system nahi khul saka — Chrome update karo ya Chrome se kholo.');
      }
    });
  }).catch(function (err) {
    roomActionFailed('create', micErrorMessage(err));
  });
}

/* FIX 30 Nov 2026 — Peer connect retry: pehle Peer error (socket-error /
   server-error / network) par foran haar maan lete the. Cloudflare challenge,
   network blip ya stale ID par fresh Peer se dobara try karo (max 3 koshish
   per action). Deterministic errors (invalid-id, browser-incompatible,
   ssl-unavailable, invalid-key) par retry bekaar hai — foran fail hota hai,
   error type ke saath taaki agle screenshot se asal wajah pata chale. */
var PEER_RETRYABLE_ERRORS = ['socket-error', 'server-error', 'network', 'timeout', 'unavailable-id'];

function peerOpenFailed(errType, p) {
  /* Sirf landing par aur sirf current attempt ke liye. Khule room ke errors
     ya stale peer ke late errors yahan nahi aate. */
  if (!$('screen-room') || !$('screen-room').classList.contains('hidden')) return false;
  if (p && peer !== null && peer !== p) return false;
  if (PEER_RETRYABLE_ERRORS.indexOf(errType) === -1) {
    peerFailFinally(errType);
    return false;
  }
  if (peerAttempts < PEER_CONNECT_ATTEMPTS) {
    peerAttempts++;
    var tok = peerRetryToken;
    showActionBanner('Dobara connect ho rahe hain… (koshish ' + peerAttempts + '/' + PEER_CONNECT_ATTEMPTS + ')', 'progress', false);
    if (peerRetryTimer) clearTimeout(peerRetryTimer);
    peerRetryTimer = setTimeout(function () {
      peerRetryTimer = null;
      if (tok !== peerRetryToken) return; /* beech mein leave / naya action */
      retryPeerOpen();
    }, PEER_RETRY_DELAY_MS);
    return true;
  }
  peerFailFinally(errType);
  return false;
}

function retryPeerOpen() {
  try {
    if (lastRoomAction === 'join') tryJoinPeer();
    else tryCreateHostPeer();
  } catch (e) {
    peerFailFinally('peerjs-error');
  }
}

function peerFailFinally(errType) {
  if (peerRetryTimer) { clearTimeout(peerRetryTimer); peerRetryTimer = null; }
  stopLocalStream();
  joinCompleted = false;
  roomActionFailed(lastRoomAction === 'join' ? 'join' : 'create',
    'Voice server se connection nahi ho saka (' + (errType || 'unknown') + ') — internet check karo ya Wi-Fi try karo.');
}

/* Host peer banao — code takra jaye (unavailable-id) to naya code bana kar
   dobara try karo; peer khule hi nahi to user ko atakne mat do. */
function tryCreateHostPeer() {
  roomCode = generateRoomCode();
  myPeerId = hostPeerId(roomCode);
  currentHostId = myPeerId;
  var p;
  try {
    p = new Peer(myPeerId, { config: PEER_ICE_CONFIG });
  } catch (e) {
    /* Caller (createRoom) isko pakadta hai — yahan dobara mat chhupao. */
    throw e;
  }
  peer = p;
  setupPeer(p, false);
  var opened = false;
  p.on('open', function () {
    /* FIX: 10s timeout ke baad late 'open' aaye to destroyed peer par room
       mat kholo — warna user nakli room mein baith jata hai. */
    if (p._msDead) return;
    opened = true;
    setButtonsDisabled(false);
    hideActionBanner();
    saveRecentRoom(roomCode);
    setRoomStatus('Room ban gaya — link copy kar ke doston ko bhejo.');
    enterRoomUI();
  });
  p.on('error', function (err) {
    if (err && err.type === 'unavailable-id') {
      if (peer === p) { try { p.destroy(); } catch (e) { /* ignore */ } peer = null; }
      peerOpenFailed('unavailable-id', p);
    }
  });
  /* Slow net: 10s par progress dikhao (user ko lage kaam ho raha hai),
     30s par haar maano — 0.35 KB/s par handshake 10s se zyada leta hai. */
  setTimeout(function () {
    if (!opened && peer === p) {
      showActionBanner('Abhi bhi connect ho rahe hain — net slow hai, thoda aur wait karo…', 'progress', false);
    }
  }, 10000);
  setTimeout(function () {
    if (!opened && peer === p) {
      p._msDead = true;
      try { p.destroy(); } catch (e) { /* ignore */ }
      peer = null;
      peerOpenFailed('timeout', p);
    }
  }, PEER_OPEN_TIMEOUT_MS);
}

function joinRoom() {
  lastRoomAction = 'join';
  peerAttempts = 1;
  peerRetryToken++;
  if (peerRetryTimer) { clearTimeout(peerRetryTimer); peerRetryTimer = null; }
  if (!micAvailable()) {
    roomActionFailed('join', 'Mic ke liye secure connection (HTTPS) chahiye — link https se kholo.');
    return;
  }
  myName = sanitizeName($('join-name').value) || 'Mehman';
  readIdentityFromBridge();
  if (myUid) myName = (window.MinSoniaFB.user.displayName || myName);
  var code = ($('join-code').value || '').trim().toUpperCase();
  if (!isValidRoomCode(code)) {
    roomActionFailed('join', 'Sahi room code likho — jaise MEHFIL-1234.');
    return;
  }
  roomCode = code;
  topic = 'MinSonia Room';
  joinCompleted = false;
  localStorage.setItem('minsonia-name', myName);
  setActionBusy('join', true);
  showActionBanner('Room dhoond rahe hain…', 'progress', false);

  getMicWithTimeout().then(function (stream) {
    localStream = stream;
    isHost = false;
    /* Pehle Firestore signalling try karo; na chale to PeerJS fallback. */
    fsProbe().then(function (mode) {
      if (mode === 'ok') { fsJoinRoom(); return; }
      if (!peerJsReady()) { stopLocalStream(); return; }
      tryJoinPeer();
    });
  }).catch(function (err) {
    roomActionFailed('join', micErrorMessage(err));
  });
}

/* Join ke liye Peer banao — create jaisa hi retry logic (peerOpenFailed). */
function tryJoinPeer() {
  myPeerId = makePeerId(roomCode);
  currentHostId = hostPeerId(roomCode);
  var p;
  try {
    p = new Peer(myPeerId, { config: PEER_ICE_CONFIG });
  } catch (e) {
    stopLocalStream();
    roomActionFailed('join', 'Voice system nahi khul saka — Chrome update karo ya Chrome se kholo.');
    return;
  }
  peer = p;
  setupPeer(p, false);
  var opened = false;
  p.on('open', function () {
    /* FIX: timeout ke baad late 'open' aaye to destroyed peer par room mat kholo. */
    if (p._msDead) return;
    opened = true;
    connectToHost();
    setButtonsDisabled(false);
    hideActionBanner();
    saveRecentRoom(roomCode);
    enterRoomUI();
    setRoomStatus('Host se connect ho rahe hain…');
    /* FIX: peer khul gaya lekin host ne 'welcome' na bheja to user khaali
       room mein hamesha ke liye phans jata tha — 10 second mein jawab na
       aaye to room se nikaal kar saaf wajah batao. */
    if (joinWatchdog) clearTimeout(joinWatchdog);
    joinWatchdog = setTimeout(function () {
      if (!joinCompleted && peer) {
        leaveRoom('Host se jawab nahi mila — room band ho gaya ho sakta hai. Code dobara check karo ya dobara try karo.');
      }
    }, JOIN_WELCOME_TIMEOUT_MS);
  });
  p.on('error', function (err) {
    if (err && err.type === 'unavailable-id') {
      if (peer === p) { try { p.destroy(); } catch (e) { /* ignore */ } peer = null; }
      peerOpenFailed('unavailable-id', p);
    }
  });
  /* Slow net: 10s par progress, 30s par haar — create jaisa hi. */
  setTimeout(function () {
    if (!opened && peer === p) {
      showActionBanner('Abhi bhi connect ho rahe hain — net slow hai, thoda aur wait karo…', 'progress', false);
    }
  }, 10000);
  setTimeout(function () {
    if (!opened && peer === p) {
      p._msDead = true;
      try { p.destroy(); } catch (e) { /* ignore */ }
      peer = null;
      peerOpenFailed('timeout', p);
    }
  }, PEER_OPEN_TIMEOUT_MS);
}

function leaveRoom(notice) {
  /* Firestore mode mein pehle apni participant doc mitao — warna baaki
     logon ko 60s tak lagega ke tum abhi room mein ho. */
  if (signalMode === 'firestore') fsLeaveCleanup();
  signalMode = null;
  if (peerRetryTimer) { clearTimeout(peerRetryTimer); peerRetryTimer = null; }
  peerRetryToken++; /* pending retry radd — leave ke baad naya Peer na bane */
  if (joinWatchdog) { clearTimeout(joinWatchdog); joinWatchdog = null; }
  if (pointsTimer) { clearInterval(pointsTimer); pointsTimer = null; }
  hideActionBanner();
  resetActionButtons();
  broadcast({ type: 'bye' });
  try {
    if (localStream) localStream.getTracks().forEach(function (t) { t.stop(); });
  } catch (e) { /* ignore */ }
  try { if (peer) peer.destroy(); } catch (e) { /* ignore */ }
  try { if (hostPeer) hostPeer.destroy(); } catch (e) { /* ignore */ }
  peer = null;
  hostPeer = null;
  hostConn = null;
  currentHostId = '';
  isHost = false;
  roomCode = '';
  topic = '';
  joinCompleted = false;
  roomLocked = false;
  reportTarget = null;
  localStream = null;
  muted = false;
  connections = {};
  participants = {};
  remoteStreams = {};
  tiles = {};
  analysers = {};
  seatOf = {};
  joinOrder = [];
  roomTheme = 'chai';
  chatUnread = 0;
  updateChatBadge();
  var picker = $('emoji-picker');
  if (picker) picker.classList.add('hidden');
  closeInviteSheet();
  var rtoast = $('room-toast');
  if (rtoast) rtoast.classList.add('hidden');
  $('participants').innerHTML = '';
  $('chat-messages').innerHTML = '';
  /* Agle room ke liye UI reset — warna purana mute/lock/chat state reh jata. */
  setMuteBtn();
  var chatPanel = $('chat-panel');
  if (chatPanel) chatPanel.classList.add('hidden');
  var lockBtn = $('btn-lock');
  if (lockBtn) lockBtn.textContent = 'Room Lock Karo';
  showRecentRoom();
  closeReportModal();
  history.replaceState(null, '', location.pathname);
  showScreen('landing');
  setLandingStatus(notice || '');
  /* Kick / host-na-mila jaisi wajah bhi banner mein dikhao — chhoti line
     phone par nazar nahi aati. */
  if (notice) showActionBanner(notice, 'error', false);
}

/* ---------------- Controls ---------------- */

function toggleMute() {
  if (!localStream) return;
  muted = !muted;
  localStream.getAudioTracks().forEach(function (t) { t.enabled = !muted; });
  setMuteBtn();
  var myTile = tiles[myPeerId];
  if (myTile) {
    var state = myTile.querySelector('.pstate');
    if (state) state.textContent = muted ? 'Mic band hai' : 'Bol rahe ho';
  }
}

function sendChat() {
  var input = $('chat-input');
  var text = (input.value || '').trim();
  if (!text || !roomJoined()) return;
  addChatMessage(myName + ' (Tum)', text, true);
  broadcast({ type: 'chat', name: myName, text: text });
  input.value = '';
  input.focus();
}

/* Free reactions — SUGO jaisa lively feel, bina coins: sirf doston ke
   beech ek chhota sa emoji toast. Koi paise, koi score nahi. */
function showReaction(name, emoji) {
  var toast = $('reaction-toast');
  if (!toast) return;
  toast.textContent = name + ' ' + emoji;
  toast.classList.remove('hidden');
  if (reactionTimer) clearTimeout(reactionTimer);
  reactionTimer = setTimeout(function () { toast.classList.add('hidden'); }, 2500);
}

function sendReaction(emoji) {
  if (!roomJoined()) return;
  showReaction(myName + ' (Tum)', emoji);
  addPoints(1);
  broadcast({ type: 'reaction', name: myName, emoji: emoji });
}

function inviteLink() {
  return location.origin + location.pathname + '?room=' + roomCode;
}

/* Copy jo phone par bhi chale: pehle clipboard API, phir mobile-safe
   textarea fallback. Bina focus/select ke mobile par execCommand chup
   chaap fail ho jata hai — is liye textarea ko fixed + focus + select
   karna lazmi hai. Promise<boolean> deta hai — jhootha "copy ho gaya"
   kabhi nahi. */
function copyTextRobust(text) {
  function fallback() {
    return new Promise(function (resolve) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '0';
      ta.style.left = '0';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      try { ta.setSelectionRange(0, ta.value.length); } catch (e) { /* ignore */ }
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      ta.remove();
      resolve(!!ok);
    });
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text).then(function () { return true; }).catch(fallback);
  }
  return fallback();
}

/* Invite sheet — Invite / Share / khaali seat / room code, sab yahin kholte
   hain. Sheet khud hi visible feedback hai (tap karte hi khulti hai), link
   saamne dikhta hai taaki auto-copy fail bhi ho to user long-press se khud
   copy kar sake, aur WhatsApp par bhejne ka button bhi saath hai. */
function openInviteSheet() {
  if (!roomCode) return;
  var link = $('invite-link-input');
  if (link) link.value = inviteLink();
  var code = $('invite-room-code');
  if (code) code.textContent = roomCode;
  var st = $('invite-status');
  if (st) st.textContent = '';
  var shareBtn = $('btn-invite-share');
  if (shareBtn) shareBtn.classList.toggle('hidden', typeof navigator.share !== 'function');
  var sheet = $('invite-sheet');
  if (sheet) sheet.classList.remove('hidden');
  /* Sheet khulte hi copy ki koshish karo — nateeja sheet ke andar dikhega. */
  copyTextRobust(inviteLink()).then(function (ok) {
    var s2 = $('invite-status');
    if (!s2) return;
    s2.textContent = ok
      ? '✅ Link copy ho gaya — WhatsApp par doston ko bhej do.'
      : '⚠️ Auto-copy nahi hua — link ko daba kar hold karo aur Copy chuno.';
  });
}

function closeInviteSheet() {
  var sheet = $('invite-sheet');
  if (sheet) sheet.classList.add('hidden');
}

/* Purana naam barkarar — Invite, Share pill, khaali seat sab isay bulate hain. */
function copyInviteLink() { openInviteSheet(); }

/* Aakhri room yaad rakho (sirf is phone par) — dobara join ek tap mein. */
function saveRecentRoom(code) {
  try { localStorage.setItem('minsonia-last-room', code); } catch (e) { /* ignore */ }
}

function showRecentRoom() {
  var box = $('recent-room');
  if (!box) return;
  var code = '';
  try { code = localStorage.getItem('minsonia-last-room') || ''; } catch (e) { /* ignore */ }
  if (code && isValidRoomCode(code)) {
    box.classList.remove('hidden');
    var c = $('recent-room-code');
    if (c) c.textContent = code;
  } else {
    box.classList.add('hidden');
  }
}

/* ---------------- Init (browser only) ---------------- */

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', function () {
    /* Prefill from URL (?room=CODE) and saved name. */
    var params = new URLSearchParams(location.search);
    var code = (params.get('room') || '').trim().toUpperCase();
    if (code && isValidRoomCode(code)) $('join-code').value = code;
    var savedName = localStorage.getItem('minsonia-name') || '';
    if (savedName) {
      $('create-name').value = savedName;
      $('join-name').value = savedName;
    }
    showRecentRoom();
    /* Voice server check — page khulte hi (user ko Room Banao ke baad pata
       na chale ke server band hai). */
    probeVoiceServer();
    var voiceRecheck = $('btn-voice-recheck');
    if (voiceRecheck) voiceRecheck.addEventListener('click', function () {
      hideVoiceBanner();
      probeVoiceServer();
    });
    /* Action banner ka Retry button — aakhri room action dobara chalao. */
    var actionRetry = $('btn-action-retry');
    if (actionRetry) actionRetry.addEventListener('click', retryRoomAction);

    /* Dono naam wale boxes ek hi naam hain — ek mein likho, doosre mein khud aa jaye. */
    var createName = $('create-name'), joinName = $('join-name');
    if (createName && joinName) {
      createName.addEventListener('input', function () { joinName.value = createName.value; });
      joinName.addEventListener('input', function () { createName.value = joinName.value; });
    }
    /* Room code hamesha capital + sirf sahi harf. */
    var joinCode = $('join-code');
    if (joinCode) joinCode.addEventListener('input', function () {
      var v = joinCode.value.toUpperCase().replace(/[^A-Z0-9-]/g, '');
      if (v !== joinCode.value) joinCode.value = v;
    });
    /* Room code par tap = invite sheet kholo (link saamne, copy + WhatsApp). */
    var roomCodeEl = $('room-code');
    if (roomCodeEl) roomCodeEl.addEventListener('click', function () {
      if (!roomCode) return;
      openInviteSheet();
    });
    /* Topic chips — ek tap mein topic bhar jaye. */
    document.querySelectorAll('.topic-chips .chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        var t = $('create-topic');
        if (t) { t.value = chip.getAttribute('data-topic') || ''; t.focus(); }
      });
    });
    /* Room v2 — theme chuno (create form). */
    document.querySelectorAll('.theme-pick-chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        selectedTheme = chip.getAttribute('data-theme') || 'chai';
        document.querySelectorAll('.theme-pick-chip').forEach(function (c) {
          c.classList.toggle('selected', c === chip);
        });
      });
    });
    /* Room v2 — host room ke andar theme badal sakta hai. */
    document.querySelectorAll('.theme-chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        if (!isHost) return;
        setRoomTheme(chip.getAttribute('data-theme') || 'chai', true);
      });
    });
    /* Room v2 — emoji picker kholo/band karo. */
    var emojiBtn = $('btn-emoji');
    if (emojiBtn) emojiBtn.addEventListener('click', function () {
      var picker = $('emoji-picker');
      if (picker) picker.classList.toggle('hidden');
    });
    /* Room v2 — upar wala exit button bhi room chhode. */
    var leaveTop = $('btn-leave-top');
    if (leaveTop) leaveTop.addEventListener('click', function () { leaveRoom(); });
    /* Room v2 — chat ke Share pill se invite link copy karo. */
    var chatBox = $('chat-messages');
    if (chatBox) chatBox.addEventListener('click', function (e) {
      if (e.target && e.target.id === 'btn-share-pill') copyInviteLink();
    });
    var rejoinBtn = $('btn-rejoin');
    if (rejoinBtn) rejoinBtn.addEventListener('click', function () {
      var last = '';
      try { last = localStorage.getItem('minsonia-last-room') || ''; } catch (e) { /* ignore */ }
      if (last && isValidRoomCode(last)) {
        $('join-code').value = last;
        var jn = $('join-name');
        if (jn) jn.focus();
        setLandingStatus('Aakhri room ka code bhar gaya — bas Join Karo dabao.');
      }
    });
    /* Reactions — bhejte hi picker band kar do. */
    document.querySelectorAll('.reaction-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        sendReaction(btn.getAttribute('data-reaction') || '👏');
        var picker = $('emoji-picker');
        if (picker) picker.classList.add('hidden');
      });
    });
    /* Invite sheet — Copy / WhatsApp / Share / Band. */
    var inviteSheetEl = $('invite-sheet');
    if (inviteSheetEl) inviteSheetEl.addEventListener('click', function (e) {
      if (e.target === this) closeInviteSheet();
    });
    var btnInviteCopy = $('btn-invite-copy');
    if (btnInviteCopy) btnInviteCopy.addEventListener('click', function () {
      copyTextRobust(inviteLink()).then(function (ok) {
        var s = $('invite-status');
        if (s) s.textContent = ok
          ? '✅ Link copy ho gaya — WhatsApp par doston ko bhej do.'
          : '⚠️ Auto-copy nahi hua — link ko daba kar hold karo aur Copy chuno.';
      });
    });
    var btnInviteWa = $('btn-invite-whatsapp');
    if (btnInviteWa) btnInviteWa.addEventListener('click', function () {
      window.open('https://wa.me/?text=' + encodeURIComponent('MinSonia room join karo: ' + inviteLink()), '_blank');
    });
    var btnInviteShare = $('btn-invite-share');
    if (btnInviteShare) btnInviteShare.addEventListener('click', function () {
      if (navigator.share) {
        navigator.share({ title: 'MinSonia Room', text: 'MinSonia room join karo:', url: inviteLink() }).catch(function () { /* user ne cancel kiya */ });
      }
    });
    var btnInviteClose = $('btn-invite-close');
    if (btnInviteClose) btnInviteClose.addEventListener('click', closeInviteSheet);
    var btnEmptyInvite = $('btn-empty-invite');
    if (btnEmptyInvite) btnEmptyInvite.addEventListener('click', copyInviteLink);
    /* Report modal Escape se bhi band ho. */
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { closeReportModal(); closeInviteSheet(); }
    });
    /* Login hote hi host buttons refresh (guest host login kare to lock dikhe). */
    window.MinSoniaOnLogin = function () { refreshHostButtons(); };

    $('btn-create').addEventListener('click', createRoom);
    $('btn-join').addEventListener('click', joinRoom);
    $('btn-leave').addEventListener('click', function () { leaveRoom(); });
    $('btn-mute').addEventListener('click', toggleMute);
    $('btn-lock').addEventListener('click', toggleRoomLock);
    $('btn-report-submit').addEventListener('click', submitReport);
    $('btn-report-cancel').addEventListener('click', closeReportModal);
    $('report-modal').addEventListener('click', function (e) {
      if (e.target === this) closeReportModal();
    });
    /* Seat clicks + host action buttons (event delegation). */
    $('participants').addEventListener('click', function (e) {
      /* Room v2 — khaali seat par tap = invite link copy karo. */
      var open = e.target.closest('.seat-open');
      if (open) { copyInviteLink(); return; }
      var locked = e.target.closest('.seat-locked');
      if (locked) { setRoomStatus('Room locked hai — sirf host ke friends join kar sakte hain.'); return; }
      var btn = e.target.closest('button[data-host-act]');
      if (!btn) return;
      var act = btn.getAttribute('data-host-act');
      var pid = btn.getAttribute('data-peer');
      if (act === 'mute') hostMute(pid);
      else if (act === 'kick') hostKick(pid);
      else if (act === 'report') openReportModal(pid);
    });
    $('btn-copy').addEventListener('click', copyInviteLink);
    $('btn-send').addEventListener('click', sendChat);
    $('chat-input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') sendChat();
    });
    $('btn-chat-toggle').addEventListener('click', function () {
      var panel = $('chat-panel');
      panel.classList.toggle('hidden');
      /* Chat kholte hi unread badge saaf karo. */
      if (!panel.classList.contains('hidden')) { chatUnread = 0; updateChatBadge(); }
      var picker = $('emoji-picker');
      if (picker) picker.classList.add('hidden');
    });
    /* Enter key in the join code box joins the room. */
    $('join-code').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') joinRoom();
    });
    $('create-topic').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') createRoom();
    });

    /* Warn before accidentally closing a live room. */
    window.addEventListener('beforeunload', function (e) {
      if (roomJoined()) { e.preventDefault(); e.returnValue = ''; }
    });
  });
}

/* Export pure helpers for Node-based testing. */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    generateRoomCode: generateRoomCode,
    isValidRoomCode: isValidRoomCode,
    hostPeerId: hostPeerId,
    makePeerId: makePeerId,
    sanitizeName: sanitizeName,
    escapeHtml: escapeHtml,
    ROOM_WORDS: ROOM_WORDS
  };
}

/* Browser mein test hooks (headless Chromium e2e tests ke liye). */
if (typeof window !== 'undefined') {
  window.__msDebug = {
    get signalMode() { return signalMode; },
    get fsProbeResult() { return fsProbeResult; },
    get roomCode() { return roomCode; },
    get myPeerId() { return myPeerId; },
    get isHost() { return isHost; },
    get joinCompleted() { return joinCompleted; },
    get participants() { return participants; },
    get rtcPeers() { return rtcPeers; },
    get rtcChannels() { return rtcChannels; },
    fsProbe: fsProbe,
    fsCreateRoom: fsCreateRoom,
    fsJoinRoom: fsJoinRoom,
    fsConnectTo: fsConnectTo,
    fsClaimHost: fsClaimHost,
    fsTeardown: fsTeardown,
    leaveRoom: leaveRoom
  };
}
