/* ============================================================================
   MinSonia — pure helpers (Phase 1a)
   No browser APIs, no imports: app.js aur firebase-app.js dono use karte
   hain, aur Node se unit-test bhi ho jata hai.
   ========================================================================== */

'use strict';

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/* Username: 3-20 chars, chhote harf / number / underscore, pehla harf letter. */
function normalizeUsername(u) {
  return (u || '').trim().toLowerCase().replace(/\s+/g, '');
}

function isValidUsername(u) {
  return /^[a-z][a-z0-9_]{2,19}$/.test(normalizeUsername(u));
}

/* Do users ke liye ek hi deterministic id (dosti + chat dono ke liye).
   Order se farq nahi padta: makePairId('a','b') === makePairId('b','a'). */
function makePairId(uidA, uidB) {
  return [uidA, uidB].sort().join('_');
}

/* Invite link: ?add=<username> — sirf username se add, koi random nahi. */
function parseAddParam(search) {
  try {
    var params = new URLSearchParams(search || '');
    var u = normalizeUsername(params.get('add') || '');
    return isValidUsername(u) ? u : '';
  } catch (e) {
    return '';
  }
}

function makeInviteLink(origin, pathname, username) {
  return origin + pathname + '?add=' + encodeURIComponent(username);
}

/* Chhota share code — user apne doston ko bol kar bhi de sakta hai. */
function makeShareCode() {
  var chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  var out = '';
  for (var i = 0; i < 6; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function formatTime(date) {
  try {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch (e) {
    return '';
  }
}

/* Firestore Timestamp / Date / number — sab ko Date mein badlo. */
function toDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  if (typeof v.toDate === 'function') { try { return v.toDate(); } catch (e) { return null; } }
  if (typeof v === 'number') return new Date(v);
  if (v.seconds) return new Date(v.seconds * 1000);
  return null;
}

/* "5 min pehle" jaisa waqt — lastSeen ke liye. */
function timeAgo(date) {
  if (!date) return 'kabhi nahi';
  var s = Math.floor((Date.now() - date.getTime()) / 1000);
  if (s < 60) return 'abhi';
  var m = Math.floor(s / 60);
  if (m < 60) return m + ' min pehle';
  var h = Math.floor(m / 60);
  if (h < 24) return h + ' ghante pehle';
  var d = Math.floor(h / 24);
  return d + ' din pehle';
}

/* Saaf Baat filter (30 Nov 2026 audit): gaali / gandi language par
   message bhejne se pehle roko. List jaan-boojh kar chhoti aur sirf
   saaf gaaliyon tak mehdood hai — aam Roman Urdu lafz (e.g. "kutta"
   pyaar se kehna) galti se block na hon, is liye word-boundary match
   hota hai. Ye client-side pehli line hai; report/block hi asal
   moderation hai (server-side filter Phase 1b). */
var BAD_WORDS = [
  'madarchod', 'madar chod', 'behenchod', 'behen chod', 'bhenchod',
  'chutiya', 'chutiye', 'chutia', 'lodu', 'lund', 'randi', 'randi',
  'harami', 'haramzada', 'haramzadi', 'kutti', 'kuttiya',
  'fuck', 'fucker', 'motherfucker', 'bitch', 'bastard', 'whore', 'slut'
];

function containsBadWords(text) {
  var t = ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ') + ' ';
  for (var i = 0; i < BAD_WORDS.length; i++) {
    var w = BAD_WORDS[i];
    if (w.indexOf(' ') !== -1) {
      if (t.indexOf(' ' + w + ' ') !== -1) return true;
    } else {
      var re = new RegExp('(^|[^a-z])' + w + '([^a-z]|$)');
      if (re.test(t)) return true;
    }
  }
  return false;
}

if (typeof window !== 'undefined') {
  window.MinSoniaUtils = {
    escapeHtml: escapeHtml,
    normalizeUsername: normalizeUsername,
    isValidUsername: isValidUsername,
    makePairId: makePairId,
    parseAddParam: parseAddParam,
    makeInviteLink: makeInviteLink,
    makeShareCode: makeShareCode,
    formatTime: formatTime,
    toDate: toDate,
    timeAgo: timeAgo,
    containsBadWords: containsBadWords,
    BAD_WORDS: BAD_WORDS
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    escapeHtml: escapeHtml,
    normalizeUsername: normalizeUsername,
    isValidUsername: isValidUsername,
    makePairId: makePairId,
    parseAddParam: parseAddParam,
    makeInviteLink: makeInviteLink,
    makeShareCode: makeShareCode,
    formatTime: formatTime,
    toDate: toDate,
    timeAgo: timeAgo,
    containsBadWords: containsBadWords,
    BAD_WORDS: BAD_WORDS
  };
}
