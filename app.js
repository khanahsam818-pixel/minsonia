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
var fsUseOldShape = false;  // purane rules (coHostPid/role/handRaised nahi jaante) — tab purani shape se likho, roles band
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

/* ---------------- 30 Nov 2026 audit round — roles + fun features ---------- */
/* SUGO roles (clean version): speaker = seat + mic; listener = sirf suno,
   seat nahi, haath utha kar seat maang sakta hai. Co-host = host ka
   madadgaar (mute/kick kar sakta hai, lock/theme nahi). */
var myRole = 'speaker';     // 'speaker' | 'listener' — is room mein mera role
var coHostPid = '';         // co-host ka peer id ('' = koi nahi)
var currentPoll = null;     // { pollId, question, options, votes, endsAt }
var currentQuiz = null;     // { qIndex, scores, answered }
var currentPK = null;       // { pkId, a, b, votes, endsAt }
var pollTimer = null, quizTimer = null, pkTimer = null;
var myCallCode = '';        // outgoing call ka room code (leave par notify)
var myCallPeerUid = '';     // outgoing call kis dost ko ki
var pendingCallResolve = null, pendingCallReject = null;

/* Icebreaker sawaal (SUGO ke Topic Bot ka clean version) — baat-cheet
   shuru karne ke liye, koi stranger nahi, sirf dost. */
var ICEBREAKERS = [
  'Aaj subah nashtay mein kya khaya?',
  'Agar aik din ke liye invisible ho jao to pehle kya karoge?',
  'Chai ya coffee — aur kyun?',
  'Apni zindagi ki sab se funny yaad batao.',
  'Agar duniya ke kisi bhi jagah ja sakte to kahan jao ge?',
  'Cricket mein apna favourite player kaun hai?',
  'Bachpan ka favourite khana kya tha?',
  'Agar aik superpower mil jaye to kaunsi loge?',
  'Raat ko 2 baje bhook lage to kya khate ho?',
  'Apna favourite gaana kaunsa hai — aik line gao!',
  'Zindagi mein sab se bara adventure kya tha?',
  'Agar aik crore mil jaye to pehle kya khareedoge?',
  'Barish mein bheegna pasand hai ya nahi?',
  'Apna favourite film ya drama kaunsa hai?',
  'Subah jaldi uthna ya raat der tak jaagna?',
  'Agar kisi mashhoor shakhs se mil sakte to kis se miloge?',
  'Ghar ka khana ya bahar ka khana?',
  'Apni sab se achhi aadat kya hai?',
  'Konsi cheez tumhe foran hansa deti hai?',
  'Agar tum aik din ke liye koi aur ban jao to kaun banoge?',
  'Pahadon par jana pasand hai ya samandar kinare?',
  'Tumhara lucky number kya hai aur kyun?',
  'Bachpan mein bade hokar kya banna chahte the?',
  'Ek lafz mein apna aaj ka mood batao.'
];

/* Quiz bank (host shuru karta hai — 10 sawaal, 15 second har sawaal). */
var QUIZ_BANK = [
  { q: 'Pakistan ka qaumi khel kaunsa hai?', options: ['Hockey', 'Cricket', 'Football', 'Squash'], answer: 0 },
  { q: 'Duniya ka sab se bara samandar kaunsa hai?', options: ['Atlantic', 'Indian', 'Pacific', 'Arctic'], answer: 2 },
  { q: 'Mohenjo-daro kis darya ke kinare hai?', options: ['Ravi', 'Indus', 'Chenab', 'Jhelum'], answer: 1 },
  { q: 'Pakistan ka qaumi janwar kaunsa hai?', options: ['Sher', 'Markhor', 'Hiran', 'Bandar'], answer: 1 },
  { q: 'Chaand par pehla kadam kis ne rakha?', options: ['Buzz Aldrin', 'Yuri Gagarin', 'Neil Armstrong', 'Michael Collins'], answer: 2 },
  { q: 'Quran ki pehli surah kaunsi hai?', options: ['Al-Baqarah', 'Yasin', 'Al-Ikhlas', 'Al-Fatiha'], answer: 3 },
  { q: 'Duniya ki sab se lambi deewar kahan hai?', options: ['India', 'China', 'Egypt', 'Rome'], answer: 1 },
  { q: 'Pakistan ki qaumi zuban kaunsi hai?', options: ['Punjabi', 'Urdu', 'Sindhi', 'Pashto'], answer: 1 },
  { q: 'Aik saal mein kitne din hote hain?', options: ['360', '365', '366', '300'], answer: 1 },
  { q: 'Sab se tez zameeni janwar kaunsa hai?', options: ['Ghoda', 'Cheetah', 'Hiran', 'Sher'], answer: 1 }
];

function amCoHost() { return !!coHostPid && coHostPid === myPeerId; }
function canModerate() { return isHost || amCoHost(); }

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
    '<div class="seat-num"></div>' +
    (isMe ? '' : '<div class="tile-hint">Tap karo — options</div>');
  $('participants').appendChild(tile);
  tiles[peerId] = tile;
  refreshTileActions(tile, peerId);
  return tile;
}

/* Tile ke action buttons — Report har kisi ko (host ho ya na ho) milta hai,
   Mute/Kick host + co-host ko. Co-host sirf host bana sakta hai. Block
   sirf logged-in user ko (guest ka uid nahi hota). Buttons tile par tap
   karne par khulte hain (tile-actions CSS mein hidden hain jab tak tile
   .expanded na ho) — taaki grid compact rahe aur button 38px bhi rahein. */
