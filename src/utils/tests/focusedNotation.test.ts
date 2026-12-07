import type { DrawShape } from "@lichess-org/chessground/draw";
import { parseSquare } from "chessops";
import { describe, expect, test } from "vitest";
import { createTreeStore } from "@/state/store/tree";
import {
  buildActivePath,
  findCoveredTransposition,
  formatMoveWithNumber,
  getBranchVisualInfo,
  getMoveNumber,
  getTurnFromFen,
  normalizePositionFen,
  pairActivePathMoves,
  summarizeCommentPreview,
} from "@/utils/focusedNotation";

function playMoves(
  store: ReturnType<typeof createTreeStore>,
  moves: string[],
  startPath: number[] = [],
) {
  store.getState().goToMove(startPath);
  for (const san of moves) {
    store.getState().makeMove({ payload: san });
  }
}

describe("focusedNotation helpers", () => {
  test("computes move numbers and formats white/black moves cleanly", () => {
    expect(getMoveNumber(1)).toBe(1);
    expect(getMoveNumber(2)).toBe(1);
    expect(getMoveNumber(11)).toBe(6);
    expect(getMoveNumber(12)).toBe(6);

    expect(formatMoveWithNumber(1, "e4")).toBe("1. e4");
    expect(formatMoveWithNumber(2, "e5")).toBe("1… e5");
    expect(formatMoveWithNumber(12, "dxe5")).toBe("6… dxe5");
  });

  test("extracts active line, resolves out-of-bounds paths, and pairs full moves without leaking siblings", () => {
    const store = createTreeStore();
    playMoves(store, ["e4", "e5", "Nc3", "Nf6", "f4", "exf4"]);
    playMoves(store, ["c5", "Nf3"], [0]);
    playMoves(store, ["Nc6", "Bc4"], [0, 0, 0]);

    const root = store.getState().root;

    const active = buildActivePath(root, [0, 0, 0, 0, 0, 0]);
    expect(active.steps.map((s) => s.node.san)).toEqual(["e4", "e5", "Nc3", "Nf6", "f4", "exf4"]);
    expect(active.resolvedPath).toEqual([0, 0, 0, 0, 0, 0]);
    expect(active.turnToMove).toBe("white");

    const pairs = pairActivePathMoves(active.steps);
    expect(pairs).toHaveLength(3);
    expect(pairs[0].moveNumber).toBe(1);
    expect(pairs[0].white?.node.san).toBe("e4");
    expect(pairs[0].black?.node.san).toBe("e5");
    expect(pairs[2].moveNumber).toBe(3);
    expect(pairs[2].white?.node.san).toBe("f4");
    expect(pairs[2].black?.node.san).toBe("exf4");

    // Out-of-bounds index clamps cleanly and exposes resolvedPath
    const safe = buildActivePath(root, [0, 99, 0]);
    expect(safe.steps.map((s) => s.node.san)).toEqual(["e4"]);
    expect(safe.resolvedPath).toEqual([0]);
  });

  test("pairs moves cleanly when starting on Black's move from a custom FEN", () => {
    const store = createTreeStore();
    store
      .getState()
      .setFen("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1");
    playMoves(store, ["e5", "Nc3", "Nf6"]);

    const active = buildActivePath(store.getState().root, [0, 0, 0]);
    const pairs = pairActivePathMoves(active.steps);
    expect(pairs).toHaveLength(2);
    expect(pairs[0].moveNumber).toBe(1);
    expect(pairs[0].white).toBeUndefined();
    expect(pairs[0].black?.node.san).toBe("e5");
    expect(pairs[1].moveNumber).toBe(2);
    expect(pairs[1].white?.node.san).toBe("Nc3");
    expect(pairs[1].black?.node.san).toBe("Nf6");
  });

  test("maps arrow brush colors including castling king-destination arrows and warnings", () => {
    const shapes: DrawShape[] = [
      { orig: "d1", dest: "e2", brush: "green" },
      { orig: "f1", dest: "b5", brush: "blue" },
      { orig: "g8", dest: "f6", brush: "yellow" },
      { orig: "g7", dest: "g5", brush: "red" },
      { orig: "e1", dest: "g1", brush: "green" },
      { orig: "e8", dest: "c8", brush: "blue" },
    ];

    expect(
      getBranchVisualInfo(
        shapes,
        { move: { from: parseSquare("d1")!, to: parseSquare("e2")! }, san: "Qe2", halfMoves: 13 },
        0,
      ),
    ).toEqual({ color: "teal", role: "Repertoire" });

    expect(
      getBranchVisualInfo(
        shapes,
        { move: { from: parseSquare("f1")!, to: parseSquare("b5")! }, san: "Bb5+", halfMoves: 13 },
        1,
      ),
    ).toEqual({ color: "blue", role: "Sideline" });

    expect(
      getBranchVisualInfo(
        shapes,
        { move: { from: parseSquare("g8")!, to: parseSquare("f6")! }, san: "Nf6", halfMoves: 4 },
        0,
      ),
    ).toEqual({ color: "yellow", role: "Mainline" });

    expect(
      getBranchVisualInfo(
        shapes,
        { move: { from: parseSquare("g7")!, to: parseSquare("g5")! }, san: "g5", halfMoves: 10 },
        1,
      ),
    ).toEqual({ color: "red", role: "Warning" });

    // chessops encodes O-O as king-to-rook (e1->h1), while PGN [%cal] encodes e1->g1
    expect(
      getBranchVisualInfo(
        shapes,
        { move: { from: parseSquare("e1")!, to: parseSquare("h1")! }, san: "O-O", halfMoves: 11 },
        0,
      ),
    ).toEqual({ color: "teal", role: "Repertoire" });

    expect(
      getBranchVisualInfo(
        shapes,
        { move: { from: parseSquare("e8")!, to: parseSquare("a8")! }, san: "O-O-O+", halfMoves: 12 },
        1,
      ),
    ).toEqual({ color: "blue", role: "Sideline" });

    // Fallback when no arrow matches
    expect(
      getBranchVisualInfo(
        [],
        { move: { from: parseSquare("e2")!, to: parseSquare("e4")! }, san: "e4", halfMoves: 1 },
        0,
      ),
    ).toEqual({ color: "teal", role: "Mainline" });
    expect(
      getBranchVisualInfo(
        [],
        { move: { from: parseSquare("c2")!, to: parseSquare("c4")! }, san: "c4", halfMoves: 1 },
        1,
      ),
    ).toEqual({ color: "gray", role: "Variation" });
  });

  test("detects covered transposition with tie-breaking and respects castling rights", () => {
    const store = createTreeStore();
    // Main covered branch (2 replies at move 4): 1. e4 e5 2. Nc3 Nc6 3. Bc4 Bc5 4. Qg4 / 4. d3
    playMoves(store, ["e4", "e5", "Nc3", "Nc6", "Bc4", "Bc5", "Qg4"]);
    playMoves(store, ["d3"], [0, 0, 0, 0, 0, 0]);
    // Secondary covered branch (1 reply): 1. e4 e5 2. Bc4 Bc5 3. Nc3 Nc6 4. Nf3
    playMoves(store, ["Bc4", "Bc5", "Nc3", "Nc6", "Nf3"], [0, 0]);
    // Transposing leaf branch: 1. e4 e5 2. Nc3 Bc5 3. Bc4 Nc6
    playMoves(store, ["Bc5", "Bc4", "Nc6"], [0, 0, 0]);

    const root = store.getState().root;
    const leafPos = [0, 0, 0, 1, 0, 0];
    const leaf = buildActivePath(root, leafPos);
    expect(leaf.currentNode.san).toBe("Nc6");
    expect(leaf.currentNode.children).toHaveLength(0);

    // Prefers the branch with MORE replies (2 > 1)
    const found = findCoveredTransposition(root, leaf.currentNode, leafPos);
    expect(found).not.toBeNull();
    expect(found?.path).toEqual([0, 0, 0, 0, 0, 0]);
    expect(found?.node.children).toHaveLength(2);

    // Non-leaf node returns null
    const coveredPos = [0, 0, 0, 0, 0, 0];
    const covered = buildActivePath(root, coveredPos);
    expect(findCoveredTransposition(root, covered.currentNode, coveredPos)).toBeNull();

    // Same piece placement with different castling rights must NOT match
    const storeCastling = createTreeStore();
    playMoves(storeCastling, ["e4", "e5", "Nf3", "Nc6", "Ke2", "Nf6", "Ke1", "Ng8"]);
    playMoves(storeCastling, ["Nf3", "Nc6", "Bb5"], [0, 0]);
    const lostCastlingPos = [0, 0, 0, 0, 0, 0, 0, 0];
    const lostCastlingLeaf = buildActivePath(storeCastling.getState().root, lostCastlingPos);
    expect(
      findCoveredTransposition(storeCastling.getState().root, lostCastlingLeaf.currentNode, lostCastlingPos),
    ).toBeNull();
  });

  test("handles FEN normalization, turn parsing, and comment preview truncation", () => {
    expect(
      normalizePositionFen("  rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1  "),
    ).toBe("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -");
    expect(getTurnFromFen("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", 1)).toBe(
      "black",
    );
    expect(
      summarizeCommentPreview("[%cal Ge2e4] **Vienna Gambit** — controls d5\n\nand prepares f4!"),
    ).toBe("Vienna Gambit — controls d5 and prepares f4!");
    expect(summarizeCommentPreview("0123456789abcdefghij", 10)).toBe("012345678…");
  });
});
