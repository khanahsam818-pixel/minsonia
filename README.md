# MinSonia — Doston ke Voice Rooms

**MinSonia** SUGO jaisi voice-chat apps ka saaf aur muft alternative hai:
- **Sirf apne log** — room sirf wohi join kar sakta hai jiske paas invite link ho. Koi stranger nahi.
- **No coins, no payments** — baat karna hamesha muft hai. Koi host spam nahi, koi top-up pressure nahi.
- **Roman Urdu + English UI** — mobile-first, bade buttons, dark premium design.
- **Kuch save nahi hota** — room band karte hi sab khatam. Koi recording nahi.

## Features (MVP)

- Room banao (topic + apna naam) — short code banta hai, e.g. `MEHFIL-4821`
- Link/code se join karo — phone browser se, koi app install nahi
- Live voice (WebRTC mesh audio) + bolne wale ka highlight (speaking indicator)
- Mic mute/unmute, participant list, in-room text chat
- Invite link copy karo, leave karo
- Host chala jaye to baqi logon mein se naya host khud chun liya jata hai

## Features (Phase 1a — NEW)

- **Accounts (Firebase Auth, free tier):** email + password sign up/login, Google sign-in, unique username (dost tumhe username se dhoondenge), session save rehta hai, logout.
- **Friends system:** username se dhoondo, friend request bhejo/accept/reject karo, friends list (online status ke saath), dost hatao, block/unblock karo. **Koi random discovery nahi** — sirf username, invite link (`?add=<username>`) ya share code.
- **1-to-1 chat:** sirf doston ke beech private chat (text, seen status), Firestore par save hoti hai.
- **Host controls (voice rooms mein):** host kisi ka mic band kar sakta hai, kisi ko room se nikaal sakta hai, room lock kar sakta hai (locked = sirf host ke friends join karein), aur kisi ko report kar sakta hai (Firestore `reports` mein jata hai).
- **Security rules** (`firestore.rules`): apni profile sirf tum, chat/dosti sirf members, reports likh sakta hai koi bhi lekin parh nahi sakta (admin role abhi nahi — Phase 1b).

## Redesign + robustness (29 Nov 2026)

- **Premium design:** branded top bar (logo mark + gradient naam), hero with 3 step cards, segmented tabs, gold-gradient buttons, soft shadows — mobile-first, dark + gold.
- **Slow connection par kabhi toota hua page nahi:** index.html mein **critical CSS inline** hai — style.css late aaye to bhi page dark aur saaf dikhta hai, aur `.hidden` cheezein chhupi rehti hain.
- **Auth bar:** Login/Logout kabhi ek saath nahi dikhte — JS `style.display` se chalti hai (sirf CSS class par bharosa nahi). Auth state pata chalne tak "Loading…" skeleton dikhta hai.
- **"Setup baqi hai" banner** sirf tab dikhta hai jab config check chal kar fail ho. Firebase SDK load na ho (slow/offline) to "Internet slow hai — Dobara Try Karo" retry banner aata hai, setup wala message nahi.
- **PeerJS self-hosted:** `peerjs.min.js` (v1.5.4) repo mein hai — voice rooms ke liye unpkg CDN ki zaroorat nahi. Firebase SDK Google CDN par hi hai (auth/firestore ko Google servers chahiye hi), lekin load fail hone par retry banner hai.

## Firebase setup (project ban chuka hai ✅ — sirf 2 steps baqi hain)

Firebase project **live hai** (29 Nov 2026 ~18:12 PKT): project "MinSonia", Spark **FREE** plan (no billing), Auth **Email/Password + Google enabled**, Firestore **production mode, asia-south1 (Mumbai)**, web app registered. Config `firebase-config.js` mein lag chuki hai — "Setup baqi hai" wala message ab nahi aayega.

**Baqi steps:**

1. **Firestore rules lagao (zaroori — warna app ka data kaam nahi karega):** Firebase Console → Firestore Database → Rules tab → `firestore.rules` file ka poora content paste karo → **Publish** dabao.
2. **Site par upload karo:** GitHub Pages repo mein files upload karo (`index.html`, `style.css`, `app.js`, `firebase-config.js`, `utils.js`, `firebase-app.js`, aur `peerjs.min.js`) — `firestore.rules` upload mat karo (wo sirf Console ke liye hai).

