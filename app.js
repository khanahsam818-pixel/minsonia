/* ============================================================================
   MinSonia — clean voice rooms for friends & community
   ----------------------------------------------------------------------------
   HOW IT WORKS (no server of our own, 100% free):
   - Signalling goes through the free PeerJS cloud (0.peerjs.com).
   - PeerJS library is SELF-HOSTED (peerjs.min.js, v1.5.4) — voice
     rooms do not depend on a third-party CDN loading fast.
   - Voice is WebRTC mesh audio: every peer streams its mic directly to every
     other peer. Best for small rooms (4-8 people).
   - Discovery: the room creator's Peer ID IS the host ID
     ("minsonia-<CODE>-host"). A joiner first connects to the host, the host
     shares the participant list, and then everyone connects peer-to-peer.
   - If the host leaves, the remaining peers elect a new host: the first one
     to successfully claim the host Peer ID becomes the new host (others get
     an "unavailable-id" error and simply connect to the new host instead).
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
     the PeerJS data connection), lock the room (friends-only join), and any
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
function setRoomStatus(msg) { $('room-status').textContent = msg || ''; }

function setButtonsDisabled(disabled) {
  ['btn-create', 'btn-join'].forEach(function (id) { $(id).disabled = disabled; });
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

function addTile(peerId, name, isMe) {
  if (tiles[peerId]) return tiles[peerId];
  var tile = document.createElement('div');
  tile.className = 'tile' + (isMe ? ' me' : '');
  tile.dataset.peerId = peerId;
  tile.innerHTML =
    '<div class="avatar">' + escapeHtml(avatarLetter(name)) + '</div>' +
    '<div class="pname">' + escapeHtml(name) + (isMe ? ' (Tum)' : '') + '</div>' +
    '<div class="pstate">' + (isMe ? (muted ? 'Mic band hai' : 'Bol rahe ho') : 'Connected') + '</div>' +
    '<div class="vol-wrap"><div class="vol"></div></div>';
  $('participants').appendChild(tile);
  tiles[peerId] = tile;
  if (isHost && !isMe) addHostButtons(tile, peerId);
  return tile;
}

/* Host ke buttons — sirf host ko, sirf doosron ke tiles par. */
function hostActionsHtml(peerId) {
  return '<div class="tile-actions">' +
    '<button class="btn tiny" data-host-act="mute" data-peer="' + escapeHtml(peerId) + '">Mute</button>' +
    '<button class="btn tiny ghost" data-host-act="kick" data-peer="' + escapeHtml(peerId) + '">Nikaalo</button>' +
    '<button class="btn tiny danger" data-host-act="report" data-peer="' + escapeHtml(peerId) + '">Report</button>' +
    '</div>';
}

function addHostButtons(tile, peerId) {
  if (tile.querySelector('.tile-actions')) return;
  tile.insertAdjacentHTML('beforeend', hostActionsHtml(peerId));
}

