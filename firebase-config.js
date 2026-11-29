/* ============================================================================
   MinSonia — Firebase config (Phase 1a)
   ----------------------------------------------------------------------------
   Yahan apne Firebase project ki ASLI values paste karo. Ye values Firebase
   Console → Project settings → "Your apps" → Web app mein milti hain.
   (Firebase project banana: README.md mein steps hain.)

   IMPORTANT:
   - Ye keys public hoti hain (browser mein dikhti hain) — inhe secret mat
     samjho. Asli security `firestore.rules` se hoti hai, keys se nahi.
   - Jab tak values "PASTE_..." wali hain, app Firebase ke baghair chalegi
     (guest voice rooms kaam karenge) aur ek friendly message dikhayegi:
     "Setup baqi hai — Firebase config lagana hai".
   ========================================================================== */

var MINISONIA_FIREBASE_CONFIG = {
  apiKey: "AIzaSyDorGvvui97SBb_OEa2HLi3IwTRBsnEzS8",
  authDomain: "minsonia-f49ec.firebaseapp.com",
  projectId: "minsonia-f49ec",
  storageBucket: "minsonia-f49ec.firebasestorage.app",
  messagingSenderId: "758118931433",
  appId: "1:758118931433:web:94d5ad2f8f619343e38978"
};

/* Asli config lagi hai ya abhi bhi placeholder hai? */
function minsoniaFirebaseConfigured(cfg) {
  cfg = cfg || (typeof MINISONIA_FIREBASE_CONFIG !== 'undefined'
    ? MINISONIA_FIREBASE_CONFIG : null);
  if (!cfg) return false;
  var required = ['apiKey', 'authDomain', 'projectId', 'appId'];
  for (var i = 0; i < required.length; i++) {
    var v = cfg[required[i]];
    if (typeof v !== 'string' || v.length === 0 || v.indexOf('PASTE_') === 0) return false;
  }
  return true;
}

/* Node-based testing ke liye export. */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    MINISONIA_FIREBASE_CONFIG: MINISONIA_FIREBASE_CONFIG,
    minsoniaFirebaseConfigured: minsoniaFirebaseConfigured
  };
}
