# MinSonia — Product Plan (Project 5)

> **Status:** Draft v1 — 29 Nov 2026
> **Naam (FINAL — 29 Nov 2026):** MinSonia — Min(ister) + Sonia, dono lover hain.
> **App:** MinSonia — `~/workspace/minsonia/` mein web MVP pehle se bana hua hai.
> **Base document:** `SUGO-ANALYSIS.md` (29 Nov 2026, verified numbers) — ye plan usi par bana hai.

---

## 1. Vision — MinSonia kya hai

MinSonia doston aur community ke liye **saaf voice rooms** ki app hai — jahan apne log baat karte hain, hanste hain, gaane/quiz khelte hain, aur koi stranger, koi spam, koi coins ka pressure nahi hota. SUGO ne dikhaya ke log voice rooms chahte hain (pichhle 30 din mein 2.2M downloads), lekin uske 43% users naraaz hain — naraazgi hi hamara opening hai. Hamara waada seedha hai: **baat karna hamesha muft hai, dost hamesha apne hain.**

### SUGO se behtar kaise — farq ek nazar mein

| Cheez | SUGO | MinSonia |
|---|---|---|
| Kaun join kar sakta hai | Koi bhi stranger | Sirf friends / invite link wale |
| Chat/call ke paise | Coins kat te hain, top-up pressure | Hamesha muft — kabhi coins nahi kat te |
| Hosts | Spam messages bhej kar coins khatam karwate hain | Host sirf room chalata hai, koi spam nahi |
| Rating | 3.27 stars, ~43% 1-star reviews | Target: 4.5+ — fair hone se hi milega |
| Language | English-first | **Roman Urdu pehle** — Pakistani users ke liye |
| Discovery | Strangers dhoondna | **No random discovery** — sirf apne log |
| Recording/privacy | Unclear | Room band = sab khatam, koi recording nahi |

### Jo SUGO karta hai aur hum DELIBERATELY copy NAHI karenge

1. **Coin-drain** — reply, call ya message par coins kaatna. Hamare yahan chat/call par kabhi coins nahi lagenge.
2. **Stranger spam** — naye accounts se baar baar message bhej kar user ko phansana. Hamare yahan koi stranger kisi ko message hi nahi kar sakta.
3. **Paid replies/calls** — paise diye baghair baat na kar sakna. Hamari core baat-cheet hamesha muft hai.
4. **Fake hosts / fake profiles** — paise ke liye dost bane hue hosts. Hamare yahan host sirf wohi jo room banaye, aur profile verification optional badge se hogi.
5. **Non-refundable purchases ka pressure** — top-up karwa kar phansana. Hamare yahan koi top-up pressure nahi; gifts bilkul optional hain (Section 6 dekho).

---

## 2. Full Feature List — har feature, grouped

Status tags: ✅ = MVP mein pehle se hai · 🟡 = Phase 1 (web app) · 🔵 = Phase 2 (Android app)

### (a) Voice Rooms
- ✅ Room banao — topic + apna naam, short readable code (e.g. `MEHFIL-4821`)
- ✅ Link/code se join karo — phone browser se, koi install nahi
- ✅ Live voice (WebRTC mesh) + **speaking indicator** — kon bol raha hai, highlight + volume bar
- ✅ Mic mute/unmute, participant list, host badge
- ✅ Host chala jaye to naya host auto-chunna (host migration)
- ✅ **Listener / speaker roles (30 Nov 2026)** — bina mic ke sirf suno, haath uthao, host seat de to speaker bano; listeners seat grid ke neeche alag dikhte hain
- ✅ **Co-host (30 Nov 2026)** — host kisi ko co-host banaye (mute/kick kar sakta hai; lock/theme sirf host)
- 🟡 **Room capacity** — chhote rooms 4–8 (mesh), bade community rooms 20–50 (SFU par, Section 3)
- 🟡 **Room types** — Public (link se koi bhi friend), Private (sirf chosen friends), Scheduled (waqt fix kar ke room)
- 🟡 **Room topics/tags** — e.g. Chai Gupshup, Cricket, Study Group, Naat/Mehfil
- 🔵 **Room recording (optional, sab ki permission se)** — sirf host on kare, sab ko dikhe ke recording ho rahi hai; default OFF
- 🔵 **Background music / soundboard** — room mein halki music ya funny sounds (sirf host control)

