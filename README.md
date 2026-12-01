# MinSonia — Doston ke Voice Rooms

**MinSonia** SUGO jaisi voice-chat apps ka saaf aur muft alternative hai:
- **Sirf apne log** — room sirf wohi join kar sakta hai jiske paas invite link ho. Koi stranger nahi.
- **No coins, no payments** — baat karna hamesha muft hai. Koi host spam nahi, koi top-up pressure nahi.
- **Roman Urdu + English UI** — mobile-first, bade buttons, dark premium design.
- **Room ki baat-cheet save nahi hoti** — room band karte hi sab khatam. Koi recording nahi. (Sirf doston wali 1-to-1 chat save hoti hai — woh Firestore par hai, room ki baat kabhi save nahi hoti.)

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

- **Voice (30 Nov 2026 — Firestore signalling):** WebRTC mesh audio — offer/answer/ICE candidates **Firestore** docs mein (`rooms/{code}/signals`), audio + data channel seedhe RTCPeerConnection par. Firebase user ke phone par pehle se kaam karta hai (signup/chat), is liye rooms ab usi raste se bante hain. **PeerJS free cloud (`0.peerjs.com`) sirf fallback hai** — jab Firestore rules publish na hon ya Firebase load na hua ho. Library self-hosted hai (`peerjs.min.js`, v1.5.4) — koi third-party CDN load nahi. Koi API key nahi, koi account nahi. **Rules publish karna zaroori hai** (Console → Firestore → Rules → `firestore.rules` paste → Publish), warna app PeerJS fallback par chalta rahega.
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
- **Firestore signalling (primary) — PeerJS sirf fallback.** Rooms ab Firebase se bante hain; PeerJS cloud down ho ya phone ke net se unreachable ho to bhi rooms banenge (jab tak Firebase chalta hai). PeerJS fallback tabhi use hota hai jab Firestore rules publish na hon ya Firebase SDK load na hua ho.
- **Mic ke liye HTTPS ya localhost chahiye.** Plain `http://` site par phone ka mic nahi chalega — is liye GitHub Pages (HTTPS) use karo.

## Room fix round (29 Nov 2026 ~20:45)

User ne report kiya: Room Banao dabao to click hota hai magar kuchh aage nahi badhta. Headless Chromium se poora click-through test kiya (fake mic) — ye bugs mile aur fix hue:
- **CRITICAL — Mic permission ka jawab na aaye to hamesha atak jata tha:** `getUserMedia()` ka koi timeout nahi hota — phone par prompt ignore/atak jaye to promise kabhi settle nahi hota, buttons hamesha disable rehte, status chhoti line par atka rehta. Ab: **15 second ka mic timeout** — jawab na aaye to buttons wapas on + saaf wajah ("browser ke upar wale prompt mein Allow dabao, ya page dobara kholo") + Retry button. Late aane wala mic foran band kar diya jata hai.
- **Join karne par host jawab na de to khaali room mein phansna:** peer khul jata tha lekin host ka `welcome` kabhi na aata to user room UI mein hamesha rehta. Ab: **10 second ka join watchdog** — jawab na aaye to room se nikaal kar wajah batao.
- **Late 'open' race:** 10s timeout peer destroy kar deta tha, lekin late `open` event phir bhi destroyed peer par room khol deta tha (nakli room). Ab: `_msDead` guard — timeout ke baad ka `open` ignore.
- **Host migration atak sakta tha:** `tryClaimHost` par na timeout tha, na error message (errors khamoshi se nigal liye jate the). Ab: 10s timeout + saaf message.
- **Ghalat message:** `new Peer()` throw hone par "Mic nahi mila" dikhta tha (user mic check karta rehta). Ab: alag message — "Voice system nahi khul saka — Chrome update karo ya Chrome se kholo."
- **Mic errors alag-alag:** NotFoundError (koi mic nahi) aur NotReadableError (mic kisi aur app ne pakda) ke apne saaf messages.
- **Progress nazar hi nahi aata tha:** button sirf grey hota tha, label wahi rehta tha, status chhoti line mein tha. Ab: button par spinner + "Room ban raha hai…", bara banner (progress sunehri / error laal) jo nazar aate hi scroll hota hai, aur error par **Dobara Try Karo** button (form dobara bharna nahi parta).
- **Voice server ka early warning:** page khulte hi `https://0.peerjs.com/` check — reachable na ho to banner ("Voice server se connection slow ya band lag raha hai") + Dobara Check Karo. Sirf warning hai, HTTPS reachable hona WSS ki guarantee nahi.
- **Login button SDK ka wait karta tha:** Firebase SDK slow load hone par auth bar par sirf "Loading…" dikhta tha — Login dabana hi nahi jata tha. Ab: Login button shuru se dikhta hai; SDK load hone se pehle dabao to auth screen khul kar batata hai "Accounts load ho rahe hain — thoda wait karo…". (SUGO rule: entry kabhi slow dependency par na ruke.)
- **Akele room mein agla step nahi dikhta tha:** ab 1 bande par hint — "Abhi tum akele ho — Link Copy Karo dabao aur doston ko WhatsApp par bhejo."
- **Cache-buster:** sab local files par `?v=20261129d` — **har deploy par version badhao** (index.html mein 6 jagah), warna phone par purani cached file chalti rehti hai aur user ko lagta hai fix aaya hi nahi.
- **Test:** 11 headless-Chromium scenarios (fake mic) — mic hang, mic denied, Peer throw, PeerJS unreachable (create+join), join watchdog, in-room controls (mute/chat/reaction/copy/leave), CSS blocked, voice probe, slow-SDK entry — sab PASS. Signup E2E dobara verify (T0–T3 PASS). Test username is dafa: `tst951894` — orphan users+usernames docs Console se delete karne hain (rules client delete nahi dete).
- **Abhi bhi real-phone test chahiye:** 2-phone voice test (PeerJS success path is VM par test nahi ho sakta — sandbox `wss://0.peerjs.com` block karta hai).

