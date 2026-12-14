import { Paper, Portal, Stack, Tabs } from "@mantine/core";
import { useHotkeys } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import {
  IconDatabase,
  IconFileText,
  IconInfoCircle,
  IconNotes,
  IconSparkles,
  IconTargetArrow,
  IconZoomCheck,
} from "@tabler/icons-react";
import { useLoaderData } from "@tanstack/react-router";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { parseUci, type Piece } from "chessops";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import {
  activeTabAtom,
  allEnabledAtom,
  autoSaveAtom,
  currentAnalysisTabAtom,
  currentBoardEditingAtom,
  currentPracticeTabAtom,
  currentReportModalOpenAtom,
  currentTabAtom,
  currentTabSelectedAtom,
  enableAllAtom,
  isCompactLayoutAtom,
  practiceStateAtom,
  sparAdaptiveAtom,
  sparDeviationModeAtom,
  sparEloAtom,
  sparHideNotesAtom,
  tabsAtom,
} from "@/state/atoms";
import { keyMapAtom } from "@/state/keybinds";
import { createTreeStore } from "@/state/store/tree";
import { defaultPGN, getPGN } from "@/utils/chess";
import { positionFromFen } from "@/utils/chessops";
import {
  buildAnchorLineTree,
  clampSparElo,
  cloneTreeNode,
  collectPathFens,
  detectSparGameStatus,
  findBookCandidates,
  getDeviationProbability,
  pickBookMove,
  requestSparEngineMove,
  type SparOutcome,
  type SparPhaseLabel,
  updateAdaptiveElo,
} from "@/utils/sparBot";
import { createTab, getTabFile, saveToFile } from "@/utils/tabs";
import type { GameHeaders, TreeNode } from "@/utils/treeReducer";
import DetachedEval from "../common/DetachedEval";
import GameNotation from "../common/GameNotation";
import MoveControls from "../common/MoveControls";
import { TreeStateContext } from "../common/TreeStateContext";
import AnalysisPanel from "../panels/analysis/AnalysisPanel";
import AnnotationPanel from "../panels/annotation/AnnotationPanel";
import CoachPanel from "../panels/coach/CoachPanel";
import DatabasePanel from "../panels/database/DatabasePanel";
import InfoPanel from "../panels/info/InfoPanel";
import PracticePanel from "../panels/practice/PracticePanel";
import Board from "./Board";
import BoardControls from "./BoardControls";
import EditingCard from "./EditingCard";
import EvalListener from "./EvalListener";
import SparBar from "./SparBar";

interface SparAnchor {
  bookRoot: TreeNode;
  headers: GameHeaders;
  position: number[];
}