### (b) 1-to-1 Voice + Video Calls (sirf friends)
- ✅ **Friend ko direct voice call karo (30 Nov 2026, web)** — bilkul muft, koi coins nahi. Call = 2 logon ka room; DM se "📞CALL:CODE" invite + ringing modal (Accept/Decline). Video abhi nahi — voice call + room chat.
- 🔵 **Video call** — friends ke saath, camera on/off, mic mute
- 🔵 Call history (sirf tumhare phone par, server par save nahi)
- 🔵 Missed call notification
- ⚠️ Rule: call sirf us ko ja sakti hai jo tumhara friend hai — stranger ko call ka option hi nahi hoga.

### (c) Text Chat
- ✅ In-room text chat (real-time, XSS-safe)
- 🟡 **1-to-1 chat** — friends se private chat
- 🟡 **Photos share** karo (compress kar ke, free storage limit ke andar)
- 🟡 **Voice notes** — chhota sa audio message bhej do
- 🟡 Emoji + stickers (free pack; premium pack sirf theme ke liye, kabhi chat ke liye nahi)
- ✅ Message status — sent / delivered / **seen (30 Nov 2026)** — apne message par "Seen" dikhta hai jab dost parh le
- 🔵 Reply / quote message, message delete (apne liye / sab ke liye)

### (d) Friends System — koi random discovery nahi
- 🟡 **Add by invite link** — apna link share karo, dost add kare
- 🟡 **Add by username** — unique username search (sirf wohi milega jiska username pata ho)
- 🟡 **Add by QR code** — aamne-saamne mil kar scan karo
- 🟡 Friend requests — accept / decline; block bhi kar sakte ho
- 🟡 Friends list + online status (online / in a room / busy)
- ⚠️ **No "nearby people", no "random match", no suggested strangers** — ye feature kabhi nahi aayega. Yehi hamari pehchan hai.

### (e) Profiles + Verification
- ✅ Profile — photo, naam, **bio (30 Nov 2026, edit kar sakte ho)** — naam + bio doston ko dikhte hain; username nahi badalta
- 🟡 **Optional verification badge** — photo ya ID se verify karwao to ✓ badge milega; verify kiye baghair bhi app poori chalegi (badge sirf trust ke liye hai, koi feature lock nahi)
- 🟡 Fake profile report — koi tumhari photo use kare to report karo, 24 ghante mein action
- 🔵 Profile themes — apna colour/style chuno (premium themes optional khareed, Section 6)

### (f) Fun — doston ke liye
- ✅ **Friendly PK battle (30 Nov 2026, web)** — sirf doston ke beech, fun ke liye: host 2 dost chunta hai, room 60 second vote karta hai, winner ko +10 Dosti Points (free, sirf is phone par); **koi paise, koi coins, koi har-jeet ka inaam nahi** — sirf maza. (Note: SUGO wala PK paisa kharch karwata hai; hamara PK sirf dosti wala hai.)
- ✅ **Quiz game (30 Nov 2026, web)** — room mein quiz khelo: host shuru karta hai, 10 sawaal (15 second har sawaal), sab jawab dein, scoreboard dikhe
- ✅ **Music together (30 Nov 2026, web)** — YouTube gaane ka link sab ko bhejo, sab ek saath suno (link chat mein card ki shakal mein)
- ✅ **Polls (30 Nov 2026, web)** — room mein quick vote: host sawaal + options banaye, sab vote karein, live result + winner (60 second)
- ✅ **Icebreakers (30 Nov 2026, web)** — 💡 Sawaal button: random Roman Urdu sawaal sab ko bhejo, baat-cheet shuru karo (SUGO ke Topic Bot ka clean version)
- 🟡 **Reactions** — bolte waqt emoji reaction bhejo (👏 ❤️ 😂) — bina bole appreciate karo