## SUGO patterns adopted (fresh research 29 Nov 2026 — blog.sugo.com + reviews)

SUGO ki smoothness ki asal wajah: **5-second registration** (download se sunne tak 1 minute se kam), **themed rooms ka grid** (music/emotions/games/regional), **listener-first entry** (pehle suno, phir "join-seat" se bolo), **clear roles** (host/speaker/listener), **icebreaker prompts** (khaamoshi na ho), **har tap par foran feedback**, **visible safety controls** (report/mute/block).
- **Adopt kiya (clean versions):** har tap par foran visible feedback (spinner/label/banner); guest bina account ke room mein aa sakta hai (listen-first jaisa); roles saaf (host badge, speaking highlight, mic state); topic chips + room topic = icebreaker; safety controls har tile par; akele room mein clear next step (invite hint); early connection warning.
- **Deliberately NAHI liya:** coins/gifts-for-money, stranger discovery/public room grid, PK battles (paise wale), random matching, video calls with strangers, levels/VIP/status, ads. MinSonia friends-first hai — public discovery hamare usool ke khilaf hai.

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

## Room v2 — SUGO jaisa stage, saaf tareeqe se (29 Nov 2026 ~21:30)

Ahsam ne apne room + SUGO ke room ke screenshots bheje — SUGO ka room game jaisa stage hai, hamara saaf form tha. Room v2 mein stage wala feel laya gaya, **bina coins/strangers/PK/gifts ke**:

- **8 seats grid (4×2):** host hamesha Seat 1 par — sunehra takht + 👑 crown; baaki seats join order mein; khaali seat par **+** tap karo to invite sheet khulti hai (link + Copy + WhatsApp); locked room mein khaali seat par 🔒.
- **4 themes (sirf CSS gradients, koi image nahi):** ☕ Chai Shaam / 🌙 Raat / ✨ Mehfil / 🏎️ Garage — host room banate waqt chunta hai, room ke andar bhi badal sakta hai; joiners ko theme welcome message se milti hai.
- **Photo avatars:** Google sign-in wale ki photo tile + avatars row mein; photo na ho ya load na ho to letter avatar (fallback).
- **Sticky bottom toolbar:** 😊 Emoji / 💬 Chat (unread badge ke saath) / 🎙️ Mic / 🔗 Invite / 🚪 Leave — chat panel ab default khula rehta hai.
- **Inline chat + Saaf Baat:** chat mein "Saaf Baat: sirf dost, koi gandi baat nahi — tang kare to Report karo" + **Share** pill (invite link copy); band chat mein aane wale message par unread badge, kholte hi saaf.
- **Dosti Points (muft, sirf maza):** room mein aane par +5, har minute +1, har reaction +1 — sirf is phone par (localStorage), koi khareedari nahi, koi leaderboard nahi.
- **Mic pehle se ON:** room khulte hi mic chalu hota hai — tile "Bol rahe ho", button "Mic Band Karo" (headless test se verify).
- **Seat ke andar host buttons chhote:** Mute/Nikaalo/Report ab compact hain taake seat lambi na ho.

