/** @jsxImportSource @opentui/react */
import { RGBA, type SyntaxStyle } from "@opentui/core";
import { createContext, type ReactNode, useContext } from "react";

// The small parts of the terminal app. The text has the colors of your terminal, so it fits a light one
// and a dark one.

export const ink = {
  text: RGBA.defaultForeground(),
  ground: RGBA.defaultBackground(),
  quiet: RGBA.fromHex("#8a8a8a"),
  red: RGBA.fromHex("#d3382f"),
  /** The line with the mark. */
  mark: RGBA.fromHex("#d3382f"),
  onMark: RGBA.fromHex("#ffffff"),
} as const;

/** How the words of an agent look. The renderer makes it once. */
export const Paint = createContext<SyntaxStyle | null>(null);

/** The words of an agent: text, lists, tables, code. */
export function Words({ children, grows = false }: { children: string; grows?: boolean }) {
  const paint = useContext(Paint);
  return paint ? (
    <markdown content={children} syntaxStyle={paint} fg={ink.text} streaming={grows} />
  ) : null;
}

/** A small remark that you can skip. */
export function Note({ children }: { children: ReactNode }) {
  return <text fg={ink.quiet}>{children}</text>;
}

/** What is wrong, and what you can do. You see all of it, also when it is longer than the line. */
export function Bad({ children }: { children: ReactNode }) {
  return (
    <text fg={ink.red} flexShrink={0} wrapMode="word">
      {children}
    </text>
  );
}

/** The colors of each list that you pick from. */
export const picks = {
  backgroundColor: ink.ground,
  focusedBackgroundColor: ink.ground,
  textColor: ink.text,
  focusedTextColor: ink.text,
  descriptionColor: ink.quiet,
  selectedBackgroundColor: ink.mark,
  selectedTextColor: ink.onMark,
  selectedDescriptionColor: ink.onMark,
} as const;

/** The looks of Markdown and code: weight more than color. */
export const paints = {
  "markup.heading": { bold: true },
  "markup.strong": { bold: true },
  "markup.italic": { italic: true },
  "markup.raw": { fg: ink.quiet },
  "markup.link": { underline: true },
  comment: { fg: ink.quiet },
  string: { fg: ink.quiet },
  keyword: { bold: true },
};
