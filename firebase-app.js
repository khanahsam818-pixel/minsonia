/* ============================================================================
   MinSonia — Phase 1a: Accounts + Friends + 1-to-1 Chat + Reports
   ----------------------------------------------------------------------------
   - Firebase (Spark free tier) — Auth + Firestore, CDN se ES modules.
   - Agar firebase-config.js mein abhi placeholder values hain, to ye file
     kuch initialize nahi karti: sirf friendly setup message dikhati hai aur
     guest voice rooms (app.js) waise hi chalte rehte hain.
   - Rooms ke liye bridge: window.MinSoniaFB — app.js is se poochhta hai:
     user ka uid, friends set, blocked set, aur reportUser().
   ========================================================================== */

'use strict';

var FB_VERSION = '10.12.2';
var FB_BASE = 'https://www.gstatic.com/firebasejs/' + FB_VERSION + '/';

var U = (typeof window !== 'undefined' && window.MinSoniaUtils) || null;

/* Bridge — app.js (rooms) ke liye. Pehle se bana do taaki app.js kabhi
   undefined na dekhe, chahe Firebase configure ho ya na ho. */
window.MinSoniaFB = window.MinSoniaFB || {
  configured: false,
  user: null,              // { uid, email, displayName, username } ya null
  friends: new Set(),      // friend uids (cache)
  blocked: new Set(),      // blocked uids (cache)
  fs: null,                // Firestore API (load hone par bharta hai — rooms signalling)
  isFriend: function (uid) { return !!uid && this.friends.has(uid); },
  isBlocked: function (uid) { return !!uid && this.blocked.has(uid); },
  reportUser: function () { return Promise.reject(new Error('Firebase setup baqi hai.')); }
};
var FB = window.MinSoniaFB;

/* ---------------- Firebase handles (config hone par bhare jate hain) ------- */
var fbApp = null, fbAuth = null, fbDb = null;
var F = null; // imported firebase functions (auth + firestore)
var unsubscribers = [];
var currentProfile = null;   // users/{uid} doc
var friendsCache = {};        // uid -> { username, displayName, lastSeen }
var chatsCache = {};          // chatId -> { participants, lastMessage, ... }
var activeChatId = null;
var activeChatOtherUid = ''; // DM report ke liye — kis se chat ho rahi hai
var activeChatUnsub = null;
var heartbeatTimer = null;