/* Host bante hi (ya room khulte hi) buttons + lock button refresh karo. */
function refreshHostButtons() {
  Object.keys(tiles).forEach(function (pid) {
    var tile = tiles[pid];
    if (!tile) return;
    var existing = tile.querySelector('.tile-actions');
    if (existing) existing.remove();
    if (isHost && pid !== myPeerId) addHostButtons(tile, pid);
  });
  var lockBtn = $('btn-lock');
  if (lockBtn) lockBtn.classList.toggle('hidden', !isHost);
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

function addParticipant(peerId, name, uid) {
  participants[peerId] = { id: peerId, name: name, uid: uid || '' };
  addTile(peerId, name, peerId === myPeerId);
}

function removeParticipant(peerId) {
  delete participants[peerId];
  delete connections[peerId];
  removeTile(peerId);
}

/* ---------------- Chat UI ---------------- */

function addChatMessage(name, text, mine) {
  var box = $('chat-messages');
  var div = document.createElement('div');
  div.className = 'chat-msg';
  var time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  div.innerHTML =
    '<span class="ctime">' + time + '</span>' +
    '<span class="cname">' + escapeHtml(name) + '</span>' +
    '<span>' + escapeHtml(text) + '</span>';
  box.appendChild(div);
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
      setLandingStatus('Room nahi mila — code dobara check karo.');
      setRoomStatus('Host se connect nahi ho saka. Code check karo ya room dobara banao.');
      setButtonsDisabled(false);
    } else if (err && err.type === 'unavailable-id') {
      /* Only relevant when claiming the host ID during migration: someone
         else became host first. The caller handles reconnecting. */
    } else if (err) {
      setRoomStatus('Connection masla: ' + (err.type || 'unknown'));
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
  addParticipant(conn.peer, name, uid);
  try { conn.send({ type: 'welcome', peers: Object.values(participants) }); } catch (e) { /* ignore */ }
  broadcast({ type: 'peer-joined', peer: { id: conn.peer, name: name, uid: uid } });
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
    (msg.peers || []).forEach(function (p) {
      if (p.id === myPeerId) return;
      addParticipant(p.id, p.name, p.uid);
      maybeConnectTo(p.id);
    });
    setRoomStatus('Room mein aa gaye — ' + Object.keys(participants).length + ' log hain.');
  } else if (msg.type === 'peer-joined') {
    addParticipant(msg.peer.id, msg.peer.name, msg.peer.uid);
    maybeConnectTo(msg.peer.id);
    setRoomStatus(msg.peer.name + ' room mein aa gaya — ' + Object.keys(participants).length + ' log hain.');
  } else if (msg.type === 'peer-left') {
    removeParticipant(msg.peerId);
    setRoomStatus(Object.keys(participants).length + ' log room mein hain.');
  } else if (msg.type === 'chat') {
    addChatMessage(msg.name, msg.text);
  } else if (msg.type === 'new-host') {
    currentHostId = msg.hostId;
    connectToHost();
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
    setRoomStatus(msg.locked
      ? 'Host ne room lock kar diya — ab sirf friends join kar sakte hain.'
      : 'Host ne room unlock kar diya.');
  }
}

/* Only the lexicographically-greater peer initiates (data + media). */
function maybeConnectTo(peerId) {
  if (peerId === myPeerId) return;
  if (myPeerId > peerId) {
    connectData(peerId);
    callPeer(peerId);
  }
}

function connectData(peerId) {
  if (!peer || connections[peerId]) return;
  var conn = peer.connect(peerId, { reliable: true });
  wireDataConnection(conn, false);
}

function callPeer(peerId) {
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
  Object.keys(connections).forEach(function (id) {
    var conn = connections[id];
    if (conn && conn.open) {
      try { conn.send(msg); } catch (e) { /* ignore */ }
    }
  });
}

/* ---------------- Host discovery + migration ---------------- */

function connectToHost() {
  if (!peer || !currentHostId || currentHostId === myPeerId) return;
  var conn = peer.connect(currentHostId, { reliable: true });
  wireDataConnection(conn, false);
  conn.on('open', function () {
    hostConn = conn;
    conn.send({ type: 'hello', name: myName, uid: myUid, username: myUsername });
  });
}

/* The host left. Wait a short random delay, then try to claim the host ID.
   Whoever claims it first becomes the new host; the rest get
   "unavailable-id" and connect to the new host instead. */
function onHostLost() {
  if (isHost || !roomCode || !peer) return;
  setRoomStatus('Host chala gaya — naya host chuna ja raha hai…');
  var delay = 400 + Math.random() * 1200;
  setTimeout(function () {
    if (isHost || !roomCode || !peer) return;
    tryClaimHost();
  }, delay);
}

