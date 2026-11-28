# Pocket Presence: instructions for Claude

- **Always update `NOTES.md`** whenever you change the game: record new design decisions (and what was tried and rejected), gotchas, and next steps, and add a line to its Change log. Do this as part of the same change, before committing. James asked for this explicitly.
- Read `NOTES.md` first; it has the agreed design decisions, the architecture map and the test hooks.
- Run the game with `python3 serve.py` (port 8137, no-cache). Verify gameplay with the `window.__qb` hooks (`step()` works even when the browser pane is hidden).
- Show UI changes to James (before/after) before pushing. Push finished, committed work to `origin main` without asking (James's call, 2026-11-28), unless he needs to do or see something before it goes live.
