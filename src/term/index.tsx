/** @jsxImportSource @opentui/react */
import type { SyntaxStyle } from "@opentui/core";
import { useBlur, useKeyboard, useSelectionHandler, useTerminalDimensions } from "@opentui/react";
import { useData, useRun } from "@tinkered/react";

import { hand, link } from "@/page/hand";
import { told } from "@/page/told";
import { HOME } from "@/screens/shapes";

import { List } from "./list";
import { Bad, Note, Paint } from "./parts";
import { seat } from "./seat";
import { Thread } from "./thread";
import { wall } from "./wall";

// The terminal app. A narrow terminal shows the list or one thread, and a wide one shows both.

/** From here on, both fit. */
const WIDE = 100;

/** The keys that work everywhere. */
function Keys() {
  const back = useRun(seat.back);
  const toggle = useRun(seat.toggle);
  const here = useRun(told.here);
  const away = useRun(told.away);
  const copy = useRun(hand.copy);
  const home = useRun(wall.home);
  const [at, screen] = useData([seat.at, wall.screen]);

  useKeyboard(({ name, ctrl }) => {
    here.run();
    if (at === null) return name === "escape" ? home.run() : undefined;
    if (name === "escape") back.run();
    if (ctrl && name === "p") toggle.run();
  });
  // You look at another window, so your phone can ring.
  useBlur(() => away.run());
  useSelectionHandler((picked) => {
    const text = picked.getSelectedText();
    if (text && !picked.isDragging) copy.run({ input: { text } });
  });

  return (
    <Note>
      {at === null
        ? `enter open · ${screen === HOME ? "" : "esc first screen · "}ctrl+c quit`
        : "enter send · ctrl+j line · ctrl+p do · esc back · ctrl+c quit"}
    </Note>
  );
}

function Frame() {
  const { width } = useTerminalDimensions();
  const at = useData(seat.at);
  const wide = width >= WIDE;
  return (
    <box flexDirection="row" flexGrow={1} flexBasis={0} gap={2}>
      {wide || at === null ? (
        <box width={wide ? 36 : "100%"} flexShrink={0}>
          <List focused={at === null} />
        </box>
      ) : null}
      {at === null ? null : <Thread key={at} thread={at} />}
    </box>
  );
}

export function App({ paint }: { paint: SyntaxStyle }) {
  const state = useData(link({}));
  return (
    <Paint value={paint}>
      <box flexDirection="column" width="100%" height="100%" paddingX={1}>
        {state === "signed out" ? <Bad>The server does not know this key.</Bad> : null}
        {state === "down" ? <Bad>No connection. What you see can be old.</Bad> : null}
        <Frame />
        <Keys />
      </box>
    </Paint>
  );
}
