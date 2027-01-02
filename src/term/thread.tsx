/** @jsxImportSource @opentui/react */
import type { ScrollBoxRenderable, TextareaRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useData, useRun } from "@tinkered/react";
import { useCallback, useRef } from "react";

import { board, type ThreadView } from "@/page/contract";
import { hand, pages } from "@/page/hand";
import { NEW } from "@/secrets/shapes";

import { Bad, ink, Note, picks, Words } from "./parts";
import { choices, fresh, head, type Row, rows, seat, type Target, target } from "./seat";

// One thread: its lines, what it asks you, and the box where you write.

/** What you said. */
function Mine({ children }: { children: string }) {
  return (
    <box border={["left"]} borderColor={ink.red} paddingLeft={1}>
      <text fg={ink.text}>{children}</text>
    </box>
  );
}

const LOOKS = { words: Words, mine: Mine, note: Note, bad: Bad };

function Said({ row: { look, text, end } }: { row: Row }) {
  const Look = LOOKS[look];
  return (
    <box flexDirection="column" marginBottom={1} flexShrink={0}>
      {text ? <Look>{text}</Look> : null}
      {end ? <Note>- {end}</Note> : null}
    </box>
  );
}

function Lines({ thread, page }: { thread: string; page: number }) {
  const all = useData(rows({ thread, page }));
  return (
    <>
      {all.map((row) => (
        <Said key={row.n} row={row} />
      ))}
    </>
  );
}

/** What comes now: the words that grow, or what the agent does before them. */
function Grows({ thread, runs }: { thread: string; runs: boolean }) {
  const { text, now } = useData(board.grows.of({ thread })) ?? { text: "", now: "" };
  return (
    <>
      {text ? <Words grows>{text}</Words> : null}
      {runs && (now || !text) ? <Note>{now || "Works"} ...</Note> : null}
    </>
  );
}

/** The lines. New ones stay in view, until you go up. */
function Story({ thread, runs }: { thread: string; runs: boolean }) {
  const { all } = useData(pages({ thread }));
  const box = useRef<ScrollBoxRenderable>(null);
  useKeyboard(({ name }) => {
    const step = { pageup: -0.5, pagedown: 0.5 }[name];
    if (step !== undefined) box.current?.scrollBy(step, "viewport");
  });
  return (
    <scrollbox ref={box} flexGrow={1} stickyScroll stickyStart="bottom">
      {all.map((page) => (
        <Lines key={page} thread={thread} page={page} />
      ))}
      <Grows thread={thread} runs={runs} />
    </scrollbox>
  );
}

const OWN = "In your own words";

type Asked = NonNullable<ThreadView["question"]>;

/** You give a secret before you say yes. This app has no closed field. */
function First({ question }: { question: Asked }) {
  if (question.about !== "may" || question.call.name !== NEW) return null;
  const text = `First give it on the page, or in another terminal: turnyard secret ${question.call.input} --host <name> --project <name>`;
  return <Note>{text}</Note>;
}

/** What it asks you, with the choices. */
function Ask({ thread, question }: { thread: string; question: Asked }) {
  const { id, ask, about } = question;
  const own = useData(seat.own);
  const menu = useData(seat.menu);
  const say = useRun(seat.say);
  const speak = useRun(seat.speak);

  const note = about === "may" || about === "happened" ? question.call.note : undefined;
  const values = [...question.choices, ...(about === "agent" ? [OWN] : [])];
  return (
    <box flexDirection="column" border borderColor={ink.red} paddingX={1} flexShrink={0}>
      <Words>{ask}</Words>
      {note ? <Note>{note}</Note> : null}
      <First question={question} />
      {question.choices.length && !own ? (
        <select
          {...picks}
          focused={!menu}
          height={Math.min(values.length, 8)}
          showDescription={false}
          options={values.map((name) => ({ name, description: "", value: name }))}
          onSelect={(_, option) => {
            if (option?.name === OWN && about === "agent") return speak.run();
            const tap = { kind: "answer", question: id, value: option?.name ?? "" } as const;
            return say.run({ input: { thread, tap } });
          }}
        />
      ) : null}
    </box>
  );
}