### (g) Fair Gifts — OPTIONAL, kabhi zaroori nahi
- 🔵 Gifts sirf **appreciation** ke liye hain — kisi ko pasand aaye to gift bhej do.
- **Fair rule (likh kar, app mein dikhana hai):**
  1. Gift bhej na **kabhi zaroori nahi** — chat, call, room join, bolna — sab muft hai.
  2. Gift se **koi feature unlock nahi hota** — sirf ek pyaara sa animation + sender ka naam dikhta hai.
  3. **Koi host gift ke liye message nahi bhej sakta** — gift maangne par report = warning/ban.
  4. Gifts ki **daily limit** hogi taaki koi zyada kharch na kare; aur har gift par "yeh optional hai" likha hoga.
  5. Jo gift mile, uska **hissa creator/host ko** ja sakta hai (baad mein, transparent rate ke saath) — lekin ye earning ka zariya nahi, sirf shukriya ka tareeqa hai.

### (h) Safety & Moderation
- ✅ **Host controls** — kisi ko mute karo, room se nikalo, dobara aane se roko
- ✅ **Report / Block** — kisi bhi user, message ya room ko report karo; block karne par woh tumhe kabhi message/call nahi kar sakta (block ab room ke tile se bhi hota hai, 30 Nov 2026)
- ✅ **Community rules** — app kholte hi ek page: respect, no harassment, no spam, no fake profiles
- ✅ **Bad words filter (30 Nov 2026, client-side pehli line)** — gaali/gandi language par message bhejne se pehle roko + saaf wajah; report/block hi asal moderation hai (server-side filter Phase 1b)
- 🔵 **Moderation queue** — reports host + (baad mein) team dekhe; 24 ghante mein action ka target
- ✅ **Room lock** — host room lock kar de to sirf uske friends join kar sakte hain (lock button ab room header mein upar hai — pehle fold se bahar tha)
- ⚠️ Moderation pehle din se hogi — baad mein add karne ka plan nahi. (Play Store bhi yehi mangta hai — Section 7.)

### (i) Notifications, Invite Links, Room History
- 🟡 **Notifications** — friend request, room invite, friend ne room banaya, missed call (sirf zaroori wali; spam notification kabhi nahi)
- ✅ **Invite links** — copy kar ke WhatsApp par bhejo; link mein room code hota hai
- ✅ **Room history (30 Nov 2026)** — tumhare banaye/join kiye hue rooms ki list (sirf is browser mein, naam + waqt, koi recording nahi)
- ✅ **Favourite rooms (30 Nov 2026)** — apni community ka room save karo, dobara ek tap mein join karo
- 🔵 **Scheduled rooms reminder** — "tumhara room 10 minute mein shuru ho raha hai"

---

## 3. Architecture — kaise banega, kya kharcha hai

### Phase 1 — Web App (MVP extend karo) ✅ shuru ho chuka hai

**Abhi kya hai (MVP, `~/workspace/minsonia/`):**
- `index.html` + `style.css` + `app.js` — sirf static files, koi build step nahi
- Voice: WebRTC mesh audio — **Firestore signalling (primary, 30 Nov 2026)** — offer/answer/ICE Firestore docs mein, audio + data channel seedhe RTCPeerConnection par; **PeerJS free cloud (`0.peerjs.com`) sirf fallback** (jab Firestore rules publish na hon ya Firebase load na hua ho). Library self-hosted (`peerjs.min.js`, v1.5.4)
- Room code (e.g. `MEHFIL-4821`), host Peer ID = room host, host migration, speaking indicator, in-room chat
- Hosting: **GitHub Pages — free, HTTPS** (phone ka mic sirf HTTPS par chalta hai)

**Phase 1 mein extend karna hai:**
- Accounts + login (Firebase Auth — free tier, Section 3.3) taaki friends list aur history save ho
- Friends system (link/username/QR) + 1-to-1 chat (Firestore)
- Host controls (mute/kick), report/block, hand-raise
- Room history + favourites + notifications (Firebase Cloud Messaging — free tier)
- UI polish — premium dark theme, Roman Urdu pehle

**Phase 1 ki cost: Rs. 0** (sab free tiers par).

### Phase 2 — Native Android App

Pehle web app se log aayenge, phir Android app banegi — Flutter se (ek codebase, Android pehle, iOS baad mein agar chahiye).

**Voice/video engine — do options, imaandaari se compare:**

