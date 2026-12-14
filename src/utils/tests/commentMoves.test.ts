import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import { describe, expect, test } from "vitest";
import { createTreeStore } from "@/state/store/tree";
import {
  COMMENT_MOVE_LABEL_ATTR,
  COMMENT_MOVE_PATH_ATTR,
  createCommentMovesRehypePlugin,
  parseCommentMovePath,
  resolveCommentMoveSegments,
} from "@/utils/commentMoves";
import { commentRehypePlugins } from "@/utils/markdown";
import { getNodeAtPath } from "@/utils/treeReducer";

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

function renderMarkdownWithMoves(
  text: string,
  root: ReturnType<typeof createTreeStore>["getState"] extends () => infer S
    ? S extends { root: infer R }
      ? R
      : never
    : never,
  path: number[],
) {
  const node = getNodeAtPath(root, path);
  return renderToStaticMarkup(
    createElement(
      Markdown,
      {
        components: {
          a: ({ node: _node, ...props }) =>
            createElement("a", { ...props, target: "_blank", rel: "noreferrer" }),
          p: ({ node: _node, ...props }) => createElement("span", props),
          button: ({ node: _node, children, ...props }) => {
            const raw = props as Record<string, unknown>;
            const movePath =
              typeof raw[COMMENT_MOVE_PATH_ATTR] === "string"
                ? (raw[COMMENT_MOVE_PATH_ATTR] as string)
                : undefined;
            const parsed = parseCommentMovePath(movePath);
            if (!parsed) return createElement("span", null, children);
            return createElement(
              "button",
              {
                type: "button",
                "data-move-path": parsed.join(","),
                "data-move-label": raw[COMMENT_MOVE_LABEL_ATTR],
              },
              children,
            );
          },
        },
        rehypePlugins: [...commentRehypePlugins, createCommentMovesRehypePlugin(node, path, root)],
      },
      text,
    ),
  );
}