**SUGO se jaan-boojh kar NAHI liya (aur kyun):** paid PK (paise wala muqabla), paid gifts (coin-drain), stranger discovery (sirf dost), levels/VIP (dikhawa), ads (room mein kabhi nahi), Points ka khareedna (hamare points muft + cosmetic).

**Tests (headless Chromium, stub Peer + fake mic — 390px phone viewport): 31/31 PASS, 0 page errors** — 8 seats, host throne Seat 1 + crown, mic ON at open, theme pick + switch, photo avatar (valid photo img, tooti photo letter fallback), mute toggle, emoji picker + reaction + points, unread badge, lock/unlock (5 locked seats), seat tap invite, leave + reset. ⚠️ VM par asli PeerJS voice test nahi ho sakta (wss blocked) — **2 phones se real test abhi bhi zaroori hai** (signup, dost add, chat, asli awaz, host controls).

## Invite/Share fix + full self-test (30 Nov 2026 ~04:45)

Ahsam ne Room v2 ka screenshot bheja: **Invite aur Share dabane par kuchh nahi hota tha.** Headless test se asal wajah mili:

- **Copy kaam kar raha tha — feedback nazar nahi aata tha.** Invite/Share sirf upar wali chhoti `#room-status` line badalte the, jo scroll karne par screen se bahar hoti hai. User neeche toolbar/chat par hota hai — is liye "kuchh nahi hua" lagta tha. (Clipboard write khud sahi URL ke saath call ho raha tha.)
- **Copy fail hone par bhi "copy ho gaya" keh diya jata tha.** Friends screen ka Copy button clipboard fail hone par bhi success message dikhata tha, aur fallback try hi nahi karta tha. Purana `fallbackCopy` mobile par bina focus/select ke chup chaap fail ho jata hai.

**Fixes (iss round mein):**
- **Invite sheet (modal):** Invite / Share pill / khaali seat / room code / akele-hint — sab ek hi sheet kholte hain. Sheet khud visible feedback hai (tap karte hi khulti hai), link saamne dikhta hai (fail ho to user long-press se khud copy kar sake), **Copy Karo** + **WhatsApp par Bhejo** (wa.me link prefilled) + **Share…** (navigator.share, jab available ho) buttons.
- **Robust copy (`copyTextRobust`):** clipboard API → mobile-safe textarea fallback (fixed + focus + select + setSelectionRange) → **Promise<boolean>**: kamyabi par hi "✅ Link copy ho gaya", nakami par "⚠️ Auto-copy nahi hua — link ko daba kar hold karo aur Copy chuno." Jhootha success kabhi nahi.
- **Room toast:** `#room-status` ke saath-saath ek fixed toast (screen ke neeche, toolbar ke upar) — room ke andar har status message ab scroll ki parwah kiye baghair nazar aata hai (mic/kick/lock/join sab).
- **Hint theek ki:** "Link Copy Karo dabao" (aisa koi button tha hi nahi) → asal **Invite dabao** button.
- **Friends screen copy bhi theek:** wahi robust copy + imaandaar message; fail ho to link select kar deta hai.

**CRITICAL — Friend request live mein KABHI bheji hi nahi ja sakti thi (rules bug, live probe se sabit):**
- `sendFriendRequest` pehle `getDoc(friendships/pairId)` karta hai (ALREADY_FRIENDS check). Dosti na ho to doc maujood hi nahi hota — aur rules mein `resource.data.users` wala read na-maujood doc par **permission-denied** deta hai. Is liye request bhejna hamesha fail hota tha.
- Wahi masla `chats/{chatId}` read mein tha: `respondRequest` (accept) aur `getOrCreateChat` mein na-maujood chat ka `getDoc` deny hota tha — **accept bhi fail hota**.
- **Fix (`firestore.rules`):** dono read rules ab doc ID se check karte hain (`request.auth.uid in pairId.split('_')` / `chatId.split('_')`) — pair id hi dono uids hai, doc ho ya na ho rule ek jaisa chalta hai. ⚠️ **Rules file badli hai — Firebase Console mein dobara publish karna ZAROORI hai, warna live mein friend request/accept abhi bhi fail honge.** Publish ke baad dobara e2e test chala kar verify karna hai.