function tileActionsHtml(peerId) {
  var p = participants[peerId] || {};
  var html = '<div class="tile-actions">';
  if (canModerate()) {
    html += '<button class="btn tiny" data-host-act="mute" data-peer="' + escapeHtml(peerId) + '">Mute</button>' +
      '<button class="btn tiny ghost" data-host-act="kick" data-peer="' + escapeHtml(peerId) + '">Nikaalo</button>';
  }
  if (isHost) {
    if (peerId === coHostPid) {
      html += '<button class="btn tiny ghost" data-host-act="uncohost" data-peer="' + escapeHtml(peerId) + '">Co-host Hatao</button>';
    } else {
      html += '<button class="btn tiny ghost" data-host-act="cohost" data-peer="' + escapeHtml(peerId) + '">Co-host Banao</button>';
    }
  }
  var fb = (typeof window !== 'undefined') ? window.MinSoniaFB : null;
  if (fb && fb.user && p.uid) {
    html += '<button class="btn tiny danger" data-host-act="block" data-peer="' + escapeHtml(peerId) + '">Block</button>';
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
  /* Co-host badge. */
  var cb = $('cohost-badge');
  if (cb) cb.classList.toggle('hidden', !amCoHost());
  /* Poll/Quiz/PK sirf host shuru karta hai. */
  document.querySelectorAll('.host-only').forEach(function (b) {
    b.classList.toggle('hidden', !isHost);
  });
  /* Listener bar — sirf listener ko dikhe. */
  var lb = $('listener-bar');
  if (lb) lb.classList.toggle('hidden', myRole !== 'listener');
  updateLockBadge();
  renderListeners();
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
  joinOrder.forEach(function (id) {
    /* Listeners ko seat nahi milti — woh sirf sunte hain, grid ke neeche
       "Sunne wale" mein dikhte hain (SUGO ka listener/speaker farq). */
    if (participants[id] && participants[id].role === 'listener') return;
    if (id === hostId) seq.unshift(id); else seq.push(id);
  });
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
  /* Count = speakers (seats) — listeners alag dikhte hain. */
  var n = Object.keys(participants).filter(function (id) { return participants[id].role !== 'listener'; }).length;
  el.textContent = n + ' / ' + SEAT_COUNT;
  /* Akele ho to agla step saaf dikhao (SUGO rule: hamesha ek clear next
     action) — warna khaali room mein user sochta rehta hai "ab kya karun?" */
  var total = Object.keys(participants).length;
  var hint = $('room-empty-hint');
  if (hint) hint.classList.toggle('hidden', total !== 1);
  renderRoomAvatars();
  renderListeners();
}

/* Listeners row — bina mic ke sunne wale. Host/co-host yahin se "Seat do"
   dabakar listener ko speaker bana sakta hai. */
function renderListeners() {
  var block = $('listeners-block');
  var row = $('listeners-row');
  if (!block || !row) return;
  var ids = Object.keys(participants).filter(function (id) { return participants[id].role === 'listener'; });
  block.classList.toggle('hidden', ids.length === 0);
  var cnt = $('listeners-count');
  if (cnt) cnt.textContent = ids.length;
  row.innerHTML = ids.map(function (id) {
    var p = participants[id];
    var av = p.photo
      ? '<img src="' + escapeHtml(p.photo) + '" alt="" onerror="this.remove()">'
      : '<span class="av-letter">' + escapeHtml(avatarLetter(p.name)) + '</span>';
    var hand = p.handRaised ? '<span class="hand" title="Bolna chahta hai">🙋</span>' : '';
    var acts = '';
    if (canModerate()) {
      acts += '<button class="btn tiny" data-grant-seat="' + escapeHtml(id) + '">Seat do</button>' +
        '<button class="btn tiny ghost" data-host-act="kick" data-peer="' + escapeHtml(id) + '">Nikaalo</button>';
    }
    return '<span class="listener-chip">' + av + '<span>' + escapeHtml(p.name) + '</span>' + hand + acts + '</span>';
  }).join('');
}

function addParticipant(peerId, name, uid, photo, role, handRaised) {
  var isNew = !participants[peerId];
  participants[peerId] = { id: peerId, name: name, uid: uid || '', photo: photo || '', role: role || 'speaker', handRaised: !!handRaised };
  if (isNew) joinOrder.push(peerId);
  if (participants[peerId].role === 'listener') {
    renderListeners();
    updateRoomCount();
    return;
  }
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

/* Music link card — YouTube link chat mein khubsurat card ki shakal mein. */
function addMusicMessage(name, url) {
  var box = $('chat-messages');
  if (!box) return;
  var a = document.createElement('a');
  a.className = 'music-link';
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener';
  a.innerHTML = '🎵 <strong>' + escapeHtml(name) + '</strong> ne gaana share kiya — sunne ke liye tap karo:<br>' + escapeHtml(url);
  box.appendChild(a);
  box.scrollTop = box.scrollHeight;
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
  var role = (msg && msg.role === 'listener') ? 'listener' : 'speaker';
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
  addParticipant(conn.peer, name, uid, photo, role, false);
  try { conn.send({ type: 'welcome', peers: Object.values(participants), topic: topic, locked: roomLocked, theme: roomTheme, coHostPid: coHostPid }); } catch (e) { /* ignore */ }
  broadcast({ type: 'peer-joined', peer: { id: conn.peer, name: name, uid: uid, photo: photo, role: role } });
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

  /* 30 Nov 2026 audit (security): control messages sirf un se maano jin ko
     haq hai — warna room ka koi bhi banda doosre ka mic band kar de, kick
     kar de ya lock badal de. fromId transport se aata hai (PeerJS conn.peer
     / data-channel owner), message ke andar se nahi — is liye is par
     bharosa kiya ja sakta hai. Host-only: lock/theme/co-host/welcome/
     peer-joined/left. Host + co-host: mute/kick/grant-seat. 'new-host' is
     se mustasna hai: naya host tabhi broadcast karta hai jab purana host
     mar chuka ho (currentHostId tab purana/dead hota hai); Firestore mode
     mein room doc hi host ki asal source hai, is liye wahan new-host
     ignore karo. */
  var HOST_ONLY = ['room-lock', 'room-theme', 'welcome', 'peer-joined', 'peer-left', 'co-host'];
  var MOD_ONLY = ['host-mute', 'kick', 'grant-seat'];
  if (HOST_ONLY.indexOf(msg.type) !== -1 && fromId !== currentHostId) return;
  if (MOD_ONLY.indexOf(msg.type) !== -1 && fromId !== currentHostId && fromId !== coHostPid) return;
  if (msg.type === 'new-host' && signalMode === 'firestore') return;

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
    if (typeof msg.coHostPid === 'string') coHostPid = msg.coHostPid;
    roomLocked = !!msg.locked;
    updateLockBadge();
    (msg.peers || []).forEach(function (p) {
      if (p.id === myPeerId) return;
      addParticipant(p.id, p.name, p.uid, p.photo, p.role || 'speaker', !!p.handRaised);
      maybeConnectTo(p.id);
    });
    refreshHostButtons();
    setRoomStatus('Room mein aa gaye — ' + Object.keys(participants).length + ' log hain.');
  } else if (msg.type === 'bye') {
    removeParticipant(fromId);
  } else if (msg.type === 'reaction') {
    showReaction(msg.name || 'Kisi ne', msg.emoji || '👏');
  } else if (msg.type === 'peer-joined') {
    addParticipant(msg.peer.id, msg.peer.name, msg.peer.uid, msg.peer.photo, msg.peer.role || 'speaker', false);
    maybeConnectTo(msg.peer.id);
    setRoomStatus(msg.peer.name + ' room mein aa gaya — ' + Object.keys(participants).length + ' log hain.');
  } else if (msg.type === 'room-theme') {
    if (typeof msg.theme === 'string') setRoomTheme(msg.theme, false);
  } else if (msg.type === 'peer-left') {
    removeParticipant(msg.peerId);
    setRoomStatus(Object.keys(participants).length + ' log room mein hain.');
  } else if (msg.type === 'chat') {
    addChatMessage(msg.name, msg.text);
  } else if (msg.type === 'music') {
    addMusicMessage(msg.name || 'Kisi ne', msg.text || '');
  } else if (msg.type === 'co-host') {
    coHostPid = (typeof msg.pid === 'string') ? msg.pid : '';
    refreshHostButtons();
    var cp = participants[coHostPid];
    setRoomStatus(coHostPid
      ? (cp ? cp.name : 'Kisi ko') + ' ab co-host hai — mute/kick kar sakta hai.'
      : 'Co-host hata diya gaya.');
  } else if (msg.type === 'peer-role') {
    /* PeerJS mode: koi listener speaker ban gaya (host ne seat di).
       Subject hamesha bhejne wala (fromId) — message ke andar ka peerId
       koi bhi likh sakta hai, is par bharosa nahi. */
    if (participants[fromId]) {
      participants[fromId].role = (msg.role === 'listener') ? 'listener' : 'speaker';
      participants[fromId].handRaised = !!msg.handRaised;
      reassignSeats();
      refreshHostButtons();
    }
  } else if (msg.type === 'grant-seat') {
    /* PeerJS mode: host ne mujhe seat di — mic chalu karo. */
    if (msg.peerId === myPeerId && myRole === 'listener') becomeSpeaker();
  } else if (msg.type === 'poll') {
    receivePoll(msg);
  } else if (msg.type === 'poll-vote') {
    applyPollVote(msg.pollId, fromId, msg.option);
  } else if (msg.type === 'poll-end') {
    finalizePoll(msg.pollId);
  } else if (msg.type === 'quiz-q') {
    receiveQuizQuestion(msg.qIndex, msg.q, msg.options);
  } else if (msg.type === 'quiz-a') {
    applyQuizAnswer(msg.qIndex, fromId, !!msg.correct);
  } else if (msg.type === 'quiz-end') {
    renderQuizScoreboard(msg.scores || {});
    currentQuiz = null;
    if (quizTimer) { clearTimeout(quizTimer); quizTimer = null; }
  } else if (msg.type === 'pk') {
    receivePK(msg);
  } else if (msg.type === 'pk-vote') {
    applyPKVote(msg.pkId, fromId, msg.side);
  } else if (msg.type === 'pk-end') {
    finalizePK(msg.pkId, msg.winnerPid);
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

/* ---------------- Roles: listener / speaker / co-host -------------------- */

/* Listener (sirf sun raha) haath uthaye — host/co-host ko pata chale. */
function raiseHand() {
  if (myRole !== 'listener') return;
  if (signalMode === 'firestore') {
    var api = fsApi();
    if (api && roomCode && fsMyPid) {
      api.updateDoc(api.doc(api.db, 'rooms', roomCode, 'participants', fsMyPid), { handRaised: true }).catch(function () {
        /* Purane rules — haath wapas neeche karo, warna UI jhooth bolega. */
        if (participants[myPeerId]) participants[myPeerId].handRaised = false;
        renderListeners();
        setRoomStatus('Haath nahi uth saka — Firestore rules purane hain, dobara publish karo.');
      });
    }
  } else {
    broadcast({ type: 'peer-role', peerId: myPeerId, role: 'listener', handRaised: true });
  }
  if (participants[myPeerId]) participants[myPeerId].handRaised = true;
  renderListeners();
  setRoomStatus('Haath utha diya — host seat dega to mic chalu hoga.');
}

/* Host/co-host listener ko seat de — speaker bano. */
function grantSeat(peerId) {
  if (!canModerate() || peerId === myPeerId) return;
  var p = participants[peerId];
  if (!p || p.role !== 'listener') return;
  var speakers = Object.keys(participants).filter(function (id) { return participants[id].role !== 'listener'; }).length;
  if (speakers >= SEAT_COUNT) {
    setRoomStatus('Seats full hain (' + SEAT_COUNT + '/' + SEAT_COUNT + ') — pehle kisi ko seat se hatana hoga.');
    return;
  }
  if (signalMode === 'firestore') {
    var api = fsApi();
    if (api && roomCode) {
      /* Firestore mode: listener ko seat sirf doc update se milti hai —
         kamyab ho to participants listener sab ko (listener ko bhi) seat
         de dega. Optimistic local update NAHI — write fail ho (purane
         rules) to UI jhooth bolega ke seat mil gayi. */
      api.updateDoc(api.doc(api.db, 'rooms', roomCode, 'participants', peerId), { role: 'speaker', handRaised: false }).catch(function () {
        setRoomStatus('Seat nahi di ja saki — Firestore rules purane hain, dobara publish karo.');
      });
      return;
    }
  }
  broadcast({ type: 'grant-seat', peerId: peerId });
  p.role = 'speaker';
  p.handRaised = false;
  reassignSeats();
  refreshHostButtons();
  setRoomStatus(p.name + ' ko seat de di — ab bol sakta hai.');
}

/* Listener se speaker bano (host ne seat di). Mic chalu karo + audio
   track maujooda connections par add karo (renegotiation). */
function becomeSpeaker() {
  if (myRole === 'speaker') return;
  getMicWithTimeout().then(function (stream) {
    localStream = stream;
    myRole = 'speaker';
    if (participants[myPeerId]) { participants[myPeerId].role = 'speaker'; participants[myPeerId].handRaised = false; }
    var myTile = tiles[myPeerId];
    if (!myTile) addTile(myPeerId, myName, true, myPhoto);
    if (myTile) attachAnalyser(myPeerId, localStream, myTile);
    reassignSeats();
    refreshHostButtons();
    if (signalMode === 'firestore') {
      var api = fsApi();
      if (api && roomCode && fsMyPid) {
        api.updateDoc(api.doc(api.db, 'rooms', roomCode, 'participants', fsMyPid), { role: 'speaker', handRaised: false }).catch(function () { /* ignore */ });
      }
      Object.keys(rtcPeers).forEach(function (pid) { fsRenegotiate(pid); });
    } else {
      broadcast({ type: 'peer-role', peerId: myPeerId, role: 'speaker' });
      Object.keys(participants).forEach(function (pid) { if (pid !== myPeerId) callPeer(pid); });
    }
    setRoomStatus('Seat mil gayi — mic chalu hai, bol sakte ho.');
  }).catch(function (err) {
    setRoomStatus(micErrorMessage(err) + ' — dobara Haath Uthao dabao.');
  });
}

/* Audio track baad mein add hui (listener → speaker) to dobara offer bhejo. */
function fsRenegotiate(pid) {
  var pc = rtcPeers[pid];
  if (!pc || !localStream) return;
  var hasAudio = false;
  try { hasAudio = pc.getSenders().some(function (s) { return s.track && s.track.kind === 'audio'; }); } catch (e) { /* ignore */ }
  if (!hasAudio) {
    try { localStream.getAudioTracks().forEach(function (t) { pc.addTrack(t, localStream); }); } catch (e) { /* ignore */ }
  }
  if (pc.signalingState === 'stable') {
    pc.createOffer().then(function (o) { return pc.setLocalDescription(o); }).then(function () {
      fsSendSignal(pid, 'offer', pc.localDescription);
    }).catch(function () { /* ignore */ });
  }
}

/* Co-host banao/hatao — sirf host. Co-host mute/kick kar sakta hai. */
function setCoHost(peerId) {
  if (!isHost) return;
  var p = participants[peerId];
  if (signalMode === 'firestore') {
    var api = fsApi();
    if (api && roomCode) {
      /* Pehle room doc — kamyab ho to listener sab ko bata dega; na ho
         (purane rules) to local state wapas lo, warna UI jhooth bolega. */
      api.updateDoc(api.doc(api.db, 'rooms', roomCode), { coHostPid: peerId || '' }).then(function () {
        coHostPid = peerId || '';
        refreshHostButtons();
        setRoomStatus(coHostPid ? (p ? p.name : 'Kisi ko') + ' co-host bana diya.' : 'Co-host hata diya.');
      }).catch(function () {
        setRoomStatus('Co-host nahi ban saka — Firestore rules purane hain, dobara publish karo.');
      });
      return;
    }
  }
  coHostPid = peerId || '';
  broadcast({ type: 'co-host', pid: coHostPid });
  refreshHostButtons();
  setRoomStatus(coHostPid ? (p ? p.name : 'Kisi ko') + ' co-host bana diya.' : 'Co-host hata diya.');
}

/* Room se kisi ko block karo (logged-in user, uid wala participant). */
function blockPeer(peerId) {
  var p = participants[peerId] || {};
  var fb = (typeof window !== 'undefined') ? window.MinSoniaFB : null;
  if (!fb || !fb.user || !fb.blockUser) {
    setRoomStatus('Block karne ke liye pehle login karo (Dost tab se).');
    return;
  }
  if (!p.uid) {
    setRoomStatus('Guest ko block nahi kar sakte — host se Nikaalo keh do.');
    return;
  }
  if (!window.confirm((p.name || 'User') + ' ko block karna hai? Woh tumhe message ya room mein nahi dekh sakega.')) return;
  fb.blockUser(p.uid, '', p.name).then(function () {
    setRoomStatus((p.name || 'User') + ' block ho gaya.');
  }).catch(function () {
    setRoomStatus('Block nahi ho saka — dobara try karo.');
  });
}

/* ---------------- Fun features: icebreaker / music / poll / quiz / PK ----- */

function sendIcebreaker() {
  if (!roomJoined()) return;
  var q = ICEBREAKERS[Math.floor(Math.random() * ICEBREAKERS.length)];
  addChatMessage('💡 Sawaal', q, true);
  broadcast({ type: 'chat', name: '💡 Sawaal', text: q });
}

function sendMusicLink() {
  if (!roomJoined()) return;
  var url = window.prompt('YouTube gaane ka link paste karo — sab ek saath sunenge:');
  if (!url) return;
  url = url.trim();
  if (!/^(https?:\/\/)?(www\.)?(youtube\.com\/watch\?|youtu\.be\/)/i.test(url)) {
    setRoomStatus('Sahi YouTube link paste karo — jaise youtube.com/watch?v=…');
    return;
  }
  if (url.indexOf('http') !== 0) url = 'https://' + url;
  addMusicMessage(myName + ' (Tum)', url);
  broadcast({ type: 'music', name: myName, text: url });
}

/* ---- Poll (host banata hai, sab vote karte hain, 60 second) ---- */
function startPoll() {
  if (!isHost) return;
  var q = ($('poll-q').value || '').trim();
  var opts = ($('poll-opts').value || '').split(',').map(function (s) { return s.trim(); }).filter(function (s) { return !!s; });
  if (!q || opts.length < 2) {
    setRoomStatus('Poll ke liye sawaal + kam se kam 2 options likho (comma se alag).');
    return;
  }
  if (opts.length > 4) opts = opts.slice(0, 4);
  var poll = { pollId: 'poll-' + Date.now(), question: q, options: opts, by: myName, endsAt: Date.now() + 60000 };
  broadcast({ type: 'poll', pollId: poll.pollId, question: poll.question, options: poll.options, by: poll.by, endsAt: poll.endsAt });
  receivePoll(poll);
  var comp = $('poll-composer');
  if (comp) comp.classList.add('hidden');
  $('poll-q').value = '';
  $('poll-opts').value = '';
}

function receivePoll(p) {
  if (!p || !p.pollId || !Array.isArray(p.options) || p.options.length < 2) return;
  currentPoll = { pollId: p.pollId, question: p.question, options: p.options.slice(0, 4), by: p.by || 'Host', votes: {}, ended: false };
  renderPollCard();
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = setTimeout(function () { endPoll(p.pollId); }, Math.max(5000, (p.endsAt || Date.now() + 60000) - Date.now()));
}

function pollCounts() {
  var counts = currentPoll.options.map(function () { return 0; });
  Object.keys(currentPoll.votes).forEach(function (pid) {
    var i = currentPoll.votes[pid];
    if (typeof i === 'number' && counts[i] !== undefined) counts[i]++;
  });
  return counts;
}

function renderPollCard() {
  if (!currentPoll) return;
  var box = $('chat-messages');
  if (!box) return;
  var id = 'game-' + currentPoll.pollId;
  var card = document.getElementById(id);
  if (!card) {
    card = document.createElement('div');
    card.className = 'game-card';
    card.id = id;
    box.appendChild(card);
  }
  var counts = pollCounts();
  var total = counts.reduce(function (a, b) { return a + b; }, 0);
  var myVote = currentPoll.votes[myPeerId];
  var html = '<h4>📊 Poll — ' + escapeHtml(currentPoll.question) + '</h4>';
  currentPoll.options.forEach(function (opt, i) {
    var pct = total ? Math.round(counts[i] / total * 100) : 0;
    html += '<button class="opt-btn' + (myVote === i ? ' voted' : '') + '" data-poll-opt="' + i + '"' + (currentPoll.ended || myVote !== undefined ? ' disabled' : '') + '>' +
      escapeHtml(opt) + ' <span class="pct">' + counts[i] + ' vote (' + pct + '%)</span></button>';
  });
  html += '<div class="game-meta">Poll by ' + escapeHtml(currentPoll.by) + ' • ' + total + ' vote' + (currentPoll.ended ? ' • Khatam' : '') + '</div>';
  if (currentPoll.ended) {
    var best = 0;
    counts.forEach(function (c, i) { if (c > counts[best]) best = i; });
    if (total > 0) html += '<div class="game-winner">🏆 ' + escapeHtml(currentPoll.options[best]) + ' jeet gaya!</div>';
  }
  card.innerHTML = html;
  box.scrollTop = box.scrollHeight;
}

function votePoll(idx) {
  if (!currentPoll || currentPoll.ended) return;
  broadcast({ type: 'poll-vote', pollId: currentPoll.pollId, peerId: myPeerId, option: idx });
  applyPollVote(currentPoll.pollId, myPeerId, idx);
}

function applyPollVote(pollId, pid, idx) {
  if (!currentPoll || currentPoll.pollId !== pollId) return;
  if (typeof idx !== 'number' || idx < 0 || idx >= currentPoll.options.length) return;
  currentPoll.votes[pid] = idx; // aik banda aik vote (aakhri vote count hota hai)
  renderPollCard();
}

function endPoll(pollId) {
  if (!currentPoll || currentPoll.pollId !== pollId) return;
  if (isHost) broadcast({ type: 'poll-end', pollId: pollId });
  finalizePoll(pollId);
}

function finalizePoll(pollId) {
  if (!currentPoll || currentPoll.pollId !== pollId) return;
  currentPoll.ended = true;
  renderPollCard();
  if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
}

/* ---- Quiz (host shuru karta hai — 10 sawaal, 15 second har sawaal) ---- */
function startQuiz() {
  if (!isHost) return;
  currentQuiz = { qIndex: 0, scores: {}, answered: {} };
  sendQuizQuestion(0);
}

function sendQuizQuestion(i) {
  var qb = QUIZ_BANK[i];
  if (!qb) { endQuiz(); return; }
  broadcast({ type: 'quiz-q', qIndex: i, q: qb.q, options: qb.options });
  receiveQuizQuestion(i, qb.q, qb.options);
  if (quizTimer) clearTimeout(quizTimer);
  quizTimer = setTimeout(function () { nextQuizQuestion(); }, 15000);
}

function nextQuizQuestion() {
  if (!currentQuiz) return;
  if (currentQuiz.qIndex + 1 >= QUIZ_BANK.length) { endQuiz(); return; }
  if (isHost) {
    currentQuiz.qIndex++;
    sendQuizQuestion(currentQuiz.qIndex);
  }
}

function receiveQuizQuestion(i, q, options) {
  if (!currentQuiz) currentQuiz = { qIndex: i, scores: {}, answered: {} };
  currentQuiz.qIndex = i;
  currentQuiz.answered = {};
  var box = $('chat-messages');
  if (!box) return;
  var card = document.getElementById('game-quiz');
  if (!card) {
    card = document.createElement('div');
    card.className = 'game-card';
    card.id = 'game-quiz';
    box.appendChild(card);
  }
  var html = '<h4>🎯 Quiz — Sawaal ' + (i + 1) + '/' + QUIZ_BANK.length + '</h4><p>' + escapeHtml(q) + '</p>';
  (options || []).forEach(function (opt, idx) {
    html += '<button class="opt-btn" data-quiz-opt="' + idx + '">' + escapeHtml(opt) + '</button>';
  });
  html += '<div class="game-meta">15 second — sahi jawab par 1 point.</div>';
  card.innerHTML = html;
  box.scrollTop = box.scrollHeight;
}

function answerQuiz(idx) {
  if (!currentQuiz) return;
  var qb = QUIZ_BANK[currentQuiz.qIndex];
  if (!qb) return;
  var correct = qb.answer === idx;
  broadcast({ type: 'quiz-a', qIndex: currentQuiz.qIndex, peerId: myPeerId, correct: correct });
  applyQuizAnswer(currentQuiz.qIndex, myPeerId, correct);
  /* Sahi jawab dikhao (sab ke paas bank hai) — seekhna bhi, khelna bhi. */
  var card = document.getElementById('game-quiz');
  if (card) {
    card.querySelectorAll('.opt-btn').forEach(function (b) {
      b.disabled = true;
      var i = parseInt(b.getAttribute('data-quiz-opt'), 10);
      if (i === qb.answer) { b.classList.add('voted'); b.textContent = '✅ ' + b.textContent; }
      else if (i === idx) { b.textContent = '❌ ' + b.textContent; }
    });
    var meta = card.querySelector('.game-meta');
    if (meta) meta.textContent = correct ? 'Sahi jawab! +1 point.' : 'Ghalat — sahi jawab oopar ✅ hai.';
  }
}

function applyQuizAnswer(qIndex, pid, correct) {
  if (!currentQuiz || currentQuiz.qIndex !== qIndex) return;
  if (correct) currentQuiz.scores[pid] = (currentQuiz.scores[pid] || 0) + 1;
}

function endQuiz() {
  if (!currentQuiz) return;
  if (isHost) broadcast({ type: 'quiz-end', scores: currentQuiz.scores });
  renderQuizScoreboard(currentQuiz.scores);
  currentQuiz = null;
  if (quizTimer) { clearTimeout(quizTimer); quizTimer = null; }
}

function renderQuizScoreboard(scores) {
  var box = $('chat-messages');
  if (!box) return;
  var card = document.getElementById('game-quiz');
  if (!card) {
    card = document.createElement('div');
    card.className = 'game-card';
    card.id = 'game-quiz';
    box.appendChild(card);
  }
  var rows = Object.keys(scores || {}).map(function (pid) {
    return { name: (participants[pid] && participants[pid].name) || (pid === myPeerId ? myName : 'Dost'), score: scores[pid] };
  }).sort(function (a, b) { return b.score - a.score; });
  var html = '<h4>🎯 Quiz Khatam — Scoreboard</h4>';
  if (!rows.length) html += '<div class="game-meta">Kisi ne sahi jawab nahi diya!</div>';
  rows.forEach(function (r, i) {
    html += '<div>' + (i === 0 ? '🏆 ' : (i + 1) + '. ') + escapeHtml(r.name) + ' — ' + r.score + ' point</div>';
  });
  card.innerHTML = html;
  box.scrollTop = box.scrollHeight;
}

/* ---- Fun PK (sirf mazak — koi paise, koi coins nahi). Host 2 dost chunta
   hai, room 60 second vote karta hai, winner ko +10 Dosti Points (free). ---- */
function startPK() {
  if (!isHost) return;
  var a = ($('pk-a').value || '');
  var b = ($('pk-b').value || '');
  if (!a || !b || a === b) {
    setRoomStatus('PK ke liye 2 alag dost chuno.');
    return;
  }
  var pk = {
    pkId: 'pk-' + Date.now(),
    a: { pid: a, name: (participants[a] || {}).name || 'Dost' },
    b: { pid: b, name: (participants[b] || {}).name || 'Dost' },
    endsAt: Date.now() + 60000
  };
  broadcast({ type: 'pk', pkId: pk.pkId, a: pk.a, b: pk.b, endsAt: pk.endsAt });
  receivePK(pk);
  var comp = $('pk-composer');
  if (comp) comp.classList.add('hidden');
}

function receivePK(pk) {
  if (!pk || !pk.pkId || !pk.a || !pk.b) return;
  currentPK = { pkId: pk.pkId, a: pk.a, b: pk.b, votes: {}, ended: false };
  renderPKCard();
  if (pkTimer) clearTimeout(pkTimer);
  pkTimer = setTimeout(function () { endPK(pk.pkId); }, Math.max(5000, (pk.endsAt || Date.now() + 60000) - Date.now()));
}

function pkCounts() {
  var c = { a: 0, b: 0 };
  Object.keys(currentPK.votes).forEach(function (pid) {
    if (currentPK.votes[pid] === 'a') c.a++;
    else if (currentPK.votes[pid] === 'b') c.b++;
  });
  return c;
}

function renderPKCard() {
  if (!currentPK) return;
  var box = $('chat-messages');
  if (!box) return;
  var id = 'game-' + currentPK.pkId;
  var card = document.getElementById(id);
  if (!card) {
    card = document.createElement('div');
    card.className = 'game-card';
    card.id = id;
    box.appendChild(card);
  }
  var c = pkCounts();
  var myVote = currentPK.votes[myPeerId];
  var html = '<h4>⚔️ Fun PK — kaun jeetega?</h4>' +
    '<button class="opt-btn' + (myVote === 'a' ? ' voted' : '') + '" data-pk-side="a"' + (currentPK.ended || myVote ? ' disabled' : '') + '>' +
    escapeHtml(currentPK.a.name) + ' <span class="pct">' + c.a + ' vote</span></button>' +
    '<button class="opt-btn' + (myVote === 'b' ? ' voted' : '') + '" data-pk-side="b"' + (currentPK.ended || myVote ? ' disabled' : '') + '>' +
    escapeHtml(currentPK.b.name) + ' <span class="pct">' + c.b + ' vote</span></button>' +
    '<div class="game-meta">60 second • sirf mazak — koi paise nahi' + (currentPK.ended ? ' • Khatam' : '') + '</div>';
  if (currentPK.ended) {
    var winner = c.a === c.b ? null : (c.a > c.b ? currentPK.a : currentPK.b);
    html += winner
      ? '<div class="game-winner">🏆 ' + escapeHtml(winner.name) + ' jeet gaya! (+10 Dosti Points)</div>'
      : '<div class="game-winner">🤝 Barabar! Dono jeet gaye.</div>';
  }
  card.innerHTML = html;
  box.scrollTop = box.scrollHeight;
}

function votePK(side) {
  if (!currentPK || currentPK.ended) return;
  broadcast({ type: 'pk-vote', pkId: currentPK.pkId, peerId: myPeerId, side: side });
  applyPKVote(currentPK.pkId, myPeerId, side);
}

function applyPKVote(pkId, pid, side) {
  if (!currentPK || currentPK.pkId !== pkId) return;
  if (side !== 'a' && side !== 'b') return;
  currentPK.votes[pid] = side;
  renderPKCard();
}

function endPK(pkId) {
  if (!currentPK || currentPK.pkId !== pkId) return;
  var c = pkCounts();
  var winnerPid = c.a === c.b ? '' : (c.a > c.b ? currentPK.a.pid : currentPK.b.pid);
  if (isHost) broadcast({ type: 'pk-end', pkId: pkId, winnerPid: winnerPid });
  finalizePK(pkId, winnerPid);
}

function finalizePK(pkId, winnerPid) {
  if (!currentPK || currentPK.pkId !== pkId) return;
  currentPK.ended = true;
  renderPKCard();
  if (winnerPid === myPeerId) addPoints(10);
  if (pkTimer) { clearTimeout(pkTimer); pkTimer = null; }
}

/* ---------------- Room history + favourites (sirf is browser mein) -------- */

function loadRoomHistory() {
  try { return JSON.parse(localStorage.getItem('minsonia-room-history') || '[]'); } catch (e) { return []; }
}

function saveRoomToHistory(code, topicText) {
  var h = loadRoomHistory().filter(function (r) { return r.code !== code; });
  h.unshift({ code: code, topic: topicText || 'MinSonia Room', at: Date.now() });
  h = h.slice(0, 10);
  try { localStorage.setItem('minsonia-room-history', JSON.stringify(h)); } catch (e) { /* ignore */ }
  renderMyRooms();
}

function loadRoomFavs() {
  try { return JSON.parse(localStorage.getItem('minsonia-room-favs') || '[]'); } catch (e) { return []; }
}

function toggleRoomFav(code) {
  var f = loadRoomFavs();
  var i = f.indexOf(code);
  if (i === -1) f.push(code); else f.splice(i, 1);
  try { localStorage.setItem('minsonia-room-favs', JSON.stringify(f)); } catch (e) { /* ignore */ }
  renderMyRooms();
}

function timeAgoStr(ms) {
  var u = (typeof window !== 'undefined') ? window.MinSoniaUtils : null;
  if (u && u.timeAgo) return u.timeAgo(new Date(ms));
  return '';
}

function renderMyRooms() {
  var card = $('my-rooms');
  var list = $('my-rooms-list');
  if (!card || !list) return;
  var h = loadRoomHistory();
  var favs = loadRoomFavs();
  if (!h.length) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  h.sort(function (a, b) {
    var fa = favs.indexOf(a.code) !== -1 ? 1 : 0;
    var fb = favs.indexOf(b.code) !== -1 ? 1 : 0;
    return (fb - fa) || (b.at - a.at);
  });
  list.innerHTML = h.map(function (r) {
    var fav = favs.indexOf(r.code) !== -1;
    return '<div class="my-room-row"><span class="mr-topic">' + escapeHtml(r.topic) + '</span>' +
      '<span class="mr-code">' + escapeHtml(r.code) + '</span>' +
      '<span class="mr-time">' + escapeHtml(timeAgoStr(r.at)) + '</span>' +
      '<button class="btn tiny" data-rejoin="' + escapeHtml(r.code) + '">Join Karo</button>' +
      '<button class="btn tiny ghost" data-fav="' + escapeHtml(r.code) + '">' + (fav ? '★ Favourite' : '☆ Favourite') + '</button></div>';
  }).join('');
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
    conn.send({ type: 'hello', name: myName, uid: myUid, username: myUsername, photo: myPhoto, role: myRole });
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
    coHostPid = ''; // naya host, co-host dobara chuna jayega
    setupHostPeer(hp);
    $('host-badge').classList.remove('hidden');
    /* Naya host purane host ka lock nahi jaanta (lock purane host ke
       doston ke liye tha) — imaandaari se unlock kar do aur sab ko bata do. */
    var wasLocked = roomLocked;
    refreshHostButtons();
    reassignSeats();
    broadcast({ type: 'new-host', hostId: currentHostId });
    /* new-host PEHLE broadcast karo — warna receivers ka currentHostId
       abhi purana hota hai aur upar wala guard room-lock ko rok deta hai. */
    if (wasLocked) {
      roomLocked = false;
      var lockBtn = $('btn-lock');
      if (lockBtn) lockBtn.textContent = 'Room Lock Karo';
      updateLockBadge();
      broadcast({ type: 'room-lock', locked: false });
    }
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
  var d = {
    name: myName, uid: myUid || '', photo: myPhoto || '',
    isHost: !!isHostFlag,
    joinedAt: api.serverTimestamp(), lastSeen: api.serverTimestamp()
  };
  /* Naye fields sirf tab jab rules naye hon — purane rules (publish se
     pehle) in fields par permission-denied dete hain; tab fsUseOldShape
     true ho jata hai aur app purani shape par chalti hai (roles/co-host
     band, baaki sab chalta hai). */
  if (!fsUseOldShape) { d.role = myRole; d.handRaised = false; }
  return d;
}

/* Apni participant doc likho — purane rules par permission-denied aaye to
   ek dafa purani shape se dobara try karo (roles ke baghair). */
function fsSetMyParticipant(api, isHostFlag) {
  var ref = api.doc(api.db, 'rooms', roomCode, 'participants', fsMyPid);
  return api.setDoc(ref, fsParticipantData(api, isHostFlag)).catch(function (e) {
    if (e && e.code === 'permission-denied' && !fsUseOldShape) {
      fsUseOldShape = true;
      return api.setDoc(ref, fsParticipantData(api, isHostFlag));
    }
    throw e;
  });
}

function fsRoomData(api) {
  var d = {
    topic: topic, theme: roomTheme, locked: false, hostPid: myPeerId,
    createdAt: api.serverTimestamp(), expiresAt: Date.now() + 24 * 3600 * 1000
  };
  if (!fsUseOldShape) d.coHostPid = '';
  return d;
}

function fsSetRoomDoc(api) {
  var ref = api.doc(api.db, 'rooms', roomCode);
  return api.setDoc(ref, fsRoomData(api)).catch(function (e) {
    if (e && e.code === 'permission-denied' && !fsUseOldShape) {
      fsUseOldShape = true;
      return api.setDoc(ref, fsRoomData(api));
    }
    throw e;
  });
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
  fsSetRoomDoc(api).then(function () {
    return fsSetMyParticipant(api, true);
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
    if (typeof d.coHostPid === 'string') coHostPid = d.coHostPid;
    currentHostId = (typeof d.hostPid === 'string' && d.hostPid) ? d.hostPid : '';
    return fsSetMyParticipant(api, false);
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
    if (typeof d.coHostPid === 'string' && d.coHostPid !== coHostPid) {
      coHostPid = d.coHostPid; refreshHostButtons();
    }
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
      if (pid === fsMyPid) {
        /* Apni doc mein role badla — host ne seat di (listener → speaker). */
        if (d.role === 'speaker' && myRole === 'listener') becomeSpeaker();
        return;
      }
      var seen = (d.lastSeen && d.lastSeen.toMillis) ? d.lastSeen.toMillis() : Date.now();
      if (ch.type === 'removed') {
        delete fsSeen[pid]; delete fsJoinedAt[pid];
        onPeerLeft(pid);
        if (pid === currentHostId) fsMaybeElectHost();
        return;
      }
      fsSeen[pid] = seen;
      addParticipant(pid, d.name, d.uid, d.photo, d.role || 'speaker', !!d.handRaised);
      /* 30 Nov 2026 audit: participant doc ka isHost flag host ki source
         of truth NAHI hai — koi bhi apni doc mein isHost=true likh sakta
         tha aur Seat 1 + crown chura sakta tha. Sirf room doc ka hostPid
         host batata hai (upar room-doc listener). */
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
      fsSendTo(pid, { type: 'hello', name: myName, uid: myUid, username: myUsername, photo: myPhoto, role: myRole });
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
        if (!fsUseOldShape) upd.coHostPid = '';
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
        if (!fsUseOldShape) upd2.coHostPid = '';
        if (wasLocked) upd2.locked = false;
        tx.update(roomRef, upd2);
        tx.update(selfRef, { isHost: true });
      });
    });
  }).then(function () {
    isHost = true;
    currentHostId = fsMyPid;
    coHostPid = ''; // naya host, co-host dobara chuna jayega
    var badge = $('host-badge');
    if (badge) badge.classList.remove('hidden');
    refreshHostButtons();
    reassignSeats();
    Object.keys(participants).forEach(function (pid) {
      if (pid !== fsMyPid) maybeConnectTo(pid);
    });
    broadcast({ type: 'new-host', hostId: currentHostId });
    /* new-host PEHLE (upar wala guard room-lock ko purane host se hi
       maanta hai) — Firestore mode mein room doc bhi sync karta hai. */
    if (wasLocked) {
      roomLocked = false;
      var lockBtn = $('btn-lock');
      if (lockBtn) lockBtn.textContent = 'Room Lock Karo';
      updateLockBadge();
      broadcast({ type: 'room-lock', locked: false });
    }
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
  var cb = $('cohost-badge');
  if (cb) cb.classList.toggle('hidden', !amCoHost());
  applyRoomTheme();
  showScreen('room');
  /* 30 Nov 2026 audit: room khulte hi page upar scroll karo — landing par
     user Room Banao card tak neeche scroll kar ke aata hai; room khulne par
     wahi scroll position rehti thi aur room header (lock button samet)
     fold se bahar chala jata tha (~106px upar). */
  try { window.scrollTo(0, 0); } catch (e) { /* ignore */ }
  addParticipant(myPeerId, myName, myUid, myPhoto, myRole, false);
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
  /* Naya room — games ka purana state saaf karo + history mein save karo. */
  currentPoll = null; currentQuiz = null; currentPK = null;
  if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
  if (quizTimer) { clearTimeout(quizTimer); quizTimer = null; }
  if (pkTimer) { clearTimeout(pkTimer); pkTimer = null; }
  var pc = $('poll-composer'); if (pc) pc.classList.add('hidden');
  var kc = $('pk-composer'); if (kc) kc.classList.add('hidden');
  saveRoomToHistory(roomCode, topic);
  /* Call ke liye banaya gaya room ho to caller ko code de do. */
  if (pendingCallResolve) {
    var r = pendingCallResolve;
    pendingCallResolve = null; pendingCallReject = null;
    myCallCode = roomCode;
    r(roomCode);
  }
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
  if (!canModerate() || peerId === myPeerId) return;
  broadcast({ type: 'host-mute', peerId: peerId });
  setRoomStatus((participants[peerId] ? participants[peerId].name : 'User') + ' ka mic band kar diya.');
}

function hostKick(peerId) {
  if (!canModerate() || peerId === myPeerId) return;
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
  myRole = 'speaker'; // host hamesha speaker hota hai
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
  /* Listener join (SUGO style): bina mic ke, sirf suno — mic ki
     permission hi nahi maangi jati, haath utha kar seat maang sakte ho. */
  var listenOnly = !!($('join-listen-only') && $('join-listen-only').checked);
  myRole = listenOnly ? 'listener' : 'speaker';
  localStorage.setItem('minsonia-name', myName);
  setActionBusy('join', true);
  showActionBanner('Room dhoond rahe hain…', 'progress', false);

  var afterMic = function () {
    isHost = false;
    /* Pehle Firestore signalling try karo; na chale to PeerJS fallback. */
    fsProbe().then(function (mode) {
      if (mode === 'ok') { fsJoinRoom(); return; }
      if (!peerJsReady()) { stopLocalStream(); return; }
      tryJoinPeer();
    });
  };
  if (listenOnly) {
    localStream = null;
    afterMic();
    return;
  }
  getMicWithTimeout().then(function (stream) {
    localStream = stream;
    afterMic();
  }).catch(function (err) {
    roomActionFailed('join', micErrorMessage(err));
  });
}

/* Call ke liye room banao (firebase-app.js se): topic "📞 Call — naam",
   code milte hi Promise resolve — caller phir DM se invite bhejta hai. */
function startOutgoingCall(calleeName, calleeUid) {
  return new Promise(function (resolve, reject) {
    pendingCallResolve = resolve;
    pendingCallReject = reject;
    myCallPeerUid = calleeUid || '';
    readIdentityFromBridge();
    var me = (window.MinSoniaFB && window.MinSoniaFB.user && window.MinSoniaFB.user.displayName) || myName || 'Mehman';
    var cn = $('create-name'); if (cn) cn.value = me;
    var ct = $('create-topic'); if (ct) ct.value = '📞 Call — ' + (calleeName || 'Dost');
    selectedTheme = 'chai';
    createRoom();
  });
}

function joinRoomByCode(code) {
  var el = $('join-code');
  if (el) el.value = code;
  joinRoom();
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
  /* 30 Nov 2026 audit: 'bye' broadcast signalMode=null karne KE BAAD hota
     tha — Firestore mode mein broadcast tab PeerJS path leta tha (koi
     connection nahi) aur 'bye' kabhi kisi ko nahi milta tha. Pehle
     broadcast karo, phir state saaf karo. */
  broadcast({ type: 'bye' });
  /* Outgoing call thi to dost ko batao ke call khatam (DM se). */
  if (myCallCode) {
    var fb = (typeof window !== 'undefined') ? window.MinSoniaFB : null;
    if (fb && fb.notifyCallEnded) fb.notifyCallEnded(myCallCode, myCallPeerUid);
    myCallCode = ''; myCallPeerUid = '';
  }
  /* Firestore mode mein pehle apni participant doc mitao — warna baaki
     logon ko 60s tak lagega ke tum abhi room mein ho. */
  if (signalMode === 'firestore') fsLeaveCleanup();
  signalMode = null;
  if (peerRetryTimer) { clearTimeout(peerRetryTimer); peerRetryTimer = null; }
  peerRetryToken++; /* pending retry radd — leave ke baad naya Peer na bane */
  if (joinWatchdog) { clearTimeout(joinWatchdog); joinWatchdog = null; }
  if (pointsTimer) { clearInterval(pointsTimer); pointsTimer = null; }
  if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
  if (quizTimer) { clearTimeout(quizTimer); quizTimer = null; }
  if (pkTimer) { clearTimeout(pkTimer); pkTimer = null; }
  currentPoll = null; currentQuiz = null; currentPK = null;
  if (pendingCallReject) { var rj = pendingCallReject; pendingCallResolve = null; pendingCallReject = null; rj(new Error('left')); }
  hideActionBanner();
  resetActionButtons();
  try {
    if (localStream) localStream.getTracks().forEach(function (t) { t.stop(); });
  } catch (e) { /* ignore */ }
  try { if (peer) peer.destroy(); } catch (e) { /* ignore */ }
  try { if (hostPeer) hostPeer.destroy(); } catch (e) { /* ignore */ }
  peer = null;
  hostPeer = null;
  hostConn = null;
  currentHostId = '';
  coHostPid = '';
  myRole = 'speaker';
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
  var lrow = $('listeners-row');
  if (lrow) lrow.innerHTML = '';
  var lblock = $('listeners-block');
  if (lblock) lblock.classList.add('hidden');
  var lbar = $('listener-bar');
  if (lbar) lbar.classList.add('hidden');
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
  if (myRole === 'listener') {
    setRoomStatus('Tum listener ho — mic band hai. Bolne ke liye 🙋 Haath Uthao dabao, host seat dega to mic chalu hoga.');
    return;
  }
  if (!localStream) {
    setRoomStatus('Mic abhi nahi mila — room dobara join karo.');
    return;
  }
  muted = !muted;
  localStream.getAudioTracks().forEach(function (t) { t.enabled = !muted; });
  setMuteBtn();
  var myTile = tiles[myPeerId];
  if (myTile) {
    var state = myTile.querySelector('.pstate');
    if (state) state.textContent = muted ? 'Mic band hai' : 'Bol rahe ho';
  }
  setRoomStatus(muted ? 'Mic band kar diya.' : 'Mic chalu hai — bol rahe ho.');
}

function sendChat() {
  var input = $('chat-input');
  var text = (input.value || '').trim();
  if (!text || !roomJoined()) return;
  /* Saaf Baat filter — gaali par message bhejo hi mat, saaf wajah batao. */
  var u = (typeof window !== 'undefined') ? window.MinSoniaUtils : null;
  if (u && u.containsBadWords && u.containsBadWords(text)) {
    setRoomStatus('Ye lafz yahan nahi chalte — dobara saaf lafzon mein likho.');
    return;
  }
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
      if (btn) {
        var act = btn.getAttribute('data-host-act');
        var pid = btn.getAttribute('data-peer');
        if (act === 'mute') hostMute(pid);
        else if (act === 'kick') hostKick(pid);
        else if (act === 'report') openReportModal(pid);
        else if (act === 'cohost') setCoHost(pid);
        else if (act === 'uncohost') setCoHost('');
        else if (act === 'block') blockPeer(pid);
        return;
      }
      /* Tile par tap — actions kholo/band karo (30 Nov 2026: pehle actions
         hamesha dikhte the 26px par — bahut chhote; ab tap par khulte hain
         aur 38px ke hote hain). */
      var tile = e.target.closest('.tile.seat');
      if (tile && tile.dataset.peerId && tile.dataset.peerId !== myPeerId) {
        document.querySelectorAll('.tile.expanded').forEach(function (t) {
          if (t !== tile) t.classList.remove('expanded');
        });
        tile.classList.toggle('expanded');
      }
    });
    /* Listeners row — "Seat do" / Nikaalo (delegation). */
    var listenersRow = $('listeners-row');
    if (listenersRow) listenersRow.addEventListener('click', function (e) {
      var grant = e.target.closest('button[data-grant-seat]');
      if (grant) { grantSeat(grant.getAttribute('data-grant-seat')); return; }
      var btn = e.target.closest('button[data-host-act]');
      if (btn && btn.getAttribute('data-host-act') === 'kick') hostKick(btn.getAttribute('data-peer'));
    });
    /* Mere Rooms — dobara join / favourite (delegation). */
    var myRoomsList = $('my-rooms-list');
    if (myRoomsList) myRoomsList.addEventListener('click', function (e) {
      var rj = e.target.closest('button[data-rejoin]');
      if (rj) {
        var code = rj.getAttribute('data-rejoin');
        var jc = $('join-code');
        if (jc) jc.value = code;
        joinRoom();
        return;
      }
      var fv = e.target.closest('button[data-fav]');
      if (fv) toggleRoomFav(fv.getAttribute('data-fav'));
    });
    /* Listener bar — haath uthao. */
    var raiseBtn = $('btn-raise-hand');
    if (raiseBtn) raiseBtn.addEventListener('click', raiseHand);
    /* Fun row — Sawaal / Gaana / Poll / Quiz / PK. */
    var ibBtn = $('btn-icebreaker');
    if (ibBtn) ibBtn.addEventListener('click', sendIcebreaker);
    var muBtn = $('btn-music');
    if (muBtn) muBtn.addEventListener('click', sendMusicLink);
    var pollBtn = $('btn-poll');
    if (pollBtn) pollBtn.addEventListener('click', function () {
      var comp = $('poll-composer');
      if (comp) comp.classList.toggle('hidden');
      var kc = $('pk-composer');
      if (kc) kc.classList.add('hidden');
    });
    var pollStart = $('btn-poll-start');
    if (pollStart) pollStart.addEventListener('click', startPoll);
    var quizBtn = $('btn-quiz');
    if (quizBtn) quizBtn.addEventListener('click', function () {
      if (!isHost) return;
      if (currentQuiz) { setRoomStatus('Quiz pehle se chal raha hai.'); return; }
      startQuiz();
    });
    var pkBtn = $('btn-pk');
    if (pkBtn) pkBtn.addEventListener('click', function () {
      var comp = $('pk-composer');
      if (!comp) return;
      comp.classList.toggle('hidden');
      var pc2 = $('poll-composer');
      if (pc2) pc2.classList.add('hidden');
      if (!comp.classList.contains('hidden')) {
        /* PK ke liye 2 speakers chuno — select bharo. */
        var speakers = Object.keys(participants).filter(function (id) { return participants[id].role !== 'listener'; });
        var opts = speakers.map(function (id) {
          return '<option value="' + escapeHtml(id) + '">' + escapeHtml(participants[id].name) + '</option>';
        }).join('');
        var sa = $('pk-a'), sb = $('pk-b');
        if (sa) sa.innerHTML = opts;
        if (sb) sb.innerHTML = opts;
        if (sb && speakers.length > 1) sb.value = speakers[1];
      }
    });
    var pkStart = $('btn-pk-start');
    if (pkStart) pkStart.addEventListener('click', startPK);
    /* Game cards — poll / quiz / PK vote buttons (delegation). */
    var chatBox2 = $('chat-messages');
    if (chatBox2) chatBox2.addEventListener('click', function (e) {
      var po = e.target.closest('button[data-poll-opt]');
      if (po) { votePoll(parseInt(po.getAttribute('data-poll-opt'), 10)); return; }
      var qo = e.target.closest('button[data-quiz-opt]');
      if (qo) { answerQuiz(parseInt(qo.getAttribute('data-quiz-opt'), 10)); return; }
      var pk = e.target.closest('button[data-pk-side]');
      if (pk) { votePK(pk.getAttribute('data-pk-side')); return; }
    });
    /* Internet band/chalu — room mein saaf batao. */
    window.addEventListener('offline', function () {
      if (roomJoined()) setRoomStatus('Internet band hai — awaz ruk sakti hai. Connect hote hi theek ho jayegi.');
    });
    window.addEventListener('online', function () {
      if (roomJoined()) setRoomStatus('Internet wapas aa gaya.');
    });
    renderMyRooms();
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
    get myRole() { return myRole; },
    get coHostPid() { return coHostPid; },
    get currentPoll() { return currentPoll; },
    get currentQuiz() { return currentQuiz; },
    get currentPK() { return currentPK; },
    get roomLocked() { return roomLocked; },
    fsProbe: fsProbe,
    fsCreateRoom: fsCreateRoom,
    fsJoinRoom: fsJoinRoom,
    fsConnectTo: fsConnectTo,
    fsClaimHost: fsClaimHost,
    fsTeardown: fsTeardown,
    leaveRoom: leaveRoom,
    grantSeat: grantSeat,
    raiseHand: raiseHand,
    setCoHost: setCoHost,
    startPoll: startPoll,
    startQuiz: startQuiz,
    startPK: startPK,
    votePoll: votePoll,
    votePK: votePK,
    endPoll: endPoll,
    endQuiz: endQuiz,
    endPK: endPK,
    sendIcebreaker: sendIcebreaker,
    renderMyRooms: renderMyRooms,
    loadRoomHistory: loadRoomHistory,
    toggleRoomFav: toggleRoomFav
  };
  /* firebase-app.js (calls) ke liye bridge. */
  window.MinSoniaApp = {
    joinRoomByCode: joinRoomByCode,
    startOutgoingCall: startOutgoingCall,
    get roomCode() { return roomCode; },
    get inRoom() { return !!roomCode; }
  };
}
