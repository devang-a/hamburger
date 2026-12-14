import {
  ActionIcon,
  Badge,
  Box,
  Button,
  Divider,
  Group,
  Overlay,
  Paper,
  ScrollArea,
  Stack,
  Table,
  Text,
  Tooltip,
  UnstyledButton,
  useMantineTheme,
} from "@mantine/core";
import { useColorScheme } from "@mantine/hooks";
import {
  IconArrowRight,
  IconArrowsJoin,
  IconArrowsSplit,
  IconArticle,
  IconArticleOff,
  IconBinaryTree,
  IconChevronRight,
  IconEye,
  IconEyeOff,
  IconFocus2,
  IconLayoutList,
  IconList,
  IconMinus,
  IconPlus,
  IconRobot,
  IconSparkles,
} from "@tabler/icons-react";
import { INITIAL_FEN } from "chessops/fen";
import equal from "fast-deep-equal";
import { useAtom, useAtomValue } from "jotai";
import React, { memo, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import Comment from "@/components/common/Comment";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import {
  currentInvisibleAtom,
  currentShowCommentsAtom,
  currentShowVariationsAtom,
  currentTabSelectedAtom,
  focusedNotationViewAtom,
  moveNotationTypeAtom,
  tableViewAtom,
} from "@/state/atoms";
import { keyMapAtom } from "@/state/keybinds";
import { ANNOTATION_INFO, addPieceSymbol } from "@/utils/annotation";
import { makeLan } from "@/utils/chess";
import {
  buildActivePath,
  findCoveredTransposition,
  formatMoveWithNumber,
  getBranchVisualInfo,
  pairActivePathMoves,
  summarizeCommentPreview,
} from "@/utils/focusedNotation";
import { formatScore } from "@/utils/score";
import { getNodeAtPath, type TreeNode } from "@/utils/treeReducer";
import CompleteMoveCell from "./CompleteMoveCell";
import styles from "./GameNotation.module.css";
import OpeningName from "./OpeningName";

const EMPTY_ROOT_PATH: number[] = [];

function GameNotation({
  topBar,
  controls,
  onAskCoach,
  sparActive,
  onToggleSpar,
  hidePositionNote,
}: {
  topBar?: boolean;
  controls?: React.ReactNode;
  onAskCoach?: () => void;
  sparActive?: boolean;
  onToggleSpar?: () => void;
  hidePositionNote?: boolean;
}) {
  const store = useContext(TreeStateContext)!;
  const currentFen = useStore(store, (s) => s.currentNode().fen);
  const positionKey = useStore(store, (s) => s.position.join(","));
  const copyPgn = useStore(store, (s) => s.copyPgn);
  const headers = useStore(store, (s) => s.headers);
  const rootComment = useStore(store, (s) => s.root.comment);

  const viewport = useRef<HTMLDivElement>(null);
  const targetRef = useRef<HTMLSpanElement>(null);

  const [invisibleValue, setInvisible] = useAtom(currentInvisibleAtom);
  const invisible = topBar && invisibleValue;
  const showComments = useAtomValue(currentShowCommentsAtom);
  const [tableView] = useAtom(tableViewAtom);
  const focusedViewValue = useAtomValue(focusedNotationViewAtom);
  const focusedView = Boolean(topBar && focusedViewValue);
  const colorScheme = useColorScheme();

  const showDedicatedNote = Boolean(topBar && showComments && !hidePositionNote);
  const showInlineComments = Boolean(!topBar && showComments);

  useEffect(() => {
    if (!viewport.current || focusedView) {
      return;
    }
    if (positionKey === "" || currentFen === INITIAL_FEN) {
      viewport.current.scrollTo({ top: 0, behavior: "auto" });
    } else if (targetRef.current) {
      const viewportEl = viewport.current;
      const targetEl = targetRef.current;
      const viewportRect = viewportEl.getBoundingClientRect();
      const targetRect = targetEl.getBoundingClientRect();
      // Only scroll when the active move is actually outside the visible area
      if (targetRect.top < viewportRect.top + 8 || targetRect.bottom > viewportRect.bottom - 8) {
        const offsetInViewport = targetRect.top - viewportRect.top + viewportEl.scrollTop;
        viewportEl.scrollTo({
          top: Math.max(0, offsetInViewport - viewportRect.height * 0.35),
          behavior: "auto",
        });
      }
    }
  }, [currentFen, positionKey, focusedView, tableView, showDedicatedNote]);

  const keyMap = useAtomValue(keyMapAtom);
  useHotkeys(keyMap.TOGGLE_BLUR.keys, () => setInvisible((v) => !v));
  useHotkeys(keyMap.COPY_PGN.keys, () => copyPgn());

  return (
    <Paper withBorder flex={1} style={{ position: "relative", overflow: "hidden" }}>
      <Group h="100%" wrap="nowrap" align="stretch" gap={0}>
        {controls && (
          <>
            <ScrollArea type="never" py="md" mx="xs" style={{ flexShrink: 0 }}>
              {controls}
            </ScrollArea>
            <Divider orientation="vertical" />
          </>
        )}
        <Stack h="100%" gap={0} style={{ flex: 1, minWidth: 0, overflow: "hidden" }}>
          {topBar && (
            <NotationHeader
              onAskCoach={onAskCoach}
              sparActive={sparActive}
              onToggleSpar={onToggleSpar}
            />
          )}
          <Box
            style={{
              flex: 1,
              minHeight: 0,
              position: "relative",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
            }}
          >
            {invisible && (
              <Overlay
                backgroundOpacity={0.6}
                color={colorScheme === "dark" ? "#1a1b1e" : undefined}
                blur={8}
                zIndex={2}
              />
            )}

            {/* Top Entity: Moves (consistent across Focused, Tree, and Table views) */}
            <Box
              className={
                showDedicatedNote ? styles.movesPaneSplit : styles.movesPaneFull
              }
            >
              {focusedView ? (
                <FocusedNotation />
              ) : (
                <ScrollArea
                  flex={1}
                  mih={0}
                  offsetScrollbars="y"
                  scrollbars="y"
                  viewportRef={viewport}
                >
                  <Stack gap="xs">
                    <Box>
                      {showInlineComments && rootComment && (
                        <Box p="sm" fz="sm">
                          <Comment comment={rootComment} path={EMPTY_ROOT_PATH} />
                        </Box>
                      )}
                      {tableView ? (
                        <TableNotation
                          targetRef={targetRef}
                          showInlineComments={showInlineComments}
                        />
                      ) : (
                        <Box pt="sm" px="sm">
                          <RenderVariationTree
                            targetRef={targetRef}
                            nodePath={EMPTY_ROOT_PATH}
                            depth={0}
                            showInlineComments={showInlineComments}
                            first
                          />
                        </Box>
                      )}
                    </Box>
                    {headers.result !== "*" && (
                      <Box pb="md">
                        <Text ta="center" fz="sm">
                          {headers.result}{" "}
                          <Text span fs="italic" c="dimmed">
                            (
                            {headers.result === "1/2-1/2"
                              ? "Draw"
                              : headers.result === "1-0"
                                ? "White wins"
                                : "Black wins"}
                            )
                          </Text>
                        </Text>
                      </Box>
                    )}
                  </Stack>
                </ScrollArea>
              )}
            </Box>

            {/* Bottom Entity: Locked, Independent Position Note Card (identical across ALL views) */}
            {showDedicatedNote && <PositionNotePanel />}
          </Box>
        </Stack>
      </Group>
    </Paper>
  );
}

function NotationHeader({
  onAskCoach,
  sparActive,
  onToggleSpar,
}: {
  onAskCoach?: () => void;
  sparActive?: boolean;
  onToggleSpar?: () => void;
}) {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const root = useStore(store, (s) => s.root);
  const position = useStore(store, (s) => s.position);
  const result = useStore(store, (s) => s.headers.result);
  const moveNotationType = useAtomValue(moveNotationTypeAtom);
  const [invisible, setInvisible] = useAtom(currentInvisibleAtom);
  const [showComments, setShowComments] = useAtom(currentShowCommentsAtom);
  const [showVariations, setShowVariations] = useAtom(currentShowVariationsAtom);
  const [tableView, setTableView] = useAtom(tableViewAtom);
  const [focusedView, setFocusedView] = useAtom(focusedNotationViewAtom);
  const currentTabSelected = useAtomValue(currentTabSelectedAtom);
  const isTableActive = !focusedView && tableView;

  const activeSummary = useMemo(() => buildActivePath(root, position), [root, position]);
  const lastStep = activeSummary.steps[activeSummary.steps.length - 1];
  const currentMoveBadge = useMemo(() => {
    if (!lastStep) {
      return `Start · ${activeSummary.turnToMove === "white" ? "White" : "Black"} to move`;
    }
    const rawMove =
      (moveNotationType === "lan" ? makeLan(lastStep.node) : lastStep.node.san) ?? "";
    const moveText = moveNotationType === "symbols" ? addPieceSymbol(rawMove) : rawMove;
    const label = formatMoveWithNumber(lastStep.node.halfMoves, moveText);
    const turnLabel = activeSummary.turnToMove === "white" ? "White" : "Black";
    return `Move ${label} · ${turnLabel} to move`;
  }, [lastStep, activeSummary.turnToMove, moveNotationType]);

  return (
    <Stack gap="xs" pt="xs">
      <Group justify="space-between" px="sm" wrap="nowrap" gap="xs">
        <Group gap="xs" wrap="wrap" style={{ minWidth: 0 }}>
          <OpeningName />
          {!invisible && (
            <Badge size="xs" variant="light" color="blue" radius="sm" style={{ flexShrink: 0 }}>
              {currentMoveBadge}
            </Badge>
          )}
          {!invisible && result !== "*" && (
            <Badge size="xs" variant="outline" color="gray" radius="sm" style={{ flexShrink: 0 }}>
              {result}
            </Badge>
          )}
        </Group>
        <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>
          {onToggleSpar && (
            <Tooltip
              label={
                sparActive
                  ? "Exit Spar Mode (restores original repertoire cleanly)"
                  : "Practice from this position against adaptive bot (random repertoire lines + Stockfish 19)"
              }
            >
              <Button
                size="compact-xs"
                variant={sparActive ? "filled" : "light"}
                color="teal"
                leftSection={<IconRobot size="0.85rem" />}
                onClick={onToggleSpar}
              >
                {sparActive ? "Spar ON" : "Spar"}
              </Button>
            </Tooltip>
          )}
          {onAskCoach && (
            <Tooltip label="Ask in-app AI Chess Coach (Stockfish 19 + local AI CLI)">
              <Button
                size="compact-xs"
                variant={currentTabSelected === "coach" ? "filled" : "light"}
                color="violet"
                leftSection={<IconSparkles size="0.85rem" />}
                onClick={onAskCoach}
              >
                Ask
              </Button>
            </Tooltip>
          )}
          <Tooltip
            label={
              focusedView
                ? "Switch to full notation tree"
                : "Focus view (current position & branches only)"
            }
          >
            <ActionIcon
              variant={focusedView ? "light" : "subtle"}
              color={focusedView ? "blue" : undefined}
              onClick={() => setFocusedView((v) => !v)}
            >
              {focusedView ? <IconFocus2 size="1rem" /> : <IconBinaryTree size="1rem" />}
            </ActionIcon>
          </Tooltip>
          <Tooltip label={invisible ? t("Notation.ShowMoves") : t("Notation.HideMoves")}>
            <ActionIcon variant="subtle" onClick={() => setInvisible((v) => !v)}>
              {invisible ? <IconEyeOff size="1rem" /> : <IconEye size="1rem" />}
            </ActionIcon>
          </Tooltip>
          <Tooltip label={isTableActive ? t("Notation.NormalView") : t("Notation.TableView")}>
            <ActionIcon
              variant={isTableActive ? "light" : "subtle"}
              onClick={() => {
                if (focusedView) {
                  setFocusedView(false);
                  setTableView(true);
                } else {
                  setTableView((v) => !v);
                }
              }}
            >
              {isTableActive ? <IconList size="1rem" /> : <IconLayoutList size="1rem" />}
            </ActionIcon>
          </Tooltip>
          <Tooltip label={showComments ? t("Notation.HideComments") : t("Notation.ShowComments")}>
            <ActionIcon
              variant={showComments ? "light" : "subtle"}
              onClick={() => setShowComments((v) => !v)}
            >
              {showComments ? <IconArticle size="1rem" /> : <IconArticleOff size="1rem" />}
            </ActionIcon>
          </Tooltip>
          {!focusedView && (
            <Tooltip
              label={showVariations ? t("Notation.HideVariations") : t("Notation.ShowVariations")}
            >
              <ActionIcon variant="subtle" onClick={() => setShowVariations((v) => !v)}>
                {showVariations ? <IconArrowsSplit size="1rem" /> : <IconArrowRight size="1rem" />}
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
      </Group>
      <Divider />
    </Stack>
  );
}

const PositionNotePanel = memo(function PositionNotePanel() {
  const store = useContext(TreeStateContext)!;
  const root = useStore(store, (s) => s.root);
  const position = useStore(store, (s) => s.position);
  const goToMove = useStore(store, (s) => s.goToMove);
  const moveNotationType = useAtomValue(moveNotationTypeAtom);
  const noteViewport = useRef<HTMLDivElement>(null);

  const { steps, resolvedPath, currentNode } = useMemo(
    () => buildActivePath(root, position),
    [root, position],
  );
  const resolvedPathKey = resolvedPath.join(",");

  useEffect(() => {
    if (noteViewport.current) {
      noteViewport.current.scrollTo({ top: 0, behavior: "auto" });
    }
  }, [resolvedPathKey, currentNode.fen]);

  const formatNodeMove = (node: TreeNode) => {
    const raw = (moveNotationType === "lan" ? makeLan(node) : node.san) ?? "";
    return moveNotationType === "symbols" ? addPieceSymbol(raw) : raw;
  };

  const lastStep = steps[steps.length - 1];
  const noteHeading = lastStep
    ? `Position Note · After ${formatMoveWithNumber(
        lastStep.node.halfMoves,
        formatNodeMove(lastStep.node),
      )}`
    : "Repertoire Overview · Start Position";

  const trimmedComment = currentNode.comment.trim();
  const inheritedStep = useMemo(() => {
    if (trimmedComment.length > 0) return null;
    for (let i = steps.length - 2; i >= 0; i--) {
      if (steps[i].node.comment.trim().length > 0) {
        return steps[i];
      }
    }
    if (steps.length > 0 && root.comment.trim().length > 0) {
      return { node: root, path: EMPTY_ROOT_PATH };
    }
    return null;
  }, [trimmedComment, steps, root]);

  return (
    <Box className={styles.positionNoteDock}>
      <Paper withBorder radius="sm" className={styles.positionNoteCard}>
        <Group
          justify="space-between"
          wrap="nowrap"
          gap="xs"
          px="sm"
          py={6}
          className={styles.focusedCardHeader}
        >
          <Text fz="xs" fw={700} tt="uppercase" c="dimmed" lineClamp={1} style={{ minWidth: 0, flex: 1 }}>
            {noteHeading}
          </Text>
          {trimmedComment.length === 0 && inheritedStep && (
            <UnstyledButton
              className={styles.focusedMoveButton}
              onClick={() => goToMove(inheritedStep.path)}
              style={{ fontSize: "0.72rem", padding: "1px 6px", flexShrink: 0 }}
            >
              {inheritedStep.node.san
                ? `From ${formatMoveWithNumber(
                    inheritedStep.node.halfMoves,
                    formatNodeMove(inheritedStep.node),
                  )}`
                : "From Start"}
            </UnstyledButton>
          )}
        </Group>
        <ScrollArea flex={1} mih={0} offsetScrollbars="y" scrollbars="y" viewportRef={noteViewport}>
          <Box px="sm" py="xs" fz="sm" lh={1.55}>
            {trimmedComment.length > 0 ? (
              <Comment
                comment={trimmedComment}
                node={currentNode}
                path={resolvedPath}
                onJumpToPath={goToMove}
              />
            ) : inheritedStep ? (
              <Box style={{ opacity: 0.72 }}>
                <Comment
                  comment={inheritedStep.node.comment.trim()}
                  node={inheritedStep.node}
                  path={inheritedStep.path}
                  onJumpToPath={goToMove}
                />
              </Box>
            ) : (
              <Text fz="xs" c="dimmed" fs="italic">
                No note recorded for this position yet.
              </Text>
            )}
          </Box>
        </ScrollArea>
      </Paper>
    </Box>
  );
});

const FocusedNotation = memo(function FocusedNotation() {
  const store = useContext(TreeStateContext)!;
  const root = useStore(store, (s) => s.root);
  const position = useStore(store, (s) => s.position);
  const goToMove = useStore(store, (s) => s.goToMove);
  const moveNotationType = useAtomValue(moveNotationTypeAtom);
  const showComments = useAtomValue(currentShowCommentsAtom);
  const theme = useMantineTheme();

  const lineViewport = useRef<HTMLDivElement>(null);
  const nextMovesViewport = useRef<HTMLDivElement>(null);

  const { steps, resolvedPath, currentNode } = useMemo(
    () => buildActivePath(root, position),
    [root, position],
  );
  const resolvedPathKey = resolvedPath.join(",");
  const movePairs = useMemo(() => pairActivePathMoves(steps), [steps]);
  const transposition = useMemo(
    () => findCoveredTransposition(root, currentNode, resolvedPath),
    [root, currentNode, resolvedPath],
  );

  useEffect(() => {
    if (lineViewport.current) {
      lineViewport.current.scrollTo({
        left: lineViewport.current.scrollWidth,
        behavior: "auto",
      });
    }
    if (nextMovesViewport.current) {
      nextMovesViewport.current.scrollTo({ top: 0, behavior: "auto" });
    }
  }, [resolvedPathKey, currentNode.fen]);

  const formatNodeMove = (node: TreeNode) => {
    const raw = (moveNotationType === "lan" ? makeLan(node) : node.san) ?? "";
    return moveNotationType === "symbols" ? addPieceSymbol(raw) : raw;
  };

  const nextMoves = currentNode.children;

  return (
    <Stack h="100%" gap={6} p="xs" pb={6} style={{ minHeight: 0, overflow: "hidden" }}>
      {/* Ultra-compact single-row Current Line strip (keeps Next Moves roomy even on 350px panes) */}
      <Paper withBorder px="xs" py={4} radius="sm" style={{ flexShrink: 0 }}>
        <Group gap="xs" wrap="nowrap" align="center">
          {steps.length > 0 && (
            <UnstyledButton
              className={styles.focusedMoveButton}
              onClick={() => goToMove(EMPTY_ROOT_PATH)}
              style={{ fontSize: "0.72rem", padding: "1px 6px", flexShrink: 0 }}
            >
              Start
            </UnstyledButton>
          )}
          {movePairs.length === 0 ? (
            <Text fz="xs" c="dimmed" lineClamp={1}>
              Starting position — pick a move below or drag on the board.
            </Text>
          ) : (
            <ScrollArea
              flex={1}
              type="hover"
              scrollbars="x"
              scrollbarSize={4}
              viewportRef={lineViewport}
              style={{ minWidth: 0 }}
            >
              <Group gap={4} wrap="nowrap" align="center" py={1}>
                {movePairs.map((pair) => {
                  const whiteIsCurrent =
                    pair.white !== undefined && equal(pair.white.path, resolvedPath);
                  const blackIsCurrent =
                    pair.black !== undefined && equal(pair.black.path, resolvedPath);
                  const whiteAnnColor = pair.white?.node.annotations[0]
                    ? ANNOTATION_INFO[pair.white.node.annotations[0]]?.color
                    : undefined;
                  const blackAnnColor = pair.black?.node.annotations[0]
                    ? ANNOTATION_INFO[pair.black.node.annotations[0]]?.color
                    : undefined;

                  return (
                    <Group key={pair.moveNumber} gap={2} wrap="nowrap" mr={4} style={{ flexShrink: 0 }}>
                      <Text span fz="xs" fw={600} c="dimmed">
                        {pair.moveNumber}.
                      </Text>
                      {pair.white ? (
                        <UnstyledButton
                          className={`${styles.focusedMoveButton} ${
                            whiteIsCurrent ? styles.focusedMoveButtonActive : ""
                          }`}
                          onClick={() => goToMove(pair.white!.path)}
                        >
                          <span>{formatNodeMove(pair.white.node)}</span>
                          {pair.white.node.annotations.length > 0 && (
                            <Text
                              span
                              fw={700}
                              c={
                                whiteAnnColor && whiteAnnColor !== "gray"
                                  ? whiteAnnColor
                                  : undefined
                              }
                            >
                              {pair.white.node.annotations.join("")}
                            </Text>
                          )}
                        </UnstyledButton>
                      ) : (
                        <Text span fz="xs" c="dimmed">
                          …
                        </Text>
                      )}
                      {pair.black && (
                        <UnstyledButton
                          className={`${styles.focusedMoveButton} ${
                            blackIsCurrent ? styles.focusedMoveButtonActive : ""
                          }`}
                          onClick={() => goToMove(pair.black!.path)}
                        >
                          <span>{formatNodeMove(pair.black.node)}</span>
                          {pair.black.node.annotations.length > 0 && (
                            <Text
                              span
                              fw={700}
                              c={
                                blackAnnColor && blackAnnColor !== "gray"
                                  ? blackAnnColor
                                  : undefined
                              }
                            >
                              {pair.black.node.annotations.join("")}
                            </Text>
                          )}
                        </UnstyledButton>
                      )}
                    </Group>
                  );
                })}
              </Group>
            </ScrollArea>
          )}
        </Group>
      </Paper>

      {transposition && (
        <Paper withBorder p="xs" radius="sm" style={{ flexShrink: 0 }}>
          <Group justify="space-between" wrap="nowrap" gap="xs">
            <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
              <IconArrowsJoin size="1rem" style={{ flexShrink: 0 }} />
              <Text fz="xs" c="dimmed" lineClamp={1}>
                Same position covered in another branch ({transposition.node.children.length}{" "}
                {transposition.node.children.length === 1 ? "reply" : "replies"}).
              </Text>
            </Group>
            <Button
              size="compact-xs"
              variant="light"
              onClick={() => goToMove(transposition.path)}
              style={{ flexShrink: 0 }}
            >
              Jump to branch
            </Button>
          </Group>
        </Paper>
      )}

      {/* Independently scrollable Next Moves filling the Moves Pane */}
      <Paper withBorder radius="sm" className={styles.focusedNextCard}>
        <Group
          justify="space-between"
          wrap="nowrap"
          gap="xs"
          px="sm"
          py={6}
          className={styles.focusedCardHeader}
        >
          <Text fz="xs" fw={700} tt="uppercase" c="dimmed" lineClamp={1}>
            {nextMoves.length > 0 ? `Next Moves (${nextMoves.length})` : "End of Line"}
          </Text>
          {nextMoves.length > 0 && (
            <Text fz="xs" c="dimmed" style={{ flexShrink: 0 }}>
              Click or drag on board
            </Text>
          )}
        </Group>

        {nextMoves.length === 0 ? (
          <Text fz="xs" c="dimmed" px="sm" py="xs">
            No further moves recorded here — drag any piece on the board to analyze freely.
          </Text>
        ) : (
          <ScrollArea
            flex={1}
            mih={0}
            offsetScrollbars="y"
            scrollbars="y"
            viewportRef={nextMovesViewport}
          >
            <Stack gap={6} p="xs">
              {nextMoves.map((child, idx) => {
                const visual = getBranchVisualInfo(currentNode.shapes, child, idx);
                const dotHex = theme.colors[visual.color]?.[6] ?? theme.colors.gray[6];
                const moveLabel = formatMoveWithNumber(child.halfMoves, formatNodeMove(child));
                const annColor = child.annotations[0]
                  ? ANNOTATION_INFO[child.annotations[0]]?.color
                  : undefined;
                const preview =
                  showComments && child.comment ? summarizeCommentPreview(child.comment) : "";

                return (
                  <UnstyledButton
                    key={`${child.fen}-${idx}`}
                    className={styles.branchOptionButton}
                    onClick={() => goToMove([...resolvedPath, idx])}
                  >
                    <Group justify="space-between" wrap="nowrap" gap="xs">
                      <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
                        <Box className={styles.branchDot} style={{ backgroundColor: dotHex }} />
                        <Text fw={700} fz="sm" style={{ flexShrink: 0 }}>
                          {moveLabel}
                          {child.annotations.length > 0 && (
                            <Text
                              span
                              fw={700}
                              c={annColor && annColor !== "gray" ? annColor : undefined}
                            >
                              {child.annotations.join("")}
                            </Text>
                          )}
                        </Text>
                        <Badge
                          size="xs"
                          variant="light"
                          color={visual.color}
                          radius="sm"
                          style={{ flexShrink: 0 }}
                        >
                          {visual.role}
                        </Badge>
                      </Group>
                      <IconChevronRight size="0.95rem" opacity={0.5} style={{ flexShrink: 0 }} />
                    </Group>
                    {preview && (
                      <Text fz="xs" c="dimmed" mt={3} lineClamp={1}>
                        {preview}
                      </Text>
                    )}
                  </UnstyledButton>
                );
              })}
            </Stack>
          </ScrollArea>
        )}
      </Paper>
    </Stack>
  );
});

const RenderVariationTree = memo(
  function RenderVariationTree({
    nodePath,
    depth,
    first,
    showInlineComments = true,
    targetRef,
  }: {
    nodePath: number[];
    depth: number;
    first?: boolean;
    showInlineComments?: boolean;
    targetRef: React.RefObject<HTMLSpanElement | null>;
  }) {
    const store = useContext(TreeStateContext)!;
    const showVariations = useAtomValue(currentShowVariationsAtom);
    const showCommentsAtom = useAtomValue(currentShowCommentsAtom);
    const showComments = showInlineComments && showCommentsAtom;
    const node = useStore(store, (s) => getNodeAtPath(s.root, nodePath));
    const variations = node.children;
    const moveNotationType = useAtomValue(moveNotationTypeAtom);

    const variationNodes = showVariations
      ? variations.slice(1).map((variation, idx) => {
          const variationIndex = idx + 1;
          const newPath = [...nodePath, variationIndex];
          return (
            <React.Fragment key={variation.fen}>
              <CompleteMoveCell
                targetRef={targetRef}
                annotations={variation.annotations}
                comment={variation.comment}
                halfMoves={variation.halfMoves}
                move={moveNotationType === "lan" ? makeLan(variation) : variation.san}
                fen={variation.fen}
                movePath={newPath}
                showComments={showComments}
                first
              />
              <RenderVariationTree
                targetRef={targetRef}
                nodePath={newPath}
                depth={depth + 2}
                showInlineComments={showInlineComments}
              />
            </React.Fragment>
          );
        })
      : [];

    const mainLinePath = [...nodePath, 0];
    return (
      <>
        {variations.length > 0 && (
          <CompleteMoveCell
            targetRef={targetRef}
            annotations={variations[0].annotations}
            comment={variations[0].comment}
            halfMoves={variations[0].halfMoves}
            move={moveNotationType === "lan" ? makeLan(variations[0]) : variations[0].san}
            fen={variations[0].fen}
            movePath={mainLinePath}
            showComments={showComments}
            first={first}
          />
        )}

        <VariationCell moveNodes={variationNodes} />

        {node.children.length > 0 && (
          <RenderVariationTree
            targetRef={targetRef}
            nodePath={mainLinePath}
            depth={depth + 1}
            showInlineComments={showInlineComments}
          />
        )}
      </>
    );
  },
  (prev, next) => {
    return (
      equal(prev.nodePath, next.nodePath) &&
      prev.depth === next.depth &&
      prev.first === next.first &&
      prev.showInlineComments === next.showInlineComments
    );
  },
);

type RowItem = {
  type: "row";
  moveNumber: number;
  white: TreeNode | null;
  whitePath: number[];
  black: TreeNode | null;
  blackPath: number[];
  splitRow?: boolean;
};
type VariationItem = {
  type: "variations";
  variations: TreeNode[];
  parentPath: number[];
};
type CommentItem = {
  type: "comment";
  comment: string;
  node: TreeNode;
  path: number[];
};
type Segment = RowItem | VariationItem | CommentItem;

const TableNotation = memo(function TableNotation({
  targetRef,
  showInlineComments = true,
}: {
  targetRef: React.RefObject<HTMLSpanElement | null>;
  showInlineComments?: boolean;
}) {
  const store = useContext(TreeStateContext)!;
  const showVariations = useAtomValue(currentShowVariationsAtom);
  const showCommentsAtom = useAtomValue(currentShowCommentsAtom);
  const showComments = showInlineComments && showCommentsAtom;
  const root = useStore(store, (s) => s.root);
  const moveNotationType = useAtomValue(moveNotationTypeAtom);

  const segments: Segment[] = [];

  let current = root;
  let path: number[] = [];

  while (current.children.length > 0) {
    const child = current.children[0];
    const childPath = [...path, 0];
    const isWhite = child.halfMoves % 2 === 1;
    const moveNum = Math.ceil(child.halfMoves / 2);
    const whiteVariations = current.children.slice(1);

    if (isWhite) {
      const hasWhiteVars = showVariations && whiteVariations.length > 0;
      const hasWhiteComment = showComments && !!child.comment;

      let blackNode: TreeNode | null = null;
      let blackPath: number[] = [];
      let blackVariations: TreeNode[] = [];

      if (child.children.length > 0) {
        const blackChild = child.children[0];
        const bPath = [...childPath, 0];
        if (blackChild.halfMoves % 2 === 0) {
          blackNode = blackChild;
          blackPath = bPath;
          blackVariations = child.children.slice(1);
        }
      }

      const hasBlackVars = showVariations && blackVariations.length > 0;
      const hasBlackComment = showComments && !!blackNode?.comment;
      const splitWhite = hasWhiteVars || hasWhiteComment;

      if (splitWhite) {
        segments.push({
          type: "row",
          moveNumber: moveNum,
          white: child,
          whitePath: childPath,
          black: null,
          blackPath: [],
          splitRow: !!blackNode,
        });
        if (hasWhiteComment) {
          segments.push({ type: "comment", comment: child.comment, node: child, path: childPath });
        }
        if (hasWhiteVars) {
          segments.push({
            type: "variations",
            variations: whiteVariations,
            parentPath: childPath.slice(0, -1),
          });
        }

        if (blackNode) {
          if (hasBlackVars || hasBlackComment) {
            segments.push({
              type: "row",
              moveNumber: moveNum,
              white: null,
              whitePath: [],
              black: blackNode,
              blackPath: blackPath,
            });
            if (hasBlackComment) {
              segments.push({
                type: "comment",
                comment: blackNode.comment,
                node: blackNode,
                path: blackPath,
              });
            }
            if (hasBlackVars) {
              segments.push({
                type: "variations",
                variations: blackVariations,
                parentPath: blackPath.slice(0, -1),
              });
            }
          } else {
            segments.push({
              type: "row",
              moveNumber: moveNum,
              white: null,
              whitePath: [],
              black: blackNode,
              blackPath: blackPath,
            });
          }
          current = blackNode;
          path = blackPath;
        } else {
          current = child;
          path = childPath;
        }
      } else if (hasBlackVars || hasBlackComment) {
        segments.push({
          type: "row",
          moveNumber: moveNum,
          white: child,
          whitePath: childPath,
          black: blackNode,
          blackPath: blackPath,
        });
        if (hasBlackComment) {
          segments.push({
            type: "comment",
            comment: blackNode!.comment,
            node: blackNode!,
            path: blackPath,
          });
        }
        if (hasBlackVars) {
          segments.push({
            type: "variations",
            variations: blackVariations,
            parentPath: blackPath.slice(0, -1),
          });
        }
        current = blackNode!;
        path = blackPath;
      } else {
        segments.push({
          type: "row",
          moveNumber: moveNum,
          white: child,
          whitePath: childPath,
          black: blackNode,
          blackPath: blackPath,
        });
        if (blackNode) {
          current = blackNode;
          path = blackPath;
        } else {
          current = child;
          path = childPath;
        }
      }
    } else {
      const hasBlackVars = showVariations && whiteVariations.length > 0;
      const hasBlackComment = showComments && !!child.comment;
      segments.push({
        type: "row",
        moveNumber: moveNum,
        white: null,
        whitePath: [],
        black: child,
        blackPath: childPath,
      });
      if (hasBlackComment) {
        segments.push({ type: "comment", comment: child.comment, node: child, path: childPath });
      }
      if (hasBlackVars) {
        segments.push({
          type: "variations",
          variations: whiteVariations,
          parentPath: childPath.slice(0, -1),
        });
      }
      current = child;
      path = childPath;
    }
  }

  return (
    <Table layout="fixed">
      <Table.Tbody>
        {segments.map((seg, idx) => {
          if (seg.type === "comment") {
            return (
              <tr key={`comment-${idx}`}>
                <td colSpan={3}>
                  <Box pl="sm" pt="xs">
                    <Comment comment={seg.comment} node={seg.node} path={seg.path} />
                  </Box>
                </td>
              </tr>
            );
          }

          if (seg.type === "variations") {
            return (
              <tr key={`var-${idx}`}>
                <td colSpan={3}>
                  <Box pl="sm" pt="xs">
                    {seg.variations.map((variation, vIdx) => {
                      const variationPath = [...seg.parentPath, vIdx + 1];
                      return (
                        <Box key={variation.fen} className={styles.variationBorder} mb={4}>
                          <CompleteMoveCell
                            targetRef={targetRef}
                            annotations={variation.annotations}
                            comment={variation.comment}
                            halfMoves={variation.halfMoves}
                            move={moveNotationType === "lan" ? makeLan(variation) : variation.san}
                            fen={variation.fen}
                            movePath={variationPath}
                            showComments={showComments}
                            first
                          />
                          <RenderVariationTree
                            targetRef={targetRef}
                            nodePath={variationPath}
                            depth={1}
                            showInlineComments={showInlineComments}
                          />
                        </Box>
                      );
                    })}
                  </Box>
                </td>
              </tr>
            );
          }

          return (
            <RowSegment
              key={`row-${idx}`}
              targetRef={targetRef}
              moveNumber={seg.moveNumber}
              whitePathStr={seg.whitePath.join(",")}
              blackPathStr={seg.blackPath.join(",")}
            />
          );
        })}
      </Table.Tbody>
    </Table>
  );
});

function RowSegment({
  moveNumber,
  whitePathStr,
  blackPathStr,
  splitRow,
  targetRef,
}: {
  moveNumber: number;
  whitePathStr: string;
  blackPathStr: string;
  splitRow?: boolean;
  targetRef: React.RefObject<HTMLSpanElement | null>;
}) {
  const store = useContext(TreeStateContext)!;
  const showComments = useAtomValue(currentShowCommentsAtom);
  const whitePath = whitePathStr ? whitePathStr.split(",").map(Number) : [];
  const white = useStore(store, (s) => s.getNode(whitePath));
  const blackPath = blackPathStr ? blackPathStr.split(",").map(Number) : [];
  const black = useStore(store, (s) => s.getNode(blackPath));
  const moveNotationType = useAtomValue(moveNotationTypeAtom);
  return (
    <Table.Tr>
      <Table.Td className={styles.moveTableMoveNumber}>{moveNumber}</Table.Td>
      <Table.Td className={styles.moveTableCell}>
        {white ? (
          <CompleteMoveCell
            targetRef={targetRef}
            annotations={white.annotations}
            comment={white.comment}
            halfMoves={white.halfMoves}
            move={moveNotationType === "lan" ? makeLan(white) : white.san}
            fen={white.fen}
            movePath={whitePath}
            showComments={showComments}
            tableLayout
            scoreText={showComments && white.score ? formatScore(white.score.value, 1) : undefined}
          />
        ) : (
          <Text c="dimmed" style={{ padding: "5px 8px" }}>
            ...
          </Text>
        )}
      </Table.Td>
      <Table.Td className={styles.moveTableCell}>
        {black ? (
          <CompleteMoveCell
            targetRef={targetRef}
            annotations={black.annotations}
            comment={black.comment}
            halfMoves={black.halfMoves}
            move={moveNotationType === "lan" ? makeLan(black) : black.san}
            fen={black.fen}
            movePath={blackPath}
            showComments={showComments}
            tableLayout
            scoreText={showComments && black.score ? formatScore(black.score.value, 1) : undefined}
          />
        ) : splitRow ? (
          <Text c="dimmed" style={{ padding: "5px 8px" }}>
            ...
          </Text>
        ) : null}
      </Table.Td>
    </Table.Tr>
  );
}

function VariationCell({ moveNodes }: { moveNodes: React.ReactNode[] }) {
  const [expanded, setExpanded] = useState(true);
  if (moveNodes.length === 0) return null;
  return (
    <Box className={styles.variationBorder}>
      <ActionIcon size="xs" onClick={() => setExpanded((v) => !v)}>
        {expanded ? <IconMinus size="0.5rem" /> : <IconPlus size="0.5rem" />}
      </ActionIcon>
      {expanded &&
        moveNodes.map((node, i) => (
          <Box key={i} className={styles.lineBeforeVariation}>
            {node}
          </Box>
        ))}
    </Box>
  );
}

export default memo(GameNotation);
