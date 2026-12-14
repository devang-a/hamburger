import { invoke } from "@tauri-apps/api/core";
import { positionFromFen } from "./chessops";
import type { TreeNode } from "./treeReducer";

export const SPAR_ELO_MIN = 1320;
export const SPAR_ELO_MAX = 3190;
export const SPAR_ELO_DEFAULT = 1650;

export const SPAR_ADAPTIVE_WIN_DELTA = 25;
export const SPAR_ADAPTIVE_DRAW_DELTA = 5;
export const SPAR_ADAPTIVE_LOSS_DELTA = -15;

export type SparOutcome = "win" | "draw" | "loss";
export type SparDeviationMode = "book-first" | "realistic" | "pure-bot";
export type SparPhaseLabel = "ready" | "in-book" | "deviated" | "out-of-book" | "thinking" | "over";

export type SparGameStatus =
  | { over: false }
  | {
      over: true;
      outcome: SparOutcome;
      reason: "checkmate" | "stalemate" | "insufficient" | "fifty-move" | "threefold";
    };

export function clampSparElo(elo: number): number {
  if (!Number.isFinite(elo)) return SPAR_ELO_DEFAULT;
  return Math.min(SPAR_ELO_MAX, Math.max(SPAR_ELO_MIN, Math.round(elo)));
}

export function updateAdaptiveElo(
  currentElo: number,
  outcome: SparOutcome,
  adaptive: boolean,
): number {
  const base = clampSparElo(currentElo);
  if (!adaptive) return base;
  const delta =
    outcome === "win"
      ? SPAR_ADAPTIVE_WIN_DELTA
      : outcome === "draw"
        ? SPAR_ADAPTIVE_DRAW_DELTA
        : SPAR_ADAPTIVE_LOSS_DELTA;
  return clampSparElo(base + delta);
}

export function getDeviationProbability(mode: SparDeviationMode): number {
  switch (mode) {
    case "book-first":
      return 0;
    case "realistic":
      return 0.2;
    case "pure-bot":
      return 1;
  }
}

export function normalizeFenKey(fen: string): string {
  return fen.trim().split(/\s+/).slice(0, 4).join(" ");
}

/**
 * Finds all distinct repertoire child moves from any node in `bookRoot` matching
 * `currentFen` (by 4-field FEN key, so transpositions inside the repertoire are included).
 */
export function findBookCandidates(bookRoot: TreeNode, currentFen: string): TreeNode[] {
  const targetKey = normalizeFenKey(currentFen);
  const seenSan = new Set<string>();
  const candidates: TreeNode[] = [];
  const stack: TreeNode[] = [bookRoot];

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (normalizeFenKey(node.fen) === targetKey) {
      for (const child of node.children) {
        if (child.move && child.san && !seenSan.has(child.san)) {
          seenSan.add(child.san);
          candidates.push(child);
        }
      }
    }
    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push(node.children[i]);
    }
  }

  return candidates;
}

export type BookPickResult =
  | { kind: "book"; node: TreeNode }
  | { kind: "deviate" }
  | { kind: "out-of-book" };

export function pickBookMove(
  candidates: TreeNode[],
  options: {
    deviationProbability: number;
    avoidSans?: string[];
    rng?: () => number;
  },
): BookPickResult {
  if (candidates.length === 0) {
    return { kind: "out-of-book" };
  }
  const rng = options.rng ?? Math.random;
  const devProb = Math.min(1, Math.max(0, options.deviationProbability));
  if (devProb >= 1 || (devProb > 0 && rng() < devProb)) {
    return { kind: "deviate" };
  }

  let pool = candidates;
  if (options.avoidSans && options.avoidSans.length > 0 && candidates.length > 1) {
    const avoidSet = new Set(options.avoidSans);
    const fresh = candidates.filter((c) => c.san && !avoidSet.has(c.san));
    if (fresh.length > 0) {
      pool = fresh;
    }
  }

  const index = Math.min(pool.length - 1, Math.floor(rng() * pool.length));
  return { kind: "book", node: pool[index] };
}

export function detectSparGameStatus(
  fen: string,
  userColor: "white" | "black",
  fenHistory?: string[],
): SparGameStatus {
  const [pos, err] = positionFromFen(fen);
  if (err || !pos) {
    return { over: false };
  }

  if (pos.isCheckmate()) {
    // Side to move is checkmated -> the opposite side won.
    const winner = pos.turn === "white" ? "black" : "white";
    return {
      over: true,
      outcome: winner === userColor ? "win" : "loss",
      reason: "checkmate",
    };
  }

  if (pos.isStalemate()) {
    return { over: true, outcome: "draw", reason: "stalemate" };
  }

  if (pos.isInsufficientMaterial()) {
    return { over: true, outcome: "draw", reason: "insufficient" };
  }

  if (pos.halfmoves >= 100) {
    return { over: true, outcome: "draw", reason: "fifty-move" };
  }

  if (fenHistory && fenHistory.length >= 3) {
    const currentKey = normalizeFenKey(fen);
    let count = 0;
    for (const f of fenHistory) {
      if (normalizeFenKey(f) === currentKey) {
        count++;
        if (count >= 3) {
          return { over: true, outcome: "draw", reason: "threefold" };
        }
      }
    }
  }

  return { over: false };
}

export function cloneTreeNode(node: TreeNode): TreeNode {
  return {
    ...node,
    move: node.move ? { ...node.move } : null,
    annotations: [...node.annotations],
    shapes: node.shapes.map((s) => ({ ...s })),
    score: node.score ? { ...node.score } : null,
    children: node.children.map(cloneTreeNode),
  };
}

/**
 * Extracts a clean, spoiler-free single-line tree from `root` along `anchorPath`
 * (stripping sibling repertoire branches, comments, and arrows) so sparring
 * starts cleanly from the exact anchor position without exposing repertoire notes.
 */
export function buildAnchorLineTree(
  root: TreeNode,
  anchorPath: number[],
): { root: TreeNode; path: number[] } {
  const cleanRoot: TreeNode = {
    ...root,
    move: root.move ? { ...root.move } : null,
    annotations: [],
    shapes: [],
    score: null,
    comment: "",
    children: [],
  };

  let srcCursor = root;
  let dstCursor = cleanRoot;
  const newPath: number[] = [];

  for (const idx of anchorPath) {
    const next = srcCursor.children[idx];
    if (!next) break;
    const cleanChild: TreeNode = {
      ...next,
      move: next.move ? { ...next.move } : null,
      annotations: [],
      shapes: [],
      score: null,
      comment: "",
      children: [],
    };
    dstCursor.children = [cleanChild];
    dstCursor = cleanChild;
    srcCursor = next;
    newPath.push(0);
  }

  return { root: cleanRoot, path: newPath };
}

export function collectPathFens(root: TreeNode, path: number[]): string[] {
  const fens: string[] = [root.fen];
  let cursor = root;
  for (const idx of path) {
    const next = cursor.children[idx];
    if (!next) break;
    fens.push(next.fen);
    cursor = next;
  }
  return fens;
}

export async function requestSparEngineMove(
  fen: string,
  elo: number,
  movetimeMs = 350,
): Promise<string | null> {
  return invoke<string | null>("get_spar_move", {
    fen,
    elo: clampSparElo(elo),
    movetimeMs,
  });
}