**Tests (iss round — 30 Nov 2026):**
- **Headless Chromium full suite (390px, stub Peer + fake mic): 29/29 PASS × 3 modes = 87 checks** — clipboard normal, clipboard band (fallback), copy poori tarah fail (imaandaar warning). Invite/Share/seat/code/hint sab sheet kholte hain, WhatsApp wa.me link sahi, toast scroll ke neeche bhi nazar aata hai, mic toggle, reactions, chat, theme, join + welcome, join watchdog (dead room se wapas), landing buttons, tabs, friends invite copy.
- **Firebase e2e (real SDK 10.12.2, LIVE project):** signup A+B PASS, duplicate username → USERNAME_TAKEN + no orphan PASS, username search PASS — **lekin F5 friend request send FAIL (permission-denied)** — upar wala rules bug. Rules publish ke baad F5–F11 (request → accept → friendship + chat → DM bhejo/parho → seen → stranger block) dobara chalane hain.
- **Orphan test docs (Console se delete karne hain):** usernames `tsta173640`, `tstb173640`, `tpa994274`, `tpb994274` (+ unke users docs) aur 1 pending friendRequest (probe A → probe B). Auth users script ne khud delete kar diye.

## Slow-net room fix (30 Nov 2026 ~05:09)

Ahsam ka screenshot: **Room Banao dabane par "Room nahi ban saka" do baar dikha** (status line + laal banner, ek hi jumla) — uska net 0.35 KB/s tha.

**Asal wajah (code + live check se sabit):**
- **Voice server band NAHI tha** — `https://0.peerjs.com/` VM se 0.7s mein 200 deta hai. Masla uska net tha.
- **10 second ka timeout bahut chhota tha.** `new Peer()` ka wss handshake 0.35 KB/s par 10s se zyada leta hai — room banne se pehle hi timeout maar deta tha.
- **Message do baar is liye dikha:** `roomActionFailed()` ek hi text `setLandingStatus()` aur `showActionBanner()` dono mein daalta tha — dono aas-paas hain, is liye screenshot mein ek hi jumla do jagah nazar aaya.
- **Mic leak:** timeout par `localStream` band nahi hota tha (mic khula rehta tha) aur `joinCompleted` true reh jata tha.
- **Socket error par 10s tak khamoshi:** `setupPeer` ka error handler sirf status line badalta tha, jabke user "Room ban raha hai…" dekhta rehta tha.

**Fixes (iss round mein):**
- **Timeout 10s → 30s** (`PEER_OPEN_TIMEOUT_MS`) — create, join aur host-claim (migration) teeno mein. **10s par progress:** "Abhi bhi connect ho rahe hain — net slow hai, thoda aur wait karo…" — user ko pata chalta hai kaam ho raha hai.
- **Message ab sirf EK jagah:** `showActionBanner()` status line khaali kar deta hai — banner hi feedback channel hai. `roomActionFailed` / `peerJsReady` / create-join progress se duplicate `setLandingStatus` hataya.
- **Socket/server error par foran fail:** `setupPeer` ka generic error ab banner + retry dikhata hai aur peer destroy + mic band kar deta hai (transient `disconnected`/`socket-closed` par timeout ko faisla karne diya — PeerJS khud reconnect karta hai).
- **Mic leak band:** timeout/fast-fail par `stopLocalStream()` + `joinCompleted = false`.
- **Join watchdog 10s → 20s** (`JOIN_WELCOME_TIMEOUT_MS`) — slow net par host ka 'welcome' der se aa sakta hai.
- **Cache-buster `?v=20261130b`** (6 URLs).