| Cheez | Agora (free tier) | LiveKit (self-hosted, open source) |
|---|---|---|
| Kya hai | Real-time voice/video ki tayyar service, SDK milta hai | Open-source SFU — apne server par chalao |
| Free limit | **10,000 free minutes/month** — shuru ke liye kaafi | Minutes ki limit nahi — sirf server ka kharcha |
| Setup | Bohat aasan — SDK lagao, token banao, chalu | Mushkil — server setup, UDP ports, SSL, DevOps chahiye |
| Bade rooms | 50+ log aaram se | 50+ log, lekin server strong chahiye |
| Baad mein kharcha | Free minutes khatam hone par per-minute paise | Server ka monthly kharcha (~$5/month chhota VPS; free Oracle Cloud ARM bhi option hai, lekin setup mushkil) |
| Control | Unke server par depend ho | Poora control apna |
| **Faisla** | **Phase 2 ke liye Agora** — jaldi banega, free minutes se testing hogi | **Baad mein switch** — jab users barh jayein aur per-minute kharcha barhne lage |

**Backend — do options, compare:**

| Cheez | Firebase (free tier) | Custom Flask (PythonAnywhere free) |
|---|---|---|
| Kya deta hai | Auth, Firestore DB, Storage, FCM notifications — sab ek jagah | Sirf REST API — auth/DB/notifications khud banana hoga |
| Free limit | Auth unlimited (basic), Firestore 50K reads/day, Storage 5GB — shuru ke liye kaafi | CPU/memory kam, **websockets nahi** — real-time presence mushkil |
| Speed banane ki | Tez — SDK tayyar hai | Slow — har cheez khud likhni hogi |
| Real-time | Firestore live sync + FCM — built-in | Polling karni hogi — bekaar |
| **Faisla** | **Firebase — Phase 1 aur 2 dono ke liye** | Sirf agar kabhi custom control chahiye ho to; real-time app ke liye nahi |

**Phase 2 ki cost:**
- Play Store developer account: **$25 one-time** (yeh ek hi paid cheez hai, aur zaroori hai)
- Agora: free tier tak Rs. 0; us ke baad usage par
- Firebase: free tier tak Rs. 0
- Domain (optional): ~Rs. 3,000/saal — zaroori nahi, baad mein

---

## 4. Phases + Realistic Timeline (hafte, din nahi)

Ye poora professional build **multi-week kaam** hai — dinon mein sirf MVP banta hai, poori app nahi. Imaandaar timeline:

| Phase | Kaam | Time (max) |
|---|---|---|
| **0 — Done ✅** | Web MVP: rooms, voice, chat, invite link | **Ho chuka (29 Nov 2026)** |
| **1a** | Web app: accounts (Firebase Auth), friends system, 1-to-1 chat, host controls, report/block | **2–3 hafte** |
| **1b** | Web app polish: hand-raise, room types, history/favourites, notifications, quiz (basic) | **1–2 hafte** |
| **1c** | Testing: doston ke saath real test (2 phones, mobile data, alag networks), bugs fix | **1 hafta** (1a/1b ke saath overlap) |
| **2a** | Android app (Flutter): login, friends, rooms (Agora), chat, calls | **4–6 hafte** |
| **2b** | Video calls, PK (friends-only), music together, gifts (fair rules), themes | **2–3 hafte** |
| **2c** | Play Store: listing, screenshots, privacy policy, testing, publish | **1 hafta** |
| **Total (web full + Android full)** | | **~3–4 mahine** (agar ek banda full-time kare; part-time ho to zyada) |

**Pehla bada milestone:** Phase 1a complete — web app par dost apne accounts se room bana kar baat karein. Ye **2–3 hafte** mein hoga.

---

## 5. Fair Monetization — saaf waade ko tode baghair

Rule: **paise sirf khushi se diye jayenge, zaroorat se nahi.** Kabhi pay-to-chat nahi hoga.

1. **Optional gifts** — Section 2(g) ke fair rules ke saath. Gift se koi feature unlock nahi.
2. **Premium room themes** — room ka colour/style, profile theme (e.g. Rs. 100–300 one-time ya chhota monthly). Sirf dikhawa — baat karne par koi farq nahi.
3. **Supporter badge** — monthly chhota sa support (e.g. Rs. 150/month) — badge + themes milein; **koi chat/call feature is mein nahi**.
4. **Community rooms (baad mein)** — bade creators apni community ke liye special room features le sakte hain (e.g. 50 log, scheduled events) — ye B2B jaisa hoga, aam user par koi asar nahi.
5. **Ads — sirf soch kar, kabhi voice room ke andar nahi.** Agar kabhi ads aaye to sirf landing/profile screen par, aur ek "ad-free supporter" option hoga. Voice ke beech mein ad kabhi nahi bajega.

