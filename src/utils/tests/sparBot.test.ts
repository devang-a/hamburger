import { describe, expect, test } from "vitest";
import {
  buildAnchorLineTree,
  clampSparElo,
  cloneTreeNode,
  collectPathFens,
  detectSparGameStatus,
  findBookCandidates,
  getDeviationProbability,
  pickBookMove,
  SPAR_ELO_DEFAULT,
  SPAR_ELO_MAX,
  SPAR_ELO_MIN,
  updateAdaptiveElo,
} from "../sparBot";
import type { TreeNode } from "../treeReducer";

function makeNode(fen: string, san: string | null = null, children: TreeNode[] = []): TreeNode {
  return {
    fen,
    move: san ? { from: 0, to: 1 } : null,
    san,
    children,
    score: null,
    depth: null,
    halfMoves: 0,
    shapes: [],
    annotations: [],
    comment: "",
  };
}

describe("sparBot", () => {
  test("clamps Elo within Stockfish 19 UCI_Elo bounds", () => {
    expect(clampSparElo(900)).toBe(SPAR_ELO_MIN);
    expect(clampSparElo(4000)).toBe(SPAR_ELO_MAX);
    expect(clampSparElo(1650.4)).toBe(1650);
    expect(clampSparElo(Number.NaN)).toBe(SPAR_ELO_DEFAULT);
  });

  test("updates adaptive Elo on win, draw, loss and respects toggle", () => {
    expect(updateAdaptiveElo(1650, "win", true)).toBe(1675);
    expect(updateAdaptiveElo(1650, "draw", true)).toBe(1655);
    expect(updateAdaptiveElo(1650, "loss", true)).toBe(1635);
    expect(updateAdaptiveElo(1650, "win", false)).toBe(1650);
    expect(updateAdaptiveElo(SPAR_ELO_MIN, "loss", true)).toBe(SPAR_ELO_MIN);
    expect(updateAdaptiveElo(SPAR_ELO_MAX, "win", true)).toBe(SPAR_ELO_MAX);
  });

  test("maps deviation modes to expected probabilities", () => {
    expect(getDeviationProbability("book-first")).toBe(0);
    expect(getDeviationProbability("realistic")).toBe(0.2);
    expect(getDeviationProbability("pure-bot")).toBe(1);
  });

  test("findBookCandidates merges transpositions and deduplicates by SAN", () => {
    const najdorfFen = "rnbqkb1r/1p2pppp/p2p1n2/8/3NP3/2N5/PPP2PPP/R1BQKB1R w KQkq - 0 6";
    const c1 = makeNode("fen1", "Be3");
    const c2 = makeNode("fen2", "Bg5");
    const dup = makeNode("fen1", "Be3");
    const c3 = makeNode("fen3", "Bc4");
    const root = makeNode("start", null, [
      makeNode(najdorfFen, "a6", [c1, c2]),
      makeNode("rnbqkb1r/1p2pppp/p2p1n2/8/3NP3/2N5/PPP2PPP/R1BQKB1R w KQkq - 2 7", "a6", [dup, c3]),
    ]);

    const found = findBookCandidates(root, najdorfFen);
    expect(found.map((n) => n.san)).toEqual(["Be3", "Bg5", "Bc4"]);
  });

  test("pickBookMove respects out-of-book, deviation probability, and avoidSans", () => {
    const c1 = makeNode("f1", "Be3");
    const c2 = makeNode("f2", "Bg5");

    expect(pickBookMove([], { deviationProbability: 0 })).toEqual({ kind: "out-of-book" });
    expect(pickBookMove([c1], { deviationProbability: 1 })).toEqual({ kind: "deviate" });
    expect(pickBookMove([c1], { deviationProbability: 0.2, rng: () => 0.1 })).toEqual({
      kind: "deviate",
    });

    const picked = pickBookMove([c1, c2], {
      deviationProbability: 0,
      avoidSans: ["Be3"],
      rng: () => 0,
    });
    expect(picked).toEqual({ kind: "book", node: c2 });
  });

  test("detectSparGameStatus identifies checkmate, stalemate, and threefold repetition", () => {
    // Fool's mate: White is checkmated
    const foolsMate = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3";
    expect(detectSparGameStatus(foolsMate, "black")).toEqual({
      over: true,
      outcome: "win",
      reason: "checkmate",
    });
    expect(detectSparGameStatus(foolsMate, "white")).toEqual({
      over: true,
      outcome: "loss",
      reason: "checkmate",
    });

    // Stalemate: Black to move has no legal moves
    const stalemate = "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1";
    expect(detectSparGameStatus(stalemate, "white")).toEqual({
      over: true,
      outcome: "draw",
      reason: "stalemate",
    });

    // Threefold repetition
    const repFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    expect(detectSparGameStatus(repFen, "white", [repFen, repFen, repFen])).toEqual({
      over: true,
      outcome: "draw",
      reason: "threefold",
    });

    // Insufficient material (K vs K)
    const kVsK = "8/8/4k3/8/8/4K3/8/8 w - - 0 1";
    expect(detectSparGameStatus(kVsK, "white")).toEqual({
      over: true,
      outcome: "draw",
      reason: "insufficient",
    });

    // Fifty-move rule
    const fiftyMove = "4k3/8/8/8/8/8/R7/4K3 w - - 100 60";
    expect(detectSparGameStatus(fiftyMove, "white")).toEqual({
      over: true,
      outcome: "draw",
      reason: "fifty-move",
    });

    // Checkmate takes precedence over halfmoves === 100
    const mateOn100 = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 100 53";
    expect(detectSparGameStatus(mateOn100, "black")).toEqual({
      over: true,
      outcome: "win",
      reason: "checkmate",
    });
  });

  test("pickBookMove falls back when all candidates are in avoidSans", () => {
    const c1 = makeNode("f1", "Be3");
    const c2 = makeNode("f2", "Bg5");
    const picked = pickBookMove([c1, c2], {
      deviationProbability: 0,
      avoidSans: ["Be3", "Bg5"],
      rng: () => 0,
    });
    expect(picked).toEqual({ kind: "book", node: c1 });
  });

  test("cloneTreeNode produces an independent deep copy", () => {
    const child = makeNode("f1", "e4");
    const root = makeNode("start", null, [child]);
    const copy = cloneTreeNode(root);
    copy.children[0].comment = "mutated";
    expect(root.children[0].comment).toBe("");
  });

  test("buildAnchorLineTree strips sibling branches/comments and collectPathFens tracks history", () => {
    const leafA = makeNode("f2a", "c5");
    leafA.comment = "Secret repertoire note";
    const leafB = makeNode("f2b", "e5");
    const ply1 = makeNode("f1", "e4", [leafA, leafB]);
    const root = makeNode("f0", null, [ply1]);

    const { root: cleanRoot, path } = buildAnchorLineTree(root, [0, 1]);
    expect(path).toEqual([0, 0]);
    expect(cleanRoot.children).toHaveLength(1);
    expect(cleanRoot.children[0].children).toHaveLength(1);
    expect(cleanRoot.children[0].children[0].san).toBe("e5");
    expect(cleanRoot.children[0].children[0].comment).toBe("");
    expect(collectPathFens(cleanRoot, path)).toEqual(["f0", "f1", "f2b"]);
  });
});