**Tests (iss round — headless Chromium, stub Peer + fake mic, 390px): 21/21 PASS**
- `slow15` (5/5): 15s handshake par room khulta hai (pehle 10s timeout par fail hota), 12s par progress text, mic ON.
- `never` (7/7): 30s par ek hi error banner (status khaali), retry button, mic band, **Dobara Try Karo se room khul jata hai**.
- `sockerr` (5/5): socket-error par <6s mein fast fail, ek hi message, mic band.
- `join-never` (4/4): join bhi 30s par ek hi banner + retry.
- **Regression — purana full suite: 28/29** (Invite/Share, seats, throne, themes, chat, reactions, lock, leave sab PASS). Sirf T23 (join watchdog) ka 11s wait ab 20s watchdog se match nahi karta — alag se verify kiya: watchdog 20s par dead room se nikaalta hai (PASS).
- ⚠️ VM par asli PeerJS voice test nahi ho sakta (wss blocked) — **Ahsam ko slow net par dobara try karna hai** (aur behtar ho to Wi-Fi par): room 30s tak wait karega, phir saaf wajah + retry.

## Peer-retry + ICE fix (30 Nov 2026 ~06:51)

Ahsam ne dobara try kiya to phir bhi room nahi bana — naya single error: **"Voice server se connection nahi ho saka — internet check karo ya Wi-Fi try karo."** (net 1.00 KB/s).

**Asal wajah (code + live check se sabit):**
- **Voice server band NAHI tha** — `wss://0.peerjs.com/peerjs` par WebSocket handshake VM se **HTTP 101 Switching Protocols** deta hai, aur `https://0.peerjs.com/peerjs/id` 0.5s mein fresh ID deta hai. PeerJS Cloud status page bhi 100% uptime dikhata hai.
- **Pehle error par foran haar maan lete the.** Naya error `setupPeer` ke fast-fail branch se aaya tha — matlab PeerJS ne 'open' se pehle hi koi error emit ki (socket-error / server-error / network jaisi). 30s timeout ka mauqa hi nahi mila. Ahsam ke phone par ye pehle bhi hota tha (04:37 par room khula tha — wss uske phone/network par chal chuka hai), is liye wajah transient hai: Cloudflare WAF challenge (0.peerjs.com Cloudflare ke peeche hai; maintainer ne security level badhaya hua hai), network blip, ya stale ID.
- **Dead TURN bhi mila:** PeerJS library ke default ICE config mein `turn:eu-0/us-0.turn.peerjs.com:3478` hain — **donon NXDOMAIN hain** (DoH se verify kiya; PeerJS ne free TURN relay band kar diya). Signaling par asar nahi, lekin 2-phone calls ka ICE in mare hue hosts par atak sakta hai.

**Fixes (iss round mein):**
- **Auto-retry (max 3 koshish):** socket-error / server-error / network / timeout / unavailable-id par fresh Peer (create: naya room code; join: wahi code) se dobara try hota hai, 2s gap, progress "Dobara connect ho rahe hain… (koshish 2/3)". Sirf 3 fail ke baad final error. Deterministic errors (invalid-id, browser-incompatible, ssl-unavailable, invalid-key) par foran fail — retry bekaar hai.
- **Error type message mein:** final error ab `(socket-error)` / `(timeout)` / `(invalid-id)` jaisa type dikhata hai — agle screenshot se asal wajah foran pata chalegi.
- **ICE config override:** har `new Peer()` ab `{ config: PEER_ICE_CONFIG }` leta hai — sirf Google STUN (3 hosts), **dead PeerJS TURN nahi**. PeerJS `provider.options.config` se RTCPeerConnection banata hai (library source se verify kiya), is liye override asal mein lagta hai.
- **Mic retry ke dauraan khula rehta hai** (dobara permission nahi maangta); sirf final fail par band hota hai. Leave / naya action pending retry radd kar deta hai (`peerRetryToken`).
- **Probe timeout 10s → 20s.** Cache-buster `?v=20261130d` (6 URLs).