**Jo kabhi nahi hoga:** pay-to-reply, pay-to-call, coins khatam kar ke top-up karwana, VIP ke baghair bolne na dena.

---

## 6. Safety & Privacy Rules (likh kar, app mein dikhane ke liye)

1. **Friends-only model** — koi stranger tumhe dhoond, message ya call nahi kar sakta. Koi "nearby" ya "random match" feature nahi.
2. **Invite-only rooms** — room sirf wohi join kare jiske paas link ho ya jise host ne bulaya ho.
3. **No data selling** — tumhara data (naam, photo, contacts) kabhi kisi ko becha nahi jayega. Contacts sirf tumhari marzi se, sirf friends dhoondne ke liye use honge — aur kabhi server par save nahi honge.
4. **No recording by default** — room record nahi hota. Agar kabhi recording on ho to sab ko dikhega aur sab ki permission chahiye hogi.
5. **Report / Block hamesha available** — har profile, har message, har room par report button hoga; block karne par woh shakhs tumhe kabhi contact nahi kar sakta.
6. **Community rules** — respect karo, harassment/spam/fake profile par warning, phir ban. Rules app mein saaf likhe honge.
7. **Age note** — app 16+ ke liye hai; 16 se chhote users ko parents ki permission chahiye. (SUGO 18+ hai; hamari friends-app 16+ rakhi hai kyunki community/family rooms bhi honge — final faisla launch se pehle.)
8. **Verification optional hai** — badge sirf trust ke liye; verify kiye baghair bhi app poori chalegi.

---

## 7. Risks & Honest Limits — pehle se pata hona chahiye

1. **Cold start — sab se bara risk.** Chat app ko users chahiye; khaali app koi use nahi karta. Hamara faida: friends-first hai — pehle din se apne log (family, dost, community) test karenge. Launch strategy: pehle 20–30 apne log, phir unke friends — dheere dheere. Koi jadoo nahi, waqt lagega.
2. **Mesh audio limit (4–8 log per room).** MVP mesh par hai — 8 se zyada par load barhega. Bade rooms ke liye SFU (Agora/LiveKit) chahiye — Phase 2 mein hai. Web MVP mein bade rooms ka waada nahi karna.
3. **TURN / STUN.** ~20% connections (symmetric NAT / strict firewall) bina TURN relay ke nahi judte. Google ka free STUN ~80% ke liye kaafi hai. Production mein TURN chahiye (coturn self-host ya paid per-GB) — cost plan mein rakha hai.
4. **Signalling dependency.** PeerJS free cloud user ke mobile data se unreachable ho sakta hai (30 Nov 2026: 3 retries `(network)` par fail) — is liye **Firestore signalling primary hai** (Firebase phone par kaam karta hai), PeerJS sirf fallback. Firestore rules publish kiye baghair Firestore path nahi chalta — rules publish deploy checklist ka hissa hai.
5. **Moderation ke liye insaan chahiye.** Report aaye to koi dekhne wala hona chahiye — shuru mein Ahsam + 1–2 trusted dost; users barhne par moderation team. AI filter madad karega, lekin final faisla insaan ka hoga.
6. **Play Store policy.** Social apps ke liye Google ko chahiye: report/block, content policy, privacy policy, aur 18+ content par age gate. Ye Phase 2c mein poora karna hoga — warna app reject ho jayegi.
7. **SUGO ka scale.** SUGO ke 50M+ installs hain aur 2.2M downloads/month — hum unse user count mein nahi, **trust aur fairness** mein jeetenge. Ye lambi race hai; 1 mahine mein SUGO ko peeche nahi chhodenge.
8. **Costs scale honge.** Free tiers shuru ke liye kaafi hain, lekin jab users hazaaron mein jayenge to Agora/Firebase ka bill aayega. Is liye Section 5 ki monetization pehle se tayyar rakhni hai — lekin kabhi users ko force kiye baghair.

---

## 8. Agle Steps (abhi ke faisle)