describe("commentMoves", () => {
  test("resolves single moves with move numbers, check/mate, and NAG suffixes", () => {
    const store = createTreeStore();
    // Vienna Gambit tree:
    // 1.e4 e5 2.Nc3 Nf6 3.f4 exf4 4.e5 Ng8 5.Nf3 d6 6.Bc4 a6 7.Bxf7+
    playMoves(store, [
      "e4",
      "e5",
      "Nc3",
      "Nf6",
      "f4",
      "exf4",
      "e5",
      "Ng8",
      "Nf3",
      "d6",
      "Bc4",
      "a6",
      "Bxf7+",
    ]);
    // Sideline after 3.f4: 3...d5 4.fxe5 Nxe4 5.Qf3
    playMoves(store, ["d5", "fxe5", "Nxe4", "Qf3"], [0, 0, 0, 0, 0]);

    const root = store.getState().root;
    // Current node is 3.f4 at path [0, 0, 0, 0, 0] (halfMoves = 5)
    const afterF4Path = [0, 0, 0, 0, 0];
    const afterF4Node = getNodeAtPath(root, afterF4Path);

    const segments = resolveCommentMoveSegments(
      "If 3...exf4? then 4.e5! leads to 6...a6?! and 7.Bxf7+! (or 7.Bxf7! without plus).",
      afterF4Node,
      afterF4Path,
    );

    const moves = segments.filter((s) => s.type === "move");
    expect(moves).toEqual([
      {
        type: "move",
        text: "3...exf4?",
        san: "exf4",
        targetPath: [0, 0, 0, 0, 0, 0],
        halfMoves: 6,
      },
      {
        type: "move",
        text: "4.e5!",
        san: "e5",
        targetPath: [0, 0, 0, 0, 0, 0, 0],
        halfMoves: 7,
      },
      {
        type: "move",
        text: "6...a6?!",
        san: "a6",
        targetPath: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        halfMoves: 12,
      },
      {
        type: "move",
        text: "7.Bxf7+!",
        san: "Bxf7+",
        targetPath: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        halfMoves: 13,
      },
      {
        type: "move",
        text: "7.Bxf7!",
        san: "Bxf7+",
        targetPath: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        halfMoves: 13,
      },
    ]);
  });

  test("resolves chained move sequences progressively and picks the matching branch", () => {
    const store = createTreeStore();
    // Branch 0: 1.e4 e5 2.Nf3 Nf6 3.Nxe5
    playMoves(store, ["e4", "e5", "Nf3", "Nf6", "Nxe5"]);
    // Branch 1 from 1...e5: 2.Nc3 Nf6 3.f4 d5 4.fxe5 Nxe4 5.Qf3
    playMoves(store, ["Nc3", "Nf6", "f4", "d5", "fxe5", "Nxe4", "Qf3"], [0, 0]);

    const root = store.getState().root;
    const afterE5Path = [0, 0];
    const afterE5Node = getNodeAtPath(root, afterE5Path);

    // From 1...e5, 2...Nf6 exists under BOTH 2.Nf3 and 2.Nc3,
    // but "2...Nf6 3.f4" must resolve to the 2.Nc3 branch!
    const viennaChain = resolveCommentMoveSegments(
      "In the Vienna, 2...Nf6 3.f4 transposes to the gambit.",
      afterE5Node,
      afterE5Path,
    );
    expect(viennaChain.filter((s) => s.type === "move")).toEqual([
      {
        type: "move",
        text: "2...Nf6",
        san: "Nf6",
        targetPath: [0, 0, 1, 0],
        halfMoves: 4,
      },
      {
        type: "move",
        text: "3.f4",
        san: "f4",
        targetPath: [0, 0, 1, 0, 0],
        halfMoves: 5,
      },
    ]);

    // Longer chain with bare SAN "Nxe4" in the middle
    const afterF4Path = [0, 0, 1, 0, 0];
    const afterF4Node = getNodeAtPath(root, afterF4Path);
    const mainLineChain = resolveCommentMoveSegments(
      "Main line: 3...d5 4.fxe5 Nxe4 5.Qf3",
      afterF4Node,
      afterF4Path,
    );
    expect(mainLineChain.filter((s) => s.type === "move")).toEqual([
      {
        type: "move",
        text: "3...d5",
        san: "d5",
        targetPath: [0, 0, 1, 0, 0, 0],
        halfMoves: 6,
      },
      {
        type: "move",
        text: "4.fxe5",
        san: "fxe5",
        targetPath: [0, 0, 1, 0, 0, 0, 0],
        halfMoves: 7,
      },
      {
        type: "move",
        text: "Nxe4",
        san: "Nxe4",
        targetPath: [0, 0, 1, 0, 0, 0, 0, 0],
        halfMoves: 8,
      },
      {
        type: "move",
        text: "5.Qf3",
        san: "Qf3",
        targetPath: [0, 0, 1, 0, 0, 0, 0, 0, 0],
        halfMoves: 9,
      },
    ]);
  });

  test("enforces move number and side-to-move disambiguation", () => {
    const store = createTreeStore();
    playMoves(store, ["e4", "e5", "Nc3", "Nf6", "f4", "exf4", "e5"]);

    const root = store.getState().root;
    const afterF4Path = [0, 0, 0, 0, 0];
    const afterF4Node = getNodeAtPath(root, afterF4Path);

    // 3.exf4 (White move 3, halfMoves 5) must NOT match 3...exf4 (Black move 3, halfMoves 6)
    const wrongColor = resolveCommentMoveSegments("Compare 3.exf4 vs 3...exf4.", afterF4Node, afterF4Path);
    expect(wrongColor.filter((s) => s.type === "move")).toEqual([
      {
        type: "move",
        text: "3...exf4",
        san: "exf4",
        targetPath: [0, 0, 0, 0, 0, 0],
        halfMoves: 6,
      },
    ]);

    // 4...e5 (Black move 4, halfMoves 8) must NOT match 4.e5 (White move 4, halfMoves 7)
    const wrongSideWhite = resolveCommentMoveSegments("4...e5 is wrong, 4.e5 is right.", afterF4Node, afterF4Path);
    expect(wrongSideWhite.filter((s) => s.type === "move")).toEqual([
      {
        type: "move",
        text: "4.e5",
        san: "e5",
        targetPath: [0, 0, 0, 0, 0, 0, 0],
        halfMoves: 7,
      },
    ]);
  });

  test("leaves non-existent moves and sibling/ancestor moves as plain text", () => {
    const store = createTreeStore();
    playMoves(store, ["e4", "e5", "Nc3", "Nf6", "f4"]);
    playMoves(store, ["Nf3", "Nc6"], [0, 0]);

    const root = store.getState().root;
    // Currently at 2.Nc3 (path [0, 0, 0], halfMoves = 3).
    // 2.Nf3 is a sibling at [0, 0, 1], NOT in 2.Nc3's subtree.
    const afterNc3Path = [0, 0, 0];
    const afterNc3Node = getNodeAtPath(root, afterNc3Path);

    const segments = resolveCommentMoveSegments(
      "Unlike 2.Nf3, White keeps the f-pawn free for 3.f4 and avoids 2...Bc5.",
      afterNc3Node,
      afterNc3Path,
    );

    const moves = segments.filter((s) => s.type === "move");
    expect(moves).toEqual([
      {
        type: "move",
        text: "3.f4",
        san: "f4",
        targetPath: [0, 0, 0, 0, 0],
        halfMoves: 5,
      },
    ]);
    // Reconstructing full text matches input verbatim
    expect(segments.map((s) => s.text).join("")).toBe(
      "Unlike 2.Nf3, White keeps the f-pawn free for 3.f4 and avoids 2...Bc5.",
    );
  });

  test("preserves Markdown bold, bullet lists, links, inline code, and URLs while linking moves", () => {
    const store = createTreeStore();
    playMoves(store, ["e4", "e5", "Nc3", "Nf6", "f4", "exf4", "e5"]);
    playMoves(store, ["d5", "fxe5", "Nxe4", "Qf3"], [0, 0, 0, 0, 0]);

    const root = store.getState().root;
    const afterF4Path = [0, 0, 0, 0, 0];

    // Bold move
    const boldHtml = renderMarkdownWithMoves("Play **4.e5!** right away.", root, afterF4Path);
    expect(boldHtml).toBe(
      '<span>Play <strong><button type="button" data-move-path="0,0,0,0,0,0,0" data-move-label="4.e5!">4.e5!</button></strong> right away.</span>',
    );

    // Bullet list
    const listHtml = renderMarkdownWithMoves(
      "- 3...exf4? is dubious\n- 3...d5 4.fxe5 Nxe4 5.Qf3 is solid",
      root,
      afterF4Path,
    );
    expect(listHtml).toContain("<ul>");
    expect(listHtml).toContain('data-move-path="0,0,0,0,0,0" data-move-label="3...exf4?"');
    expect(listHtml).toContain('data-move-path="0,0,0,0,0,1" data-move-label="3...d5"');
    expect(listHtml).toContain('data-move-path="0,0,0,0,0,1,0,0,0" data-move-label="5.Qf3"');

    // External markdown links and bare URLs must not be corrupted
    const linkHtml = renderMarkdownWithMoves(
      "See [study 4.e5!](https://lichess.org/study/4.e5/a4) and https://example.com/3...exf4/4.e5",
      root,
      afterF4Path,
    );
    expect(linkHtml).toContain(
      '<a href="https://lichess.org/study/4.e5/a4" target="_blank" rel="noreferrer">study 4.e5!</a>',
    );
    expect(linkHtml).not.toContain("<button");

    // Inline code must not become a move button
    const codeHtml = renderMarkdownWithMoves("Notation `4.e5!` stays code.", root, afterF4Path);
    expect(codeHtml).toContain("<code>4.e5!</code>");
    expect(codeHtml).not.toContain("<button");

    // Hostile raw HTML buttons are sanitized before our plugin runs
    const hostileHtml = renderMarkdownWithMoves(
      '<button data-move-path="0" onclick="alert(1)">fake</button>',
      root,
      afterF4Path,
    );
    expect(hostileHtml).not.toContain("onclick");
    expect(hostileHtml).not.toContain("<button");
  });

  test("links deep forward numbered moves and backward ancestor moves in full model games", () => {
    const store = createTreeStore();
    playMoves(store, [
      "e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6",
      "Nc3", "a6", "Be3", "e5", "Nb3", "Be6", "f3", "Be7",
      "Qd2", "O-O", "O-O-O", "a5", "a4", "Nc6", "g4", "Nb4",
    ]);

    const root = store.getState().root;
    // From Start (ply 0), 10...a5! (ply 20) and 12...Nb4! (ply 24) exceed the old 14-ply cap
    const fromStart = resolveCommentMoveSegments(
      "Watch 10...a5! followed by 12...Nb4!.",
      root,
      [],
      root,
    );
    const startMoves = fromStart.filter((s) => s.type === "move");
    expect(startMoves.map((m) => ({ text: m.text, len: m.targetPath.length }))).toEqual([
      { text: "10...a5!", len: 20 },
      { text: "12...Nb4!", len: 24 },
    ]);

    // From end of game (ply 24, 0 children), backward references on active path still link
    const endPath = Array(24).fill(0);
    const endNode = getNodeAtPath(root, endPath);
    const fromEnd = resolveCommentMoveSegments(
      "Takeaway: 10...a5! and 11...Nc6 set up 12...Nb4!.",
      endNode,
      endPath,
      root,
    );
    const endMoves = fromEnd.filter((s) => s.type === "move");
    expect(endMoves.map((m) => ({ text: m.text, len: m.targetPath.length }))).toEqual([
      { text: "10...a5!", len: 20 },
      { text: "11...Nc6", len: 22 },
      { text: "12...Nb4!", len: 24 },
    ]);
  });

  test("links direct sibling variations referenced in a move's own comment (studies)", () => {
    const store = createTreeStore();
    playMoves(store, ["e4", "c5", "Nf3", "d6"]);
    // Add sibling variation 1...e5 2.Nf3 Nc6 from after 1.e4 (path [0])
    playMoves(store, ["e5", "Nf3", "Nc6"], [0]);

    const root = store.getState().root;
    const afterC5Path = [0, 0];
    const afterC5Node = getNodeAtPath(root, afterC5Path);

    const segments = resolveCommentMoveSegments(
      "Sicilian! (Compare 1...e5 2.Nf3 Nc6 for open games.)",
      afterC5Node,
      afterC5Path,
      root,
    );
    const moves = segments.filter((s) => s.type === "move");
    expect(moves.map((m) => ({ text: m.text, path: m.targetPath }))).toEqual([
      { text: "1...e5", path: [0, 1] },
      { text: "2.Nf3", path: [0, 1, 0] },
      { text: "Nc6", path: [0, 1, 0, 0] },
    ]);
  });

  test("backward ancestor mention does not hijack forward moves in a sideline and leaf Markdown links work", () => {
    const store = createTreeStore();
    // Mainline: 1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 Nf6
    playMoves(store, ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6"]);
    // Sideline from 2...Nc6 (path [0, 0, 0, 0]): 3.Bc4 Nf6
    playMoves(store, ["Bc4", "Nf6"], [0, 0, 0, 0]);

    const root = store.getState().root;
    const afterBc4Path = [0, 0, 0, 0, 1];
    const afterBc4Node = getNodeAtPath(root, afterBc4Path);

    // Mentions ancestor 1...e5, then forward 3...Nf6 — must link 3...Nf6 inside the Bc4 sideline, NOT the Bb5 mainline!
    const segments = resolveCommentMoveSegments(
      "After 1...e5, Black develops with 3...Nf6.",
      afterBc4Node,
      afterBc4Path,
      root,
    );
    const moves = segments.filter((s) => s.type === "move");
    expect(moves).toEqual([
      {
        type: "move",
        text: "1...e5",
        san: "e5",
        targetPath: [0, 0],
        halfMoves: 2,
      },
      {
        type: "move",
        text: "3...Nf6",
        san: "Nf6",
        targetPath: [0, 0, 0, 0, 1, 0],
        halfMoves: 6,
      },
    ]);

    // Leaf node Markdown comment links backward ancestor move cleanly
    const leafPath = [0, 0, 0, 0, 1, 0];
    const leafHtml = renderMarkdownWithMoves("**Takeaway:** 3.Bc4 sets up the Italian.", root, leafPath);
    expect(leafHtml).toContain('data-move-path="0,0,0,0,1"');
    expect(leafHtml).toContain('data-move-label="3.Bc4"');
  });
});