**Tests (iss round — headless Chromium, stub Peer + fake mic, 390px, `/tmp/minsonia-retrytest/test.js`): 32/32 PASS**
- T1: socket-error ×2 phir open → room khulta hai (3 Peer instances), mic ON.
- T2: hamesha socket-error → 3 attempts ke baad ek error `(socket-error)` + Dobara Try Karo, mic band.
- T3: kabhi open nahi → 3 attempts ke baad `(timeout)`.
- T4: unavailable-id phir open → room khulta hai.
- T5: invalid-id → foran fail, sirf 1 attempt, `(invalid-id)`.
- T6: fast open → room, mic ON ("Bol rahe ho"), leave → landing (regression).
- T7: Peer ko STUN-only ICE config mila (3 Google STUN, koi turn.peerjs.com nahi, unified-plan).
- T8: join retry (server-error phir open) → room khulta hai.
- T9: final fail ke baad Dobara Try Karo se room khulta hai (kul 4 Peer instances).
- Static: `node --check` sab JS OK, production defaults (30s / 3 attempts / 2s / probe 20s) file se verify, no duplicate IDs, CSS braces balanced, no stale `?v=20261130b`.
- ⚠️ Honest limit: VM par asli wss voice test nahi ho sakta — **Ahsam ko apne phone par dobara try karna hai**. Agar phir fail ho to screenshot mein error type `(...)` dikhega — wahi asal wajah batayega. Agar retries bhi har baar fail hon to agla step Firebase signaling (Firestore) hai — 0.peerjs.com par inhisaar khatam karne ke liye.

## Firestore signalling (30 Nov 2026 ~08:00)

Ahsam ke phone par 3 retries bhi `(network)` par fail hue — `0.peerjs.com` uske mobile data se consistently unreachable hai. Is liye voice signalling ab **Firestore** se hoti hai (Firebase uske phone par pehle se kaam karta hai — signup/chat live prove hain).

- **Transport:** Firestore sirf offer/answer/ICE ka postman hai — `rooms/{code}/signals` docs. Audio + room messages (chat, reactions, host mute/kick/lock, topic/theme, welcome) seedhe **RTCPeerConnection mesh** par (audio track + RTCDataChannel). Existing message protocol (`handleMessage`, `broadcast`) waisa ka waisa reuse — sirf transport badla.
- **Data model:** `rooms/{code}` (topic, theme, locked, hostPid, createdAt, expiresAt +24h) + `participants/{pid}` (name, uid, photo, isHost, joinedAt, lastSeen — heartbeat 15s, stale 60s prune) + `signals/{id}` (from, to, type offer/answer/candidate, sdp ≤8000 chars, createdAt; TTL 120s, process karke delete). Participant id wahi `myPeerId` scheme hai (host `minsonia-<CODE>-host`), is liye tiles/seats/host detection waisi ki waisi.
- **Host election:** room doc ka `hostPid` + transaction claim (sirf tab jab purana host gaya ho — doc na ho ya lastSeen 60s+ purana); race mein ek ko `taken` milta hai. Sab se pehle join karne wala (joinedAt sab se purana) 3s wait ke baad elect karta hai. Host badle to lock reset (naya host dobara lock kare).
- **Probe + fallback (zaroori):** har create/join se pehle `fsProbe()` — `rooms/__probe__` read. `ok` → Firestore path; `denied` (purane rules) / `unavailable` / `no-sdk` → PeerJS fallback (uske apne 30s timeout + 3 retries). Probe 5s timeout, `ok`/`denied` session bhar cache. **⚠️ Naye rooms rules publish kiye baghair Firestore path NAHI chalega** — Console → Firestore → Rules → `firestore.rules` paste → Publish (Google 48h delay ~2 Dec 2026 tak hai, ya Ahsam apne phone se publish kare). Tab tak rooms Wi-Fi par PeerJS se chalenge.
- **Composite index nahi chahiye:** signals query sirf `where('to','==',myPid)` (no orderBy); participants sirf `orderBy('joinedAt')`.
- **Audit:** 10s par khoye hue offer/answer dobara bante hain (flaky net); connection `failed` ho to PC band + participant hatao.
- **Tests (30 Nov 2026, headless Chromium + live Firebase):**
  - Loopback suite 1 (`/tmp/minsonia-fstest/test.js`, in-memory Firestore stub, real RTCPeerConnection, 2 pages): **22/31 PASS**. Fail hone wale 9 checks sab data-channel/ICE par hain (welcome, RTC connected, data channel open, remote audio, chat, reaction, host-mute, joinCompleted, + F6 badge jo sequencing artifact hai — test2 mein pass hota hai).
  - Loopback suite 2 (`test2.js`, ICE ki zaroorat nahi): **18/18 PASS** — probe, create, join, 2 participants sync, lock (room doc + badge), leave/prune, rejoin, **host migration (transaction claim)**, wrong-code error, 0 page errors.
  - PeerJS-fallback regression (`regression-peerjs.js`): **14/14 PASS** — probe `no-sdk` aur `denied` dono par room PeerJS se khulta hai.
  - Live fallback test (`/tmp/minsonia-fslive/test.js`, real SDK vs live project): **2/2 PASS** — probe `denied` (rules abhi purane hain → app PeerJS fallback legi jab tak rules publish na hon).
  - **Control experiment (`control.js`): bare in-page RTCPeerConnection loopback (app code bilkul nahi) bhi fresh browser mein 15s tak `checking` par atka rehta hai — is VM ka sandbox WebRTC ICE hi nahi kar sakta (UDP checks). Is liye data-channel wale checks yahan kabhi pass nahi ho sakte; unka asli proof Ahsam ke phone par room banana hai.**
  - **Live test se pakda gaya critical bug (fixed): probe doc ID `__probe__` Firestore ka reserved pattern hai (`invalid-argument`) — probe kabhi `ok` na deta, Firestore path kabhi activate na hota. Ab probe doc `probe-check` hai.**
  - **Audit fix:** stuck data channel (`connecting`) par har 15s dobara offer bhejna band — warna Firestore quota jalti. Ab audit sirf tab retry karta hai jab koi channel hi na ho ya band ho.
  - **Test-harness seekh:** puppeteer `page.click` fold se bahar (hidden ya `y<0`) button par `scrollIntoView` mein atak jata hai — in-room buttons par evaluate-click use karo; dobara join se pehle inputs saaf karo (warna code double ho jata hai); lock button sirf logged-in host ko dikhta hai (guest host ko nahi) — test mein fake logged-in user set karo.