1. **Naam FINAL: MinSonia** (29 Nov 2026) — ab branding shuru hogi (logo, colours, tagline).
2. **Phase 1a shuru karo:** Firebase Auth + friends system + 1-to-1 chat + host controls — web MVP ke upar.
3. **Pehle 20 testers tayyar rakho:** doston/family ki list banao — launch ke din hi rooms bharne chahiye.
4. **GitHub Pages par MVP host karo:** dost abhi test karein (README mein steps hain) — real-phone testing se pata chalega ke voice kaisa chal raha hai.

---

## 9. Changelog — 30 Nov 2026 audit round (SUGO feature-parity, clean version)

**SUGO research (fresh, 30 Nov 2026):** v2.54.0 (24–25 Nov 2026), Play ~3.1–3.3★ / ~164K ratings, App Store ~2.97★. Core: public voice rooms, host/co-host/admin/speaker/listener roles, raise-hand, PK battles (5–15 min, gift points), 1-to-1 voice/video, Instant Match (strangers), coins (DM 20–40/message, calls 100+/min), gifts, Wealth/Charm levels, VIP, Intimacy/CP, discovery feed, themed rooms, karaoke/music, trivia, Topic Bot icebreakers, Moments. **#1 complaint: coin-drain.** Scheduled rooms: koi dedicated feature verify nahi hui (sirf recurring-hosting practice). Host crown/throne visual, numeric room-ID label aur exact toolbar buttons — sources se verify nahi hue (screenshot se liye gaye the).

**Built (is round mein):** listener/speaker roles + hand-raise + "Seat do", co-host, free fun PK (60s vote), quiz (10 sawaal, scoreboard), polls (60s, live result), icebreakers (💡 Sawaal), music link share, 1-to-1 voice call (DM invite + ringing), room history + favourites (local), profile edit (naam + bio), password reset + show/hide, DM "Seen", Chat tab activity dot, bad-words filter (client-side), tile actions tap-to-expand (38px), lock button fold fix (room khulte hi `scrollTo(0,0)` — asli wajah scroll position thi), control-message auth (sirf host ki control messages maano), host source-of-truth = room doc (participant isHost override hataya), 'bye' ordering fix, mic toggle toast, online/offline banner, parallel friend-profile load, purane-rules fallback (`fsUseOldShape` — nayi fields par permission-denied aaye to app purani shape se room banata hai, roles band lekin room chalta hai).

**⚠️ Firestore rules dobara publish karni hongi** (roles + co-host ke naye fields `role`/`handRaised`/`coHostPid` ke liye). **Deploy order: pehle rules publish, phir site files upload** — live SDK check se prove hua ke nayi shape par purane rules permission-denied dete hain (is liye fallback banaya gaya hai, taake galat order par bhi room na toote). Console → Firestore → Rules → `firestore.rules` paste → Publish.

**Tests (iss round):** audit suite 49/49 PASS (headless Chromium, 390px, in-memory Firestore stub); regression loopback-2 18/18, PeerJS fallback 14/14, loopback-1 22/31 (9 fails sandbox WebRTC ICE limits — pehle jaisa baseline); live Firebase SDK check 5/5 PASS (probe ok; nayi shape denied = re-publish zaroori; purani shape live kaam karti hai). Orphan: rooms/AUDIT-0934 (Console cleanup).

**Rejected by standing clean decision (kabhi nahi banenge):** coins, pay-per-message/call, paid PK, paid gifts-for-money, stranger discovery / public room grid / random matching, levels/VIP, host Diamond cash-out, ads, Lucky Bags, paid entry effects. Clean alternatives: Dosti Points (free, cosmetic, local), free reactions, free fun PK, free gifts = reactions.

**Backlog (precise):** 1-to-1 video call (call infra taiyar — video track + `<video>` elements add karne hain); DM photos/voice notes (Firebase Storage + rules + upload flow); Moments feed; Family/Club guilds; FCM notifications (service worker + VAPID); verification badge; scheduled rooms (SUGO mein bhi dedicated feature nahi — sirf recurring practice); guest reporting; TURN server (working TURN — ~20% strict-NAT calls ke liye); room recording; bade rooms (SFU/Agora).

---

*Plan tayyar: 29 Nov 2026. Base: SUGO-ANALYSIS.md + web MVP (`index.html`, `app.js`, `README.md`). Naam FINAL: MinSonia (29 Nov 2026).*
