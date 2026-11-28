# Dev notes

Running log of design decisions, gotchas and next steps. README.md covers how to run and play.
**Keep this file updated with every change** (see CLAUDE.md).

## Design decisions (agreed with James)

- **Fictional teams only.** Harbor Hawks (navy, user) vs Prairie Blaze (red/white). No NFL names, logos or real players. Colors and names live in `js/config.js`.
- **User is always the QB.** When the other team has the ball, their drive is *simulated* and shown as a summary card (`Game.simulateOpponentDrive`), then the user gets the ball back.
- **Pure free-aim passing.** The ball leaves exactly along the crosshair (camera yaw/pitch). Holding left click only sets speed (`throwSpeed`: 11–31 yd/s over ~1.2 s); gravity does the rest, so deep throws mean aiming above the target. The turf ring previews the landing spot (`predictLanding`). There's a small accuracy wobble when moving or under pressure. Earlier versions used bullet/touch/lob zones, then "power needed to reach the aim spot"; both were replaced at James's request.
- **Play clock** freezes while choosing a play, then gives 40 s at the line. Audibles (Tab) don't reset it. Delay of game = 5 yards.
- **Play calling is Madden-style:** RUN / PASS / PLAY ACTION / SPECIAL TEAMS (Q/E), then sub-categories (A/D), then plays (1–9, 0). On 4th down it opens on Special Teams. Tree is `PLAY_CATEGORIES` + `PLAYS` in `js/sim/playbook.js`.
- **Zone defenders read the QB's eyes** (look direction) and bite on pump fakes and play action. This is the main reason first person matters for gameplay.
- Runs: the QB hands off automatically and you watch from your eyes. QB Sneak / QB Draw you carry yourself.

## Any position (positions branch, 2026-11-26)

