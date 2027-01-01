import { useData, useRun } from "@tinkered/react";
import { ArrowUp, Check, Copy as Two } from "lucide-react";
import { Markdown } from "markdown-to-jsx/react";
import type { ComponentProps, ReactNode } from "react";

import { api } from "@/page/contract";
import { hand } from "@/page/hand";
import type { Tap } from "@/thread/said";

// The small parts that more than one screen uses.

/** Its red point is the one thing in red that does not wait for you. */
export function Logo() {
  return (
    <h1 className="logo">
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <path d="M4 7.5h24M16 7.5v18" />
        <circle cx="25" cy="24" r="3.3" />
      </svg>
      Turnyard
    </h1>
  );
}

/** Sends what you wrote. */
export function Go({ name, disabled }: { name: string; disabled: boolean }) {
  return (
    <button className="go" aria-label={name} disabled={disabled}>
      <ArrowUp aria-hidden="true" />
    </button>
  );
}

export function Time({ at }: { at: number }) {
  const when = new Date(at);
  const today = when.toDateString() === new Date().toDateString();
  return (
    <time dateTime={when.toISOString()}>
      {today
        ? when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : when.toLocaleDateString([], { day: "numeric", month: "short" })}
    </time>
  );
}

/** Why something did not happen. */
export function Why({ said, error }: { said?: { kind: string; why?: string }; error?: unknown }) {
  if (said?.why) return <p role="alert">{said.why}</p>;
  if (error) return <p role="alert">No answer from the server. Try again: it counts once.</p>;
  return null;
}

function Mark({ copied }: { copied: boolean }) {
  return (
    <>
      {copied ? <Check aria-hidden="true" /> : <Two aria-hidden="true" />}
      {copied ? "Copied" : "Copy"}
    </>
  );
}

export function Copy({ text }: { text: string }) {
  const copy = useRun(hand.copy);
  return (
    <button className="quiet" type="button" onClick={() => copy.run({ input: { text } })}>
      <Mark copied={copy.status === "success"} />
    </button>
  );
}

/** One tap that says something to a thread. */
export function Say({ thread, tap, ...rest }: SayProps) {
  const tell = useRun(api["thread.tell"]);
  return (
    <>
      <button
        type="button"
        disabled={tell.isPending}
        onClick={() => tell.run({ input: { thread, tap } })}
        {...rest}
      />
      <Why said={tell.data} error={tell.error} />
    </>
  );
}

type SayProps = ComponentProps<"button"> & {
  readonly thread: string;
  readonly tap: Tap;
};

function Code({ children }: { children?: ReactNode }) {
  const copy = useRun(hand.copy);
  return (
    <div className="code">
      <pre tabIndex={0}>{children}</pre>
      <button
        className="quiet"
        type="button"
        onClick={({ currentTarget }) =>
          copy.run({
            input: { text: currentTarget.parentElement?.querySelector("pre")?.textContent ?? "" },
          })
        }
      >
        <Mark copied={copy.status === "success"} />
      </button>
    </div>
  );
}

function Out({ href, children }: { href?: string; children?: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer external">
      {children}
    </a>
  );
}

/** A picture from the words of an agent is only a link: to load it would tell another server. */
function Picture({ src, alt }: { src?: string; alt?: string }) {
  return <Out href={src}>{alt || "picture"}</Out>;
}

function Table({ children }: { children?: ReactNode }) {
  return (
    <div className="wide" tabIndex={0}>
      <table>{children}</table>
    </div>
  );
}

const options = {
  disableParsingRawHTML: true,
  forceBlock: true,
  overrides: { a: Out, img: Picture, pre: Code, table: Table },
};

/** The words of an agent: text, lists, tables, code. No code of an agent runs here. */
export function Words({ text }: { text: string }) {
  return (
    <div className="words">
      <Markdown options={options}>{text}</Markdown>
    </div>
  );
}

/** Where you write. The words stay on this phone until the server has them. */
export function Write({
  to,
  label,
  children,
  busy,
}: {
  to: string;
  label: string;
  children: ReactNode;
  busy: boolean;
}) {
  const draft = useData(hand.drafts.of({ for: to }));
  const change = useRun(hand.change);
  return (
    <div className="box">
      <textarea
        aria-label={label}
        placeholder={label}
        rows={1}
        value={draft?.text ?? ""}
        readOnly={busy}
        onChange={(event) => change.run({ input: { for: to, text: event.target.value } })}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
          event.currentTarget.form?.requestSubmit();
        }}
      />
      {children}
    </div>
  );
}