- **Honest limit:** VM par Firestore ke khilaf REAL WebRTC test nahi ho sakta (sandbox ICE block karta hai — control experiment se prove). **Asli proof Ahsam ke phone par room banana hai** (mobile data par — wahi net jahan PeerJS fail hota tha).
- **Honest limit:** VM par Firestore ke khilaf REAL WebRTC test nahi ho sakta (headless Chromium gstatic tak nahi pahunchta — sandbox artifact). **Asli proof Ahsam ke phone par room banana hai** (mobile data par — wahi net jahan PeerJS fail hota tha).

## Full audit + SUGO feature-parity (30 Nov 2026)

Ahsam ne editor/advocate ki tarah full audit + SUGO comparison + "sem tu sem" interface/features (clean version) manga. Fresh SUGO research (v2.54.0, 24–25 Nov 2026) + multi-perspective audit ke baad ye round bana.

**Audit findings (fixed):**
- **Security — control messages par koi check nahi tha:** room ka koi bhi banda `host-mute`/`kick`/`room-lock`/`room-theme` bhej kar doosre ka mic band kar sakta, kick kar sakta ya lock badal sakta tha. Ab control messages sirf current host se maane jate hain (fromId transport se aata hai). Votes/roles bhi fromId se ginay jate hain (message ke andar ka peerId spoof ho sakta tha). `grant-seat` host-only hai.
- **Security — participant doc ka `isHost` flag host ki source of truth tha:** koi bhi apni doc mein `isHost=true` likh kar Seat 1 + crown chura sakta tha. Ab sirf room doc ka `hostPid` host batata hai.
- **Bug — `leaveRoom` mein 'bye' kabhi nahi milta tha:** `signalMode=null` ke BAAD broadcast hota tha, is liye Firestore mode mein PeerJS path leta tha (koi connection nahi). Ab pehle broadcast, phir cleanup.
- **Bug — tile action buttons 26px the** (29 Nov ke 38px a11y fix ki regression). Ab tile par tap karne par khulte hain, 38px ke.
- **Nit — lock button fold se ~106px bahar tha.** Pehle header row mein upar laaya — lekin test ne dikhaya ke masla scroll tha: landing par user Room Banao card tak neeche scroll kar ke aata hai, aur room khulne par wahi scroll position rehti thi. Ab `enterRoomUI` mein `window.scrollTo(0, 0)` hai — room khulte hi page upar, lock button viewport ke andar (test mein top 424px).
- **Wording — README mein "Kuch save nahi hota" ghalat tha** (DMs save hoti hain). Ab saaf likha hai: room ki baat save nahi hoti, sirf 1-to-1 chat save hoti hai.
- **Missing — password bhoolne par koi rasta nahi tha; naam badalne ka koi tareeqa nahi tha; DM mein "Seen" nahi dikhta tha; nayi DM par Chat tab par koi nishan nahi tha.** Sab add hue (password reset link, profile edit naam+bio, DM "Seen", Chat tab activity dot).
- **Missing — mic toggle par koi feedback nahi; internet band hone par koi warning nahi; friend profiles ek-ek karke load hote the.** Sab fixed (toast, online/offline banner, parallel load).