- **Playable:** offense QB, RB, WR (X, Z, slot), OL (LT/LG/C/RG/RT); TE left out on purpose (James: "basically a WR"). Defense: all 11 (LE, LDT, RDT, RE, WILL, MIKE, SAM, LCB, RCB, FS, SS), each starting in its own alignment.
- **Positions are chosen once, on the start menu** ("Your offense position" / "Your defense position", also read when joining a friend), and can only be changed mid-game in the pause menu settings (takes effect next play). James found per-play picking on the play-call screen confusing, so the "YOU PLAY" chips and `[`/`]` were removed.
- **Each play = an offensive call (play) and a defensive call (coverage)** (`call`, `toPlaycall` → `checkCalls` → `beginPresnap`), each with that side's chosen position. Computer sides call instantly (`cpuOffenseCall` by down & distance, kicks on 4th; AI coverage).
- **Defensive call screen** (James's pick: you choose): Man (Cover 1, Robber, 2 Man), Zone (Cover 2, Cover 3), Blitz (Cover 0, Fire Zone).
- **Controls are assisted** (James's pick): WR/RB run anywhere, bigger catch radius, click = go up for the ball; human RB takes the handoff by reaching the QB. OL lock onto a defender they run into, hold W to drive, S to let go. D-line click = swim move (big boost to shedding), W = bull rush. LB/DB tackle on contact, click near the ball = swat/pick chance up. Non-QBs see a ring where a thrown ball will land.
- **Computer QB** (`qbAI`): drops back (7 under center, 6.5 gun), cycles reads (zone defenders read his eyes too), throws when someone is open enough (threshold drops over time and under pressure), leads the receiver (`aiThrow`), throws it away or scrambles under pressure. **A human receiver is his first read** (and he stays on it 1.1 s vs 0.7 s) and gets a +1.9 openness bonus once ≥2 yds downfield with a step on his man (James wanted the ball more as a WR; a scripted straight-line receiver went from 4/20 to 8/19 targets). A receiver loafing at the line gets nothing.
- **Single player:** the "Opponent drives" setting (start menu, plus a switch in pause settings: `settings.oppDrives` = `'play'` | `'sim'`) decides whether you play the computer's drives on defense or they're simulated. Playing it means the computer's offense snaps on its own; Space = "ready" snaps it sooner. **Tried and rejected:** a "PLAY DEFENSE / SIMULATE DRIVE" prompt every opponent drive (James preferred picking once up front). That prompt also had a bug: it showed when the ball was coming back *to* you.
- **Multiplayer:** each play the team with the ball's human picks an offensive position and the other picks a defensive one; both are human-controlled in the same play (`sim.setHumans`). Guest sends `pick`/`dpick` (with position), `in` (+`f` for blocking), `act` (click). No more spectating, except replays.
- Sim: `updateHuman` (any position), `humanAct`, `humanHandoff`, `qbAI`/`aiThrow`/`throwAway`, `sim.fpKey` hides only your own model (replaces `showQB`).
- Not yet: human TE; a "receiver tags" style help for non-QBs; tuning from real play (block/shed balance, human catch radius).

## Multiplayer (QB vs QB, merged to main 2026-11-26)

- **Mode (James's pick):** each player is the QB of their own team. Host = Harbor Hawks, guest = Prairie Blaze. Possessions alternate for real (no simulated opponent drive); when it's not your drive you watch from a broadcast camera above/behind the offense (`spectatorCam`).
- **Connection (James's pick):** room codes over WebRTC via PeerJS's free public broker (`js/net.js`, loaded only when you host/join). A dedicated server is planned for later. Can fail on strict school/work networks (no TURN relay yet).
- **Host-authoritative:** the host's browser runs `PlaySim` + `Game`. The guest sends inputs (`in` = move/sprint/yaw ~30 Hz, `pick`, `snap`, `audible`, `throw` {dir, power}, `pump`, `kick`, `patChoice`). The host sends `s` snapshots ~30 Hz (`sim.netState()` + `gameSnap()`), plus `setup`, `pc` (your turn to call a play), `out` (result banners), `ev` (sim events for sounds), `modal`/`modalClose`, `pat`, `final`.
- Guest uses a stand-in game object (`makeGuestGame`) filled from snapshots so the HUD/play-call code is shared; `sim.applyNet` + `sim.animateNet` draw the players.
- Possession visuals (`applyPossession`): offense/defense re-dressed with `sim.setColors`, and the field + stadium rotate 180° so the offense always attacks the far end zone in sim coordinates. The QB now has a model; `sim.showQB` hides it when you're him.
- Rules: `Game.off` / `def`, `switchPossession(yard)`, points and stats credited to whichever team has the ball (`statsBy.home/away`). Single player still always has `off = 'home'`.
- In multiplayer, Esc opens the menu but play keeps going (`mp.menuOpen`); Restart is hidden; quitting or a dropped connection shows "Connection lost".
- Halftime: the Blaze receive. Overtime: the Hawks start.

## Room games: any number of players (2026-11-27)

Replaces "one host vs one guest" (the QB vs QB section above still describes the possession flow, cameras and snapshots, which are unchanged).

- **James's picks:** the team's **QB calls the offense** (and snaps / audibles); the **Mike linebacker calls the defense**. If nobody on that team has the spot, the team's first player (roster order) calls it; a team with no humans is the computer. **Late joiners are allowed** (between plays). Positions are **first come**, the **computer fills every open spot**, and anyone can **switch to any open position** (lobby before kickoff, pause menu mid-game, applies next play). Team can only change before you're in the game.
- **Network:** star topology. `hostRoom().onGuest(fn)` accepts any number of connections on one PeerJS peer; each guest gets an id (`p2`, `p3`…) in a `welcome` message and answers with `hello` {name, off, def} (the menu positions as a request). `send()` = guest→host or host→all; `sendTo(id)` for one guest.
- **Roster** (`mp.roster`, host-authoritative, mirrored with `roster` messages): `{ id, name, team, off, def, ingame }`, host id `'h'`. New players go to the smaller team (max 10 a team, `full` if both are). `want` {name/team/off/def} is validated on the host (`wantChange`, `posFree`). `ingame` = in the current game; the host's KICK OFF sets everyone in; a late joiner sends `ready` and gets `start` (with a game snapshot) for themselves only.
- **Per play:** `beginPresnap` freezes `mp.playKeys` {id: position} from the roster (sent to guests inside the presnap `setup` message), `sim.setHumans(Object.values(playKeys))`, and every guest's `in` messages drive `ctrl[playKeyOf(p)]` via `remoteCtrl(p)`. Host checks every guest action against that player's role: `pick`/`kick`/`snap`/`audible` only from the offense caller, `dpick` from the defense caller, `throw`/`pump` only from a human QB, `act` for anyone.
- **Play-call routing:** `humanSides()` now returns `{ off: id, def: id }`; `requestCalls()` opens the local call screen or sends `pc` to the caller, and re-runs whenever the roster changes (a caller leaves, a QB/Mike joins or switches). If the call moves away from someone, they get `pcClose`. Teammates see "Waiting for <name> to call the play…" and "<name> snaps the ball".
- **PAT:** the offense's caller chooses (`sendTo(caller, pat)`; others see a waiting modal). **Replays:** skip ends once every in-game player voted (`x/n ready`).
- **Leaving:** a guest's link closing, a `bye` (page closed), or **20 s of silence** removes them (heartbeat `ping` every 2 s both ways; WebRTC often never reports a closed tab: in testing it didn't within 16 s). A guest whose host goes silent 20 s gets "Connection lost". Side effect: a phone that switches apps for 20+ s gets dropped (it can rejoin with the code).
- **Lobby UI:** `#mpLobby` in the start menu (room code, two team lists, your name / team / offense / defense, KICK OFF for the host, JOIN THE GAME for late joiners, LEAVE). `body.inroom` hides the menu buttons, the friend panel, key guide and the menu's position/opponent-drive settings; guests also don't see the host's settings. Short screens hide the title so the lobby fits a sideways phone.
- **Tested** with 3–4 browser tabs on one machine: joining/auto team balance, conflicting position requests, team switch, rename, play-call routing (QB/Mike/first player), only the caller can snap, a guest's movement driving their player, late join, a closed tab dropped by heartbeat (~21 s) with the defense call moving to the next player, mid-game position switch applying next play, possession change re-routing callers, single player unchanged. **Not yet tested:** real separate devices/networks with 4+ players (host upload grows with each guest; ~30 snapshots/s each), PAT and replay voting with several real players.

## Instant replays (2026-11-26)

- **When:** automatically after TDs, interceptions, fumbles, safeties and 20+ yard plays (`out.replay` in `finishPlay`), after the result banner. Skip with Space/Enter/click. Toggle "Instant replays after big plays" in the pause menu (`settings.replays`).
- **Recording:** `recordFrame()` stores `sim.netState()` (~40/s) from the snap until ~2 s after the whistle; `rec.marks` notes catch/int/fumble/tackle/whistle times.
- **Playback:** `startReplay` picks the key moment (catch/int/fumble, else the tackle/whistle), starts ≤4.5 s before it, ends ~1.1 s after the whistle. Runs at 0.35× within ±0.9 s of the key moment. `sim.playFrame` blends two recorded frames; the QB model and the ball in his hand are shown. `sim.animate` is skipped during `replay` so it can't redraw over playback.
- **Cameras:** high shot behind the offense, then a hard cut to a low sideline angle (from the middle of the field outward) 0.55 s before the key moment. Broadcast "REPLAY" tag top-left.
- **Multiplayer:** the host plays back and its snapshots carry the replay (`cam` = camera position/target), so the guest sees the same replay. Skipping needs **both** players to press Space (James's call): each press is a vote (`voteSkip`, votes sent in snapshots as `rv`), and the tag shows "Waiting for your friend…" / "Friend is ready".

## Phone / touch controls (2026-11-27)

- `js/touch.js` (`TouchControls`) is created only when `IS_TOUCH` (from `js/input.js`: coarse pointer and no fine pointer, or `?touch=1` to force it on a desktop for testing, `?touch=0` to force it off). It feeds the existing `Input` object, so gameplay code is unchanged: `input.stick` (analog joystick, read in `qbControl` with a 0.35 deadzone so OL drive/let-go still work), `virtualKey`/`tapKey` (Shift for sprint at a full push, Space/Tab/R/Escape), `virtualButton` (0 = throw/act, 2 = pump), `addLook` (drag deltas ×1.8; ×0.55 while holding THROW for fine aim).
- On touch, `Input` has no pointer lock and always counts as `locked`.
- Layout (landscape): floating joystick on the left 45% (appears under your thumb), drag-to-look on the right 55%, big gold action button bottom-right (THROW for QB; JUMP for RB/WR; SWIM for D-line; SWAT for LB/DB; none for OL), PUMP beside it, SNAP (READY on defense vs the CPU) + AUDIBLE + ROUTES before the snap, pause button top-left, PAUSE button in the play-call header. Tapping the right half skips a replay. `main.js` drives what shows via `touch.update(ctx)` at the end of `renderFrame`.
- Phone-only: `body.touch` hides every `<kbd>`, the menu keycap guide, the play-call key letters; help shows a touch controls table; sensitivity reads "Look sensitivity"; prompts use touch wording (`TK(keys, tap)` helper). Short screens (`max-height: 500px`) get a compact menu and move the scorebug/playercard/prompt to the top.
- Holding the phone upright in a game shows a "turn your phone sideways" cover (`#rotate`, CSS only) and pauses the play. KICK OFF asks for fullscreen + landscape lock (works on Android Chrome; iPhone Safari supports neither, so it just plays in the page).
- Performance on touch: no MSAA, pixel ratio capped at 1.25, 1024 shadow map (`stadium.js`).
- Tested with synthetic TouchEvents in an 844×390 emulated viewport (snap, drop back, look, hold-and-release throw, receiver JUMP, pause/help, rotate notice). **Not yet tested on a real phone**: James is testing on his. Things to tune from that: look gain, aim gain, button sizes, frame rate.

## Start menu (2026-11-28)

- **Layout:** the moving stadium stays behind everything (James wants that kept). The title, matchup bar and three buttons (PLAY SOLO, PLAY FRIENDS, HOW TO PLAY) are on the left. Nothing is on the right until you pick a mode.
- **PLAY SOLO** opens the "Your lineup" card: offense position chips, the defense choice, quarter and difficulty buttons, and KICK OFF. **PLAY FRIENDS** opens host / join in the same card. The lobby also lives in that card once you're in a room (`body.inroom`).
- **Defense is a deliberate choice.** PLAY DEFENSE (then pick a defensive position) or OFFENSE ONLY (drives simulated). Neither is selected when the page loads. KICK OFF stays greyed out with a hint, and clicking it shakes the choice instead of starting. The choice is remembered when you quit back to the menu, but not across page loads. The gate is on the KICK OFF button, not in `startGame()`, so restart and the `__qb.start` hook still work.
- The chips and segmented buttons drive the original hidden selects (`optPosOff`, `optPosDef`, `optDrives`, `optQuarter`, `optDiff`), so `startGame` and the pause menu didn't change. Call `syncMenu()` after changing a select in code.
- Mouse sensitivity left the menu (the pause menu has it). `optSens` is now a hidden input that keeps the value.
- The controls guide (WASD, Shift…) is a thin bar fixed to the bottom edge, matching the broadcast look. James picked this over tucking it under the buttons or removing it. It's hidden on touch screens and on short screens.
- Phones: stays two columns down to 700 px wide, then stacks. On short screens the menu scrolls slightly once the defense positions show.
- Options James saw: three flat mockups (A two sides, B step by step with a mini-field position picker, C broadcast lineup). He picked C. Then four versions over the live stadium (lineup card, sidebar, lower third, team cards). He picked the lineup card and added the Solo / Friends split. "Play a friend" became "Play friends".

## Playtest round 2 + security (2026-11-28)

- **Security (Jonah "hacked it").** The host's browser runs the game, so the host now treats every guest message as untrusted (`hostMsg`): a per-guest budget of 80 messages a second; movement input clamped and normalized (`cleanInput`; before this `mx: 10` meant 10× speed); throws need a finite 3-number direction; coverages must be real ones (`ALL_COVS`); snap/audible/kick/pump only in the right state from the right player; PAT choice only once. Guests no longer insert host text as raw HTML (`safeHTML` keeps only simple formatting tags) and re-clean the roster they receive. `window.__qb` test hooks exist only on localhost. **Limit:** whoever *hosts* can still cheat, since their browser runs the game. Fixing that needs a dedicated server (already on the to-do list). Things a player does in their own console that only change their own screen are harmless.
- **Chat.** Enter opens it in an online game (Enter sends, Esc closes, the mouse is released while typing); always open in the lobby; touch has a CHAT button. Guests send `chat` {text}; the host cleans it (120 chars, no control or bidi characters, one line per 0.6 s) and relays it with the name and team from *its* roster, so nobody can post as someone else. Rendered with `textContent` only. The `Input` class now ignores all keys while a text box has focus, so typing "w" doesn't move you.
- **Defense can move before the snap** (James): human defenders walk at half speed, can't enter the neutral zone (z0 − 0.7) and are pushed out of other players. A NaN position showed up once in testing and couldn't be reproduced, so pre-snap movement falls back to the last good spot if a position goes bad.
- **Name tags** now come from the roster (every in-game player on both teams), not just this play's position list.
- **Jump/dive** didn't work for James: he probably hadn't refreshed, or he was the QB (diving in the pocket was blocked). The QB can now dive any time after the snap.
- **Route lines** 0.6 yd wide (yours 0.8, in white), with a slow pulse; play map 290 px wide. Because they draw over everything, lines starting near you (RB, TE flat routes) became huge strips with dark edges right under the camera (James's screenshot). Now each pixel fades by distance from the camera (`fadeNear` shader patch: gone inside ~4.5 yd, full by ~9.5 yd) and the dark halo is lighter (0.4). Tried a 5.5→13 yd fade first: too much, the slant across the middle nearly vanished.

## Playtest fixes: Lucas, Vik and Jonha (2026-11-28)

- **Route lines** (Lucas: "the view route button doesn't work"). They worked, but lay flat on the turf behind the linemen, so from the QB's eyes you couldn't see them and R seemed to do nothing. Now they're twice as wide with a dark halo and drawn over the players (`depthTest: false`). A **play map** card (the play-call diagram with your spot circled, `hud.showPlaymap`) sits bottom right before the snap whenever route lines are on, which is the part that actually reads well from first person. R now shows a "Route lines on/off" toast and syncs the pause switch.
- **Tackling** (Lucas: "impossible"). A scripted Mike chasing the runner made 1 tackle in 60 plays. Causes: human linebackers and DBs got locked onto blockers for ages, contact had to be exact, and a missed tackle slowed you to 30% for 0.8 s. Now human tacklers get +0.55 yd reach (+1.1 mid-dive), at least 85% (95% diving) success, a 0.3 s stumble on a miss, and shed blocks 2.6× faster (DL unchanged, they have the swim). Click near the runner (within 3.6 yd) = dive at him; click while blocked = shed. Same test after: every time Mike got within reach he made the tackle.
- **Jump and dive** (James). Space during a live play = jump (~0.65 yd, also the "go up for the ball" reach); click for receivers now jumps too. C (touch: DIVE button) = a 0.5 s forward dive you can't steer. A diving ball carrier is down where he lands (`res.dive`); anyone else lies down 0.7 s and gets up. The QB can't dive in the pocket (only scrambling or on a QB run). `p.y`/`p.vy` exist only for humans; snapshots carry them as `Y` [index, height] pairs. Camera follows `me.y` and drops to 0.75 while you're on the turf. `sim.humanMove(key, 'jump'|'dive')`; guests send `move`.
- **Name tags online** (Vik and Jonha: couldn't tell friends from bots). Every other human's name floats over their player (canvas sprite, team-colored edge, constant screen size, visible through players). No tag = computer. Your own player has none except in replays.
- **Camera shake online.** The guest eased toward each ~30 Hz snapshot, and snapshots arrive unevenly, so your first-person view stuttered. Now it aims at the snapshot plus velocity × its age (capped at 0.12 s) and eases at a lower gain (`animateNet`).
- **Online game pausing when someone leaves the tab** (James). Hidden tabs get no `requestAnimationFrame`, and the host's browser runs the game, so the host switching tabs froze everyone. While hidden in an online game, a tiny Web Worker timer calls `update()` ~30×/s (no drawing) and drives the heartbeat, since page timers get throttled hard in background tabs. Players with a hidden tab (`vis` message, `mp.away`) no longer count for "everyone skip" on replays. Not tested in a truly hidden tab: the browser pane keeps both tabs visible, so it was checked by faking `document.hidden` (the worker adds ~30 updates a second).

## UI design system (merged to main 2026-11-26)

Tokens live at the top of `css/style.css`. Rules:
- **Gold (`--gold`) only means selected / important.** Team navy/red only appear on team elements (score bug, badges, team-colored banner edges).
- Type: Barlow Condensed for headings, labels and numbers (tabular numerals for clock/score); regular-width Barlow for small body text. Minimum text size 12px.
- One corner radius (`--r: 3px`), one transition speed (`--t: 160ms`). The angled "broadcast cut" (`--cut`) is the signature detail and is only used on the score bug and the big-play banner.
- Results: TDs, picks, turnovers and 20+ yard plays get the big slab banner (`#banner`). Routine plays get a small lower-third (`#notice`) with a colored edge (green gain, red bad, gold first down).
- Landing marker = flat ring on the turf (dark halo, solid ring, tinted fill, ticks, pulse, soft ground glow), scaled small up close and larger downfield. On deep throws (fades in ~15→25 yds) a soft light beam rises from the spot, topped by a ▼ waypoint chevron that stays a constant size on screen. The chevron fades out whenever it is near the crosshair. Tried and rejected: tilting the ring toward the QB (looked like a floating sticker) and an upright reticle/dot. Power colors are white → gold → orange (green vanished on the turf).
- Start menu: centered title screen (built from a ChatGPT brief James supplied). Small gold kicker over a one-line title, a broadcast matchup bar with a small VS, one settings bar (5 equal columns; a clean 3 + 2 below 1060px; 2 columns on phones, with the slider spanning the row), custom selects with a chevron, a slider box that shows the value, smaller KICK OFF / PLAY A FRIEND buttons with a lift on hover, and a keycap controls guide (static markup in `index.html`, not built in JS). An edge-darkening gradient sits over the live stadium, and the backdrop camera is a slow, high drift behind the offense (`state === 'menu'` in `renderFrame`; it used to sit inside the center's helmet). **Tried and rejected:** a left-side panel menu modeled on Stihball, which James reverted.
- Pause screen: left column = score + menu list, right column = settings (segmented difficulty, gold slider, switches). In-game panels hide while paused; the score bug stays visible.

## Sound (2026-11-28)

- **No crowd noise at all.** The looping crowd bed, the big-play roar, cheers and groans were all filtered noise that sounded like a fan running. James had them removed. `play('cheer'|'groan'|'groanSoft')` now does nothing.
- **Big plays get a stinger** (`audio.stinger()`): one of four, never the same one twice in a row. They are a stadium horn, a brass fanfare, a drum hit with a cymbal crash, and an arcade power-up. `'td'` plays it full and `'roar'` (big gains, FGs, 2-pt, defensive turnovers) a bit softer. The music dips under it.
- **Music** loops four synthesized tracks (drumline, broadcast anthem, chill beat, retro arcade). Each is one 2-second bar; a track plays 16 bars (~32 s), then the next one starts, and the first track is random. A 200 ms timer schedules one bar ahead and jumps ahead after gaps (background tabs throttle timers). Volume depends on the scene: loudest on the menu, quieter between plays, almost silent during a live play (`setMusicScene`, called every frame).
- James picked these in a playable options panel and chose to use all four tracks and all four stingers.
- **Mute:** separate Music and Sound effects controls. The corner buttons are always visible: top right on desktop, and next to the pause button on touch screens. M and N toggle them (ignored while you're typing in a text field), and there are matching switches in the pause menu. Saved in `localStorage` under `pp-sound`. Sound effects off also silences the "Hut!" voice.

## Hosting

- Live at **https://pocketpresence.pages.dev** (Cloudflare Pages, connected to GitHub `CastleCrusher909/PocketPresence`, renamed from `Pocket-Presence` 2026-11-26). Every push to `main` redeploys; other branches get preview URLs. No build step: framework preset None, output directory `/`.
- Content pages (from Google's SEO Starter Guide audit, 2026-11-26): `how-to-play.html`, served at `/how-to-play` (Pages drops `.html`; the canonical and all links use the extensionless URL). It has about 1,000 words on positions, throwing, play calling, multiplayer, settings, controls and FAQs, plus `img/qb-view.jpg` (a real gameplay capture with alt text) and BreadcrumbList JSON-LD. It's styled by `css/page.css` (same tokens; `style.css` locks scrolling for the game). The menu links to it under the controls guide with descriptive anchor text. **Keep its facts in sync when gameplay changes** (controls, play counts, positions, settings). `404.html` (noindex) exists because without it Pages served the homepage with a 200 for any made-up URL (soft 404s / duplicate content). `serve.py` mimics Pages by serving `/x` from `x.html`. Meta descriptions are kept under about 160 characters.
- Analytics: GoatCounter (cookie-free, same account as Riffdle), dashboard at **pocketpresence.goatcounter.com**. Script tag at the bottom of `index.html`; it ignores localhost. `track(name)` in `main.js` sends events: `kickoff-solo`, `kickoff-online` (host only, so an online game counts once), `game-finished`. Ad blockers can hide some visits.
- SEO / sharing: `<head>` has title + meta description, canonical URL, Open Graph/Twitter tags (link previews in iMessage, Discord, etc.) and VideoGame JSON-LD. `og-image.jpg` (1200×630) is the stadium backdrop with the title drawn on top, made in the browser from the game canvas; regenerate it if the look changes. Logo = `favicon.svg`, the "gold badge": a gold football with end stripes and the game's crosshair stamped on it, on a navy rounded square (picked by James from three concepts; the aim-ring and pocket-dots versions read worse at 16px). `apple-touch-icon.png` is the same at 180px on a full square (iOS rounds the corners). Drafts live in the git-ignored `.logo-drafts/`. `robots.txt` hides NOTES/CLAUDE/serve.py from crawlers; `sitemap.xml` lists the one page (bump `lastmod` on big updates). Tab title: the HTML `<title>` stays keyword-rich (it's the Google headline), and `startGame` sets `document.title` to just "Pocket Presence" during play; `quitToMenu` restores it (James chose this over shortening the HTML title). Privacy: `privacy.html` (/privacy) covers GoatCounter, PeerJS/WebRTC (IP visible to the broker and the friend), and Cloudflare/Google Fonts/jsDelivr; update it if a new outside service or any saved data (localStorage, cookies) is added. Linked from a small "Privacy" link in the menu's bottom-right corner (`.menu-legal`) and the How to Play footer. No terms page or cookie banner (no cookies, accounts or payments). `_redirects` 301s internal files (NOTES/CLAUDE/README/serve.py/.gitignore/.claude/) to the homepage, because Pages serves every file in the repo; robots.txt alone only hid them from Google. If the site moves to a custom domain, update the canonical, og:url/og:image, JSON-LD urls, robots and sitemap (and the privacy page's canonical).
- Google Search Console: verified with `googlee99f022c15da120c.html` at the site root. Don't delete or rename it, or verification is lost.
- Chosen over Render (James's Riffdle is there): Render's free Hobby workspace only includes 5 GB/month bandwidth shared across services, and Riffdle already uses ~600 of the 750 free instance hours, leaving no room for a future multiplayer server.

## Architecture quick map

- `js/sim/play.js`: one live play. Player entities, steering, blocking pairs (`pass` / `drive` / `run`), man coverage via lagged receiver history, zone drops, ball flight, catch/INT/deflect, tackles, fumbles.
- `js/sim/playbook.js`: formations (gun, under, pistol, trips, bunch, empty), route tree, plays, coverages + alignment.
- `js/game/rules.js`: downs, scoring, clock, kicks, opponent-drive sim, quarters/OT.
- `js/main.js`: renderer, camera, input, flow state machine (`menu | playcall | presnap | live | result | modal | paused`).
- Units are **yards**. Offense always drives toward **-z**; own goal line z=+50, opponent's z=-50.

## Gotchas
- `out.next` of `'oppDrive'` / `'kickoff'` means "the *other* team gets the ball", not "the computer gets it". After you stop the computer on defense, the same values hand the ball back to you, so check `game.off` before treating it as the computer's drive (`runOppDrive`).

- Serve with `python3 serve.py` (no-cache headers). Plain `python -m http.server` let the browser keep stale ES modules.
- Per-play flags must be reset in `PlaySim.setup()`. Forgetting `rushing` once caused blitzes on nearly every snap.
- Blocker/rusher pair placement: the blocker must sit on the QB side of the pair.
- Pausing on mouse release: only pause when the player pressed Esc, not when the game released the mouse itself (`Input` passes `byGame`). Before this fix, a successful capture + a game-initiated release opened the menu by itself and blocked input.
- Multiplayer messages that change possession carry `g` (game state); otherwise a `pc` could arrive before the guest knows it has the ball.
- `collide()` sanitises NaN positions. One bad number used to spread to all 22 players through collisions.

## Testing

- Gotcha: in the browser pane, mouse capture succeeds, and switching focus away releases it, which (correctly) pauses the game. Stub `__qb.input.lock = () => {}` for scripted tests.

`window.__qb` exposes hooks: `start()`, `pickId(id)`, `menu(cat, sub)`, `snap()`, `step(seconds)` (fixed-step sim that works even when the tab is hidden), `throwAt(x, z, power)`, `look(yaw, pitch)`, `pause()/resume()`, `hud` (e.g. `hud.banner(...)`), `preview(power)`, `shot(name)` (POSTs a canvas JPEG; needs a debug receiver). Balance has been checked with scripted batches of 40–90 plays per change.

## To-do (James's list, 2026-11-26)

- **Big:** ~~play vs friends~~ (done; next: dedicated server for reliability); ~~replays after big plays~~ (done).
- **Eventually:** ~~other positions~~ (done, `positions` branch); find a website to host it.

## Not done yet / ideas

- Phones: tune the touch controls after James's real-phone test (look speed, throw feel, button sizes, frame rate).
- Room games: real test with several devices; maybe show the roster in the pause menu; a team-chat or ready check.
- More celebration/tackle animations (stage 5 polish).
- Screens, RPOs, QB rollouts; audibling individual routes.
- Player-model art pass (currently clean but blocky).
- James has played it with a real mouse (Chrome, 2026-11-26) and the UI is approved. Still to tune from real play: aim sensitivity, pass-rush speed.

## Multiplayer trust-boundary hardening (2026-11-28)

- Host kick handlers reject punts/field goals during conversions and field goals outside the UI's range. Guest special-teams play picks are also rejected during conversions.
- Active player keys and caller selection stay frozen during pre-snap/live play. Late joiners have no input/action authority until the next setup; roster position changes cannot take over another player's active slot.
- Setup is sent per in-game recipient: offense receives its play ID, defense its coverage. Public position snapshots initialize guest rendering without revealing the opponent's playbook choice. Defense uses a neutral route-free play locally; offense uses a placeholder coverage. Visible formations and player movement can still reveal strategy naturally.
- Broadcasts require roster admission; game broadcasts also require in-game membership. Full-room rejection removes and closes the connection, and disconnected IDs cannot send more messages. Lobby members still receive roster/chat/heartbeat traffic.
- Guest handlers reject malformed envelopes and skip null/array roster entries. This is targeted hardening, not complete validation of every host snapshot. A dishonest host still controls the simulation; preventing that requires a trusted server.
- Guests send `charge` on throw-button press. The host caps requested throw power by its own elapsed charge time (1.2 s to full), consumes the charge on a throw, cancels it on a pump, and clears it on setup/disconnect. The host cannot verify physical mouse input; this enforces timing, not protection against input automation. Normalize large finite directions after scaling to avoid overflow.
- Simulation cooldowns: pump effects last 0.7 s with a 1.2 s cooldown; jump reach lasts 0.75 s with a 1 s cooldown and cannot be refreshed while airborne. These rules apply to host/solo players too. Exactly overlapping carrier/defender positions no longer divide by zero during an assisted dive.
- Transport connections (including unopened ones) are capped at 24, allowing the 19 remote roster slots plus a small pending budget. Opening and introduction each have a 10 s deadline; pings cannot extend admission. Closing/error/timeout releases transport capacity. This bounds application-tracked connections, not PeerJS signaling work, payload sizes, or distributed denial of service. A room code still permits multiple clients from one person; admission approval/authentication is a separate design change.
- Roster change requests have a separate 250 ms throttle so ordinary-input message budgets cannot drive roster/UI broadcasts at 80 Hz.
- Guests no longer `Object.assign` host game state. `applyGameSnap` copies only known fields, each forced to its type (numbers clamped, short strings, `off`/`mode` from fixed lists), so a bad or malicious host can't put HTML into the score/stat dialogs or overwrite the stand-in game's methods. `scoreHTML`, `statLine` and the pause scoreline also escape what they print, in case of a slip.
- Other host-to-guest checks: the presnap `setup` keeps only real position keys in `m.keys` (your own must be a position on your current side). Before this, a bad key became your player-card label, written as HTML, and the card now uses `textContent` too. Snapshots may only set the play states in `GUEST_STATES` (not `menu`/`paused`). Replay camera and votes, `out` banners and `ev` events are type-checked. `sim.applyNet` drops a snapshot without a full position array and forces every number finite, so a bad host can't NaN the guest's scene.
- Regression tests: `node --test tests/multiplayer-security.test.cjs` (Node 18+). Executes production handler source in a VM with transport/rendering stubs; covers rejection and legitimate paths. Does not substitute for a real multi-browser WebRTC playtest. Host and guests should all reload the updated client together (setup payload and charge protocol changed). Current coverage: 15 passing tests, plus JavaScript syntax and whitespace checks; real WebRTC/latency playtesting remains outstanding.

## Change log

- 2026-11-26: First playable QB game (stages 1–4: stadium, 22 players, passing, AI, rules). Pushed to GitHub.
- 2026-11-26: Pause menu, 6 formations, hold-for-power throws, play clock waits during play selection.
- 2026-11-26: Throws leave exactly along the crosshair; run game, play action, kneel/spike; Madden-style play-call menu.
- 2026-11-26: UI polish (design tokens, broadcast score bug, playbook cards, two-column pause screen, big-play banner vs lower-third). Landing marker iterated with James to: flat ring + deep-throw beam + ▼ chevron that hides near the crosshair.
- 2026-11-26: Shorter games: quarter options are now 1/2/3/5/8 min, default 2 (was 5; 15 removed). Opponent drive time already scales with quarter length.
- 2026-11-26: No separate click to look around: the mouse is captured when you pick a play (click or number key) or snap (Space). Browsers only allow capture right after a click/key press, so it has to ride on those. The cursor is released on the play-call screen so cards stay clickable.
- 2026-11-26: Multiplayer (QB vs QB) on the `multiplayer` branch: room codes via PeerJS, host-authoritative sim, real alternating possessions, broadcast spectator camera, uniform swap + field flip. Tested host+guest in two browser tabs (connect, play call, snap, throw, punt/possession change, disconnect). Not yet tested between two computers.
- 2026-11-26: Instant replays after big plays (high + low slow-mo sideline angle, skippable, on/off setting), also in multiplayer. Fixed the REPLAY tag's slide-in clipping it off-screen. Restored the UI design system heading that the multiplayer notes edit had dropped.
- 2026-11-26: Online replays only skip once both players press Space.
- 2026-11-26: Play any position (QB/RB/WR/OL, all 11 on defense), switchable every play; computer QB; defensive play calls; single player can play the opponent's drives on defense; multiplayer has one player on each side every play.
- 2026-11-26: Positions picked on the start menu (change in pause settings only); computer QB targets a human receiver much more; single player asks play-or-simulate on every opponent drive.
- 2026-11-26: Reverted the left-panel start menu. Centered menu redesign instead: smaller title, broadcast matchup, even settings bar that wraps cleanly, slider value readout, smaller animated buttons, keycap controls guide, edge gradient, drifting backdrop camera.
- 2026-11-26: Opponent drives are chosen once (menu + pause switch) instead of a prompt every drive. Fixed the prompt appearing when the ball was actually coming back to you. Settings bar now has 6 items (6 across / 3 + 3 / 2 columns). `__qb.proceed(out)` test hook.
- 2026-11-26: Hosted on Cloudflare Pages (pocketpresence.pages.dev); repo renamed to PocketPresence; tab title and README updated for any-position play.
- 2026-11-26: GoatCounter analytics (page views + kickoff/finished events).
- 2026-11-26: SEO + link previews: meta description, canonical, Open Graph/Twitter card with a share image, JSON-LD, favicon/touch icon, robots.txt, sitemap.xml.
- 2026-11-26: Logo: gold badge football with crosshair, used as the tab and home-screen icon.
- 2026-11-26: Google Search Console verification file.
- 2026-11-26: SEO pass against Google's Starter Guide: How to Play page (content, gameplay image, breadcrumbs), menu link to it, a real 404 page, sitemap now lists both pages, robots hides README and drafts, meta descriptions trimmed. Dev server serves extensionless .html like Pages.
- 2026-11-27: Tab reads just "Pocket Presence" during a game; the full SEO title returns on the menu.
- 2026-11-27: Launch-checklist pass (from an Instagram checklist James shared): added a privacy page with links from the menu and How to Play, added it to the sitemap, and added `_redirects` so internal project files aren't served. Still open from it: phones get no touch controls or notice.
- 2026-11-27: Phone and tablet play: on-screen touch controls (joystick, drag to look, hold-to-charge THROW with slide-to-aim, PUMP/SNAP/AUDIBLE/ROUTES/pause buttons, JUMP/SWIM/SWAT for other positions), compact landscape menu and HUD, rotate notice, lighter rendering on phones. How to Play updated.
- 2026-11-27: Room games: any number of players per room, each picking a team plus offense and defense positions in a lobby (first come, computer fills the rest, switch to any open spot). QB calls offense, Mike calls defense. Late join between plays, heartbeat drops vanished players. How to Play updated.
- 2026-11-28: Removed the constant stadium crowd hiss (sounded like a fan). Event roars and other sounds kept.
- 2026-11-28: Removed all crowd noise. Added music (4 synthesized tracks in rotation, quieter during plays), 4 big-play stingers in place of the roar, and separate Music / Sound effects toggles (corner buttons, M / N, pause menu, remembered).
- 2026-11-28: Main menu redesign: title and PLAY SOLO / PLAY FRIENDS / HOW TO PLAY on the left; picking a mode opens the lineup card or the host / join card on the right. Defense must be chosen (Play defense or Offense only) before Kick off. Position chips and tap buttons replace the dropdowns; sensitivity is only in the pause menu. How to Play and README updated.
- 2026-11-28: Menu controls guide moved into a thin bar along the bottom edge; hidden on touch screens.
- 2026-11-28: Playtest fixes: bolder route lines plus a pre-snap play map, assisted tackling (reach, dive, shed blocks), jump (Space) and dive (C / DIVE), friends' names over their players online, smoother guest camera, and online games keep running when the host's tab is hidden. How to Play updated.
- 2026-11-28: Security pass on what guests can send (speed hack, fake snaps, bad data, spam; host text sanitized on guests), online chat, defense can move before the snap, name tags for everyone in the game, QB can dive, bolder route lines.
- 2026-11-28: Route lines fade out close to the camera (no more giant strips under the QB) and are a bit narrower.

- 2026-11-28: Hardened multiplayer kick rules, frozen player/caller ownership, team-specific setup data, room admission/broadcasts, and malformed guest-side envelopes; added local regression tests.
- 2026-11-28: Enforced host-timed throw charge, pump/jump cooldowns, transport/admission bounds, and roster-change throttling; fixed overlapping-player dive NaNs and large-direction normalization. Expanded regression coverage to 13 tests.
- 2026-11-28: Typed merge of host game state on guests (no HTML/method injection via snapshots). 14 regression tests.
- 2026-11-28: Guest-side checks on host play positions (player-card HTML injection), snapshot states, replay camera/votes, banners, events and sim snapshots. 16 regression tests.
- 2026-11-28: Kept this security PR to security fixes. Match-stall fixes (a time limit for remote play callers, the extra-point choice, endless delay-of-game) are out of scope and go in a separate PR.
