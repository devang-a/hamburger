# Hamburger — Agent Handoff

**Last updated:** 2026-12-07  
**Project:** Hamburger (lean macOS-only fork of [En Croissant](https://github.com/franciscoBSalgueiro/en-croissant) `v0.16.1`, GPL-3.0-only)  
**Local checkout:** `/Users/devangagarwal/.t3/projects/chess-repo/en-croissant-fork`  
**Installed app:** `/Applications/en-croissant.app` (Apple Silicon `arm64`, Rust + Tauri v2, ~115–135 MB RSS, 0% idle CPU)  
**GitHub fork:** `https://github.com/devang-a/hamburger` (default branch `master` + `feat/focused-repertoire-view`; upstream remote `upstream` → `franciscoBSalgueiro/en-croissant`)

---

## 1. Architecture & Modified Files

### Focused Repertoire Notation & Practice Unlock
- `src/utils/focusedNotation.ts` — Pure helpers: active-path extraction with clamping (`buildActivePath`), paired move numbers (`pairActivePathMoves`), board-arrow color/role matching including castling king destinations (`getBranchVisualInfo`), 4-field FEN transposition lookup (`findCoveredTransposition`), and comment preview cleanup.
- `src/utils/tests/focusedNotation.test.ts` — 6 Vitest tests covering move pairing, custom Black-to-move FENs, castling arrows (`O-O`/`O-O-O+`), transposition tie-breaking + castling-right rejection, and path clamping.
- `src/components/common/GameNotation.tsx` + `GameNotation.module.css` — Default **Focus View** (gated on `topBar` so Database `GamePreview` & `Puzzles` are unaffected): move/turn header badge, clickable `Current Line` breadcrumb, active-position-only `Position Note`, transposition banner, and color-coded `Next Moves` cards. Toggleable back to Full Tree or Table View anytime.
- `src/components/boards/BoardAnalysis.tsx` — Gates `practicing` on `practiceState.phase !== "idle"` so both White & Black pieces stay freely draggable until a drill starts; mounts the `Coach` tab and passes `onAskCoach` to `GameNotation`.
- `src/utils/files.ts` & `src/components/tabs/NewTabHome.tsx` — Open repertoire files on `"analysis"` by default instead of `"practice"`.

### In-App Stockfish 19 + Local AI CLI Coach
- `src-tauri/src/ask_t3.rs` — Rust Tauri commands registered in `src-tauri/src/main.rs`:
  - `quick_stockfish_eval(fen, depth?, multipv?)`: validated FEN, proper `uciok`/`readyok` handshake, filters `lowerbound`/`upperbound`/`info string`, converts PV to numbered SAN, normalizes eval to White POV (including `mate 0`).
  - `list_coach_providers()`: detects local `agy`, `claude`, `codex` across `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`.
  - `ask_chess_coach(request)`: runs Stockfish 19 on current FEN (MultiPV 4, depth 18) **and** auto-extracts legal candidate moves from the user's question (both current ply and parent ply, respecting `5.` vs `5...` side hints, `0-0`/`O-O`, and terminal checkmate/stalemate moves), then invokes the selected local CLI (`agy -p`, `claude -p --tools "" --restricted`, or `codex exec --sandbox read-only`) with deadlock-free concurrent stdin + 90s timeout.
  - `copy_prompt_for_t3(prompt, open_t3)`: pipes prompt to `/usr/bin/pbcopy`, writes snapshot to `~/Documents/EnCroissant/latest-ask-context.md`, and optionally brings `T3 Code (Nightly)` / `T3 Code` to front via `/usr/bin/open -a`.
- `src/utils/askT3.ts` + `src/utils/tests/askT3.test.ts` — Pure request/prompt builders + Tauri invoke wrappers (4 Vitest tests).
- `src/components/panels/coach/CoachPanel.tsx` — Non-blocking top-right `Coach` tab with provider selector, `Copy & Open T3 Code` (`↗`), collapsible Stockfish 19 evidence panel, safe sanitized Markdown links, and per-board-tab Jotai state (`coachMessagesFamily`, `coachDraftFamily`, `coachLoadingFamily` in `src/state/atoms.ts`) so switching panel tabs or board tabs never drops in-flight replies.

### Lean macOS-Only Stripping
- `src/App.tsx`, `src/components/settings/SettingsPage.tsx`, `src/state/atoms.ts` — Stripped `posthog-js` telemetry (`-177 kB` JS) and startup auto-updater checks (`encroissant.org/updates`).
- `src-tauri/tauri.conf.json` & `src-tauri/icons/` — Set `targets: ["app"]`, `createUpdaterArtifacts: false`, macOS `icon.icns` only; deleted 11 Windows Store / `.ico` icons.

---

## 2. Companion Repertoire Files
- Repertoire repo: `/Users/devangagarwal/.t3/projects/chess-repo` (`REPERTOIRE.md`, `pgn/white-master-tree.pgn`, `pgn/black-master-tree.pgn`, `pgn/white-repertoire.pgn`, `pgn/black-repertoire.pgn`).
- Loaded directly into En Croissant / Hamburger at:
  - `~/Documents/EnCroissant/White-Repertoire-Tree.pgn` (+ `.info`)
  - `~/Documents/EnCroissant/Black-Repertoire-Tree.pgn` (+ `.info`)
- Local Stockfish 19 binary: `/opt/homebrew/bin/stockfish`.

---

## 3. Verification & Build Workflow
```bash
cd /Users/devangagarwal/.t3/projects/chess-repo/en-croissant-fork

# Fast frontend checks (11 test files, 87 tests)
pnpm test
pnpm exec oxlint src/utils/focusedNotation.ts src/utils/askT3.ts src/components/common/GameNotation.tsx src/components/panels/coach/CoachPanel.tsx
pnpm build-vite

# Full macOS release bundle (reuses cached Cargo target; ~50s incremental)
# Note: requires aixchess.duckdb_extension at repo root (gitignored; auto-prepared or copied from /Applications/en-croissant.app/Contents/Resources/)
pnpm tauri build --bundles app

# Install & relaunch
pkill -x en-croissant || true
rm -rf /Applications/en-croissant.app
cp -R src-tauri/target/release/bundle/macos/en-croissant.app /Applications/en-croissant.app
open /Applications/en-croissant.app
```

---

## 4. Known Optional Next Steps
- **Disk size optimization (optional):** `src-tauri/resources/vision/chessq-lite-v4.safetensors` (60 MB) and `public/board-3d` + `pieces-3d` (16.6 MB) sit on disk (0% CPU / 0 MB RAM unless opened). Only strip if Devang confirms he never wants board-screenshot OCR or 3D boards (note: stripping `vision` also lets `candle-core`/`candle-nn` be removed from `Cargo.toml`).
- **App display name / bundle ID (optional):** Currently keeps `productName: "en-croissant"` and `identifier: "org.encroissant.app"` so it cleanly shares `~/Documents/EnCroissant/` and `~/Library/Application Support/org.encroissant.app/` without losing existing settings/repertoires. Rename only if Devang wants Hamburger side-by-side as a separate macOS app.
- **Repertoire additions:** Optionally add `5...Bg4 6. h3! (6...Bh5?? 7. g4! +5.87; 6...Bxf3 7. Qxf3 +0.49)` into the Rossolimo chapter and rebuild `white-master-tree.pgn` + `~/Documents/EnCroissant/White-Repertoire-Tree.pgn`.
- **Lichess cleanup (ask before deleting):** Old superseded private studies on `Devang1166` (`q9JYUIBg`, `IyMn5QSQ`, `IkxyvGn3`); current unified master study is `https://lichess.org/study/lA2gVJDV`.
