import { describe, expect, test } from "vitest";
import { createTreeStore } from "@/state/store/tree";
import {
  buildAskT3Prompt,
  buildCoachRequest,
  formatMoveSequence,
  type QuickEvalLine,
} from "@/utils/askT3";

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

describe("askT3 & coach request helpers", () => {
  test("formats move sequences cleanly for start and multi-move lines", () => {
    const store = createTreeStore();
    expect(formatMoveSequence(store.getState().root, [])).toBe("(Starting position)");

    playMoves(store, ["e4", "c5", "Nf3", "Nc6", "Bb5", "g6", "Bxc6", "dxc6", "d3"]);
    const seq = formatMoveSequence(store.getState().root, [0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(seq).toBe("1. e4 c5 2. Nf3 Nc6 3. Bb5 g6 4. Bxc6 dxc6 5. d3");
  });

  test("builds Coach request with current FEN, parent FEN, branches, and bounded history", () => {
    const store = createTreeStore();
    playMoves(store, ["e4", "c5", "Nf3", "Nc6", "Bb5", "g6", "Bxc6", "dxc6", "d3"]);
    store.getState().setComment("Solidifies e4 and prepares h3.");
    playMoves(store, ["Bg7"], [0, 0, 0, 0, 0, 0, 0, 0, 0]);
    store.getState().setComment("Main fianchetto reply.");

    const root = store.getState().root;
    const req = buildCoachRequest({
      provider: "agy",
      question: "  Why is 5.d3 playable instead of 5.Nc3?  ",
      openingName: "Sicilian Defense: Rossolimo Variation",
      fileName: "White-Repertoire-Tree",
      root,
      position: [0, 0, 0, 0, 0, 0, 0, 0, 0],
      history: Array.from({ length: 8 }, (_, i) => ({
        role: i % 2 === 0 ? "user" : "assistant",
        content: `Turn ${i}`,
      })),
    });

    expect(req.provider).toBe("agy");
    expect(req.question).toBe("Why is 5.d3 playable instead of 5.Nc3?");
    expect(req.currentMoveLabel).toBe("5. d3 (Black to move)");
    expect(req.parentFen).toBe(
      "r1bqkbnr/pp2pp1p/2p3p1/2p5/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 5",
    );
    expect(req.currentNote).toBe("Solidifies e4 and prepares h3.");
    expect(req.coveredBranches).toEqual(["5… Bg7 (Mainline) — Main fianchetto reply."]);
    expect(req.history).toHaveLength(6);
    expect(req.history[0].content).toBe("Turn 2");

    // Start position has null parentFen
    const rootReq = buildCoachRequest({
      provider: "auto",
      question: "Why 1.e4?",
      root,
      position: [],
    });
    expect(rootReq.parentFen).toBeNull();
    expect(rootReq.currentMoveLabel).toBe("Start position (White to move)");
  });

  test("builds structured T3 prompt with question, FEN, covered branches, and Stockfish lines", () => {
    const store = createTreeStore();
    playMoves(store, ["e4", "c5", "Nf3", "Nc6", "Bb5", "g6", "Bxc6", "dxc6", "d3"]);
    store.getState().setComment("Solidifies e4 and prepares h3.");
    playMoves(store, ["Bg7"], [0, 0, 0, 0, 0, 0, 0, 0, 0]);
    store.getState().setComment("Main fianchetto reply.");

    const evalLines: QuickEvalLine[] = [
      { multipv: 1, depth: 18, scoreText: "+0.38", sanPv: "5... Bg7 6. h3 Nf6" },
      { multipv: 2, depth: 18, scoreText: "+0.47", sanPv: "5... Bg4 6. h3 Bxf3" },
    ];

    const prompt = buildAskT3Prompt({
      question: "Can Black pin immediately with 5...Bg4?",
      openingName: "Sicilian Defense: Rossolimo Variation",
      fileName: "White-Repertoire-Tree",
      root: store.getState().root,
      position: [0, 0, 0, 0, 0, 0, 0, 0, 0],
      evalLines,
      includeEval: true,
    });

    expect(prompt).toContain("Can Black pin immediately with 5...Bg4?");
    expect(prompt).toContain("Sicilian Defense: Rossolimo Variation");
    expect(prompt).toContain("5. d3 (Black to move)");
    expect(prompt).toContain("1. e4 c5 2. Nf3 Nc6 3. Bb5 g6 4. Bxc6 dxc6 5. d3");
    expect(prompt).toContain("Solidifies e4 and prepares h3.");
    expect(prompt).toContain("5… Bg7 (Mainline) — Main fianchetto reply.");
    expect(prompt).toContain("#1 (+0.38, d18): `5... Bg7 6. h3 Nf6`");
    expect(prompt).toContain("/opt/homebrew/bin/stockfish");
  });

  test("uses default prompt text when question is blank and respects includeEval=false", () => {
    const store = createTreeStore();
    playMoves(store, ["e4", "e5"]);
    const prompt = buildAskT3Prompt({
      question: "   ",
      root: store.getState().root,
      position: [0, 0],
      evalLines: [{ multipv: 1, depth: 18, scoreText: "+0.25", sanPv: "2. Nc3 Nf6" }],
      includeEval: false,
    });

    expect(prompt).toContain("Explain this position");
    expect(prompt).not.toContain("Local Stockfish 19 Snapshot");
  });
});
