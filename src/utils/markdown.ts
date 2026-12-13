import type { Options as MarkdownOptions } from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema, type Options as SanitizeSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

// Markdown/GFM/LaTeX/HTML/tiptap syntax; chess notation like "Qh5+" or "1...e5" mid-text stays plain
const MARKDOWN_SYNTAX =
  /[*_`[\]<&\\~$]|\+\+|[a-z][a-z0-9+.-]*:\/\/|www\.|@|^\s*([-+>#]|\d+[.)])|^\s{4}|\n/i;

// Text that Markdown would render unchanged, so it can skip the slow parser
export function isPlainText(text: string): boolean {
  return !MARKDOWN_SYNTAX.test(text);
}

// Comments come from PGN files and databases the user didn't write, so raw HTML in them
// is sanitized (GitHub's allowlist: no scripts, event handlers, iframes or javascript: URLs).
// <u> is added back because the tiptap editor stores underline as ++text++ -> <u>.
// Math class names from remark-math are allowlisted so rehype-katex can safely render them
// after raw HTML has already been sanitized.
export const commentSanitizeSchema: SanitizeSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), "u"],
  attributes: {
    ...defaultSchema.attributes,
    code: [
      ...(defaultSchema.attributes?.code ?? []),
      ["className", "language-math", "math-inline", "math-display"],
    ],
    span: [...(defaultSchema.attributes?.span ?? []), ["className", "math", "math-inline"]],
    div: [...(defaultSchema.attributes?.div ?? []), ["className", "math", "math-display"]],
  },
};

export const commentRemarkPlugins: NonNullable<MarkdownOptions["remarkPlugins"]> = [
  remarkGfm,
  remarkMath,
];

export const commentRehypePlugins: NonNullable<MarkdownOptions["rehypePlugins"]> = [
  rehypeRaw,
  [rehypeSanitize, commentSanitizeSchema],
  [rehypeKatex, { strict: false, trust: false, maxSize: 10, maxExpand: 100 }],
];