> Agar kabhi project dobara banana ho to purane steps ye the: console.firebase.google.com → "Add project" → naam `minsonia` → Analytics off → Create; phir web app add kar ke config copy karo; Auth mein Email/Password + Google enable karo; Firestore production mode mein banao.

## Kaise chalaye (local)

```bash
cd ~/workspace/minsonia
python3 -m http.server 8000
```

Phir browser mein kholo: `http://localhost:8000/`

> Mic ke liye browser ko permission deni hogi. Localhost par mic chalta hai.

## Free hosting (GitHub Pages)

1. GitHub par ek naya public repo banao (e.g. `minsonia`).
2. Is folder ki files upload karo: `index.html`, `style.css`, `app.js`, `firebase-config.js`, `utils.js`, `firebase-app.js`, aur `peerjs.min.js`. (`firestore.rules` upload mat karo — wo Firebase Console ke liye hai.)
3. Repo Settings → Pages → Source: `main` branch → Save.
4. Site live: `https://<tumhara-username>.github.io/minsonia/`

GitHub Pages HTTPS par hota hai, is liye doston ke phone par mic bina masle ke chalega. Koi server, koi kharcha nahi.

## Doston ko kaise join karwayein

1. Room banao — code milega, e.g. `MEHFIL-4821`.
2. **Link Copy Karo** dabao aur WhatsApp par bhej do.
3. Dost link khole, apna naam likhe, **Join Karo** dabaye, mic allow kare — bas.

## Tech (100% free)

