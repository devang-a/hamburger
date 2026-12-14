import type { TreeNode } from "@/utils/treeReducer";

export const MAX_COMMENT_MOVE_BFS_DEPTH = 14;
export const MAX_NUMBERED_COMMENT_MOVE_DEPTH = 200;
export const MAX_COMMENT_MOVE_BFS_NODES = 2000;

export const COMMENT_MOVE_PATH_ATTR = "data-move-path";
export const COMMENT_MOVE_LABEL_ATTR = "data-move-label";

export type CommentSegment =
  | { type: "text"; text: string }
  | {
      type: "move";
      text: string;
      san: string;
      targetPath: number[];
      halfMoves: number;
    };

interface ParsedMoveToken {
  start: number;
  end: number;
  raw: string;
  san: string;
  moveNumber: number | null;
  side: "white" | "black" | null;
  targetHalfMoves: number | null;
  isBareSquare: boolean;
}

interface MatchedNode {
  node: TreeNode;
  path: number[];
}

// Matches URLs/emails first (to skip them safely), or a chess move token with optional
// move number ("4.e5", "3...exf4", "10...a5") or standalone leading ellipsis ("...d5!", "…Nf6"),
// SAN (castling, piece move, pawn capture/push), optional check/mate (+/#), and optional NAG (!, ?, !!, ??, !?, ?!).
// Non-castling tokens also reject adjacent '-' so square/move ranges like "e2-e4" or "d4-d5" are not mislinked.
const TOKEN_OR_SKIP_RE =
  /(?:https?:\/\/[^\s<>()[\]"']+|www\.[^\s<>()[\]"']+|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b)|(?<![A-Za-z0-9_./-])(?:(?:(\d+)(?:(\.{3}|…)|(\.(?!\.)))|(\.{3}|…))[ \t]*)?(O-O-O|O-O|0-0-0|0-0|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][1-8](?:=[QRBN])?)([+#])?([!?]{1,2})?(?![A-Za-z0-9_=/\-])/g;

function normalizeSan(san: string): string {
  return san.replace(/^0-0-0/, "O-O-O").replace(/^0-0/, "O-O");
}

function stripCheckSuffix(san: string): string {
  return san.replace(/[+#]+$/, "");
}

function nodeMatchesToken(node: TreeNode, token: ParsedMoveToken): boolean {
  if (!node.san) return false;
  if (token.targetHalfMoves !== null) {
    if (node.halfMoves !== token.targetHalfMoves) return false;
  } else if (token.side !== null) {
    const isBlackNode = node.halfMoves % 2 === 0;
    if ((token.side === "black") !== isBlackNode) return false;
  }
  const nodeSan = normalizeSan(node.san);
  const tokenSan = normalizeSan(token.san);
  if (nodeSan === tokenSan) return true;
  return stripCheckSuffix(nodeSan) === stripCheckSuffix(tokenSan);
}

function parseMoveTokens(text: string): ParsedMoveToken[] {
  const tokens: ParsedMoveToken[] = [];
  TOKEN_OR_SKIP_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TOKEN_OR_SKIP_RE.exec(text)) !== null) {
    const sanBase = match[5];
    if (!sanBase) {
      // Matched a URL or email — skip it cleanly.
      continue;
    }

    const moveNumStr = match[1];
    const blackDots = match[2] ?? match[4];
    const checkSuffix = match[6] ?? "";
    const nagSuffix = match[7] ?? "";
    const moveNumber = moveNumStr ? Number.parseInt(moveNumStr, 10) : null;
    if (moveNumber !== null && moveNumber < 1) {
      continue;
    }

    const side: "white" | "black" | null = blackDots
      ? "black"
      : moveNumber !== null
        ? "white"
        : null;
    const targetHalfMoves =
      moveNumber !== null && side !== null
        ? side === "black"
          ? moveNumber * 2
          : moveNumber * 2 - 1
        : null;

    const isBareSquare =
      moveNumber === null &&
      side === null &&
      !checkSuffix &&
      !nagSuffix &&
      /^[a-h][1-8]$/.test(sanBase);

    tokens.push({
      start: match.index,
      end: match.index + match[0].length,
      raw: match[0],
      san: normalizeSan(`${sanBase}${checkSuffix}`),
      moveNumber,
      side,
      targetHalfMoves,
      isBareSquare,
    });
  }

  return tokens;
}

function findDirectChild(
  parentNode: TreeNode,
  parentPath: number[],
  token: ParsedMoveToken,
): MatchedNode | null {
  for (let i = 0; i < parentNode.children.length; i++) {
    const child = parentNode.children[i];
    if (nodeMatchesToken(child, token)) {
      return { node: child, path: [...parentPath, i] };
    }
  }
  return null;
}

function findMatchesInSubtree(
  rootNode: TreeNode,
  rootPath: number[],
  token: ParsedMoveToken,
  maxDepth = MAX_COMMENT_MOVE_BFS_DEPTH,
  maxNodes = MAX_COMMENT_MOVE_BFS_NODES,
  maxMatches = 20,
): MatchedNode[] {
  if (rootNode.children.length === 0) {
    return [];
  }

  if (token.targetHalfMoves !== null) {
    const delta = token.targetHalfMoves - rootNode.halfMoves;
    if (delta <= 0 || delta > maxDepth) {
      return [];
    }
  }

  const effectiveMaxDepth =
    token.targetHalfMoves !== null
      ? Math.min(maxDepth, token.targetHalfMoves - rootNode.halfMoves)
      : maxDepth;

  const matches: MatchedNode[] = [];
  const queue: Array<{ node: TreeNode; parentIdx: number; childIdx: number; depth: number }> = [];
  for (let i = 0; i < rootNode.children.length && queue.length < maxNodes; i++) {
    queue.push({
      node: rootNode.children[i],
      parentIdx: -1,
      childIdx: i,
      depth: 1,
    });
  }

  const buildPath = (idx: number): number[] => {
    const suffix: number[] = [];
    let cur = idx;
    while (cur >= 0) {
      suffix.push(queue[cur].childIdx);
      cur = queue[cur].parentIdx;
    }
    suffix.reverse();
    return [...rootPath, ...suffix];
  };

  let visited = 0;
  let head = 0;
  while (head < queue.length && visited < maxNodes) {
    const itemIdx = head++;
    const item = queue[itemIdx];
    visited++;

    if (nodeMatchesToken(item.node, token)) {
      matches.push({ node: item.node, path: buildPath(itemIdx) });
      if (matches.length >= maxMatches) {
        break;
      }
      if (token.targetHalfMoves !== null) {
        continue;
      }
    }

    if (item.depth < effectiveMaxDepth && queue.length < maxNodes) {
      for (let i = 0; i < item.node.children.length && queue.length < maxNodes; i++) {
        queue.push({
          node: item.node.children[i],
          parentIdx: itemIdx,
          childIdx: i,
          depth: item.depth + 1,
        });
      }
    }
  }

  return matches;
}

function resolveBestChain(
  run: ParsedMoveToken[],
  startIndex: number,
  candidates: MatchedNode[],
): Array<{ token: ParsedMoveToken; match: MatchedNode }> {
  let bestChain: Array<{ token: ParsedMoveToken; match: MatchedNode }> = [];

  for (const candidate of candidates) {
    const chain: Array<{ token: ParsedMoveToken; match: MatchedNode }> = [
      { token: run[startIndex], match: candidate },
    ];
    let curNode = candidate.node;
    let curPath = candidate.path;

    for (let j = startIndex + 1; j < run.length; j++) {
      const nextMatch = findDirectChild(curNode, curPath, run[j]);
      if (!nextMatch) {
        break;
      }
      chain.push({ token: run[j], match: nextMatch });
      curNode = nextMatch.node;
      curPath = nextMatch.path;
    }

    if (chain.length > bestChain.length) {
      bestChain = chain;
      if (bestChain.length === run.length - startIndex) {
        break;
      }
    }
  }

  return bestChain;
}

function findMatchOnActivePath(
  rootNode: TreeNode,
  currentPath: number[],
  token: ParsedMoveToken,
): MatchedNode | null {
  if (token.targetHalfMoves === null) {
    return null;
  }
  let node = rootNode;
  const path: number[] = [];
  for (let i = 0; i < currentPath.length; i++) {
    const idx = currentPath[i];
    const child = node.children[idx];
    if (!child) break;
    path.push(idx);
    node = child;
    if (nodeMatchesToken(node, token)) {
      return { node, path: [...path] };
    }
  }
  return null;
}

function findParentSiblingMatches(
  rootNode: TreeNode,
  currentPath: number[],
  token: ParsedMoveToken,
): MatchedNode[] {
  if (token.targetHalfMoves === null || currentPath.length === 0) {
    return [];
  }
  let parent = rootNode;
  const parentPath: number[] = [];
  for (let i = 0; i < currentPath.length - 1; i++) {
    const idx = currentPath[i];
    const child = parent.children[idx];
    if (!child) return [];
    parentPath.push(idx);
    parent = child;
  }
  const currentChildIdx = currentPath[currentPath.length - 1];
  const matches: MatchedNode[] = [];
  for (let i = 0; i < parent.children.length; i++) {
    if (i === currentChildIdx) continue;
    const sibling = parent.children[i];
    if (nodeMatchesToken(sibling, token)) {
      matches.push({ node: sibling, path: [...parentPath, i] });
    }
  }
  return matches;
}

export function resolveCommentMoveSegments(
  text: string,
  currentNode: TreeNode,
  currentPath: number[],
  rootNode?: TreeNode,
): CommentSegment[] {
  const hasRootMoves = Boolean(rootNode && rootNode.children.length > 0);
  if (!text || (currentNode.children.length === 0 && !hasRootMoves)) {
    return text ? [{ type: "text", text }] : [];
  }

  const tokens = parseMoveTokens(text);
  if (tokens.length === 0) {
    return [{ type: "text", text }];
  }

  // Group tokens separated only by horizontal whitespace into chained runs.
  const runs: ParsedMoveToken[][] = [];
  for (const token of tokens) {
    const prevRun = runs[runs.length - 1];
    if (prevRun) {
      const prevToken = prevRun[prevRun.length - 1];
      const between = text.slice(prevToken.end, token.start);
      if (/^[ \t]+$/.test(between)) {
        prevRun.push(token);
        continue;
      }
    }
    runs.push([token]);
  }

  const resolved: Array<{ token: ParsedMoveToken; match: MatchedNode }> = [];
  let lastMatched: MatchedNode | null = null;
  let lastMatchEnd = 0;

  for (const run of runs) {
    // Reset contextual preference across line breaks.
    if (lastMatched && text.slice(lastMatchEnd, run[0].start).includes("\n")) {
      lastMatched = null;
    }

    let i = 0;
    let prevInRunFailed = false;
    let prevInRunMatched: MatchedNode | null = null;

    while (i < run.length) {
      const token = run[i];

      // Never start a standalone jump link from a bare square name like "controls d5" or "on f7".
      if (token.isBareSquare && run.length === 1) {
        prevInRunFailed = true;
        prevInRunMatched = null;
        i++;
        continue;
      }

      // A bare SAN immediately following an unmatched move or broken chain stays plain text.
      if (
        i > 0 &&
        token.moveNumber === null &&
        token.side === null &&
        (prevInRunFailed || prevInRunMatched !== null)
      ) {
        prevInRunFailed = true;
        prevInRunMatched = null;
        i++;
        continue;
      }

      // Limit unnumbered standalone tokens to local depth so distant coincidental moves aren't linked,
      // while allowing explicitly numbered moves to resolve deep into full model games (bounded by BFS node cap).
      const searchDepth =
        token.targetHalfMoves !== null
          ? MAX_NUMBERED_COMMENT_MOVE_DEPTH
          : token.side !== null
            ? 6
            : 3;

      let candidates: MatchedNode[] = [];
      const contextAnchor = prevInRunMatched ?? lastMatched;
      const canUseContextAnchor =
        contextAnchor !== null &&
        ((token.targetHalfMoves !== null && token.targetHalfMoves > contextAnchor.node.halfMoves) ||
          (token.targetHalfMoves === null && token.side !== null));

      // If contextAnchor is an earlier ancestor and the token is forward relative to currentNode,
      // prefer currentNode's subtree first so an ancestor mention never hijacks a sideline move.
      const anchorIsBackwardForForwardToken =
        contextAnchor !== null &&
        contextAnchor.node.halfMoves < currentNode.halfMoves &&
        (token.targetHalfMoves === null || token.targetHalfMoves > currentNode.halfMoves);

      if (canUseContextAnchor && !anchorIsBackwardForForwardToken) {
        candidates = findMatchesInSubtree(contextAnchor.node, contextAnchor.path, token, searchDepth);
      }

      if (candidates.length === 0) {
        candidates = findMatchesInSubtree(currentNode, currentPath, token, searchDepth);
      }

      if (candidates.length === 0 && canUseContextAnchor && anchorIsBackwardForForwardToken) {
        candidates = findMatchesInSubtree(contextAnchor.node, contextAnchor.path, token, searchDepth);
      }

      if (candidates.length === 0 && rootNode && token.targetHalfMoves !== null) {
        if (token.targetHalfMoves === currentNode.halfMoves) {
          candidates = findParentSiblingMatches(rootNode, currentPath, token);
        } else if (token.targetHalfMoves < currentNode.halfMoves) {
          const ancestorMatch = findMatchOnActivePath(rootNode, currentPath, token);
          if (ancestorMatch) {
            candidates = [ancestorMatch];
          }
        }
      }

      if (candidates.length === 0) {
        prevInRunFailed = true;
        prevInRunMatched = null;
        i++;
        continue;
      }

      const chain = resolveBestChain(run, i, candidates);
      for (const item of chain) {
        resolved.push(item);
      }

      const tail = chain[chain.length - 1];
      lastMatched = tail.match;
      lastMatchEnd = tail.token.end;
      prevInRunMatched = tail.match;
      prevInRunFailed = false;
      i += chain.length;
    }
  }

  if (resolved.length === 0) {
    return [{ type: "text", text }];
  }

  const segments: CommentSegment[] = [];
  let cursor = 0;
  for (const { token, match } of resolved) {
    if (token.start > cursor) {
      segments.push({ type: "text", text: text.slice(cursor, token.start) });
    }
    segments.push({
      type: "move",
      text: token.raw,
      san: match.node.san ?? token.san,
      targetPath: match.path,
      halfMoves: match.node.halfMoves,
    });
    cursor = token.end;
  }

  if (cursor < text.length) {
    segments.push({ type: "text", text: text.slice(cursor) });
  }

  return segments;
}

export function parseCommentMovePath(rawPath: string | undefined): number[] | null {
  if (!rawPath) return null;
  const parts = rawPath.split(",");
  const parsed: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) {
      return null;
    }
    parsed.push(Number.parseInt(part, 10));
  }
  return parsed;
}

