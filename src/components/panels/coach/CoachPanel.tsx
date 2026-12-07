import {
  ActionIcon,
  Badge,
  Box,
  Button,
  Group,
  Loader,
  Paper,
  ScrollArea,
  Select,
  Stack,
  Text,
  Textarea,
  Tooltip,
  Typography,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import {
  IconChevronDown,
  IconChevronUp,
  IconExternalLink,
  IconSend,
  IconSparkles,
  IconTrash,
} from "@tabler/icons-react";
import { useAtom, useAtomValue, useStore as useJotaiStore } from "jotai";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import useSWRImmutable from "swr/immutable";
import { useStore } from "zustand";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import {
  type CoachMessageState,
  coachDraftFamily,
  coachLoadingFamily,
  coachMessagesFamily,
  coachProviderAtom,
  currentCoachDraftAtom,
  currentCoachLoadingAtom,
  currentCoachMessagesAtom,
  currentTabAtom,
} from "@/state/atoms";
import {
  buildAskT3Prompt,
  buildCoachRequest,
  type CandidateMoveEval,
  type CoachHistoryTurn,
  formatMoveSequence,
  invokeAskChessCoach,
  invokeCopyPromptForT3,
  invokeListCoachProviders,
  invokeQuickStockfishEval,
  type QuickEvalLine,
} from "@/utils/askT3";
import { getOpening, getVariationLine } from "@/utils/chess";
import { buildActivePath, formatMoveWithNumber } from "@/utils/focusedNotation";
import { getTabFile } from "@/utils/tabs";

const PROVIDER_LABELS: Record<string, string> = {
  auto: "Auto (Local CLI)",
  agy: "Antigravity (agy)",
  claude: "Claude (claude)",
  codex: "Codex (codex)",
};

function EvidenceBlock({
  positionEvals = [],
  candidateEvals = [],
}: {
  positionEvals?: QuickEvalLine[];
  candidateEvals?: CandidateMoveEval[];
}) {
  const [open, setOpen] = useState(false);
  if (positionEvals.length === 0 && candidateEvals.length === 0) return null;

  return (
    <Box mt={8}>
      <Button
        variant="subtle"
        size="compact-xs"
        color="gray"
        px={4}
        rightSection={open ? <IconChevronUp size="0.8rem" /> : <IconChevronDown size="0.8rem" />}
        onClick={() => setOpen((v) => !v)}
      >
        Stockfish 19 evidence ({positionEvals.length} pos
        {candidateEvals.length > 0 ? ` · ${candidateEvals.length} asked` : ""})
      </Button>
      {open && (
        <Paper withBorder p="xs" mt={4} radius="sm">
          <Stack gap={6}>
            {candidateEvals.length > 0 && (
              <Stack gap={4}>
                <Text fz="11px" fw={700} tt="uppercase" c="dimmed">
                  Candidate Moves You Mentioned
                </Text>
                {candidateEvals.map((cand, idx) => (
                  <Box key={`${cand.moveLabel}-${idx}`}>
                    <Group gap="xs" wrap="nowrap">
                      <Badge size="xs" variant="light" color="violet" style={{ flexShrink: 0 }}>
                        {cand.moveLabel}
                      </Badge>
                      <Badge size="xs" variant="filled" color="dark" style={{ flexShrink: 0 }}>
                        {cand.scoreText}
                      </Badge>
                      <Text fz="11px" c="dimmed" lineClamp={1}>
                        {cand.context}
                      </Text>
                    </Group>
                    {cand.replyLines[0] && (
                      <Text fz="11px" ff="monospace" c="dimmed" pl={4} mt={2} lineClamp={1}>
                        Best reply: {cand.replyLines[0].sanPv}
                      </Text>
                    )}
                  </Box>
                ))}
              </Stack>
            )}
            {positionEvals.length > 0 && (
              <Stack gap={3}>
                <Text fz="11px" fw={700} tt="uppercase" c="dimmed">
                  Top Engine Lines
                </Text>
                {positionEvals.map((line) => (
                  <Group key={line.multipv} gap="xs" wrap="nowrap">
                    <Badge
                      size="xs"
                      variant="filled"
                      color="dark"
                      style={{ minWidth: 50, flexShrink: 0 }}
                    >
                      {line.scoreText}
                    </Badge>
                    <Text fz="11px" ff="monospace" lineClamp={1}>
                      {line.sanPv}
                    </Text>
                  </Group>
                ))}
              </Stack>
            )}
          </Stack>
        </Paper>
      )}
    </Box>
  );
}

function CoachPanel() {
  const store = useContext(TreeStateContext)!;
  const root = useStore(store, (s) => s.root);
  const position = useStore(store, (s) => s.position);
  const currentTab = useAtomValue(currentTabAtom);
  const tabFile = getTabFile(currentTab);
  const jotaiStore = useJotaiStore();

  const [provider, setProvider] = useAtom(coachProviderAtom);
  const [question, setQuestion] = useAtom(currentCoachDraftAtom);
  const [messages, setMessages] = useAtom(currentCoachMessagesAtom);
  const loading = useAtomValue(currentCoachLoadingAtom);
  const [copyingT3, setCopyingT3] = useState(false);

  const mountedRef = useRef(true);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const activeSummary = useMemo(() => buildActivePath(root, position), [root, position]);
  const { steps, resolvedPath, currentNode, turnToMove } = activeSummary;
  const moveSequence = useMemo(
    () => formatMoveSequence(root, resolvedPath),
    [root, resolvedPath],
  );

  const { data: openingName = "" } = useSWRImmutable(
    ["opening", root.fen, ...getVariationLine(root, resolvedPath)],
    () => getOpening(root, resolvedPath),
    { keepPreviousData: true },
  );

  const { data: availableProviders = [] } = useSWRImmutable(
    "coach-providers",
    () => invokeListCoachProviders(),
    { shouldRetryOnError: false },
  );

  const providerOptions = useMemo(() => {
    const opts = [{ value: "auto", label: PROVIDER_LABELS.auto }];
    const ids = availableProviders.length > 0 ? availableProviders : ["agy", "claude", "codex"];
    for (const id of ids) {
      opts.push({ value: id, label: PROVIDER_LABELS[id] ?? id });
    }
    return opts;
  }, [availableProviders]);

  const effectiveProvider = useMemo(() => {
    return providerOptions.some((opt) => opt.value === provider) ? provider : "auto";
  }, [provider, providerOptions]);

  const lastStep = steps[steps.length - 1];
  const moveBadge = lastStep?.node.san
    ? `${formatMoveWithNumber(lastStep.node.halfMoves, lastStep.node.san)} · ${
        turnToMove === "white" ? "White" : "Black"
      }`
    : `Start · ${turnToMove === "white" ? "White" : "Black"}`;

  const scrollToBottom = () => {
    if (!mountedRef.current) return;
    requestAnimationFrame(() => {
      if (mountedRef.current && scrollRef.current) {
        scrollRef.current.scrollTo({
          top: scrollRef.current.scrollHeight,
          behavior: "smooth",
        });
      }
    });
  };

  const handleAsk = async () => {
    const trimmed = question.trim();
    const targetTabId = currentTab?.value;
    if (!trimmed || loading || !targetTabId) return;

    const targetFen = currentNode.fen;
    const samePositionHistory: CoachHistoryTurn[] = messages
      .filter((m) => m.fen === targetFen && !m.isError)
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));

    const userMsg: CoachMessageState = {
      id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: "user",
      content: trimmed,
      fen: targetFen,
      moveBadge,
    };

    const messagesAtomForTab = coachMessagesFamily(targetTabId);
    const draftAtomForTab = coachDraftFamily(targetTabId);
    const loadingAtomForTab = coachLoadingFamily(targetTabId);

    jotaiStore.set(messagesAtomForTab, (prev) => [...prev, userMsg]);
    jotaiStore.set(draftAtomForTab, "");
    jotaiStore.set(loadingAtomForTab, true);
    scrollToBottom();

    try {
      const request = buildCoachRequest({
        provider: effectiveProvider,
        question: trimmed,
        openingName,
        fileName: tabFile?.name,
        root,
        position: resolvedPath,
        history: samePositionHistory,
      });

      const answer = await invokeAskChessCoach(request);

      const assistantMsg: CoachMessageState = {
        id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role: "assistant",
        content: answer.answerMarkdown,
        fen: targetFen,
        moveBadge,
        providerUsed: answer.providerUsed,
        positionEvals: answer.positionEvals,
        candidateEvals: answer.candidateEvals,
      };
      jotaiStore.set(messagesAtomForTab, (prev) => [...prev, assistantMsg]);
      scrollToBottom();
    } catch (err) {
      const errText = err instanceof Error ? err.message : String(err);
      notifications.show({
        title: "Coach request failed",
        message: errText,
        color: "red",
      });
      jotaiStore.set(messagesAtomForTab, (prev) => [
        ...prev,
        {
          id: `e-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: "assistant",
          isError: true,
          content: `**Could not reach local AI CLI:** ${errText}\n\nTry switching the provider dropdown above (Antigravity / Claude / Codex) or click the T3 icon to paste the Stockfish-verified prompt into T3 Code.`,
          fen: targetFen,
          moveBadge,
        },
      ]);
      scrollToBottom();
    } finally {
      jotaiStore.set(loadingAtomForTab, false);
    }
  };

  const handleCopyToT3 = async () => {
    setCopyingT3(true);
    try {
      const evalLines = await invokeQuickStockfishEval(currentNode.fen, 18, 3).catch(() => []);
      const prompt = buildAskT3Prompt({
        question,
        openingName,
        fileName: tabFile?.name,
        root,
        position: resolvedPath,
        evalLines,
        includeEval: true,
      });
      try {
        const res = await invokeCopyPromptForT3(prompt, true);
        notifications.show({
          title: res.openedApp ? `Switched to ${res.openedApp}` : "Copied for T3 Code",
          message: "Position + Stockfish 19 context copied — press Cmd+V in T3 Code.",
          color: "teal",
        });
      } catch {
        try {
          await navigator.clipboard.writeText(prompt);
          notifications.show({
            title: "Copied for T3 Code",
            message: "Position + Stockfish 19 context copied to clipboard.",
            color: "teal",
          });
        } catch (clipErr) {
          notifications.show({
            title: "Clipboard copy failed",
            message: clipErr instanceof Error ? clipErr.message : String(clipErr),
            color: "red",
          });
        }
      }
    } finally {
      if (mountedRef.current) {
        setCopyingT3(false);
      }
    }
  };

  return (
    <Stack h="100%" gap="xs" p="xs" style={{ overflow: "hidden" }}>
      <Group justify="space-between" gap="xs" wrap="nowrap">
        <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
          <IconSparkles size="0.95rem" style={{ flexShrink: 0 }} />
          <Text fz="xs" fw={700} lineClamp={1}>
            {openingName || tabFile?.name || "Chess Coach"}
          </Text>
          <Badge size="xs" variant="light" color="blue" style={{ flexShrink: 0 }}>
            {moveBadge}
          </Badge>
        </Group>
        <Group gap={6} wrap="nowrap" style={{ flexShrink: 0 }}>
          <Select
            size="xs"
            w={138}
            value={effectiveProvider}
            onChange={(val) => setProvider(val || "auto")}
            data={providerOptions}
            allowDeselect={false}
            aria-label="AI Coach provider"
          />
          <Tooltip label="Copy position + Stockfish 19 context & open T3 Code">
            <ActionIcon
              variant="light"
              color="violet"
              size="sm"
              loading={copyingT3}
              onClick={() => void handleCopyToT3()}
            >
              <IconExternalLink size="0.9rem" />
            </ActionIcon>
          </Tooltip>
          <Tooltip label="Clear chat">
            <ActionIcon
              variant="subtle"
              color="gray"
              size="sm"
              disabled={messages.length === 0 || loading}
              onClick={() => setMessages([])}
            >
              <IconTrash size="0.9rem" />
            </ActionIcon>
          </Tooltip>
        </Group>
      </Group>

      <ScrollArea flex={1} viewportRef={scrollRef} offsetScrollbars>
        <Stack gap="xs" pr={4}>
          {messages.length === 0 ? (
            <Paper withBorder p="sm" radius="sm">
              <Text fz="xs" fw={700} mb={4}>
                Ask about subtle ideas, move orders, or why a move works / fails
              </Text>
              <Text fz="xs" c="dimmed" mb={8}>
                Mention any moves (e.g.{" "}
                <Text span fw={600}>
                  &ldquo;Why is 5.d3 playable and 5.Nc3 not?&rdquo;
                </Text>{" "}
                or{" "}
                <Text span fw={600}>
                  &ldquo;Why can&apos;t Black pin with 5...Bg4?&rdquo;
                </Text>
                ) — local Stockfish 19 automatically checks both the position and every move you
                mention before the AI explains the subtle chess logic.
              </Text>
              <Text fz="11px" c="dimmed" ff="monospace" lineClamp={2}>
                {moveSequence}
              </Text>
            </Paper>
          ) : (
            messages.map((msg) => (
              <Paper
                key={msg.id}
                withBorder
                p="xs"
                radius="sm"
                bg={msg.role === "user" ? "var(--mantine-primary-color-light)" : undefined}
              >
                <Group justify="space-between" mb={4}>
                  <Text fz="11px" fw={700} tt="uppercase" c="dimmed">
                    {msg.role === "user"
                      ? `You · ${msg.moveBadge}`
                      : `Coach${msg.providerUsed ? ` (${msg.providerUsed} + SF19)` : ""}`}
                  </Text>
                </Group>
                {msg.role === "user" ? (
                  <Text fz="sm" style={{ whiteSpace: "pre-wrap" }}>
                    {msg.content}
                  </Text>
                ) : (
                  <>
                    <Typography pl={0} fz="sm">
                      <Markdown
                        remarkPlugins={[remarkGfm]}
                        rehypePlugins={[rehypeSanitize]}
                        components={{
                          a: ({ node: _node, ...props }) => (
                            <a {...props} target="_blank" rel="noopener noreferrer" />
                          ),
                        }}
                      >
                        {msg.content}
                      </Markdown>
                    </Typography>
                    <EvidenceBlock
                      positionEvals={msg.positionEvals}
                      candidateEvals={msg.candidateEvals}
                    />
                  </>
                )}
              </Paper>
            ))
          )}
          {loading && (
            <Paper withBorder p="xs" radius="sm">
              <Group gap="xs">
                <Loader size="xs" />
                <Text fz="xs" c="dimmed">
                  Running Stockfish 19 on position &amp; candidate moves, then asking Coach…
                </Text>
              </Group>
            </Paper>
          )}
        </Stack>
      </ScrollArea>

      <Group align="flex-end" gap="xs" wrap="nowrap">
        <Textarea
          flex={1}
          size="xs"
          minRows={2}
          maxRows={4}
          autosize
          placeholder="Ask why a move works or doesn't… (⌘↵ to send)"
          value={question}
          disabled={loading}
          onChange={(e) => setQuestion(e.currentTarget.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !loading) {
              e.preventDefault();
              void handleAsk();
            }
          }}
        />
        <Button
          size="xs"
          leftSection={<IconSend size="0.85rem" />}
          loading={loading}
          disabled={!question.trim()}
          onClick={() => void handleAsk()}
        >
          Ask
        </Button>
      </Group>
    </Stack>
  );
}

export default CoachPanel;
