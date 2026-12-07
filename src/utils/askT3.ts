import { invoke } from "@tauri-apps/api/core";
import {
  buildActivePath,
  formatMoveWithNumber,
  getBranchVisualInfo,
  pairActivePathMoves,
  summarizeCommentPreview,
} from "@/utils/focusedNotation";
import type { TreeNode } from "@/utils/treeReducer";

export interface QuickEvalLine {
  multipv: number;
  depth: number;
  scoreText: string;
  sanPv: string;
}

export interface CandidateMoveEval {
  moveLabel: string;
  context: string;
  scoreText: string;
  depth: number;
  replyLines: QuickEvalLine[];
}

export interface CoachHistoryTurn {
  role: "user" | "assistant";
  content: string;
}

export interface AskCoachRequest {
  provider: string;
  question: string;
  fen: string;
  parentFen: string | null;
  moveSequence: string;
  currentMoveLabel: string;
  openingName: string | null;
  fileName: string | null;
  currentNote: string | null;
  coveredBranches: string[];
  history: CoachHistoryTurn[];
}

export interface CoachAnswer {
  providerUsed: string;
  answerMarkdown: string;
  positionEvals: QuickEvalLine[];
  candidateEvals: CandidateMoveEval[];
}

export interface CopyPromptResult {
  copied: boolean;
  openedApp: string | null;
  snapshotPath: string | null;
}

export interface AskT3PromptInput {
  question: string;
  openingName?: string;
  fileName?: string;
  root: TreeNode;
  position: number[];
  evalLines?: QuickEvalLine[];
  includeEval?: boolean;
}

export function formatMoveSequence(root: TreeNode, position: number[]): string {
  const { steps } = buildActivePath(root, position);
  const pairs = pairActivePathMoves(steps);
  if (pairs.length === 0) return "(Starting position)";

  return pairs
    .map((pair) => {
      const whitePart = pair.white?.node.san
        ? `${pair.white.node.san}${pair.white.node.annotations.join("")}`
        : "…";
      const blackPart = pair.black?.node.san
        ? ` ${pair.black.node.san}${pair.black.node.annotations.join("")}`
        : "";
      return `${pair.moveNumber}. ${whitePart}${blackPart}`;
    })
    .join(" ");
}

export function buildCoveredBranchSummaries(currentNode: TreeNode): string[] {
  return currentNode.children.map((child, idx) => {
    const visual = getBranchVisualInfo(currentNode.shapes, child, idx);
    const label = formatMoveWithNumber(child.halfMoves, child.san ?? "?");
    const ann = child.annotations.join("");
    const note = child.comment.trim() ? ` — ${summarizeCommentPreview(child.comment, 90)}` : "";
    return `${label}${ann} (${visual.role})${note}`;
  });
}

export function buildCoachRequest({
  provider,
  question,
  openingName,
  fileName,
  root,
  position,
  history = [],
}: {
  provider: string;
  question: string;
  openingName?: string;
  fileName?: string;
  root: TreeNode;
  position: number[];
  history?: CoachHistoryTurn[];
}): AskCoachRequest {
  const { steps, resolvedPath, currentNode, turnToMove } = buildActivePath(root, position);
  const lastStep = steps[steps.length - 1];
  const parentNode =
    steps.length >= 2 ? steps[steps.length - 2].node : steps.length === 1 ? root : null;
  const turnLabel = turnToMove === "white" ? "White" : "Black";
  const currentMoveLabel = lastStep?.node.san
    ? `${formatMoveWithNumber(lastStep.node.halfMoves, lastStep.node.san)} (${turnLabel} to move)`
    : `Start position (${turnLabel} to move)`;

  const trimmedNote = currentNode.comment.trim();
  return {
    provider,
    question: question.trim(),
    fen: currentNode.fen,
    parentFen: parentNode ? parentNode.fen : null,
    moveSequence: formatMoveSequence(root, resolvedPath),
    currentMoveLabel,
    openingName: openingName?.trim() || null,
    fileName: fileName?.trim() || null,
    currentNote: trimmedNote.length > 0 ? summarizeCommentPreview(trimmedNote, 400) : null,
    coveredBranches: buildCoveredBranchSummaries(currentNode),
    history: history.slice(-6),
  };
}

export function buildAskT3Prompt({
  question,
  openingName,
  fileName,
  root,
  position,
  evalLines = [],
  includeEval = true,
}: AskT3PromptInput): string {
  const { steps, resolvedPath, currentNode, turnToMove } = buildActivePath(root, position);
  const lastStep = steps[steps.length - 1];
  const moveSequence = formatMoveSequence(root, resolvedPath);
  const turnLabel = turnToMove === "white" ? "White" : "Black";
  const currentMoveLabel = lastStep?.node.san
    ? formatMoveWithNumber(lastStep.node.halfMoves, lastStep.node.san)
    : "Start position";

  const trimmedQuestion = question.trim();
  const effectiveQuestion =
    trimmedQuestion.length > 0
      ? trimmedQuestion
      : "Explain this position, the subtle positional/tactical ideas behind the key candidate moves, and verify with Stockfish.";

  const sections: string[] = [];
  sections.push(effectiveQuestion);
  sections.push("");
  sections.push("### Position Context (from En Croissant)");
  if (openingName?.trim()) {
    sections.push(`- **Opening:** ${openingName.trim()}`);
  }
  if (fileName?.trim()) {
    sections.push(`- **Repertoire / File:** ${fileName.trim()}`);
  }
  sections.push(`- **Current Move:** ${currentMoveLabel} (${turnLabel} to move)`);
  sections.push(`- **Line:** \`${moveSequence}\``);
  sections.push(`- **FEN:** \`${currentNode.fen}\``);

  const trimmedComment = currentNode.comment.trim();
  if (trimmedComment.length > 0) {
    sections.push(`- **Current Repertoire Note:** ${summarizeCommentPreview(trimmedComment, 320)}`);
  }

  const branchLines = buildCoveredBranchSummaries(currentNode);
  if (branchLines.length > 0) {
    sections.push("- **Covered Next Moves in Tree:**");
    for (const line of branchLines) {
      sections.push(`  - ${line}`);
    }
  }

  if (includeEval && evalLines.length > 0) {
    sections.push("- **Local Stockfish 19 Snapshot:**");
    for (const line of evalLines) {
      sections.push(`  - #${line.multipv} (${line.scoreText}, d${line.depth}): \`${line.sanPv}\``);
    }
  }

  sections.push("");
  sections.push(
    "_Please verify any candidate moves or sidelines I mention using local Stockfish 19 (`/opt/homebrew/bin/stockfish`) before answering._",
  );

  return sections.join("\n");
}

export async function invokeQuickStockfishEval(
  fen: string,
  depth = 18,
  multipv = 3,
): Promise<QuickEvalLine[]> {
  return invoke<QuickEvalLine[]>("quick_stockfish_eval", {
    fen,
    depth,
    multipv,
  });
}

export async function invokeListCoachProviders(): Promise<string[]> {
  return invoke<string[]>("list_coach_providers");
}

export async function invokeAskChessCoach(request: AskCoachRequest): Promise<CoachAnswer> {
  return invoke<CoachAnswer>("ask_chess_coach", { request });
}

export async function invokeCopyPromptForT3(
  prompt: string,
  openT3: boolean,
): Promise<CopyPromptResult> {
  return invoke<CopyPromptResult>("copy_prompt_for_t3", {
    prompt,
    openT3,
  });
}
