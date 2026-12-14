import {
  ActionIcon,
  Badge,
  Button,
  Group,
  Loader,
  NumberInput,
  Paper,
  SegmentedControl,
  Stack,
  Text,
  Tooltip,
} from "@mantine/core";
import { useEffect, useState } from "react";
import {
  IconArrowBackUp,
  IconEye,
  IconEyeOff,
  IconFlag,
  IconRefresh,
  IconRobot,
  IconSwitchHorizontal,
  IconTrendingUp,
  IconX,
  IconZoomCheck,
} from "@tabler/icons-react";
import {
  clampSparElo,
  SPAR_ELO_MAX,
  SPAR_ELO_MIN,
  type SparDeviationMode,
  type SparOutcome,
  type SparPhaseLabel,
} from "@/utils/sparBot";

export interface SparBarProps {
  elo: number;
  onEloChange: (elo: number) => void;
  adaptive: boolean;
  onToggleAdaptive: () => void;
  deviationMode: SparDeviationMode;
  onDeviationModeChange: (mode: SparDeviationMode) => void;
  userColor: "white" | "black";
  onSwapColor: () => void;
  hideNotes: boolean;
  onToggleHideNotes: () => void;
  phase: SparPhaseLabel;
  statusDetail: string;
  outcome: SparOutcome | null;
  eloDeltaText: string | null;
  canUndo: boolean;
  onUndo: () => void;
  onNewLine: () => void;
  onResign: () => void;
  onReviewGame: () => void;
  onExit: () => void;
}

function getPhaseBadgeColor(phase: SparPhaseLabel, outcome: SparOutcome | null): string {
  if (phase === "over") {
    if (outcome === "win") return "teal";
    if (outcome === "loss") return "red";
    return "gray";
  }
  switch (phase) {
    case "in-book":
      return "green";
    case "deviated":
      return "orange";
    case "out-of-book":
      return "blue";
    case "thinking":
      return "violet";
    default:
      return "teal";
  }
}