function BoardAnalysis() {
  const { t } = useTranslation();

  const [editingMode, setEditingMode] = useAtom(currentBoardEditingAtom);
  const toggleEditingMode = useCallback(
    (value?: boolean) => {
      setEditingMode((current) => value ?? !current);
    },
    [setEditingMode],
  );
  const [selectedPiece, setSelectedPiece] = useState<Piece | null>(null);
  const [currentTab, setCurrentTab] = useAtom(currentTabAtom);
  const setTabs = useSetAtom(tabsAtom);
  const setActiveTab = useSetAtom(activeTabAtom);
  const tabFile = getTabFile(currentTab);
  const hasPersistentOrigin = currentTab?.gameOrigin.kind !== "none";
  const autoSave = useAtomValue(autoSaveAtom);
  const { documentDir } = useLoaderData({ from: "/" });
  const boardRef = useRef(null);

  const parentStore = useContext(TreeStateContext)!;
  const [sparStore, setSparStore] = useState<ReturnType<typeof createTreeStore> | null>(null);
  const [sparActive, setSparActive] = useState(false);

  const activeStore = sparActive && sparStore ? sparStore : parentStore;

  const dirty = useStore(parentStore, (s) => s.dirty);
  const currentFen = useStore(activeStore, (s) => s.currentNode().fen);
  const currentChildrenCount = useStore(activeStore, (s) => s.currentNode().children.length);
  const currentPosLength = useStore(activeStore, (s) => s.position.length);

  const reset = useStore(parentStore, (s) => s.reset);
  const setAnnotation = useStore(activeStore, (s) => s.setAnnotation);

  // --- Spar Bot Mode state (uses ephemeral non-persisted store so repertoire PGN is NEVER touched) ---
  const [sparElo, setSparElo] = useAtom(sparEloAtom);
  const [sparAdaptive, setSparAdaptive] = useAtom(sparAdaptiveAtom);
  const [sparDeviationMode, setSparDeviationMode] = useAtom(sparDeviationModeAtom);
  const [sparHideNotes, setSparHideNotes] = useAtom(sparHideNotesAtom);

  const [sparUserColor, setSparUserColor] = useState<"white" | "black">("white");
  const [sparPhase, setSparPhase] = useState<SparPhaseLabel>("ready");
  const [sparStatusDetail, setSparStatusDetail] = useState<string>("Spar Ready");
  const [sparOutcome, setSparOutcome] = useState<SparOutcome | null>(null);
  const [sparEloDeltaText, setSparEloDeltaText] = useState<string | null>(null);
  const [sparAnchorDepth, setSparAnchorDepth] = useState(0);
  const [sparRunNonce, setSparRunNonce] = useState(0);

  const sparAnchorRef = useRef<SparAnchor | null>(null);
  const sparGenRef = useRef(0);
  const sparLeftBookRef = useRef(false);
  const sparRecentFirstSansRef = useRef<string[]>([]);
  const sparFirstBotMoveRecordedRef = useRef(false);
  const sparGameScoredRef = useRef(false);

  // Refs for settings so toggling Elo/Adaptive/Deviation never cancels an in-flight bot move.
  const sparEloRef = useRef(sparElo);
  const sparAdaptiveRef = useRef(sparAdaptive);
  const sparDeviationModeRef = useRef(sparDeviationMode);
  useEffect(() => {
    sparEloRef.current = sparElo;
  }, [sparElo]);
  useEffect(() => {
    sparAdaptiveRef.current = sparAdaptive;
  }, [sparAdaptive]);
  useEffect(() => {
    sparDeviationModeRef.current = sparDeviationMode;
  }, [sparDeviationMode]);

  const finishSparGame = useCallback(
    (outcome: SparOutcome, reasonLabel: string) => {
      if (!sparGameScoredRef.current) {
        sparGameScoredRef.current = true;
        const prevElo = clampSparElo(sparEloRef.current);
        const nextElo = updateAdaptiveElo(prevElo, outcome, sparAdaptiveRef.current);
        if (nextElo !== prevElo) {
          setSparElo(nextElo);
          setSparEloDeltaText(`${prevElo} → ${nextElo} Elo`);
        } else {
          setSparEloDeltaText(null);
        }
      }
      setSparOutcome(outcome);
      setSparPhase("over");
      const title =
        outcome === "win"
          ? `You won (${reasonLabel})`
          : outcome === "loss"
            ? `Bot won (${reasonLabel})`
            : `Draw (${reasonLabel})`;
      setSparStatusDetail(title);
    },
    [setSparElo],
  );

  const startSparFromAnchor = useCallback(
    (anchor: SparAnchor, userColor: "white" | "black", targetStore: ReturnType<typeof createTreeStore>) => {
      sparGenRef.current += 1;
      sparLeftBookRef.current = false;
      sparFirstBotMoveRecordedRef.current = false;
      sparGameScoredRef.current = false;
      const { root: cleanRoot, path: cleanPath } = buildAnchorLineTree(
        anchor.bookRoot,
        anchor.position,
      );
      targetStore.setState({
        root: cleanRoot,
        headers: { ...anchor.headers, orientation: userColor, result: "*" },
        position: cleanPath,
        dirty: false,
      });
      setSparAnchorDepth(cleanPath.length);
      setSparOutcome(null);
      setSparEloDeltaText(null);
      setSparPhase("ready");
      setSparStatusDetail(`Spar · SF19 ${clampSparElo(sparEloRef.current)}`);
      setSparRunNonce((n) => n + 1);
    },
    [],
  );

  const exitSparMode = useCallback(() => {
    sparGenRef.current += 1;
    sparAnchorRef.current = null;
    setSparActive(false);
    setSparStore(null);
    setSparOutcome(null);
    setSparEloDeltaText(null);
    setSparPhase("ready");
  }, []);

  const toggleSparMode = useCallback(() => {
    if (sparActive) {
      exitSparMode();
      return;
    }
    setEditingMode(false);
    const state = parentStore.getState();
    const anchor: SparAnchor = {
      bookRoot: cloneTreeNode(state.root),
      headers: { ...state.headers },
      position: [...state.position],
    };
    sparAnchorRef.current = anchor;
    sparRecentFirstSansRef.current = [];
    const defaultColor: "white" | "black" =
      state.headers.orientation === "black" ? "black" : "white";
    const ephemeral = createTreeStore(undefined, {
      root: cloneTreeNode(state.root),
      headers: { ...state.headers, orientation: defaultColor, result: "*" },
      position: [...state.position],
      dirty: false,
      report: { ...state.report, inProgress: false },
    });
    setSparStore(ephemeral);
    setSparUserColor(defaultColor);
    setSparActive(true);
    startSparFromAnchor(anchor, defaultColor, ephemeral);
  }, [sparActive, exitSparMode, setEditingMode, parentStore, startSparFromAnchor]);

  const handleSparNewLine = useCallback(() => {
    const anchor = sparAnchorRef.current;
    if (!anchor || !sparStore) return;
    startSparFromAnchor(anchor, sparUserColor, sparStore);
  }, [sparUserColor, sparStore, startSparFromAnchor]);

  const handleSparSwapColor = useCallback(() => {
    const anchor = sparAnchorRef.current;
    if (!anchor || !sparStore) return;
    const nextColor: "white" | "black" = sparUserColor === "white" ? "black" : "white";
    setSparUserColor(nextColor);
    startSparFromAnchor(anchor, nextColor, sparStore);
  }, [sparUserColor, sparStore, startSparFromAnchor]);

  const handleSparUndo = useCallback(() => {
    if (!sparStore) return;
    const state = sparStore.getState();
    if (state.position.length <= sparAnchorDepth) return;
    sparGenRef.current += 1;
    let targetLen = state.position.length - 1;
    const [pos] = positionFromFen(state.currentNode().fen);
    if (pos && pos.turn === sparUserColor && targetLen > sparAnchorDepth) {
      targetLen -= 1;
    }
    const targetPath = state.position.slice(0, targetLen);
    const { root: trimmedRoot, path: trimmedPath } = buildAnchorLineTree(state.root, targetPath);
    sparLeftBookRef.current = false;
    if (trimmedPath.length <= sparAnchorDepth) {
      sparFirstBotMoveRecordedRef.current = false;
    }
    sparStore.setState({
      root: trimmedRoot,
      position: trimmedPath,
      dirty: false,
    });
    setSparOutcome(null);
    setSparEloDeltaText(null);
    setSparPhase("ready");
    setSparStatusDetail(`Your turn · SF19 ${clampSparElo(sparEloRef.current)}`);
    setSparRunNonce((n) => n + 1);
  }, [sparStore, sparAnchorDepth, sparUserColor]);

  const handleSparResign = useCallback(() => {
    if (!sparActive || sparOutcome) return;
    sparGenRef.current += 1;
    finishSparGame("loss", "resigned");
  }, [sparActive, sparOutcome, finishSparGame]);

  const handleSparReviewGame = useCallback(async () => {
    if (!sparStore) return;
    const state = sparStore.getState();
    const eloUsed = clampSparElo(sparEloRef.current);
    const pgnResult: "1-0" | "0-1" | "1/2-1/2" | "*" =
      sparOutcome === "draw"
        ? "1/2-1/2"
        : sparOutcome === "win"
          ? sparUserColor === "white"
            ? "1-0"
            : "0-1"
          : sparOutcome === "loss"
            ? sparUserColor === "white"
              ? "0-1"
              : "1-0"
            : "*";
    const pgnHeaders = {
      ...state.headers,
      white: sparUserColor === "white" ? "You" : `Spar Bot (${eloUsed})`,
      black: sparUserColor === "black" ? "You" : `Spar Bot (${eloUsed})`,
      orientation: sparUserColor,
      result: pgnResult,
      start: [],
    };
    const pgn = getPGN(state.root, {
      headers: pgnHeaders,
      comments: false,
      extraMarkups: false,
      glyphs: false,
      variations: false,
    });
    const finalPos = [...state.position];
    exitSparMode();
    try {
      await createTab({
        tab: {
          name: `Spar (${eloUsed} Elo)`,
          type: "analysis",
        },
        setTabs,
        setActiveTab,
        pgn,
        headers: pgnHeaders,
        position: finalPos,
      });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      notifications.show({ title: "Review failed", message, color: "red" });
    }
  }, [sparStore, sparUserColor, sparOutcome, exitSparMode, setTabs, setActiveTab]);

  // Core Spar Bot loop: detects game-over & plays book/deviation/SF19 moves on bot's turn.
  useEffect(() => {
    if (!sparActive || sparOutcome || !sparStore) return;
    const anchor = sparAnchorRef.current;
    if (!anchor) return;

    const state = sparStore.getState();
    const fens = collectPathFens(state.root, state.position);
    const status = detectSparGameStatus(currentFen, sparUserColor, fens);
    if (status.over) {
      finishSparGame(status.outcome, status.reason);
      return;
    }

    // Only play automatically when at the tip of the current sparring line.
    if (currentChildrenCount > 0) {
      setSparPhase((prev) => (prev === "thinking" ? "ready" : prev));
      return;
    }

    const [pos, err] = positionFromFen(currentFen);
    if (err || !pos) return;
    if (pos.turn === sparUserColor) {
      setSparPhase((prev) => (prev === "thinking" ? "ready" : prev));
      return;
    }

    const gen = ++sparGenRef.current;
    const eloNow = clampSparElo(sparEloRef.current);

    const candidates = sparLeftBookRef.current ? [] : findBookCandidates(anchor.bookRoot, currentFen);
    const pick = pickBookMove(candidates, {
      deviationProbability: getDeviationProbability(sparDeviationModeRef.current),
      avoidSans: sparFirstBotMoveRecordedRef.current ? undefined : sparRecentFirstSansRef.current,
    });

    if (pick.kind === "book" && pick.node.move) {
      const bookMove = pick.node.move;
      const bookSan = pick.node.san ?? "";
      setSparPhase("thinking");
      setSparStatusDetail("Bot thinking...");
      const timer = window.setTimeout(() => {
        if (sparGenRef.current !== gen) return;
        if (!sparFirstBotMoveRecordedRef.current && bookSan) {
          sparFirstBotMoveRecordedRef.current = true;
          sparRecentFirstSansRef.current = [...sparRecentFirstSansRef.current.slice(-5), bookSan];
        }
        sparStore.getState().makeMove({ payload: bookMove, changePosition: true, changeHeaders: false });
        setSparPhase("in-book");
        setSparStatusDetail(`In Book (${bookSan}) · ${candidates.length} lines`);
      }, 240);
      return () => {
        sparGenRef.current += 1;
        window.clearTimeout(timer);
      };
    }

    const deviatedFromBook = pick.kind === "deviate";
    sparLeftBookRef.current = true;
    setSparPhase("thinking");
    setSparStatusDetail(
      deviatedFromBook ? `Deviating · SF19 ${eloNow}...` : `SF19 ${eloNow} thinking...`,
    );

    void requestSparEngineMove(currentFen, eloNow, 350)
      .then((uci) => {
        if (sparGenRef.current !== gen) return;
        const parsed = uci ? parseUci(uci) : null;
        if (!parsed) {
          notifications.show({
            title: "Spar Bot error",
            message: "Engine did not return a valid move.",
            color: "red",
          });
          setSparPhase("ready");
          setSparStatusDetail("Bot error");
          return;
        }
        sparStore.getState().makeMove({ payload: parsed, changePosition: true, changeHeaders: false });
        if (deviatedFromBook) {
          setSparPhase("deviated");
          setSparStatusDetail(`Bot Deviated! · SF19 ${eloNow}`);
        } else {
          setSparPhase("out-of-book");
          setSparStatusDetail(`Out of Book · SF19 ${eloNow}`);
        }
      })
      .catch((cause) => {
        if (sparGenRef.current !== gen) return;
        const message = cause instanceof Error ? cause.message : String(cause);
        notifications.show({ title: "Spar Bot error", message, color: "red" });
        setSparPhase("ready");
        setSparStatusDetail("Bot error");
      });

    return () => {
      sparGenRef.current += 1;
    };
  }, [
    sparActive,
    sparOutcome,
    sparStore,
    currentFen,
    currentChildrenCount,
    sparUserColor,
    sparRunNonce,
    finishSparGame,
  ]);

  const saveFile = useCallback(async () => {
    saveToFile({
      dir: documentDir,
      setTabs,
      tab: currentTab,
      store: parentStore,
    });
  }, [setTabs, currentTab, documentDir, parentStore]);
  const userSaveFile = useCallback(async () => {
    if (sparActive) {
      notifications.show({
        title: "Spar Mode active",
        message: "Click Review to save this spar game in a new tab, or exit Spar Mode first.",
        color: "blue",
      });
      return;
    }
    saveToFile({
      dir: documentDir,
      setTabs,
      tab: currentTab,
      store: parentStore,
      isUserSave: true,
    });
  }, [setTabs, currentTab, documentDir, parentStore, sparActive]);
  useEffect(() => {
    if (hasPersistentOrigin && autoSave && dirty && !sparActive) {
      saveFile();
    }
  }, [hasPersistentOrigin, saveFile, autoSave, dirty, sparActive]);

  const addGame = useCallback(() => {
    if (!tabFile || sparActive) return;
    setCurrentTab((prev) => {
      if (prev.gameOrigin.kind !== "file" && prev.gameOrigin.kind !== "temp_file") {
        return prev;
      }
      return {
        ...prev,
        gameOrigin: {
          ...prev.gameOrigin,
          gameNumber: prev.gameOrigin.file.numGames,
          file: {
            ...prev.gameOrigin.file,
            numGames: prev.gameOrigin.file.numGames + 1,
          },
        },
      };
    });
    reset();
    writeTextFile(tabFile.path, `\n\n${defaultPGN()}\n\n`, {
      append: true,
    });
  }, [setCurrentTab, reset, tabFile, sparActive]);

  const [, enable] = useAtom(enableAllAtom);
  const allEnabled = useAtomValue(allEnabledAtom);

  const keyMap = useAtomValue(keyMapAtom);

  const [, setAnalysisTab] = useAtom(currentAnalysisTabAtom);
  const [currentTabSelected, setCurrentTabSelected] = useAtom(currentTabSelectedAtom);
  const [, setReportModalOpen] = useAtom(currentReportModalOpenAtom);
  const practiceTabSelected = useAtomValue(currentPracticeTabAtom);
  const isRepertoire = tabFile?.metadata.type === "repertoire";
  const practiceState = useAtomValue(practiceStateAtom);
  const practicing =
    currentTabSelected === "practice" &&
    practiceTabSelected === "train" &&
    practiceState.phase !== "idle";
  const isPracticeRating = practicing && practiceState.phase === "correct";

  const setPracticePath = useStore(parentStore, (s) => s.setPracticePath);
  useEffect(() => {
    if (!practicing) {
      setPracticePath(null);
    }
  }, [practicing, setPracticePath]);

  useHotkeys([
    [keyMap.SAVE_FILE.keys, () => userSaveFile()],
  ]);
  useHotkeys([
    [keyMap.ANNOTATION_BRILLIANT.keys, () => !isPracticeRating && setAnnotation("!!")],
    [keyMap.ANNOTATION_GOOD.keys, () => !isPracticeRating && setAnnotation("!")],
    [keyMap.ANNOTATION_INTERESTING.keys, () => !isPracticeRating && setAnnotation("!?")],
    [keyMap.ANNOTATION_DUBIOUS.keys, () => !isPracticeRating && setAnnotation("?!")],
    [keyMap.ANNOTATION_MISTAKE.keys, () => !isPracticeRating && setAnnotation("?")],
    [keyMap.ANNOTATION_BLUNDER.keys, () => !isPracticeRating && setAnnotation("??")],
    [
      keyMap.PRACTICE_TAB.keys,
      () => {
        isRepertoire && setCurrentTabSelected("practice");
      },
    ],
    [keyMap.ANALYSIS_TAB.keys, () => setCurrentTabSelected("analysis")],
    [
      keyMap.GENERATE_REPORT.keys,
      (e) => {
        setCurrentTabSelected("analysis");
        setAnalysisTab("report");
        setReportModalOpen(true);
        e.preventDefault();
      },
    ],
    [keyMap.DATABASE_TAB.keys, () => setCurrentTabSelected("database")],
    [keyMap.ANNOTATE_TAB.keys, () => setCurrentTabSelected("annotate")],
    [keyMap.INFO_TAB.keys, () => setCurrentTabSelected("info")],
    [
      keyMap.TOGGLE_ALL_ENGINES.keys,
      (e) => {
        enable(!allEnabled);
        e.preventDefault();
      },
    ],
  ]);

  const isCompact = useAtomValue(isCompactLayoutAtom);

  const sparMovable: "white" | "black" | "none" | "turn" = sparActive
    ? sparOutcome || sparPhase === "thinking"
      ? "none"
      : sparUserColor
    : "turn";

  const notationPanel = editingMode ? (
    <EditingCard
      boardRef={boardRef}
      setEditingMode={toggleEditingMode}
      selectedPiece={selectedPiece}
      setSelectedPiece={setSelectedPiece}
    />
  ) : (
    <Stack h="100%" gap="xs">
      {!(sparActive && sparHideNotes) && <DetachedEval />}
      {sparActive && (
        <SparBar
          elo={clampSparElo(sparElo)}
          onEloChange={setSparElo}
          adaptive={sparAdaptive}
          onToggleAdaptive={() => setSparAdaptive((v) => !v)}
          deviationMode={sparDeviationMode}
          onDeviationModeChange={setSparDeviationMode}
          userColor={sparUserColor}
          onSwapColor={handleSparSwapColor}
          hideNotes={sparHideNotes}
          onToggleHideNotes={() => setSparHideNotes((v) => !v)}
          phase={sparPhase}
          statusDetail={sparStatusDetail}
          outcome={sparOutcome}
          eloDeltaText={sparEloDeltaText}
          canUndo={currentPosLength > sparAnchorDepth}
          onUndo={handleSparUndo}
          onNewLine={handleSparNewLine}
          onResign={handleSparResign}
          onReviewGame={handleSparReviewGame}
          onExit={exitSparMode}
        />
      )}
      <GameNotation
        topBar
        onAskCoach={() => setCurrentTabSelected("coach")}
        sparActive={sparActive}
        onToggleSpar={!practicing ? toggleSparMode : undefined}
        hidePositionNote={sparActive && sparHideNotes}
        controls={
          <BoardControls
            editingMode={editingMode}
            toggleEditingMode={toggleEditingMode}
            allowEditing={!sparActive}
            dirty={sparActive ? false : dirty}
            saveFile={sparActive ? undefined : userSaveFile}
          />
        }
      />
      <MoveControls />
    </Stack>
  );

  return (
    <TreeStateContext.Provider value={activeStore}>
      {!(sparActive && sparHideNotes) && <EvalListener />}
      <Portal target="#left" style={{ height: "100%" }}>
        <Board
          practicing={practicing}
          editingMode={editingMode}
          movable={sparMovable}
          disableVariations={sparActive}
          hideEval={sparActive && sparHideNotes}
          boardRef={boardRef}
          selectedPiece={selectedPiece}
        />
      </Portal>
      <Portal target="#topRight" style={{ height: "100%" }}>
        <Paper
          withBorder
          style={{
            height: "100%",
          }}
          pos="relative"
        >
          <Tabs
            w="100%"
            h="100%"
            value={currentTabSelected}
            onChange={(v) => setCurrentTabSelected(v || (isCompact ? "moves" : "info"))}
            keepMounted={false}
            activateTabWithKeyboard={false}
            style={{
              display: "flex",
              flexDirection: "column",
            }}
            styles={{
              tabLabel: {
                flex: 0,
              },
              tab: {
                display: "flex",
                justifyContent: "center",
                gap: "0.3rem",
              },
            }}
          >
            <Tabs.List grow>
              {isCompact && (
                <Tabs.Tab value="moves" leftSection={<IconFileText size="1rem" />}>
                  {t("Board.Tabs.Moves")}
                </Tabs.Tab>
              )}
              {isRepertoire && (
                <Tabs.Tab value="practice" leftSection={<IconTargetArrow size="1rem" />}>
                  {t("Board.Tabs.Practice")}
                </Tabs.Tab>
              )}
              <Tabs.Tab value="analysis" leftSection={<IconZoomCheck size="1rem" />}>
                {t("Board.Tabs.Analysis")}
              </Tabs.Tab>
              <Tabs.Tab value="database" leftSection={<IconDatabase size="1rem" />}>
                {t("Board.Tabs.Database")}
              </Tabs.Tab>
              <Tabs.Tab value="annotate" leftSection={<IconNotes size="1rem" />}>
                {t("Board.Tabs.Annotate")}
              </Tabs.Tab>
              <Tabs.Tab value="coach" leftSection={<IconSparkles size="1rem" />}>
                Coach
              </Tabs.Tab>
              <Tabs.Tab value="info" leftSection={<IconInfoCircle size="1rem" />}>
                {t("Board.Tabs.Info")}
              </Tabs.Tab>
            </Tabs.List>
            {isCompact && (
              <Tabs.Panel value="moves" flex={1} style={{ overflowY: "hidden" }}>
                {notationPanel}
              </Tabs.Panel>
            )}
            {isRepertoire && (
              <Tabs.Panel value="practice" flex={1} style={{ overflowY: "hidden" }}>
                <PracticePanel />
              </Tabs.Panel>
            )}
            <Tabs.Panel value="info" flex={1} style={{ overflowY: "hidden" }}>
              <InfoPanel addGame={addGame} />
            </Tabs.Panel>
            <Tabs.Panel value="database" flex={1} style={{ overflowY: "hidden" }}>
              <DatabasePanel />
            </Tabs.Panel>
            <Tabs.Panel value="annotate" flex={1} style={{ overflowY: "hidden" }}>
              <AnnotationPanel />
            </Tabs.Panel>
            <Tabs.Panel value="coach" flex={1} style={{ overflowY: "hidden" }}>
              <CoachPanel />
            </Tabs.Panel>
            <Tabs.Panel value="analysis" flex={1} style={{ overflowY: "hidden" }}>
              <AnalysisPanel />
            </Tabs.Panel>
          </Tabs>
        </Paper>
      </Portal>
      {!isCompact && (
        <Portal target="#bottomRight" style={{ height: "100%" }}>
          {notationPanel}
        </Portal>
      )}
    </TreeStateContext.Provider>
  );
}

export default BoardAnalysis;
