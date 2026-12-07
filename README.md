# Hamburger

**Hamburger** is a lean, macOS-focused personal fork of **[En Croissant](https://github.com/franciscoBSalgueiro/en-croissant)** (`v0.16.1`, upstream commit `b2d38a3`) created and maintained by **Francisco Salgueiro**.

> **Fork & License Transparency (GPL-3.0-only):**  
> This repository is an independent derivative work of [franciscoBSalgueiro/en-croissant](https://github.com/franciscoBSalgueiro/en-croissant), distributed under the same **GNU General Public License v3.0 only (`GPL-3.0-only`)** — see [LICENSE](./LICENSE). All original copyrights, credits, and third-party piece-set licenses belong to their respective authors. Hamburger is not affiliated with or endorsed by upstream En Croissant.

---

## What Hamburger Changes vs. Upstream En Croissant

1. **Focused Repertoire View (default notation mode)**
   - **Move & turn badge** in the notation header (`Move 6… dxe5 · White to move`).
   - **Current Line breadcrumb** showing only the played move sequence with paired move numbers; click any move to jump back.
   - **Current Position Note only** — renders only the active position's commentary (no essay of future moves or sibling lines), visible even while the `Analysis` engine tab is open.
   - **Clickable Next Moves** — lists only branches from the current position with color-coded dots/badges matching board arrows (`Repertoire`, `Mainline`, `Sideline`, `Warning` — including castling moves).
   - **Transposition jump banner** — when reaching a leaf via another move order that is already covered elsewhere in the tree, offers a one-click jump to the covered branch.
   - Classic Full Tree and Table views remain one click away; Database previews and Puzzles are untouched.

2. **Free Board Exploration on Repertoires**
   - Fixes idle `Practice`-tab board locking so both White and Black pieces stay draggable until you actually start a drill (`practiceState.phase !== "idle"`).
   - Opens repertoire files on `Analysis` by default (`Practice` remains one click away).

3. **In-App AI Chess Coach (`Coach` tab + `Ask` button)**
   - Runs local **Stockfish 19** (`/opt/homebrew/bin/stockfish`) on the current position (top 4 lines) **and automatically extracts and evaluates every legal move mentioned in your question** (including alternatives to the previous move, castling, and checkmate/stalemate moves).
   - Sends the verified Stockfish 19 lines + board/repertoire context to your locally installed, authenticated AI CLI (`agy`, `claude`, or `codex`) and displays the explanation right inside the app, with a collapsible **Stockfish 19 evidence** block and per-tab chat persistence.
   - Includes a one-click **Copy & Open T3 Code** button (`↗`) that copies the full Stockfish-verified prompt and brings T3 Code to the foreground.

4. **Lean macOS-Only Build (Zero Telemetry / Zero Auto-Updater)**
   - Removed `posthog-js` runtime telemetry (`-177 kB` smaller JS bundle, zero background pings).
   - Disabled startup auto-update checks (`encroissant.org/updates`) and updater artifacts.
   - Stripped Windows/Linux bundle configs and unused Windows Store / `.ico` icons (`targets: ["app"]`).

---

## Building on macOS (Apple Silicon)

### Prerequisites
- macOS with Xcode Command Line Tools
- Rust (`rustc` + `cargo`), Node.js, and `pnpm`
- Optional for the in-app Coach: local Stockfish (`brew install stockfish`) and at least one authenticated local CLI (`agy`, `claude`, or `codex`)

### Commands
```bash
pnpm install
pnpm test
pnpm lint
pnpm tauri build --bundles app
```

The signed macOS bundle is produced at:
`src-tauri/target/release/bundle/macos/en-croissant.app`

To install locally:
```bash
rm -rf /Applications/en-croissant.app
cp -R src-tauri/target/release/bundle/macos/en-croissant.app /Applications/en-croissant.app
```

---

## Upstream Credits & License

- **Upstream project:** [En Croissant](https://github.com/franciscoBSalgueiro/en-croissant) by [Francisco Salgueiro](https://github.com/franciscoBSalgueiro) ([encroissant.org](https://www.encroissant.org)).
- **License:** [GPL-3.0-only](./LICENSE). Some bundled chess piece sets and vision model weights retain their respective upstream licenses.
- If you want to support the original creator of En Croissant, please consider donating at [encroissant.org/support](https://encroissant.org/support).