function tryClaimHost() {
  var hp = new Peer(hostPeerId(roomCode));
  hp.on('open', function () {
    hostPeer = hp;
    isHost = true;
    currentHostId = hostPeerId(roomCode);
    setupHostPeer(hp);
    $('host-badge').classList.remove('hidden');
    refreshHostButtons();
    broadcast({ type: 'new-host', hostId: currentHostId });
    setRoomStatus('Tum ab host ho — naye log tumse connect honge.');
  });
  hp.on('error', function (err) {
    if (err && err.type === 'unavailable-id') {
      try { hp.destroy(); } catch (e) { /* ignore */ }
      connectToHost(); // someone else is host now
    }
  });
}

/* ---------------- Room lifecycle ---------------- */

function getMic() {
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: false
  });
}

function enterRoomUI() {
  $('room-topic').textContent = topic || 'MinSonia Room';
  $('room-code').textContent = roomCode;
  $('host-badge').classList.toggle('hidden', !isHost);
  showScreen('room');
  addParticipant(myPeerId, myName, myUid);
  var myTile = tiles[myPeerId];
  if (myTile && localStream) attachAnalyser(myPeerId, localStream, myTile);
  refreshHostButtons();
  var url = location.pathname + '?room=' + roomCode;
  history.replaceState(null, '', url);
}

/* ---------------- Host controls (Phase 1a) ---------------- */

function readIdentityFromBridge() {
  var fb = (typeof window !== 'undefined') ? window.MinSoniaFB : null;
  myUid = (fb && fb.user) ? fb.user.uid : '';
  myUsername = (fb && fb.user) ? fb.user.username : '';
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
  setRoomStatus(name + ' ko room se nikaal diya.');
}

function forceMuteByHost() {
  if (!localStream || muted) return;
  muted = true;
  localStream.getAudioTracks().forEach(function (t) { t.enabled = false; });
  var btn = $('btn-mute');
  if (btn) { btn.textContent = 'Mic Chalu Karo'; btn.classList.add('muted-state'); }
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
  updateLockBadge();
  var btn = $('btn-lock');
  if (btn) btn.textContent = roomLocked ? 'Room Unlock Karo' : 'Room Lock Karo';
  setRoomStatus(roomLocked
    ? 'Room lock ho gaya — ab sirf tumhare friends join kar sakte hain.'
    : 'Room unlock ho gaya.');
}