const KEYS = [
  { name: "return", action: "submit" },
  { name: "return", shift: true, action: "newline" },
  { name: "return", meta: true, action: "newline" },
  { name: "j", ctrl: true, action: "newline" },
  { name: "linefeed", action: "newline" },
] as const;

/** Where you write. The words stay here until the server has them. */
function Box({ thread, to }: { thread: string; to: Target }) {
  const draft = useData(hand.drafts.of({ for: to.for }));
  const menu = useData(seat.menu);
  const change = useRun(hand.change);
  const submit = useRun(seat.submit);
  const box = useRef<TextareaRenderable>(null);
  // The words that wait here are in the box at once, so you go on after them.
  const put = useCallback((one: TextareaRenderable | null) => {
    box.current = one;
    one?.gotoBufferEnd();
  }, []);

  return (
    <box border borderColor={ink.quiet} paddingX={1} flexShrink={0}>
      <textarea
        ref={put}
        focused={!menu}
        minHeight={1}
        maxHeight={8}
        initialValue={draft?.text ?? ""}
        placeholder={to.label}
        placeholderColor={ink.quiet}
        textColor={ink.text}
        focusedTextColor={ink.text}
        backgroundColor={ink.ground}
        focusedBackgroundColor={ink.ground}
        keyBindings={[...KEYS]}
        onContentChange={() =>
          change.run({ input: { for: to.for, text: box.current?.plainText ?? "" } })
        }
        onSubmit={() => submit.run({ input: { thread, to } })}
      />
    </box>
  );
}

/** All that you can do here. */
function Menu({ thread }: { thread: string }) {
  const all = useData(choices({ thread }));
  const act = useRun(seat.act);
  return (
    <box border borderColor={ink.text} title=" What to do " flexShrink={0}>
      <select
        // Other things to do start at the first one again.
        key={all[0]?.name}
        {...picks}
        focused
        height={Math.min(all.length * 2, 12)}
        showScrollIndicator
        options={all.map(({ name, note }) => ({ name, description: note }))}
        onSelect={(i) => {
          const one = all[i];
          if (one) act.run({ input: { thread, act: one.act } });
        }}
      />
    </box>
  );
}

function Head({ thread }: { thread: string }) {
  const { title, note } = useData(head({ thread }));
  return (
    <box flexDirection="column" flexShrink={0} marginBottom={1}>
      <text fg={ink.text}>
        <strong>{title}</strong>
      </text>
      <Note>{note}</Note>
    </box>
  );
}

/** How a new thread will start. */
function Fresh() {
  const { words, ready } = useData(fresh) ?? { words: "", ready: true };

  return (
    <box flexGrow={1}>
      <Note>
        {words}. Press ctrl+p to {ready ? "change it" : "select one"}.
      </Note>
    </box>
  );
}

/** What you can do now: the menu, or the box with the words. */
function Hands({ thread }: { thread: string }) {
  const to = useData(target({ thread }));
  const [menu, round, why] = useData([seat.menu, seat.round, seat.why]);
  return (
    <>
      {why ? <Bad>{why}</Bad> : null}
      {menu ? <Menu thread={thread} /> : null}
      {to && !menu ? <Box key={`${to.for} ${round}`} thread={thread} to={to} /> : null}
    </>
  );
}

/** A thread that is there, or a new one. */
function One({ thread, state }: { thread: string; state: ThreadView | undefined }) {
  const question = state?.question;
  return (
    <box flexDirection="column" flexGrow={1} flexBasis={0}>
      <Head thread={thread} />
      {thread ? <Story thread={thread} runs={state?.state === "runs"} /> : <Fresh />}
      {question ? <Ask key={question.id} thread={thread} question={question} /> : null}
      <Hands thread={thread} />
    </box>
  );
}

export function Thread({ thread }: { thread: string }) {
  const read = board.threads.of({ id: thread });
  const [state, status] = useData([read, board.status(read)]);
  const gone = thread !== "" && !state && status?.status === "ready";
  return gone ? <Bad>There is no thread "{thread}".</Bad> : <One thread={thread} state={state} />;
}