- **Voice:** WebRTC mesh audio via [PeerJS](https://peerjs.com/) free cloud signalling (`0.peerjs.com`). Library self-hosted hai (`peerjs.min.js`, v1.5.4) — koi third-party CDN load nahi. Koi API key nahi, koi account nahi.
- **Discovery:** room creator ka Peer ID hi host ID hota hai (`minsonia-<CODE>-host`). Joiner pehle host se connect hota hai, host participant list deta hai, phir sab peer-to-peer connect hote hain.
- **Accounts + data (Phase 1a):** [Firebase](https://firebase.google.com/) Spark (free) tier — Auth (email + Google) + Firestore (profiles, friends, chats, reports). SDK CDN se aata hai (`firebase-app.js`), koi build step nahi.
- **Stack:** static files, koi build step nahi. Firestore rules `firestore.rules` mein hain.

## Phase 1a mein kya test hona baqi hai (asli Firebase + real phones chahiye)

- Firebase project banana + config paste karna + rules publish karna (upar steps).
- 2 phones se: sign up → username search → friend request accept → 1-to-1 chat → room mein host mute/kick/lock/report.
- Google sign-in popup mobile browser par.
- Mic/voice abhi bhi real phones par test karna hai (is VM par mic nahi hai).

## Known limits (MVP)

- **Chhote rooms ke liye hai (4–8 log).** Mesh audio mein har banda har bande ko stream bhejta hai — 8 se zyada logon par phone par load aur bandwidth barh jata hai.
- **Host migration basic hai:** host ke jaane par naya host khud chun liya jata hai, lekin us waqt naye joiners 1–2 second ruk sakte hain. Purane members ki baat chalti rehti hai.
- **Host controls (Phase 1a mein aa gaye):** host kisi ko mute/kick kar sakta hai, room lock kar sakta hai, report kar sakta hai. Reports Firebase Console se dekhi jayengi (abhi koi admin panel nahi — Phase 1b).
- **PeerJS free cloud par depend karta hai.** Agar PeerJS cloud down ho, rooms nahi banenge. Ye free tier ki limit hai — apna signalling server (PeerJS Server, free aur self-hosted) baad mein lagaya ja sakta hai.
- **Mic ke liye HTTPS ya localhost chahiye.** Plain `http://` site par phone ka mic nahi chalega — is liye GitHub Pages (HTTPS) use karo.

## Signup fix (29 Nov 2026 ~20:10)

User ne report kiya: account create karte hain to aage hi nahi badhta — click hota hai magar kuchh nahi hota.
- **CRITICAL — Signup KABHI kaam hi nahi karta tha:** `signUp()` mein username "pehle se liya hua hai ya nahi" ka check account banne se PEHLE hota tha, jab user abhi login nahi hota — aur Firestore rules bina login ke `usernames` parhne nahi dete, is liye har signup `permission-denied` par fail hota tha. Asli check ab sirf `createProfile()` ki transaction mein hai (account banne ke baad, login ke saath). Live end-to-end test se verify: signup + login + duplicate username reject (USERNAME_TAKEN, koi orphan account nahi) — sab PASS.
- **Ghalti nazar hi nahi aati thi:** error message kachha English ("Missing or insufficient permissions.") tha aur chhota sa text tha. Ab: saare errors Roman Urdu mein, laal rang mein, aur `permission-denied` / `too-many-requests` / `popup-blocked` ke alag saaf messages.
- **Button "mra hua" lagta tha:** click par koi movement nahi dikhti thi. Ab: button par "Account ban raha hai…" likha aata hai + status mein "thoda wait karo…", aur email/password ki ghalti foran (bina net ke) batayi jati hai.
- **SDK load atak sakta tha:** Firebase SDK ke import par 20 second ka timeout — atakne par retry banner aata hai, hamesha ka hang nahi.
- **Test accounts:** end-to-end test ke liye banaye gaye test account + docs cleanup kiye gaye (auth user delete; Firestore docs rules ki wajah se client se delete nahi hote, is liye Console se delete karne hain — dekhiye neeche).
- **Note:** test ke baad ek orphan `users` + `usernames` doc reh sakta hai (displayName "Test User", username `tst` + 6 digits) — ye sirf Console se delete hota hai (rules `delete: if false` kehte hain), app par iska koi asar nahi.

## Audit + fixes (29 Nov 2026 ~19:30)

User ne kaha: SUGO ke muqable mein

User ne kaha: SUGO ke muqable mein abhi bhi boring/unprofessional lagti hai — har angle (editor, user, designer, engineer, developer, advocate, competitor) se check karo aur sab theek karo. Audit mein mile issues + fixes:

- **CRITICAL — Friend request accept fail hoti thi:** ek hi transaction mein dosti + chat ban rahi thi, lekin rules ke mutabiq chat tabhi ban sakti hai jab dosti pehle se ho — transaction ke andar ki likhai rules ko nazar nahi aati, is liye poori accept fail ho jati. Ab dosti pehle (transaction), chat baad mein (alag write).
- **Chat list listener fail ho sakta tha:** `array-contains` + `orderBy` ke liye Firestore mein composite index chahiye — index na ho to listener khamoshi se fail. `orderBy` hataya (client waise bhi sort karta hai) + listeners par error messages.
- **Safety gap — ex-dost/blocked user phir bhi DM bhej sakta tha:** chat doc dosti khatam hone par bhi rehta tha aur rules sirf "chat member" check karte the. Ab: rules mein message sirf doston ke beech (dosti maujood ho to), chat update sirf `lastMessage`/`lastMessageAt`, aur client purani chats chhupata hai + kholne nahi deta. ⚠️ **Rules file badli hai — Firebase Console mein dobara publish karna ZAROORI hai.**
- **Report sirf host kar sakta tha:** ab har participant ke tile par Report button hai; DM view mein bhi Report button hai.
- **Join karne par khaali room mein phansna:** host na mile to wapas landing par message ke saath; room banate waqt code takra jaye to auto-retry + timeout (buttons kabhi atakenge nahi). Mic/HTTPS guard bhi hai.
- **Joiner ko room ka topic/lock nahi dikhta tha:** host ab welcome mein topic + lock bhejta hai. Host badalne par lock imaandaari se unlock ho jata hai (naya host purane host ka lock nahi jaanta) + sab ko message.
- **SUGO-feel (bina coins/strangers):** free reactions (👏❤️😂), topic chips, aakhri room shortcut (ek tap mein dobara join), room count pill, code tap-to-copy, naam sync (dono boxes), code auto-capital, apne message ka alag rang, DM empty state.
- **Wording/imaandaari:** "Mic ki permission de rahe hain" → "maang rahe hain"; "kuch save nahi hota" → saaf likha ke room ki baat save nahi hoti, sirf 1-to-1 chat save hoti hai; developer wali "Setup baqi hai (README...)" wording hata kar user wording; safety card + 16+ age note (footer + signup).
- **Design/a11y:** email keyboard (`type=email`), username/code fields par autocapitalize/autocorrect off, focus-visible outline, tiny buttons 32px → 38px, user-chip naam truncate, reduced-motion support, Escape se modal band, scripts `defer`, lock button guest host ko nahi dikhta, leave par UI reset (mute/chat/lock).