**Naye features (clean SUGO parity):**
- **Roles:** listener (bina mic, sirf suno) + hand-raise + host/co-host "Seat do" — listener ban kar join karo, mic ki permission hi nahi maangi jati; seat milte hi mic chalu + renegotiation.
- **Co-host:** host kisi ko co-host banaye (mute/kick kar sakta hai; lock/theme sirf host).
- **Fun:** free PK (60s vote, winner +10 Dosti Points), Quiz (10 sawaal, 15s har sawaal, scoreboard), Polls (60s, live result + winner), Icebreakers (💡 Sawaal — random Roman Urdu sawaal), Music link share (YouTube link card).
- **1-to-1 voice call (friends only):** caller room banata hai → DM se "📞CALL:CODE" invite → callee ke paas ringing modal (WebAudio ringtone, 30s timeout) → Accept par usi room mein join. Koi alag calls collection nahi — Firestore rules change nahi hote.
- **Room history + favourites:** pichhle rooms ki list (sirf is browser mein) + ⭐ favourite, ek tap mein dobara join.
- **Bad-words filter (client-side pehli line):** room chat + DM mein gaali par message bhejne se pehle roko, saaf wajah ke saath. Report/block hi asal moderation hai.

**⚠️ Firestore rules dobara publish karni hongi** (naye fields `role`/`handRaised`/`coHostPid` — `firestore.rules` Console mein paste → Publish). Live check (real Firebase SDK, 30 Nov ~20:04 PKT) se prove hua: nayi shape par purane rules `permission-denied` dete hain, purani shape live kaam karti hai. **Deploy order: pehle rules publish karo, phir site files upload karo.** Agar site pehle live ho jaye to app khud purani shape par gir jati hai (`fsUseOldShape` fallback — room ban jata hai, lekin listener/co-host tab tak band rehte hain jab tak rules publish na hon). Cache-buster `?v=20261130e` (6 URLs).

**Rejected (standing clean decision — kabhi nahi):** coins, pay-per-message/call, paid PK, paid gifts, stranger discovery / public room grid / random matching, levels/VIP, host cash-out, ads. SUGO research mein ye bhi saaf hua: scheduled rooms ki koi dedicated feature nahi hai (sirf recurring-hosting practice), aur host crown/throne + numeric room-ID + exact toolbar buttons sources se verify nahi hue — is liye structure/feel parity hai, proprietary art ki copy nahi.

**Tests (iss round — headless Chromium, in-memory Firestore stub, real RTCPeerConnection, 390px, `tests/audit-30nov/test.js`): 49 PASS, 0 FAIL** — listener join (no seat, no mic), hand-raise, seat grant + mic, co-host appoint/mute/revoke, fake host-mute blocked (positive control: real host mute works), poll vote, quiz scoreboard, PK winner, icebreaker, bad-words block + clean message, tile expand 38px, lock button in viewport, room history, music card, mic feedback, no page errors. **Regression:** Firestore loopback-2 `tests/firestore-signalling/test2.js` 18/18 PASS; PeerJS fallback `tests/firestore-signalling/regression-peerjs.js` 14/14 PASS; loopback-1 `tests/firestore-signalling/test.js` 22/31 (9 fails pehle jaise hi sandbox WebRTC ICE limits hain — bare RTCPeerConnection control bhi stall hota hai, app bug nahi). **Live Firebase SDK check (`tests/audit-30nov/live-rules-check.js`): 5/5 PASS** — probe ok; nayi shape par purane rules permission-denied (re-publish zaroori hai, prove ho gaya); purani shape live kaam karti hai (fallback proof). Test auth user delete kar diya; orphan: rooms/AUDIT-0934 + participants/minsonia-AUDIT-0934-host (Console se delete karna hai).
- ⚠️ VM par REAL WebRTC ICE nahi chalta (sandbox block — control experiment se prove) — data-channel/audio wale checks yahan pass nahi ho sakte; unka asli proof Ahsam ke phone par 2-phone test hai.
