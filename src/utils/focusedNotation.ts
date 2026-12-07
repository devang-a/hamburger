import type { DrawShape } from "@lichess-org/chessground/draw";
import type { MantineColor } from "@mantine/core";
import { isNormal, makeSquare } from "chessops";
import equal from "fast-deep-equal";
import { getMoveDestination } from "@/utils/chess";
import { type TreeNode, treeIterator } from "@/utils/treeReducer";

export interface ActivePathStep {
  path: number[];
  node: TreeNode;
  moveNumber: number;
  isWhite: boolean;
  siblingCount: number;
}

export interface MovePair {
  moveNumber: number;
  white?: ActivePathStep;
  black?: ActivePathStep;
}

export interface ActiveLineSummary {
  steps: ActivePathStep[];
  resolvedPath: number[];
  currentNode: TreeNode;
  turnToMove: "white" | "black";
}

export interface BranchVisualInfo {
  color: MantineColor;
  role: string;
}

export function getMoveNumber(halfMoves: number): number {
  return Math.max(1, Math.ceil(halfMoves / 2));
}

export function isWhiteHalfMove(halfMoves: number): boolean {
  return halfMoves % 2 === 1;
}

export function formatMoveWithNumber(halfMoves: number, moveText: string): string {
  const moveNumber = getMoveNumber(halfMoves);
  return isWhiteHalfMove(halfMoves) ? `${moveNumber}. ${moveText}` : `${moveNumber}… ${moveText}`;
}

export function getTurnFromFen(fen: string, fallbackHalfMoves: number): "white" | "black" {
  const parts = fen.trim().split(/\s+/);
  if (parts[1] === "w") return "white";
  if (parts[1] === "b") return "black";
  return fallbackHalfMoves % 2 === 0 ? "white" : "black";
}

export function normalizePositionFen(fen: string): string {
  return fen.trim().split(/\s+/).slice(0, 4).join(" ");
}

export function buildActivePath(root: TreeNode, position: number[]): ActiveLineSummary {
  const steps: ActivePathStep[] = [];
  let cursor = root;
  const walkedPath: number[] = [];

  for (const idx of position) {
    if (idx < 0 || idx >= cursor.children.length) {
      break;
    }
    const siblingCount = cursor.children.length;
    const child = cursor.children[idx];
    walkedPath.push(idx);
    steps.push({
      path: [...walkedPath],
      node: child,
      moveNumber: getMoveNumber(child.halfMoves),
      isWhite: isWhiteHalfMove(child.halfMoves),
      siblingCount,
    });
    cursor = child;
  }

  return {
    steps,
    resolvedPath: walkedPath,
    currentNode: cursor,
    turnToMove: getTurnFromFen(cursor.fen, cursor.halfMoves),
  };
}

export function pairActivePathMoves(steps: ActivePathStep[]): MovePair[] {
  const pairs: MovePair[] = [];

  for (const step of steps) {
    const last = pairs[pairs.length - 1];
    if (step.isWhite) {
      pairs.push({
        moveNumber: step.moveNumber,
        white: step,
      });
    } else if (last && last.moveNumber === step.moveNumber && !last.black) {
      last.black = step;
    } else {
      pairs.push({
        moveNumber: step.moveNumber,
        black: step,
      });
    }
  }

  return pairs;
}

export function getBranchVisualInfo(
  parentShapes: DrawShape[],
  child: Pick<TreeNode, "move" | "san" | "halfMoves">,
  childIndex: number,
): BranchVisualInfo {
  const childMove = child.move;
  if (childMove && isNormal(childMove)) {
    const orig = makeSquare(childMove.from);
    const rawDest = makeSquare(childMove.to);
    const boardDestSq = getMoveDestination(child);
    const boardDest = boardDestSq !== undefined ? makeSquare(boardDestSq) : undefined;
    const matched = parentShapes.find(
      (shape) =>
        shape.orig === orig &&
        (shape.dest === rawDest || (boardDest !== undefined && shape.dest === boardDest)),
    );

    switch (matched?.brush) {
      case "green":
        return { color: "teal", role: "Repertoire" };
      case "yellow":
        return { color: "yellow", role: "Mainline" };
      case "blue":
        return { color: "blue", role: "Sideline" };
      case "red":
        return { color: "red", role: "Warning" };
    }
  }

  return childIndex === 0
    ? { color: "teal", role: "Mainline" }
    : { color: "gray", role: "Variation" };
}

export function findCoveredTransposition(
  root: TreeNode,
  currentNode: TreeNode,
  position: number[],
): { path: number[]; node: TreeNode } | null {
  if (currentNode.children.length > 0) {
    return null;
  }

  const targetFen = normalizePositionFen(currentNode.fen);
  let best: { path: number[]; node: TreeNode } | null = null;

  for (const item of treeIterator(root)) {
    if (item.node.children.length === 0) continue;
    if (equal(item.position, position)) continue;
    if (normalizePositionFen(item.node.fen) !== targetFen) continue;

    if (
      !best ||
      item.node.children.length > best.node.children.length ||
      (item.node.children.length === best.node.children.length &&
        item.position.length < best.path.length)
    ) {
      best = { path: item.position, node: item.node };
    }
  }

  return best;
}

export function summarizeCommentPreview(comment: string, maxLen = 110): string {
  const cleaned = comment
    .replace(/\[%[^\]]*\]/g, "")
    .replace(/[*_`#>~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length <= maxLen) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}
