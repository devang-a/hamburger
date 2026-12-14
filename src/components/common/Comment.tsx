import { Typography } from "@mantine/core";
import { Fragment, memo, useCallback, useContext, useMemo } from "react";
import Markdown from "react-markdown";
import { useStore } from "zustand";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import type { TreeStore } from "@/state/store/tree";
import {
  COMMENT_MOVE_LABEL_ATTR,
  COMMENT_MOVE_PATH_ATTR,
  createCommentMovesRehypePlugin,
  parseCommentMovePath,
  resolveCommentMoveSegments,
} from "@/utils/commentMoves";
import "katex/dist/katex.min.css";
import { commentRehypePlugins, commentRemarkPlugins, isPlainText } from "@/utils/markdown";
import { getNodeAtPath, type TreeNode } from "@/utils/treeReducer";
import styles from "./Comment.module.css";

function normalizeTiptapMarkdown(comment: string) {
  return comment.replace(/\+\+([\s\S]+?)\+\+/g, "<u>$1</u>");
}

export interface CommentProps {
  comment: string;
  node?: TreeNode;
  path?: number[];
  onJumpToPath?: (targetPath: number[]) => void;
}

const EMPTY_PATH: number[] = [];

function CommentContent({
  comment,
  node,
  getRootNode,
  rootHasChildren = false,
  siblingVersion = 0,
  path = EMPTY_PATH,
  onJumpToPath,
}: {
  comment: string;
  node?: TreeNode;
  getRootNode?: () => TreeNode;
  rootHasChildren?: boolean;
  siblingVersion?: number;
  path?: number[];
  onJumpToPath?: (targetPath: number[]) => void;
}) {
  const plainText = isPlainText(comment);
  const canLinkMoves = Boolean(
    node && onJumpToPath && (node.children.length > 0 || rootHasChildren),
  );
  const pathKey = path.join(",");

  const plainSegments = useMemo(() => {
    if (!plainText) return null;
    const trimmed = comment.trim();
    if (!canLinkMoves || !node) return null;
    const rootNode = getRootNode?.();
    const segments = resolveCommentMoveSegments(trimmed, node, path, rootNode);
    return segments.some((seg) => seg.type === "move") ? segments : null;
  }, [plainText, comment, canLinkMoves, node, getRootNode, siblingVersion, pathKey]);

  const rehypePlugins = useMemo(() => {
    if (plainText || !canLinkMoves || !node) {
      return commentRehypePlugins;
    }
    const rootNode = getRootNode?.();
    return [...commentRehypePlugins, createCommentMovesRehypePlugin(node, path, rootNode)];
  }, [plainText, canLinkMoves, node, getRootNode, siblingVersion, pathKey]);

  // Big repertoires have thousands of comments, most of them without any formatting
  if (plainText) {
    if (plainSegments && onJumpToPath) {
      return (
        <Typography pl={0} mx={4} style={{ display: "inline" }}>
          <span>
            {plainSegments.map((seg, idx) =>
              seg.type === "text" ? (
                <Fragment key={idx}>{seg.text}</Fragment>
              ) : (
                <button
                  key={`${idx}-${seg.targetPath.join(",")}`}
                  type="button"
                  className={styles.moveLink}
                  title={`Jump to ${seg.text}`}
                  aria-label={`Jump to ${seg.text}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onJumpToPath(seg.targetPath);
                  }}
                >
                  {seg.text}
                </button>
              ),
            )}
          </span>
        </Typography>
      );
    }

    return (
      <Typography pl={0} mx={4} style={{ display: "inline" }}>
        <span>{comment.trim()}</span>
      </Typography>
    );
  }

  const normalizedComment = normalizeTiptapMarkdown(comment);
  const multipleLine = normalizedComment.split("\n").filter((v) => v.trim() !== "").length > 1;

  return (
    <Typography
      pl={0}
      mx={4}
      className={styles.commentBody}
      style={{
        display: multipleLine ? "block" : "inline",
      }}
    >
      <Markdown
        remarkPlugins={commentRemarkPlugins}
        components={{
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
          p: ({ node: _node, ...props }) => (multipleLine ? <p {...props} /> : <span {...props} />),
          button: ({ node: _node, children, ...props }) => {
            const rawProps = props as Record<string, unknown>;
            const rawPath =
              typeof rawProps[COMMENT_MOVE_PATH_ATTR] === "string"
                ? (rawProps[COMMENT_MOVE_PATH_ATTR] as string)
                : undefined;
            const parsedPath = parseCommentMovePath(rawPath);
            if (!parsedPath || !onJumpToPath) {
              return <>{children}</>;
            }
            const label =
              typeof rawProps[COMMENT_MOVE_LABEL_ATTR] === "string"
                ? (rawProps[COMMENT_MOVE_LABEL_ATTR] as string)
                : "";
            return (
              <button
                type="button"
                className={styles.moveLink}
                title={label ? `Jump to ${label}` : undefined}
                aria-label={label ? `Jump to ${label}` : undefined}
                onClick={(event) => {
                  event.stopPropagation();
                  onJumpToPath(parsedPath);
                }}
              >
                {children}
              </button>
            );
          },
        }}
        rehypePlugins={rehypePlugins}
      >
        {normalizedComment}
      </Markdown>
    </Typography>
  );
}

function StoreBackedComment({
  comment,
  node,
  path,
  onJumpToPath,
  store,
}: {
  comment: string;
  node?: TreeNode;
  path?: number[];
  onJumpToPath?: (targetPath: number[]) => void;
  store: TreeStore;
}) {
  const storePosition = useStore(store, (s) => (path ? EMPTY_PATH : s.position));
  const resolvedPath = path ?? storePosition;
  const resolvedNode = useStore(store, (s) => node ?? getNodeAtPath(s.root, resolvedPath));
  const rootHasChildren = useStore(store, (s) => s.root.children.length > 0);
  const siblingVersion = useStore(store, (s) =>
    resolvedPath.length > 0
      ? (getNodeAtPath(s.root, resolvedPath.slice(0, -1))?.children.length ?? 0)
      : s.root.children.length,
  );
  const goToMove = useStore(store, (s) => s.goToMove);
  const getRootNode = useCallback(() => store.getState().root, [store]);

  return (
    <CommentContent
      comment={comment}
      node={resolvedNode}
      getRootNode={getRootNode}
      rootHasChildren={rootHasChildren}
      siblingVersion={siblingVersion}
      path={resolvedPath}
      onJumpToPath={onJumpToPath ?? goToMove}
    />
  );
}

function Comment({ comment, node, path, onJumpToPath }: CommentProps) {
  const store = useContext(TreeStateContext);

  if (store) {
    return (
      <StoreBackedComment
        comment={comment}
        node={node}
        path={path}
        onJumpToPath={onJumpToPath}
        store={store}
      />
    );
  }

  return <CommentContent comment={comment} node={node} path={path} onJumpToPath={onJumpToPath} />;
}

export default memo(Comment);