interface HastText {
  type: "text";
  value: string;
}

interface HastElement {
  type: "element";
  tagName: string;
  properties?: Record<string, unknown>;
  children: HastNode[];
}

interface HastRoot {
  type: "root";
  children: HastNode[];
}

type HastNode = HastRoot | HastElement | HastText | { type: string; children?: HastNode[] };

const SKIPPED_HAST_TAGS = new Set([
  "a",
  "code",
  "pre",
  "button",
  "script",
  "style",
  "math",
  "annotation",
  "semantics",
  "svg",
]);

function isMathElement(el: HastElement): boolean {
  const cls = el.properties?.className;
  if (Array.isArray(cls)) {
    return cls.some((c) => typeof c === "string" && (c.startsWith("katex") || c.startsWith("math")));
  }
  if (typeof cls === "string") {
    return cls.includes("katex") || cls.includes("math-");
  }
  return false;
}

function transformHastChildren(
  parent: { children: HastNode[] },
  currentNode: TreeNode,
  currentPath: number[],
  rootNode?: TreeNode,
) {
  const nextChildren: HastNode[] = [];
  let changed = false;

  for (const child of parent.children) {
    if (child.type === "text" && "value" in child && typeof child.value === "string") {
      const segments = resolveCommentMoveSegments(child.value, currentNode, currentPath, rootNode);
      if (segments.some((seg) => seg.type === "move")) {
        changed = true;
        for (const seg of segments) {
          if (seg.type === "text") {
            nextChildren.push({ type: "text", value: seg.text });
          } else {
            nextChildren.push({
              type: "element",
              tagName: "button",
              properties: {
                type: "button",
                [COMMENT_MOVE_PATH_ATTR]: seg.targetPath.join(","),
                [COMMENT_MOVE_LABEL_ATTR]: seg.text,
              },
              children: [{ type: "text", value: seg.text }],
            });
          }
        }
        continue;
      }
      nextChildren.push(child);
      continue;
    }

    if (child.type === "element" && "tagName" in child && "children" in child) {
      const el = child as HastElement;
      if (!SKIPPED_HAST_TAGS.has(el.tagName.toLowerCase()) && !isMathElement(el)) {
        transformHastChildren(el, currentNode, currentPath, rootNode);
      }
    }
    nextChildren.push(child);
  }

  if (changed) {
    parent.children = nextChildren;
  }
}

export function createCommentMovesRehypePlugin(
  currentNode: TreeNode,
  currentPath: number[],
  rootNode?: TreeNode,
) {
  return function commentMovesRehypePlugin() {
    return (tree: HastRoot) => {
      if (currentNode.children.length === 0 && !(rootNode && rootNode.children.length > 0)) return;
      transformHastChildren(tree, currentNode, currentPath, rootNode);
    };
  };
}