export default function SparBar({
  elo,
  onEloChange,
  adaptive,
  onToggleAdaptive,
  deviationMode,
  onDeviationModeChange,
  userColor,
  onSwapColor,
  hideNotes,
  onToggleHideNotes,
  phase,
  statusDetail,
  outcome,
  eloDeltaText,
  canUndo,
  onUndo,
  onNewLine,
  onResign,
  onReviewGame,
  onExit,
}: SparBarProps) {
  const badgeColor = getPhaseBadgeColor(phase, outcome);
  const [eloDraft, setEloDraft] = useState<string | number>(elo);

  useEffect(() => {
    setEloDraft(elo);
  }, [elo]);

  const commitEloDraft = () => {
    const num =
      typeof eloDraft === "number" ? eloDraft : Number.parseInt(String(eloDraft).trim(), 10);
    if (Number.isNaN(num)) {
      setEloDraft(elo);
      return;
    }
    const clamped = clampSparElo(num);
    setEloDraft(clamped);
    if (clamped !== elo) {
      onEloChange(clamped);
    }
  };

  return (
    <Paper withBorder p="xs" radius="sm">
      <Stack gap={6}>
        <Group justify="space-between" wrap="nowrap" gap="xs">
          <Group gap={6} wrap="wrap" style={{ minWidth: 0 }}>
            <Badge
              size="sm"
              variant="light"
              color={badgeColor}
              leftSection={
                phase === "thinking" ? <Loader size={10} /> : <IconRobot size="0.8rem" />
              }
            >
              {statusDetail}
            </Badge>
            {eloDeltaText && (
              <Badge size="xs" variant="outline" color={outcome === "win" ? "teal" : "gray"}>
                {eloDeltaText}
              </Badge>
            )}
          </Group>
          <Group gap={4} wrap="nowrap" style={{ flexShrink: 0 }}>
            <Tooltip label="Bot Elo (Stockfish 19 UCI_Elo, 1320–3190)">
              <NumberInput
                size="xs"
                w={74}
                min={SPAR_ELO_MIN}
                max={SPAR_ELO_MAX}
                step={25}
                clampBehavior="blur"
                value={eloDraft}
                onChange={(val) => {
                  setEloDraft(val);
                  const num = typeof val === "number" ? val : Number.parseInt(String(val), 10);
                  if (!Number.isNaN(num) && num >= SPAR_ELO_MIN && num <= SPAR_ELO_MAX) {
                    onEloChange(clampSparElo(num));
                  }
                }}
                onBlur={commitEloDraft}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    commitEloDraft();
                  }
                }}
                aria-label="Bot Elo"
              />
            </Tooltip>
            <Tooltip
              label={
                adaptive
                  ? "Adaptive ON: +25 Elo on win, +5 draw, -15 loss"
                  : "Adaptive OFF: fixed bot Elo"
              }
            >
              <ActionIcon
                size="sm"
                variant={adaptive ? "filled" : "light"}
                color={adaptive ? "teal" : "gray"}
                onClick={onToggleAdaptive}
                aria-label="Toggle adaptive Elo"
              >
                <IconTrendingUp size="0.9rem" />
              </ActionIcon>
            </Tooltip>
            <Tooltip label={hideNotes ? "Show eval & notes" : "Hide eval & notes while sparring"}>
              <ActionIcon
                size="sm"
                variant={hideNotes ? "light" : "subtle"}
                color={hideNotes ? "blue" : "gray"}
                onClick={onToggleHideNotes}
                aria-label="Toggle hidden notes"
              >
                {hideNotes ? <IconEyeOff size="0.9rem" /> : <IconEye size="0.9rem" />}
              </ActionIcon>
            </Tooltip>
            <Tooltip label="Exit Spar Mode (restores original repertoire cleanly)">
              <ActionIcon
                size="sm"
                variant="subtle"
                color="red"
                onClick={onExit}
                aria-label="Exit Spar Mode"
              >
                <IconX size="0.9rem" />
              </ActionIcon>
            </Tooltip>
          </Group>
        </Group>

        <Group justify="space-between" wrap="wrap" gap={6}>
          <Group gap={6} wrap="nowrap">
            <Tooltip label="Swap your side">
              <Button
                size="compact-xs"
                variant="default"
                leftSection={<IconSwitchHorizontal size="0.75rem" />}
                onClick={onSwapColor}
              >
                <Text size="xs" fw={500}>
                  You: {userColor === "white" ? "White" : "Black"}
                </Text>
              </Button>
            </Tooltip>
            <SegmentedControl
              size="xs"
              value={deviationMode}
              onChange={(v) => onDeviationModeChange(v as SparDeviationMode)}
              data={[
                { label: "Book", value: "book-first" },
                { label: "20% Dev", value: "realistic" },
                { label: "Pure Bot", value: "pure-bot" },
              ]}
            />
          </Group>

          <Group gap={4} wrap="nowrap">
            <Tooltip label="Reset to anchor position & roll a fresh random repertoire branch">
              <Button
                size="compact-xs"
                variant="light"
                color="teal"
                leftSection={<IconRefresh size="0.75rem" />}
                onClick={onNewLine}
              >
                New Line
              </Button>
            </Tooltip>
            <Tooltip label="Take back to your turn">
              <ActionIcon
                size="sm"
                variant="subtle"
                disabled={!canUndo}
                onClick={onUndo}
                aria-label="Undo move"
              >
                <IconArrowBackUp size="0.9rem" />
              </ActionIcon>
            </Tooltip>
            {phase !== "over" && (
              <Tooltip label="Resign this spar game">
                <ActionIcon
                  size="sm"
                  variant="subtle"
                  color="orange"
                  onClick={onResign}
                  aria-label="Resign spar game"
                >
                  <IconFlag size="0.85rem" />
                </ActionIcon>
              </Tooltip>
            )}
            <Tooltip label="Open this spar game in a new Analysis tab for SF19 + Coach review">
              <Button
                size="compact-xs"
                variant="light"
                color="violet"
                leftSection={<IconZoomCheck size="0.75rem" />}
                onClick={onReviewGame}
              >
                Review
              </Button>
            </Tooltip>
          </Group>
        </Group>
      </Stack>
    </Paper>
  );
}