function $(id) { return document.getElementById(id); }
function esc(s) { return U ? U.escapeHtml(s) : String(s).replace(/[<>&"']/g, ''); }
function setStatus(msg, isError) { var el = $('auth-status'); if (el) { el.textContent = msg || ''; el.classList.toggle('error', !!isError); } }
function setFriendsStatus(msg) { var el = $('friends-status'); if (el) el.textContent = msg || ''; }
function setChatStatus(msg) { var el = $('chats-status'); if (el) el.textContent = msg || ''; }

/* ---------------- Setup notice (config na ho to) --------------------------- */
/* Auth bar ki 3 states — style.display se chalti hain, sirf CSS .hidden
   class par bharosa nahi (slow connection par CSS late aaye to dono buttons
   ek saath dikh sakte hain). States: 'loading' | 'signed-out' | 'signed-in'. */
function setAuthBarState(state) {
  var loading = $('auth-bar-loading');
  var out = $('auth-bar-signed-out');
  var inn = $('auth-bar-signed-in');
  if (loading) loading.style.display = (state === 'loading') ? '' : 'none';
  /* FIX 29 Nov 2026: 'loading' mein bhi Login button dikhao — user auth
     screen khol sake bina SDK ka wait kiye (SUGO rule: entry kabhi slow
     dependency par na ruke). Submit handler pehle se batata hai ke accounts
     load ho rahe hain; dono buttons ek saath kabhi nahi dikhte. */
  if (out) out.style.display = (state === 'signed-out' || state === 'loading') ? '' : 'none';
  if (inn) inn.style.display = (state === 'signed-in') ? '' : 'none';
}

/* "Setup baqi hai" sirf tab dikhao jab config check CHAL chuka ho aur FAIL
   hua ho — check se pehle ya load hote waqt kabhi nahi. */
function showSetupNotice() {
  var els = document.querySelectorAll('.needs-firebase');
  els.forEach(function (el) { el.classList.remove('hidden'); });
  var notice = $('firebase-setup-notice');
  if (notice) notice.style.display = 'block';
  /* Guest mode: auth bar poori chhupao (koi button nahi, koi loading nahi). */
  setAuthBarState('none');
  setStatus('Accounts abhi band hain — guest rooms phir bhi chalenge.');
}

function hideSetupNotice() {
  var els = document.querySelectorAll('.needs-firebase');
  els.forEach(function (el) { el.classList.add('hidden'); });
  var notice = $('firebase-setup-notice');
  if (notice) notice.style.display = 'none';
  /* Config theek hai — auth state ka wait karo, loading dikhao. */
  setAuthBarState('loading');
}

function showLoadError() {
  var notice = $('firebase-setup-notice');
  if (notice) notice.style.display = 'none';
  var err = $('firebase-load-error');
  if (err) err.style.display = 'flex';
  setAuthBarState('none');
}

function hideLoadError() {
  var err = $('firebase-load-error');
  if (err) err.style.display = 'none';
  setAuthBarState('loading');
}

/* ---------------- Firebase load (sirf config hone par) --------------------- */
async function loadFirebase() {
  var cfgOk = (typeof minsoniaFirebaseConfigured === 'function')
    ? minsoniaFirebaseConfigured()
    : false;
  if (!cfgOk) { showSetupNotice(); return false; }
  try {
    /* FIX 29 Nov 2026: SDK import par 20 second ka timeout — slow net par
       import hamesha ke liye atak sakta tha aur user ko lagta tha button
       kaam hi nahi kar raha. Timeout par retry banner aata hai. */
    var load = (async function () {
      var appMod = await import(FB_BASE + 'firebase-app.js');
      var authMod = await import(FB_BASE + 'firebase-auth.js');
      var fsMod = await import(FB_BASE + 'firebase-firestore.js');
      return { appMod: appMod, authMod: authMod, fsMod: fsMod };
    })();
    load.catch(function () { /* timeout ke baad ka late fail ignore karo */ });
    var timeout = new Promise(function (_, reject) {
      setTimeout(function () { reject(new Error('SDK_TIMEOUT')); }, 20000);
    });
    var mods = await Promise.race([load, timeout]);
    var appMod = mods.appMod;
    var authMod = mods.authMod;
    var fsMod = mods.fsMod;
    F = {
      initializeApp: appMod.initializeApp,
      getAuth: authMod.getAuth,
      setPersistence: authMod.setPersistence,
      browserLocalPersistence: authMod.browserLocalPersistence,
      onAuthStateChanged: authMod.onAuthStateChanged,
      createUserWithEmailAndPassword: authMod.createUserWithEmailAndPassword,
      signInWithEmailAndPassword: authMod.signInWithEmailAndPassword,
      signInWithPopup: authMod.signInWithPopup,
      GoogleAuthProvider: authMod.GoogleAuthProvider,
      updateProfile: authMod.updateProfile,
      sendPasswordResetEmail: authMod.sendPasswordResetEmail,
      signOut: authMod.signOut,
      getFirestore: fsMod.getFirestore,
      collection: fsMod.collection,
      doc: fsMod.doc,
      getDoc: fsMod.getDoc,
      setDoc: fsMod.setDoc,
      addDoc: fsMod.addDoc,
      updateDoc: fsMod.updateDoc,
      deleteDoc: fsMod.deleteDoc,
      query: fsMod.query,
      where: fsMod.where,
      orderBy: fsMod.orderBy,
      limit: fsMod.limit,
      onSnapshot: fsMod.onSnapshot,
      serverTimestamp: fsMod.serverTimestamp,
      arrayUnion: fsMod.arrayUnion,
      runTransaction: fsMod.runTransaction
    };
    fbApp = F.initializeApp(window.MINISONIA_FIREBASE_CONFIG);
    fbAuth = F.getAuth(fbApp);
    fbDb = F.getFirestore(fbApp);
    /* Rooms (app.js) ke liye Firestore API — Firestore signalling (voice)
       is se chalta hai. SDK load na ho to fs null rehta hai aur rooms
       PeerJS fallback par chalte hain. */
    FB.fs = {
      db: fbDb,
      collection: F.collection, doc: F.doc, getDoc: F.getDoc,
      setDoc: F.setDoc, addDoc: F.addDoc, updateDoc: F.updateDoc,
      deleteDoc: F.deleteDoc, query: F.query, where: F.where,
      orderBy: F.orderBy, limit: F.limit, onSnapshot: F.onSnapshot,
      serverTimestamp: F.serverTimestamp, runTransaction: F.runTransaction
    };
    await F.setPersistence(fbAuth, F.browserLocalPersistence);
    FB.configured = true;
    hideSetupNotice();
    return true;
  } catch (e) {
    /* SDK load nahi hua (slow/offline CDN) — ye SETUP ka masla nahi hai,
       is liye "Setup baqi hai" kabhi mat dikhao; retry banner dikhao. */
    hideSetupNotice();
    showLoadError();
    setStatus('Firebase load nahi hua — internet slow hai. Dobara Try Karo dabao.');
    return false;
  }
}

/* Auth listener sirf ek dafa lagao — retry par dobara attach na ho. */
var authListenerAttached = false;
function attachAuthListener() {
  if (authListenerAttached || !F || !fbAuth) return;
  authListenerAttached = true;
  F.onAuthStateChanged(fbAuth, onAuthChanged);
}

/* ---------------- Profiles -------------------------------------------------- */
async function loadMyProfile(uid) {
  var snap = await F.getDoc(F.doc(fbDb, 'users', uid));
  if (snap.exists()) { currentProfile = snap.data(); currentProfile.uid = uid; return currentProfile; }
  return null;
}

async function createProfile(user, displayName, username) {
  username = U.normalizeUsername(username);
  displayName = (displayName || '').trim().slice(0, 24) || 'Mehman';
  var userRef = F.doc(fbDb, 'users', user.uid);
  var nameRef = F.doc(fbDb, 'usernames', username);
  await F.runTransaction(fbDb, async function (tx) {
    var taken = await tx.get(nameRef);
    if (taken.exists()) throw new Error('USERNAME_TAKEN');
    tx.set(nameRef, { uid: user.uid, username: username });
    tx.set(userRef, {
      username: username,
      displayName: displayName,
      bio: '',
      photoURL: user.photoURL || '',
      createdAt: F.serverTimestamp(),
      lastSeen: F.serverTimestamp()
    });
  });
  await F.updateProfile(user, { displayName: displayName });
  currentProfile = { uid: user.uid, username: username, displayName: displayName, bio: '', photoURL: user.photoURL || '' };
  return currentProfile;
}

/* Apni profile badlo — naam + bio (30 Nov 2026 audit: pehle naam badalne
   ka koi tareeqa hi nahi tha). Username nahi badalta. */
async function saveProfile(displayName, bio) {
  var me = fbAuth && fbAuth.currentUser;
  if (!me) throw new Error('LOGIN_ZAROORI');
  displayName = (displayName || '').trim().slice(0, 24);
  if (displayName.length < 2) throw new Error('NAME_SHORT');
  bio = (bio || '').trim().slice(0, 80);
  await F.updateDoc(F.doc(fbDb, 'users', me.uid), { displayName: displayName, bio: bio });
  await F.updateProfile(me, { displayName: displayName });
  if (currentProfile) { currentProfile.displayName = displayName; currentProfile.bio = bio; }
  if (FB.user) FB.user.displayName = displayName;
  renderAuthBar();
  prefillNameFromProfile();
}

/* Password bhool gaye — reset link email par (30 Nov 2026 audit: pehle
   password bhoolne par account wapas ka koi rasta nahi tha). */
async function resetPassword(email) {
  if (!F || !fbAuth) throw new Error('NOT_READY');
  await F.sendPasswordResetEmail(fbAuth, email);
}

/* ---------------- Auth ------------------------------------------------------ */
async function signUp(email, password, displayName, username) {
  username = U.normalizeUsername(username);
  if (!U.isValidUsername(username)) throw new Error('USERNAME_INVALID');
  if (!displayName || displayName.trim().length < 2) throw new Error('NAME_SHORT');
  /* FIX 29 Nov 2026: username "pehle se liya hua hai ya nahi" ka check yahan
     NAHI ho sakta — signup se pehle user login nahi hota, aur Firestore rules
     bina login ke usernames parhne nahi dete (permission-denied aata tha, is
     liye account KABHI banta hi nahi tha). Asli check createProfile() ki
     transaction mein hai (account banne ke BAAD, login ke saath) — wahi ek
     source of truth hai. */
  var cred = await F.createUserWithEmailAndPassword(fbAuth, email, password);
  try {
    await createProfile(cred.user, displayName, username);
  } catch (e) {
    try { await cred.user.delete(); } catch (delErr) { /* ignore */ }
    throw e;
  }
  return cred.user;
}

async function signIn(email, password) {
  var cred = await F.signInWithEmailAndPassword(fbAuth, email, password);
  return cred.user;
}

async function signInGoogle() {
  var provider = new F.GoogleAuthProvider();
  var cred = await F.signInWithPopup(fbAuth, provider);
  var prof = await loadMyProfile(cred.user.uid);
  if (!prof) {
    /* Naya Google user — username setup form dikhao. */
    FB._pendingGoogleUser = cred.user;
    var setup = $('google-setup');
    if (setup) setup.classList.remove('hidden');
    var nameInput = $('google-display-name');
    if (nameInput && !nameInput.value) nameInput.value = cred.user.displayName || '';
    setStatus('Google login ho gaya — ab apna username chuno.');
  }
  return cred.user;
}

async function completeGoogleProfile(displayName, username) {
  var user = FB._pendingGoogleUser || (fbAuth && fbAuth.currentUser);
  if (!user) throw new Error('NO_USER');
  username = U.normalizeUsername(username);
  if (!U.isValidUsername(username)) throw new Error('USERNAME_INVALID');
  var taken = await F.getDoc(F.doc(fbDb, 'usernames', username));
  if (taken.exists()) throw new Error('USERNAME_TAKEN');
  await createProfile(user, displayName, username);
  FB._pendingGoogleUser = null;
  var setup = $('google-setup');
  if (setup) setup.classList.add('hidden');
  return currentProfile;
}

async function signOut() {
  stopAllListeners();
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
  if (fbAuth) await F.signOut(fbAuth);
}

function friendlyAuthError(e) {
  var code = (e && e.code) || '';
  var msg = (e && e.message) || '';
  if (e && e.message === 'USERNAME_TAKEN') return 'Ye username pehle se kisi ne le liya hai — koi aur chuno.';
  if (e && e.message === 'USERNAME_INVALID') return 'Username ghalat hai — 3-20 harf, chhote English harf/number/_ se, pehla harf letter ho.';
  if (e && e.message === 'NAME_SHORT') return 'Apna naam likho (kam se kam 2 harf).';
  if (e && e.message === 'NO_USER') return 'Pehle Google se login karo.';
  if (e && e.message === 'LOGIN_ZAROORI') return 'Pehle login karo.';
  if (e && e.message === 'NOT_READY') return 'Accounts abhi load ho rahe hain — thoda wait karo.';
  if (e && e.message === 'NO_APP') return 'Call ka system load nahi hua — page dobara kholo.';
  if (e && e.message === 'BAD_WORDS') return 'Ye lafz yahan nahi chalte — dobara saaf lafzon mein likho.';
  if (code.indexOf('auth/email-already-in-use') === 0) return 'Is email par account pehle se hai — login karo.';
  if (code.indexOf('auth/invalid-credential') === 0 || code.indexOf('auth/wrong-password') === 0) return 'Email ya password ghalat hai.';
  if (code.indexOf('auth/user-not-found') === 0) return 'Is email par koi account nahi — pehle sign up karo.';
  if (code.indexOf('auth/weak-password') === 0) return 'Password kam se kam 6 harf ka rakho.';
  if (code.indexOf('auth/invalid-email') === 0) return 'Sahi email likho.';
  if (code.indexOf('auth/popup-closed-by-user') === 0) return 'Google popup band ho gaya — dobara try karo.';
  if (code.indexOf('auth/popup-blocked') === 0) return 'Google popup block ho gaya — browser mein popups allow karo ya email se sign up karo.';
  if (code.indexOf('auth/network-request-failed') === 0) return 'Internet nahi hai — connection check karo.';
  if (code.indexOf('auth/too-many-requests') === 0) return 'Bohat dafa try kar liya — thodi der baad dobara try karo.';
  if (code.indexOf('auth/operation-not-allowed') === 0) return 'Email se account abhi band hai — Google se login karo.';
  if (code.indexOf('permission-denied') === 0) return 'Account banane mein masla — dobara try karo. Agar dobara aaye to mujhe batao.';
  /* FIX 29 Nov 2026: kabhi kachha English Firebase message user ko mat
     dikhao ("Missing or insufficient permissions." jaisa) — user ko samajh
     nahi aata aur lagta hai kuchh hua hi nahi. Hamesha Roman Urdu. */
  return 'Kuch ghalat ho gaya — dobara try karo.';
}

/* ---------------- Friends --------------------------------------------------- */
async function searchUser(username) {
  username = U.normalizeUsername(username);
  if (!U.isValidUsername(username)) return null;
  var nameSnap = await F.getDoc(F.doc(fbDb, 'usernames', username));
  if (!nameSnap.exists()) return null;
  var uid = nameSnap.data().uid;
  var userSnap = await F.getDoc(F.doc(fbDb, 'users', uid));
  if (!userSnap.exists()) return null;
  var d = userSnap.data();
  return { uid: uid, username: d.username, displayName: d.displayName, photoURL: d.photoURL || '', lastSeen: d.lastSeen };
}

async function sendFriendRequest(toUid, toUsername, toName) {
  var me = fbAuth.currentUser;
  if (!me) throw new Error('LOGIN_ZAROORI');
  if (toUid === me.uid) throw new Error('SELF');
  if (FB.blocked.has(toUid)) throw new Error('BLOCKED');
  var pairId = U.makePairId(me.uid, toUid);
  var fr = await F.getDoc(F.doc(fbDb, 'friendships', pairId));
  if (fr.exists()) throw new Error('ALREADY_FRIENDS');
  var q = F.query(
    F.collection(fbDb, 'friendRequests'),
    F.where('fromUid', '==', me.uid),
    F.where('toUid', '==', toUid),
    F.where('status', '==', 'pending')
  );
  var snap = await new Promise(function (resolve, reject) {
    var un = F.onSnapshot(q, function (s) { un(); resolve(s); }, reject);
  });
  if (!snap.empty) throw new Error('ALREADY_SENT');
  await F.addDoc(F.collection(fbDb, 'friendRequests'), {
    fromUid: me.uid,
    fromUsername: (currentProfile && currentProfile.username) || '',
    fromName: (currentProfile && currentProfile.displayName) || me.displayName || 'Dost',
    toUid: toUid,
    toUsername: toUsername || '',
    toName: toName || '',
    status: 'pending',
    createdAt: F.serverTimestamp()
  });
}

async function respondRequest(reqId, accept) {
  var me = fbAuth.currentUser;
  if (!me) throw new Error('LOGIN_ZAROORI');
  var ref = F.doc(fbDb, 'friendRequests', reqId);
  var snap = await F.getDoc(ref);
  if (!snap.exists()) throw new Error('NOT_FOUND');
  var d = snap.data();
  if (d.toUid !== me.uid) throw new Error('NOT_ALLOWED');
  if (accept) {
    var pairId = U.makePairId(d.fromUid, d.toUid);
    await F.runTransaction(fbDb, async function (tx) {
      tx.update(ref, { status: 'accepted' });
      tx.set(F.doc(fbDb, 'friendships', pairId), {
        users: [d.fromUid, d.toUid],
        createdAt: F.serverTimestamp()
      });
    });
    /* Chat ALAG se banao — Firestore rules mein chat tabhi ban sakti hai jab
       dosti pehle se maujood ho; ek hi transaction mein dosti + chat dono
       banane par rules check fail ho jata hai (transaction ke andar ki
       likhai rules ko nazar nahi aati) aur poori accept fail ho jati. */
    var chatRef = F.doc(fbDb, 'chats', pairId);
    var chatSnap = await F.getDoc(chatRef);
    if (!chatSnap.exists()) {
      await F.setDoc(chatRef, {
        participants: [d.fromUid, d.toUid],
        lastMessage: '',
        lastMessageAt: F.serverTimestamp(),
        createdAt: F.serverTimestamp()
      });
    }
  } else {
    await F.updateDoc(ref, { status: 'rejected' });
  }
}

async function removeFriend(friendUid) {
  var me = fbAuth.currentUser;
  if (!me) return;
  var pairId = U.makePairId(me.uid, friendUid);
  await F.deleteDoc(F.doc(fbDb, 'friendships', pairId));
}

async function blockUser(uid, username, displayName) {
  var me = fbAuth.currentUser;
  if (!me) throw new Error('LOGIN_ZAROORI');
  if (uid === me.uid) return;
  await F.setDoc(F.doc(fbDb, 'blocks', me.uid, 'list', uid), {
    blockedUid: uid,
    username: username || '',
    displayName: displayName || '',
    createdAt: F.serverTimestamp()
  });
  /* Dosti bhi khatam + pending requests reject (best-effort). */
  try { await removeFriend(uid); } catch (e) { /* ignore */ }
  FB.blocked.add(uid);
  FB.friends.delete(uid);
  renderFriends();
}

async function unblockUser(uid) {
  var me = fbAuth.currentUser;
  if (!me) return;
  await F.deleteDoc(F.doc(fbDb, 'blocks', me.uid, 'list', uid));
  FB.blocked.delete(uid);
  renderFriends();
}

/* ---------------- 1-to-1 Chat ----------------------------------------------- */
async function getOrCreateChat(friendUid) {
  var me = fbAuth.currentUser;
  if (!me) throw new Error('LOGIN_ZAROORI');
  var pairId = U.makePairId(me.uid, friendUid);
  var ref = F.doc(fbDb, 'chats', pairId);
  var snap = await F.getDoc(ref);
  if (!snap.exists()) {
    var fr = await F.getDoc(F.doc(fbDb, 'friendships', pairId));
    if (!fr.exists()) throw new Error('NOT_FRIENDS');
    await F.setDoc(ref, {
      participants: [me.uid, friendUid],
      lastMessage: '',
      lastMessageAt: F.serverTimestamp(),
      createdAt: F.serverTimestamp()
    });
  }
  return pairId;
}

async function sendChatMessage(chatId, text) {
  var me = fbAuth.currentUser;
  if (!me) throw new Error('LOGIN_ZAROORI');
  text = (text || '').trim().slice(0, 1000);
  if (!text) return;
  /* Saaf Baat filter — gaali par message bhejo hi mat. */
  if (U && U.containsBadWords && U.containsBadWords(text)) throw new Error('BAD_WORDS');
  await F.addDoc(F.collection(fbDb, 'chats', chatId, 'messages'), {
    senderId: me.uid,
    text: text,
    createdAt: F.serverTimestamp(),
    seenBy: [me.uid]
  });
  await F.updateDoc(F.doc(fbDb, 'chats', chatId), {
    lastMessage: text.slice(0, 120),
    lastMessageAt: F.serverTimestamp()
  });
}

async function markChatSeen(chatId) {
  var me = fbAuth.currentUser;
  if (!me) return;
  var q = F.query(
    F.collection(fbDb, 'chats', chatId, 'messages'),
    F.where('senderId', '!=', me.uid),
    F.limit(20)
  );
  var snap = await new Promise(function (resolve, reject) {
    var un = F.onSnapshot(q, function (s) { un(); resolve(s); }, reject);
  });
  snap.forEach(function (d) {
    var seen = d.data().seenBy || [];
    if (seen.indexOf(me.uid) === -1) {
      F.updateDoc(d.ref, { seenBy: F.arrayUnion(me.uid) }).catch(function () { /* ignore */ });
    }
  });
}

/* ---------------- Reports --------------------------------------------------- */
async function reportUser(opts) {
  var me = fbAuth.currentUser;
  if (!me) throw new Error('LOGIN_ZAROORI');
  await F.addDoc(F.collection(fbDb, 'reports'), {
    reporterId: me.uid,
    reporterUsername: (currentProfile && currentProfile.username) || '',
    reportedUid: opts.reportedUid || '',
    reportedPeerId: opts.reportedPeerId || '',
    reportedName: opts.reportedName || '',
    roomCode: opts.roomCode || '',
    reason: opts.reason || 'Other',
    createdAt: F.serverTimestamp()
  });
}
FB.reportUser = reportUser;
FB.blockUser = blockUser;

/* ---------------- 1-to-1 Call (friends only, DM invite + room) ------------- */
/* SUGO ki 1-to-1 call ka clean version: call = 2 logon ka room. Caller
   room banata hai (app.js startOutgoingCall), phir DM se "📞CALL:CODE"
   invite bhejta hai. Callee ka chats listener invite dekh kar ringing
   modal dikhata hai — Accept par woh usi room mein join ho jata hai.
   Koi alag calls collection nahi, is liye Firestore rules change nahi
   hote. Video is round mein nahi — voice call + room chat kaafi hai. */
var pendingCallCode = '';
var pendingCallFromUid = '';
var dismissedCallCodes = {};
var mySentCallCodes = {};
var ringTimer = null;
var ringCtx = null;
var callTimeout = null;

function startRingtone() {
  stopRingtone();
  try {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ringCtx = ringCtx || new AC();
    if (ringCtx.state === 'suspended') ringCtx.resume();
    var beep = function () {
      if (!ringCtx) return;
      [0, 0.25].forEach(function (off) {
        try {
          var o = ringCtx.createOscillator();
          var g = ringCtx.createGain();
          o.frequency.value = 880;
          o.connect(g); g.connect(ringCtx.destination);
          g.gain.setValueAtTime(0.0001, ringCtx.currentTime + off);
          g.gain.exponentialRampToValueAtTime(0.12, ringCtx.currentTime + off + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, ringCtx.currentTime + off + 0.18);
          o.start(ringCtx.currentTime + off);
          o.stop(ringCtx.currentTime + off + 0.2);
        } catch (e) { /* ignore */ }
      });
    };
    beep();
    ringTimer = setInterval(beep, 1500);
  } catch (e) { /* ignore */ }
}

function stopRingtone() {
  if (ringTimer) { clearInterval(ringTimer); ringTimer = null; }
}

function showIncomingCall(fromUid, code) {
  if (!code || dismissedCallCodes[code]) return;
  if (pendingCallCode === code) return;
  /* Khud ki bheji hui invite ya jis room mein pehle se hon — ignore. */
  if (mySentCallCodes[code]) return;
  if (window.MinSoniaApp && window.MinSoniaApp.roomCode === code) return;
  pendingCallCode = code;
  pendingCallFromUid = fromUid;
  var nameEl = $('call-from-name');
  if (nameEl) nameEl.textContent = friendName(fromUid);
  var modal = $('call-modal');
  if (modal) modal.classList.remove('hidden');
  startRingtone();
  if (callTimeout) clearTimeout(callTimeout);
  callTimeout = setTimeout(function () { dismissIncomingCall(); }, 30000);
}

function dismissIncomingCall() {
  stopRingtone();
  if (callTimeout) { clearTimeout(callTimeout); callTimeout = null; }
  var modal = $('call-modal');
  if (modal) modal.classList.add('hidden');
  if (pendingCallCode) dismissedCallCodes[pendingCallCode] = true;
  pendingCallCode = '';
  pendingCallFromUid = '';
}

async function startCall(friendUid, friendName) {
  var me = fbAuth && fbAuth.currentUser;
  if (!me) throw new Error('LOGIN_ZAROORI');
  if (!window.MinSoniaApp || !window.MinSoniaApp.startOutgoingCall) throw new Error('NO_APP');
  var code = await window.MinSoniaApp.startOutgoingCall(friendName, friendUid);
  mySentCallCodes[code] = true;
  var chatId = await getOrCreateChat(friendUid);
  await sendChatMessage(chatId, '📞CALL:' + code);
  return code;
}

/* Caller ne room chhoda (call khatam / cancel) — callee ko DM se batao. */
async function notifyCallEnded(code, toUid) {
  if (!code || !toUid) return;
  try {
    var chatId = await getOrCreateChat(toUid);
    await sendChatMessage(chatId, '📞CALL-ENDED:' + code);
  } catch (e) { /* ignore — best effort */ }
}
FB.notifyCallEnded = notifyCallEnded;

/* Chats listener se call invites pakdo + Chat tab par activity dot. */
function checkCallInvites() {
  var me = fbAuth && fbAuth.currentUser;
  if (!me) return;
  Object.values(chatsCache).forEach(function (c) {
    var lm = c.lastMessage || '';
    var other = (c.participants || []).filter(function (x) { return x !== me.uid; })[0] || '';
    if (lm.indexOf('📞CALL:') === 0) {
      var code = lm.slice(9).trim();
      if (isValidCallCode(code)) showIncomingCall(other, code);
    } else if (lm.indexOf('📞CALL-DECLINED:') === 0 || lm.indexOf('📞CALL-ENDED:') === 0) {
      var code2 = lm.slice(lm.indexOf(':') + 1).trim();
      if (code2 && code2 === pendingCallCode) {
        dismissIncomingCall();
        if (lm.indexOf('DECLINED') !== -1) setChatStatus(friendName(other) + ' ne call decline kar di.');
      }
    }
  });
}

function isValidCallCode(code) {
  return /^[A-Z]{3,10}-\d{4}$/.test(code || '');
}

function updateChatTabDot() {
  var badge = $('chat-tab-badge');
  if (!badge) return;
  var chatsEl = $('screen-chats');
  if (chatsEl && !chatsEl.classList.contains('hidden')) { badge.classList.add('hidden'); return; }
  var seenAt = 0;
  try { seenAt = parseInt(localStorage.getItem('minsonia-chats-seen-at') || '0', 10) || 0; } catch (e) { /* ignore */ }
  var hasNew = Object.values(chatsCache).some(function (c) {
    var d = U.toDate(c.lastMessageAt);
    return d && d.getTime() > seenAt;
  });
  badge.classList.toggle('hidden', !hasNew);
}

function markChatsSeenNow() {
  try { localStorage.setItem('minsonia-chats-seen-at', String(Date.now())); } catch (e) { /* ignore */ }
  var badge = $('chat-tab-badge');
  if (badge) badge.classList.add('hidden');
}

/* ---------------- Listeners ------------------------------------------------- */
function stopAllListeners() {
  unsubscribers.forEach(function (u) { try { u(); } catch (e) { /* ignore */ } });
  unsubscribers = [];
  if (activeChatUnsub) { try { activeChatUnsub(); } catch (e) { /* ignore */ } activeChatUnsub = null; }
}

function startListeners() {
  var me = fbAuth.currentUser;
  if (!me) return;
  stopAllListeners();

  /* Friends list. */
  unsubscribers.push(F.onSnapshot(
    F.query(F.collection(fbDb, 'friendships'), F.where('users', 'array-contains', me.uid)),
    function (snap) {
      FB.friends = new Set();
      var ids = [];
      snap.forEach(function (d) {
        var users = d.data().users || [];
        var other = users[0] === me.uid ? users[1] : users[0];
        if (other) { FB.friends.add(other); ids.push(other); }
      });
      loadFriendProfiles(ids).then(function () { renderFriends(); renderChats(); });
    },
    function () { setFriendsStatus('Dost load nahi hue — internet check kar ke dobara try karo.'); }
  ));

  /* Blocked list. */
  unsubscribers.push(F.onSnapshot(
    F.collection(fbDb, 'blocks', me.uid, 'list'),
    function (snap) {
      FB.blocked = new Set();
      snap.forEach(function (d) { FB.blocked.add(d.id); });
      renderFriends();
    },
    function () { /* blocked list load fail — non-critical */ }
  ));

  /* Incoming friend requests. */
  unsubscribers.push(F.onSnapshot(
    F.query(F.collection(fbDb, 'friendRequests'),
      F.where('toUid', '==', me.uid), F.where('status', '==', 'pending')),
    function (snap) {
      var list = [];
      snap.forEach(function (d) { list.push(Object.assign({ id: d.id }, d.data())); });
      renderIncomingRequests(list);
    },
    function () { setFriendsStatus('Requests load nahi hui — dobara try karo.'); }
  ));

  /* Outgoing friend requests. */
  unsubscribers.push(F.onSnapshot(
    F.query(F.collection(fbDb, 'friendRequests'),
      F.where('fromUid', '==', me.uid), F.where('status', '==', 'pending')),
    function (snap) {
      var list = [];
      snap.forEach(function (d) { list.push(Object.assign({ id: d.id }, d.data())); });
      renderOutgoingRequests(list);
    },
    function () { setFriendsStatus('Requests load nahi hui — dobara try karo.'); }
  ));

  /* Chat list — orderBy hataya: array-contains + orderBy ke liye Firestore
     mein composite index chahiye hota (warna listener khamoshi se fail ho
     jata); renderChats waise bhi client par sort karta hai. */
  unsubscribers.push(F.onSnapshot(
    F.query(F.collection(fbDb, 'chats'),
      F.where('participants', 'array-contains', me.uid), F.limit(30)),
    function (snap) {
      chatsCache = {};
      var ids = [];
      snap.forEach(function (d) {
        chatsCache[d.id] = Object.assign({ id: d.id }, d.data());
        var other = (d.data().participants || []).filter(function (x) { return x !== me.uid; })[0];
        if (other) ids.push(other);
      });
      loadFriendProfiles(ids).then(function () {
        renderChats();
        checkCallInvites();
        updateChatTabDot();
      });
    },
    function () { setChatStatus('Chats load nahi hui — internet check kar ke dobara try karo.'); }
  ));
}

async function loadFriendProfiles(uids) {
  var missing = uids.filter(function (uid) { return uid && !friendsCache[uid]; });
  /* 30 Nov 2026 audit: pehle ek-ek karke load hota tha (dost zyada hon to
     list der se aati thi) — ab parallel. */
  await Promise.all(missing.map(async function (uid) {
    try {
      var snap = await F.getDoc(F.doc(fbDb, 'users', uid));
      if (snap.exists()) friendsCache[uid] = Object.assign({ uid: uid }, snap.data());
    } catch (e) { /* ignore */ }
  }));
}

function friendName(uid) {
  var p = friendsCache[uid];
  if (p) return p.displayName || p.username || 'Dost';
  return 'Dost';
}

function friendUsername(uid) {
  var p = friendsCache[uid];
  return p ? (p.username || '') : '';
}

function isOnline(uid) {
  var p = friendsCache[uid];
  if (!p || !p.lastSeen) return false;
  var d = U.toDate(p.lastSeen);
  if (!d) return false;
  return (Date.now() - d.getTime()) < 5 * 60 * 1000;
}

/* ---------------- UI: auth bar + tabs --------------------------------------- */
function renderAuthBar() {
  var me = fbAuth && fbAuth.currentUser;
  if (!FB.configured) return; /* setup notice / load error apni state chalata hai */
  if (me) {
    /* Profile abhi na ho (Google se pehli dafa) to bhi user signed-in hai —
       "Login / Sign Up" dikhana ghalat hoga. */
    var name = currentProfile ? currentProfile.displayName : (me.displayName || 'Naya user');
    var uname = currentProfile ? ' (@' + currentProfile.username + ')' : '';
    setAuthBarState('signed-in');
    var chip = $('user-chip-name');
    if (chip) chip.textContent = name + uname;
    var av = $('user-chip-avatar');
    if (av) {
      var photo = (currentProfile && currentProfile.photoURL) || (me && me.photoURL) || '';
      if (photo) av.innerHTML = '<img src="' + esc(photo) + '" alt="" onerror="this.remove()">';
      else av.textContent = (name || '?').trim().charAt(0).toUpperCase();
    }
  } else {
    setAuthBarState('signed-out');
  }
}

function prefillNameFromProfile() {
  if (!currentProfile) return;
  ['create-name', 'join-name'].forEach(function (id) {
    var el = $(id);
    if (el && !el.value) el.value = currentProfile.displayName;
  });
  var inv = $('my-invite-code');
  if (inv) inv.textContent = '@' + currentProfile.username;
  var link = $('my-invite-link');
  if (link) link.value = U.makeInviteLink(location.origin, location.pathname, currentProfile.username);
  var pn = $('profile-name');
  if (pn) pn.value = currentProfile.displayName || '';
  var pb = $('profile-bio');
  if (pb) pb.value = currentProfile.bio || '';
}

/* ---------------- UI: friends screen ---------------------------------------- */
function friendRowHtml(uid) {
  var p = friendsCache[uid] || {};
  var name = p.displayName || p.username || 'Dost';
  var uname = p.username || '';
  var bio = p.bio || '';
  var online = isOnline(uid);
  var lastSeen = p.lastSeen ? U.timeAgo(U.toDate(p.lastSeen)) : '';
  return '<div class="row">' +
    '<div class="row-avatar">' + esc((name || '?').trim().charAt(0).toUpperCase()) + '</div>' +
    '<div class="row-main"><div class="row-title">' + esc(name) +
    ' <span class="row-sub">@' + esc(uname) + '</span></div>' +
    '<div class="row-sub">' + (bio ? esc(bio) + ' • ' : '') + (online ? '<span class="dot online"></span>Online' : (lastSeen ? 'Last seen: ' + esc(lastSeen) : '')) + '</div></div>' +
    '<div class="row-btns">' +
    '<button class="btn small" data-act="call" data-uid="' + esc(uid) + '" data-name="' + esc(name) + '">📞 Call</button>' +
    '<button class="btn small" data-act="chat" data-uid="' + esc(uid) + '">Chat</button>' +
    '<button class="btn small ghost" data-act="remove" data-uid="' + esc(uid) + '" data-name="' + esc(name) + '">Hatao</button>' +
    '<button class="btn small danger" data-act="block" data-uid="' + esc(uid) + '" data-name="' + esc(name) + '" data-username="' + esc(uname) + '">Block</button>' +
    '</div></div>';
}

/* Chat list mein call invite ka kachha code mat dikhao — saaf lafz mein. */
function prettyLastMessage(text) {
  var t = text || 'Abhi koi message nahi';
  if (t.indexOf('📞CALL:') === 0) return '📞 Call ki hai — join karo';
  if (t.indexOf('📞CALL-DECLINED:') === 0) return '📞 Call decline ho gayi';
  if (t.indexOf('📞CALL-ENDED:') === 0) return '📞 Call khatam ho gayi';
  return t;
}

function renderFriends() {
  var list = $('friends-list');
  if (!list) return;
  var ids = Array.from(FB.friends);
  if (!ids.length) {
    list.innerHTML = '<p class="hint">Abhi koi dost nahi — username se dhoond kar add karo, ya apna invite link share karo.</p>';
  } else {
    list.innerHTML = ids.map(friendRowHtml).join('');
  }
  renderBlockedList();
}

function renderIncomingRequests(list) {
  var box = $('incoming-requests');
  if (!box) return;
  var badge = $('friends-badge');
  if (!list.length) {
    box.innerHTML = '<p class="hint">Koi nayi request nahi hai.</p>';
    if (badge) badge.classList.add('hidden');
    return;
  }
  if (badge) { badge.textContent = list.length; badge.classList.remove('hidden'); }
  box.innerHTML = list.map(function (r) {
    return '<div class="row"><div class="row-avatar">' + esc((r.fromName || '?').trim().charAt(0).toUpperCase()) + '</div>' +
      '<div class="row-main"><div class="row-title">' + esc(r.fromName || 'Dost') +
      ' <span class="row-sub">@' + esc(r.fromUsername || '') + '</span></div>' +
      '<div class="row-sub">Dost banna chahta hai</div></div>' +
      '<div class="row-btns">' +
      '<button class="btn small" data-req="accept" data-id="' + esc(r.id) + '">Accept</button>' +
      '<button class="btn small ghost" data-req="reject" data-id="' + esc(r.id) + '">Reject</button>' +
      '</div></div>';
  }).join('');
}

function renderOutgoingRequests(list) {
  var box = $('outgoing-requests');
  if (!box) return;
  if (!list.length) { box.innerHTML = '<p class="hint">Koi pending request nahi bheji.</p>'; return; }
  box.innerHTML = list.map(function (r) {
    return '<div class="row"><div class="row-main"><div class="row-title">' + esc(r.toName || 'Dost') +
      ' <span class="row-sub">@' + esc(r.toUsername || '') + '</span></div>' +
      '<div class="row-sub">Request bheji hui — jawab ka wait hai</div></div></div>';
  }).join('');
}

/* ---------------- UI: chat list + chat view ---------------------------------- */
function renderChats() {
  var list = $('chats-list');
  if (!list) return;
  var me = fbAuth && fbAuth.currentUser;
  if (!me) { list.innerHTML = '<p class="hint">Chat ke liye pehle login karo.</p>'; return; }
  /* Dosti khatam ya block ke baad purani chat dikhana band karo — warna
     ex-dost se chat khul jati hai (rules bhi ab yehi kehte hain). */
  var chats = Object.values(chatsCache).filter(function (c) {
    var other = (c.participants || []).filter(function (x) { return x !== me.uid; })[0] || '';
    return !other || (FB.isFriend(other) && !FB.isBlocked(other));
  }).sort(function (a, b) {
    var ta = U.toDate(a.lastMessageAt), tb = U.toDate(b.lastMessageAt);
    return (tb ? tb.getTime() : 0) - (ta ? ta.getTime() : 0);
  });
  if (!chats.length) {
    list.innerHTML = '<p class="hint">Abhi koi chat nahi — pehle kisi dost ko add karo, phir yahan chat hogi.</p>';
    return;
  }
  list.innerHTML = chats.map(function (c) {
    var other = (c.participants || []).filter(function (x) { return x !== me.uid; })[0] || '';
    var name = friendName(other);
    var last = prettyLastMessage(c.lastMessage);
    return '<div class="row chat-row" data-chat="' + esc(c.id) + '">' +
      '<div class="row-avatar">' + esc((name || '?').trim().charAt(0).toUpperCase()) + '</div>' +
      '<div class="row-main"><div class="row-title">' + esc(name) + '</div>' +
      '<div class="row-sub">' + esc(last) + '</div></div></div>';
  }).join('');
}

function openChatView(chatId) {
  var me = fbAuth && fbAuth.currentUser;
  var c = chatsCache[chatId];
  var other = c ? (c.participants || []).filter(function (x) { return x !== me.uid; })[0] : '';
  /* Dosti khatam ya block ke baad chat na khule. */
  if (other && (!FB.isFriend(other) || FB.isBlocked(other))) {
    setChatStatus('Ye chat ab available nahi hai.');
    return;
  }
  activeChatId = chatId;
  activeChatOtherUid = other;
  var title = $('chat-view-title');
  if (title) title.textContent = friendName(other);
  if (typeof showScreen === 'function') showScreen('chat-view');
  var box = $('dm-messages');
  if (box) box.innerHTML = '';
  if (activeChatUnsub) { try { activeChatUnsub(); } catch (e) { /* ignore */ } }
  activeChatUnsub = F.onSnapshot(
    F.query(F.collection(fbDb, 'chats', chatId, 'messages'),
      F.orderBy('createdAt', 'asc'), F.limit(100)),
    function (snap) {
      if (!box) return;
      box.innerHTML = '';
      if (snap.empty) {
        box.innerHTML = '<p class="hint center">Abhi koi message nahi — pehla message bhejo!</p>';
      }
      snap.forEach(function (d) {
        var m = d.data();
        var txt = m.text || '';
        var time = U.formatTime(U.toDate(m.createdAt) || new Date());
        /* Call invite — card + Join button (kachha code text nahi). */
        if (txt.indexOf('📞CALL:') === 0) {
          var code = txt.slice(9).trim();
          var cdiv = document.createElement('div');
          cdiv.className = 'dm-msg' + (m.senderId === me.uid ? ' mine' : '');
          cdiv.innerHTML = '<span>📞 Call — room ' + esc(code) + '</span>' +
            '<button class="btn small" data-call-join="' + esc(code) + '">Join Karo</button>' +
            '<span class="dm-time">' + time + '</span>';
          box.appendChild(cdiv);
          return;
        }
        if (txt.indexOf('📞CALL-DECLINED:') === 0 || txt.indexOf('📞CALL-ENDED:') === 0) {
          var sdiv = document.createElement('div');
          sdiv.className = 'dm-msg';
          sdiv.innerHTML = '<span>' + (txt.indexOf('DECLINED') !== -1 ? '📞 Call decline ho gayi.' : '📞 Call khatam ho gayi.') + '</span>' +
            '<span class="dm-time">' + time + '</span>';
          box.appendChild(sdiv);
          return;
        }
        var div = document.createElement('div');
        div.className = 'dm-msg' + (m.senderId === me.uid ? ' mine' : '');
        /* 30 Nov 2026 audit: pehle "Seen" kahin nahi dikhta tha — bhejne
           wale ko pata hi nahi chalta tha message parha gaya ya nahi. */
        var seen = m.senderId === me.uid && (m.seenBy || []).indexOf(activeChatOtherUid) !== -1;
        div.innerHTML = '<span>' + esc(m.text || '') + '</span>' +
          '<span class="dm-time">' + time + (seen ? ' • <span class="dm-seen">Seen</span>' : '') + '</span>';
        box.appendChild(div);
      });
      box.scrollTop = box.scrollHeight;
      markChatSeen(chatId);
    }
  );
  markChatSeen(chatId);
}

/* ---------------- Auth state -------------------------------------------------- */
function onAuthChanged(user) {
  if (user) {
    loadMyProfile(user.uid).then(function (prof) {
      if (prof) {
        currentProfile = prof;
        FB.user = { uid: user.uid, email: user.email || '', displayName: prof.displayName, username: prof.username, photoURL: prof.photoURL || user.photoURL || '' };
        renderAuthBar();
        prefillNameFromProfile();
        startListeners();
        startHeartbeat();
        if (typeof window.MinSoniaOnLogin === 'function') window.MinSoniaOnLogin();
        handleAddParam();
      } else {
        /* Auth hai lekin profile nahi (Google first time) — username setup. */
        FB._pendingGoogleUser = user;
        var setup = $('google-setup');
        if (setup) setup.classList.remove('hidden');
        renderAuthBar();
        if (typeof showScreen === 'function') showScreen('auth');
        setStatus('Google login ho gaya — ab apna username chuno.');
      }
    }).catch(function () {
      renderAuthBar();
    });
  } else {
    currentProfile = null;
    dismissIncomingCall();
    FB.user = null;
    FB.friends = new Set();
    FB.blocked = new Set();
    friendsCache = {};
    chatsCache = {};
    stopAllListeners();
    renderAuthBar();
    renderFriends();
    renderChats();
  }
}

function startHeartbeat() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  var beat = function () {
    var me = fbAuth && fbAuth.currentUser;
    if (!me) return;
    F.updateDoc(F.doc(fbDb, 'users', me.uid), { lastSeen: F.serverTimestamp() }).catch(function () { /* ignore */ });
  };
  beat();
  heartbeatTimer = setInterval(beat, 60000);
}

/* ?add=<username> — invite link se aaye ho to dost add karo. */
function handleAddParam() {
  if (!U) return;
  var uname = U.parseAddParam(location.search);
  if (!uname) return;
  if (!FB.user) {
    if (typeof showScreen === 'function') showScreen('auth');
    setStatus('@' + uname + ' tumhe dost banna chahta hai — pehle login karo.');
    return;
  }
  if (typeof showScreen === 'function') showScreen('friends');
  var input = $('friend-search');
  if (input) { input.value = uname; }
  setFriendsStatus('@' + uname + ' ko dhoond kar request bhejo.');
  doSearchUser();
}

/* ---------------- UI wiring --------------------------------------------------- */
var authMode = 'login'; // 'login' | 'signup'

function setAuthMode(mode) {
  authMode = mode;
  var pw = $('auth-password');
  if (pw) pw.setAttribute('autocomplete', mode === 'signup' ? 'new-password' : 'current-password');
  var signupFields = $('signup-fields');
  if (signupFields) signupFields.classList.toggle('hidden', mode !== 'signup');
  var title = $('auth-title');
  if (title) title.textContent = mode === 'signup' ? 'Naya Account Banao' : 'Login Karo';
  var toggle = $('auth-toggle');
  if (toggle) toggle.textContent = mode === 'signup' ? 'Pehle se account hai? Login karo' : 'Naya account banao? Sign up karo';
  var submit = $('btn-auth-submit');
  if (submit) submit.textContent = mode === 'signup' ? 'Sign Up Karo' : 'Login Karo';
  setStatus('');
}

async function doSearchUser() {
  if (!FB.configured) { setFriendsStatus('Accounts abhi band hain — dobara try karo.'); return; }
  var uname = U.normalizeUsername(($('friend-search') || {}).value || '');
  var box = $('search-result');
  if (!uname) { setFriendsStatus('Username likho — jaise ahsam.'); return; }
  if (FB.user && uname === FB.user.username) { setFriendsStatus('Ye tumhara apna username hai.'); return; }
  setFriendsStatus('Dhoond rahe hain…');
  try {
    var found = await searchUser(uname);
    if (!found) {
      if (box) box.innerHTML = '';
      setFriendsStatus('@' + uname + ' naam ka koi user nahi mila.');
      return;
    }
    setFriendsStatus('');
    if (FB.isFriend(found.uid)) {
      if (box) box.innerHTML = '<p class="hint">@' + esc(found.username) + ' pehle se tumhara dost hai.</p>';
      return;
    }
    if (box) {
      box.innerHTML = '<div class="row"><div class="row-avatar">' + esc((found.displayName || '?').trim().charAt(0).toUpperCase()) + '</div>' +
        '<div class="row-main"><div class="row-title">' + esc(found.displayName) + ' <span class="row-sub">@' + esc(found.username) + '</span></div></div>' +
        '<div class="row-btns"><button class="btn small" id="btn-send-request">Request Bhejo</button></div></div>';
      var btn = $('btn-send-request');
      if (btn) btn.addEventListener('click', async function () {
        try {
          await sendFriendRequest(found.uid, found.username, found.displayName);
          setFriendsStatus('Request bhej di — @' + found.username + ' ko accept karna hoga.');
          box.innerHTML = '';
        } catch (e) {
          setFriendsStatus(friendlyRequestError(e));
        }
      });
    }
  } catch (e) {
    setFriendsStatus('Dhoondne mein masla: ' + (e && e.message ? e.message : 'dobara try karo.'));
  }
}

function friendlyRequestError(e) {
  var m = (e && e.message) || '';
  if (m === 'ALREADY_FRIENDS') return 'Ye pehle se tumhara dost hai.';
  if (m === 'ALREADY_SENT') return 'Request pehle se bheji hui hai.';
  if (m === 'BLOCKED') return 'Tumne is user ko block kiya hua hai.';
  if (m === 'SELF') return 'Khud ko request nahi bhej sakte.';
  if (m === 'LOGIN_ZAROORI') return 'Pehle login karo.';
  return 'Request nahi bheji ja saki — dobara try karo.';
}

function wireUI() {
  /* Retry button — Firebase SDK load fail hone par dobara try karo. */
  var retryBtn = $('btn-retry-firebase');
  if (retryBtn) retryBtn.addEventListener('click', async function () {
    hideLoadError();
    var ok = await loadFirebase();
    if (ok) attachAuthListener();
  });

  /* Tabs. */
  var tabs = { rooms: 'landing', friends: 'friends', chat: 'chats' };
  Object.keys(tabs).forEach(function (key) {
    var btn = $('tab-' + key);
    if (!btn) return;
    btn.addEventListener('click', function () {
      document.querySelectorAll('.tab').forEach(function (t) { t.classList.remove('active'); });
      btn.classList.add('active');
      if ((key === 'friends' || key === 'chat') && !FB.user) {
        if (typeof showScreen === 'function') showScreen('auth');
        setStatus(key === 'friends' ? 'Dost dekhne ke liye pehle login karo.' : 'Chat ke liye pehle login karo.');
        return;
      }
      if (key === 'chat') markChatsSeenNow();
      if (typeof showScreen === 'function') showScreen(tabs[key]);
    });
  });

  /* Auth bar. */
  var loginBtn = $('btn-show-login');
  if (loginBtn) loginBtn.addEventListener('click', function () {
    setAuthMode('login');
    if (typeof showScreen === 'function') showScreen('auth');
    if (!FB.configured) setStatus('Accounts load ho rahe hain — thoda wait karo…');
  });
  var logoutBtn = $('btn-logout');
  if (logoutBtn) logoutBtn.addEventListener('click', async function () {
    await signOut();
    setStatus('Logout ho gaya.');
    if (typeof showScreen === 'function') showScreen('landing');
  });

  /* Auth form. */
  var toggle = $('auth-toggle');
  if (toggle) toggle.addEventListener('click', function () {
    setAuthMode(authMode === 'login' ? 'signup' : 'login');
  });
  var submit = $('btn-auth-submit');
  if (submit) submit.addEventListener('click', async function () {
    /* FIX 29 Nov 2026: pehle user ko BATAO ke accounts load hue ya nahi —
       "band hain" kehna ghalat tha jab SDK sirf load ho raha hota tha. */
    if (!FB.configured) { setStatus('Accounts abhi load ho rahe hain — 5 second baad dobara try karo.', true); return; }
    var email = (($('auth-email') || {}).value || '').trim();
    var password = ($('auth-password') || {}).value || '';
    /* Client-side validation — ghalti foran saaf lafzon mein, bina net ke. */
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setStatus('Sahi email likho — jaise tumhara@email.com.', true); return; }
    if (!password || password.length < 6) { setStatus('Password kam se kam 6 harf ka rakho.', true); return; }
    var label = submit.textContent;
    submit.disabled = true;
    submit.textContent = authMode === 'signup' ? 'Account ban raha hai…' : 'Login ho raha hai…';
    try {
      if (authMode === 'signup') {
        var name = ($('auth-display-name') || {}).value || '';
        var username = ($('auth-username') || {}).value || '';
        setStatus('Account ban raha hai — thoda wait karo…');
        await signUp(email, password, name, username);
        setStatus('Account ban gaya — khush amdeed, ' + name.trim() + '!');
      } else {
        setStatus('Login ho raha hai — thoda wait karo…');
        await signIn(email, password);
        setStatus('Login ho gaya — khush amdeed!');
      }
      setTimeout(function () { if (typeof showScreen === 'function') showScreen('landing'); }, 600);
    } catch (e) {
      setStatus(friendlyAuthError(e), true);
    } finally {
      submit.disabled = false;
      submit.textContent = label;
    }
  });
  var googleBtn = $('btn-google');
  if (googleBtn) googleBtn.addEventListener('click', async function () {
    if (!FB.configured) { setStatus('Accounts abhi load ho rahe hain — 5 second baad dobara try karo.', true); return; }
    googleBtn.disabled = true;
    var gLabel = googleBtn.textContent;
    googleBtn.textContent = 'Google khul raha hai…';
    try {
      await signInGoogle();
      if (!FB._pendingGoogleUser) setStatus('Google se login ho gaya!');
    } catch (e) {
      setStatus(friendlyAuthError(e), true);
    } finally {
      googleBtn.disabled = false;
      googleBtn.textContent = gLabel;
    }
  });
  var googleSave = $('btn-google-save');
  if (googleSave) googleSave.addEventListener('click', async function () {
    var name = ($('google-display-name') || {}).value || '';
    var username = ($('google-username') || {}).value || '';
    googleSave.disabled = true;
    var gsLabel = googleSave.textContent;
    googleSave.textContent = 'Profile ban raha hai…';
    try {
      await completeGoogleProfile(name, username);
      setStatus('Profile ban gaya — khush amdeed!');
      setTimeout(function () { if (typeof showScreen === 'function') showScreen('landing'); }, 600);
    } catch (e) {
      setStatus(friendlyAuthError(e), true);
    } finally {
      googleSave.disabled = false;
      googleSave.textContent = gsLabel;
    }
  });
  /* Password dikhao/chhupao + bhool gaye (30 Nov 2026 audit). */
  var togglePw = $('btn-toggle-password');
  if (togglePw) togglePw.addEventListener('click', function () {
    var pw = $('auth-password');
    if (!pw) return;
    pw.type = pw.type === 'password' ? 'text' : 'password';
    togglePw.textContent = pw.type === 'password' ? '👁️' : '🙈';
  });
  var forgotBtn = $('btn-forgot-password');
  if (forgotBtn) forgotBtn.addEventListener('click', async function () {
    var email = (($('auth-email') || {}).value || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setStatus('Pehle sahi email likho — reset link usi par jayega.', true); return; }
    try {
      await resetPassword(email);
      setStatus('Password reset ka link ' + email + ' par bhej diya — inbox (ya spam) check karo.');
    } catch (e) {
      setStatus('Reset link nahi bheja ja saka — dobara try karo.', true);
    }
  });
  /* Meri Profile save karo. */
  var saveProfileBtn = $('btn-save-profile');
  if (saveProfileBtn) saveProfileBtn.addEventListener('click', async function () {
    var st = $('profile-status');
    var name = ($('profile-name') || {}).value || '';
    var bio = ($('profile-bio') || {}).value || '';
    try {
      await saveProfile(name, bio);
      if (st) st.textContent = 'Profile save ho gayi.';
    } catch (e) {
      if (st) st.textContent = friendlyAuthError(e);
    }
  });
  /* Incoming call modal — Accept / Decline. */
  var callAccept = $('btn-call-accept');
  if (callAccept) callAccept.addEventListener('click', function () {
    var code = pendingCallCode;
    dismissIncomingCall();
    if (code && window.MinSoniaApp && window.MinSoniaApp.joinRoomByCode) {
      window.MinSoniaApp.joinRoomByCode(code);
    }
  });
  var callDecline = $('btn-call-decline');
  if (callDecline) callDecline.addEventListener('click', async function () {
    var code = pendingCallCode;
    var fromUid = pendingCallFromUid;
    dismissIncomingCall();
    if (code && fromUid) {
      try {
        var chatId = await getOrCreateChat(fromUid);
        await sendChatMessage(chatId, '📞CALL-DECLINED:' + code);
      } catch (e) { /* ignore */ }
    }
  });
  /* DM mein call card ka Join button. */
  var dmBox = $('dm-messages');
  if (dmBox) dmBox.addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-call-join]');
    if (!btn) return;
    var code = btn.getAttribute('data-call-join');
    if (code && window.MinSoniaApp && window.MinSoniaApp.joinRoomByCode) {
      window.MinSoniaApp.joinRoomByCode(code);
    }
  });

  /* Friends screen. */
  var searchBtn = $('btn-friend-search');
  if (searchBtn) searchBtn.addEventListener('click', doSearchUser);
  var searchInput = $('friend-search');
  if (searchInput) searchInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') doSearchUser(); });
  /* Mobile-safe copy: pehle clipboard API, phir focus+select wala fallback.
     Kamyabi par hi "copy ho gaya" bolo — nakam ho to link select kar do
     taaki user long-press se khud copy kar sake. */
  function copyTextFb(text) {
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
  var copyInvite = $('btn-copy-invite');
  if (copyInvite) copyInvite.addEventListener('click', function () {
    var link = $('my-invite-link');
    var url = link ? link.value : '';
    if (!url) return;
    copyTextFb(url).then(function (ok) {
      if (ok) setFriendsStatus('Invite link copy ho gaya — WhatsApp par bhej do.');
      else {
        setFriendsStatus('Auto-copy nahi hua — link ko select kar ke khud copy karo.');
        if (link) { link.focus(); link.select(); }
      }
    });
  });

  /* Friends list actions (event delegation). */
  var flist = $('friends-list');
  if (flist) flist.addEventListener('click', async function (e) {
    var btn = e.target.closest('button[data-act]');
    if (!btn) return;
    var uid = btn.getAttribute('data-uid');
    var act = btn.getAttribute('data-act');
    try {
      if (act === 'call') {
        var nm = btn.getAttribute('data-name') || 'Dost';
        setFriendsStatus(nm + ' ko call kar rahe hain — room ban raha hai…');
        await startCall(uid, nm);
        setFriendsStatus('Call ka invite bhej diya — ' + nm + ' accept kare to awaz shuru hogi.');
      } else if (act === 'chat') {
        var chatId = await getOrCreateChat(uid);
        openChatView(chatId);
      } else if (act === 'remove') {
        var nm = btn.getAttribute('data-name') || 'dost';
        if (window.confirm(nm + ' ko doston se hatana hai?')) { await removeFriend(uid); }
      } else if (act === 'block') {
        var nm2 = btn.getAttribute('data-name') || 'user';
        if (window.confirm(nm2 + ' ko block karna hai? Woh tumhe message ya room mein nahi dekh sakega.')) {
          await blockUser(uid, btn.getAttribute('data-username') || '', nm2);
          setFriendsStatus(nm2 + ' block ho gaya.');
        }
      }
    } catch (err) {
      setFriendsStatus('Kaam nahi hua — dobara try karo.');
    }
  });

  /* Incoming requests (delegation). */
  var incoming = $('incoming-requests');
  if (incoming) incoming.addEventListener('click', async function (e) {
    var btn = e.target.closest('button[data-req]');
    if (!btn) return;
    try {
      await respondRequest(btn.getAttribute('data-id'), btn.getAttribute('data-req') === 'accept');
      setFriendsStatus(btn.getAttribute('data-req') === 'accept' ? 'Dost add ho gaya!' : 'Request reject kar di.');
    } catch (err) {
      setFriendsStatus('Kaam nahi hua — dobara try karo.');
    }
  });

  /* Blocked list — unblock (delegation). */
  var blocked = $('blocked-list');
  if (blocked) blocked.addEventListener('click', async function (e) {
    var btn = e.target.closest('button[data-unblock]');
    if (!btn) return;
    await unblockUser(btn.getAttribute('data-unblock'));
  });

  /* Chat list — open a chat (delegation). */
  var clist = $('chats-list');
  if (clist) clist.addEventListener('click', function (e) {
    var row = e.target.closest('[data-chat]');
    if (row) openChatView(row.getAttribute('data-chat'));
  });

  /* Chat view. */
  var backBtn = $('btn-chat-back');
  if (backBtn) backBtn.addEventListener('click', function () {
    if (activeChatUnsub) { try { activeChatUnsub(); } catch (err) { /* ignore */ } activeChatUnsub = null; }
    activeChatId = null;
    activeChatOtherUid = '';
    if (typeof showScreen === 'function') showScreen('chats');
  });
  var dmReportBtn = $('btn-dm-report');
  if (dmReportBtn) dmReportBtn.addEventListener('click', function () {
    if (!FB.user) { setChatStatus('Report karne ke liye pehle login karo.'); return; }
    if (!activeChatOtherUid) return;
    if (typeof openReportForUser === 'function') openReportForUser(activeChatOtherUid, friendName(activeChatOtherUid), '');
  });
  var sendBtn = $('btn-dm-send');
  if (sendBtn) sendBtn.addEventListener('click', async function () {
    var input = $('dm-input');
    var text = (input.value || '').trim();
    if (!text || !activeChatId) return;
    input.value = '';
    try { await sendChatMessage(activeChatId, text); } catch (err) {
      if (err && err.message === 'BAD_WORDS') setChatStatus('Ye lafz yahan nahi chalte — dobara saaf lafzon mein likho.');
      else setChatStatus('Message nahi gaya — dobara try karo.');
    }
  });
  var dmInput = $('dm-input');
  if (dmInput) dmInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); var b = $('btn-dm-send'); if (b) b.click(); }
  });
}

/* Render blocked list (needs profile names — best-effort). */
async function renderBlockedList() {
  var box = $('blocked-list');
  if (!box) return;
  var ids = Array.from(FB.blocked);
  if (!ids.length) { box.innerHTML = '<p class="hint">Koi blocked user nahi.</p>'; return; }
  var rows = [];
  for (var i = 0; i < ids.length; i++) {
    var p = friendsCache[ids[i]];
    if (!p) {
      try {
        var snap = await F.getDoc(F.doc(fbDb, 'users', ids[i]));
        if (snap.exists()) { p = Object.assign({ uid: ids[i] }, snap.data()); friendsCache[ids[i]] = p; }
      } catch (e) { /* ignore */ }
    }
    var nm = p ? (p.displayName || p.username || ids[i]) : ids[i];
    rows.push('<div class="row"><div class="row-main"><div class="row-title">' + esc(nm) + '</div></div>' +
      '<div class="row-btns"><button class="btn small ghost" data-unblock="' + esc(ids[i]) + '">Unblock</button></div></div>');
  }
  box.innerHTML = rows.join('');
}

/* ---------------- Boot -------------------------------------------------------- */
if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', async function () {
    wireUI();
    var ok = await loadFirebase();
    if (ok) attachAuthListener();
  });
}
