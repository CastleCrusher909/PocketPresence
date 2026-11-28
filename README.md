# Pocket Presence: first-person football

**Play it: https://pocketpresence.pages.dev**

A browser football game played in true first person at any position (QB, RB, WR, OL, or anyone on defense): 11-on-11, real formations, pass-rush/blocking AI, man and zone coverage, and full game rules. Three.js, plain ES modules, no build step.

## Run it locally

```bash
python3 serve.py
```

Then open http://localhost:8137 (needs internet the first time for Three.js from the jsDelivr CDN and the Google font).

## Positions

Click **PLAY SOLO** and pick your offense position on the start menu, plus whether you play defense (and where) or let their drives be simulated (change them any time in the pause menu). On offense: QB, RB, receivers or any offensive lineman (a computer QB runs the play if you're not him, and looks for you first). On defense you call the coverage and play your chosen spot. In single player, each time the other team gets the ball you choose to play their drive on defense or simulate it.

## Play friends

Click **PLAY FRIENDS** on the menu. One player clicks **CREATE GAME** and shares the 4-letter code; the other types it into **JOIN**. Both need internet (the connection is peer-to-peer, set up through PeerJS's free service). The host plays the Harbor Hawks and the guest the Prairie Blaze. Every play, whoever has the ball picks an offensive position and the other player picks a defensive one, so you're always playing against each other.

## Controls

| Action | Control |
|---|---|
| Look / aim | Mouse (click the field to lock the mouse) |
| Throw | Hold left click to build power, release to throw. The ball leaves exactly along the crosshair; power sets its speed and gravity does the rest, so throwing deep means aiming above your target. The ring on the field shows where it will come down |
| Lead a receiver | Put the landing ring ahead of him |
| Pump fake / cancel | Right click |
| Move / scramble | WASD, Shift to sprint |
| Snap | Space |
| Call a play | Q / E: Run, Pass, Play Action, Special Teams · A / D: sub-category (Inside / Outside / QB run, Quick / Short / Deep pass, PA Short / Deep, Kicking / Clock) · 1–9, 0 to pick |
| Audible | Tab before the snap |
| Routes / tags / help | R / T / H |
| Pause menu (settings, restart, quit) | Esc or P |
| Skip a replay | Space, Enter or click |

53 plays across 6 formations (Gun Doubles, Under Center, Pistol, Gun Trips, Gun Bunch, Gun Empty): 12 runs with automatic handoffs (QB Sneak / Draw you carry yourself), 27 passes, 7 play-action passes that make linebackers bite, plus punt, field goal, kneel and spike. The play clock waits while you pick a play, then gives you 40 seconds at the line (audibles don't reset it).

Zone defenders read your eyes: stare down a receiver and the safety drifts there.

## Code layout

- `js/render/`: field, stadium + crowd, procedural player models + animation, ball / first-person arms / field markers
- `js/sim/`: `playbook.js` (formation, route tree, plays, coverages), `play.js` (one live play: AI, blocking, ball physics, catches, tackles)
- `js/game/rules.js`: downs, scoring, clock, kicks, simulated opponent drives, quarters
- `js/ui/hud.js`: score bug, play-call cards, receiver tags, throw meter, banners, modals
- `js/audio.js`: synthesized crowd / whistle / hits (no audio files)
- `js/main.js`: renderer, camera, input, and the game-flow state machine

Teams and colors live in `js/config.js`.