function openReportModal(peerId) {
  var p = participants[peerId] || {};
  reportTarget = { peerId: peerId, uid: p.uid || '', name: p.name || 'User' };
  var fb = (typeof window !== 'undefined') ? window.MinSoniaFB : null;
  if (!fb || !fb.user) {
    setRoomStatus('Report karne ke liye pehle login karo (Dost tab se).');
    return;
  }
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

function peerJsReady() {
  if (typeof Peer !== 'undefined') return true;
  setLandingStatus('Voice system load nahi hua — page dobara kholo (internet slow ho sakta hai).');
  setButtonsDisabled(false);
  return false;
}

function createRoom() {
  if (!peerJsReady()) return;
  myName = sanitizeName($('create-name').value) || 'Mehman';
  readIdentityFromBridge();
  if (myUid) myName = (window.MinSoniaFB.user.displayName || myName);
  topic = ($('create-topic').value || '').trim() || 'MinSonia Room';
  roomCode = generateRoomCode();
  localStorage.setItem('minsonia-name', myName);
  setLandingStatus('Mic ki permission de rahe hain…');
  setButtonsDisabled(true);

  getMic().then(function (stream) {
    localStream = stream;
    isHost = true;
    myPeerId = hostPeerId(roomCode);
    currentHostId = myPeerId;
    peer = new Peer(myPeerId);
    setupPeer(peer, false);
    peer.on('open', function () {
      setButtonsDisabled(false);
      setRoomStatus('Room ban gaya — link copy kar ke doston ko bhejo.');
      enterRoomUI();
    });
  }).catch(function (err) {
    setButtonsDisabled(false);
    setLandingStatus('Mic nahi mila: ' + (err && err.name === 'NotAllowedError'
      ? 'browser mein mic ki permission allow karo.'
      : 'mic check karo aur dobara try karo.'));
  });
}

function joinRoom() {
  if (!peerJsReady()) return;
  myName = sanitizeName($('join-name').value) || 'Mehman';
  readIdentityFromBridge();
  if (myUid) myName = (window.MinSoniaFB.user.displayName || myName);
  var code = ($('join-code').value || '').trim().toUpperCase();
  if (!isValidRoomCode(code)) {
    setLandingStatus('Sahi room code likho — jaise MEHFIL-1234.');
    return;
  }
  roomCode = code;
  topic = 'MinSonia Room';
  localStorage.setItem('minsonia-name', myName);
  setLandingStatus('Room dhoond rahe hain…');
  setButtonsDisabled(true);

  getMic().then(function (stream) {
    localStream = stream;
    isHost = false;
    myPeerId = makePeerId(roomCode);
    currentHostId = hostPeerId(roomCode);
    peer = new Peer(myPeerId);
    setupPeer(peer, false);
    peer.on('open', function () {
      connectToHost();
      setButtonsDisabled(false);
      enterRoomUI();
      setRoomStatus('Host se connect ho rahe hain…');
    });
  }).catch(function (err) {
    setButtonsDisabled(false);
    setLandingStatus('Mic nahi mila: ' + (err && err.name === 'NotAllowedError'
      ? 'browser mein mic ki permission allow karo.'
      : 'mic check karo aur dobara try karo.'));
  });
}

function leaveRoom(notice) {
  broadcast({ type: 'bye' });
  try {
    if (localStream) localStream.getTracks().forEach(function (t) { t.stop(); });
  } catch (e) { /* ignore */ }
  try { if (peer) peer.destroy(); } catch (e) { /* ignore */ }
  try { if (hostPeer) hostPeer.destroy(); } catch (e) { /* ignore */ }
  peer = null;
  hostPeer = null;
  isHost = false;
  roomCode = '';
  roomLocked = false;
  reportTarget = null;
  localStream = null;
  muted = false;
  connections = {};
  participants = {};
  remoteStreams = {};
  tiles = {};
  analysers = {};
  $('participants').innerHTML = '';
  $('chat-messages').innerHTML = '';
  closeReportModal();
  history.replaceState(null, '', location.pathname);
  showScreen('landing');
  setLandingStatus(notice || '');
}

/* ---------------- Controls ---------------- */

function toggleMute() {
  if (!localStream) return;
  muted = !muted;
  localStream.getAudioTracks().forEach(function (t) { t.enabled = !muted; });
  var btn = $('btn-mute');
  btn.textContent = muted ? 'Mic Chalu Karo' : 'Mic Band Karo';
  btn.classList.toggle('muted-state', muted);
  var myTile = tiles[myPeerId];
  if (myTile) {
    var state = myTile.querySelector('.pstate');
    if (state) state.textContent = muted ? 'Mic band hai' : 'Bol rahe ho';
  }
}

function sendChat() {
  var input = $('chat-input');
  var text = (input.value || '').trim();
  if (!text || !peer) return;
  addChatMessage(myName + ' (Tum)', text, true);
  broadcast({ type: 'chat', name: myName, text: text });
  input.value = '';
  input.focus();
}

function copyInviteLink() {
  var url = location.origin + location.pathname + '?room=' + roomCode;
  function done() { setRoomStatus('Link copy ho gaya — WhatsApp par doston ko bhej do.'); }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(done).catch(function () { fallbackCopy(url); done(); });
  } else {
    fallbackCopy(url);
    done();
  }
}

function fallbackCopy(text) {
  var ta = document.createElement('textarea');
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); } catch (e) { /* ignore */ }
  ta.remove();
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
    /* Host action buttons on participant tiles (event delegation). */
    $('participants').addEventListener('click', function (e) {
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
      this.textContent = panel.classList.contains('hidden') ? 'Chat Dikhao' : 'Chat Chhupao';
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
      if (peer) { e.preventDefault(); e.returnValue = ''; }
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
