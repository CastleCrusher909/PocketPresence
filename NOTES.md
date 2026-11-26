# Dev notes

Running log of design decisions, gotchas and next steps. README.md covers how to run and play.

## Design decisions (agreed with James)

- **Fictional teams only.** Harbor Hawks (navy, user) vs Prairie Blaze (red/white). No NFL names, logos or real players. Colors and names live in `js/config.js`.
- **User is always the QB.** When the other team has the ball, their drive is *simulated* and shown as a summary card (`Game.simulateOpponentDrive`), then the user gets the ball back.
- **Pure free-aim passing.** The ball leaves exactly along the crosshair (camera yaw/pitch). Holding left click only sets speed (`throwSpeed`: 11–31 yd/s over ~1.2 s); gravity does the rest, so deep throws mean aiming above the target. The turf ring previews the landing spot (`predictLanding`). There's a small accuracy wobble when moving or under pressure. Earlier versions used bullet/touch/lob zones, then "power needed to reach the aim spot"; both were replaced at James's request.
- **Play clock** freezes while choosing a play, then gives 40 s at the line. Audibles (Tab) don't reset it. Delay of game = 5 yards.
- **Play calling is Madden-style:** RUN / PASS / PLAY ACTION / SPECIAL TEAMS (Q/E), then sub-categories (A/D), then plays (1–9, 0). On 4th down it opens on Special Teams. Tree is `PLAY_CATEGORIES` + `PLAYS` in `js/sim/playbook.js`.
- **Zone defenders read the QB's eyes** (look direction) and bite on pump fakes and play action. This is the main reason first person matters for gameplay.
- Runs: the QB hands off automatically and you watch from your eyes. QB Sneak / QB Draw you carry yourself.

## UI design system (ui-polish branch, 2026-11-26)

Tokens live at the top of `css/style.css`. Rules:
- **Gold (`--gold`) only means selected / important.** Team navy/red only appear on team elements (score bug, badges, team-colored banner edges).
- Type: Barlow Condensed for headings, labels and numbers (tabular numerals for clock/score); regular-width Barlow for small body text. Minimum text size 12px.
- One corner radius (`--r: 3px`), one transition speed (`--t: 160ms`). The angled "broadcast cut" (`--cut`) is the signature detail and is only used on the score bug and the big-play banner.
- Results: TDs, picks, turnovers and 20+ yard plays get the big slab banner (`#banner`). Routine plays get a small lower-third (`#notice`) with a colored edge (green gain, red bad, gold first down).
- Landing marker = dark halo + solid ring + tinted fill + ticks + pulse on the turf, plus an upright camera-facing dot at catch height on a thin stem. The dot is for deep throws only: hidden under ~18 yds, full by ~28 yds, sized to stay similar on screen. On deep throws the ring also tilts up toward the QB (flat under ~15 yds, ~55° by ~50 yds), staying centered on the landing spot, so it reads as a circle instead of an edge-on sliver. The ground ring scales with distance (0.55× at short range, up to 3× deep) so it's small up close (James's call). A flat ring alone is unreadable past ~15 yds because you see it edge-on. Power colors are white → gold → orange (green vanished on the turf).
- Pause screen: left column = score + menu list, right column = settings (segmented difficulty, gold slider, switches). In-game panels hide while paused; the score bug stays visible.

## Architecture quick map

- `js/sim/play.js`: one live play. Player entities, steering, blocking pairs (`pass` / `drive` / `run`), man coverage via lagged receiver history, zone drops, ball flight, catch/INT/deflect, tackles, fumbles.
- `js/sim/playbook.js`: formations (gun, under, pistol, trips, bunch, empty), route tree, plays, coverages + alignment.
- `js/game/rules.js`: downs, scoring, clock, kicks, opponent-drive sim, quarters/OT.
- `js/main.js`: renderer, camera, input, flow state machine (`menu | playcall | presnap | live | result | modal | paused`).
- Units are **yards**. Offense always drives toward **-z**; own goal line z=+50, opponent's z=-50.

## Gotchas

- Serve with `python3 serve.py` (no-cache headers). Plain `python -m http.server` let the browser keep stale ES modules.
- Per-play flags must be reset in `PlaySim.setup()`. Forgetting `rushing` once caused blitzes on nearly every snap.
- Blocker/rusher pair placement: the blocker must sit on the QB side of the pair.
- `collide()` sanitises NaN positions. One bad number used to spread to all 22 players through collisions.

## Testing

`window.__qb` exposes hooks: `start()`, `pickId(id)`, `menu(cat, sub)`, `snap()`, `step(seconds)` (fixed-step sim that works even when the tab is hidden), `throwAt(x, z, power)`, `look(yaw, pitch)`, `pause()/resume()`, `shot(name)` (POSTs a canvas JPEG; needs a debug receiver). Balance has been checked with scripted batches of 40–90 plays per change.

## Not done yet / ideas

- Replay camera after big plays; more celebration/tackle animations (stage 5 polish).
- Screens, RPOs, QB rollouts; audibling individual routes.
- Player-model art pass (currently clean but blocky).
- Not yet verified with a real mouse at full frame rate. Tune aim sensitivity / pass-rush speed after real play.
- Possible mild arc assist for long throws if "aim high" feels bad.
- Other positions (the original idea: play as any position in first person).
