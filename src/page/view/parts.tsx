import { Link } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { ArrowUp, Check, Clock, Copy as Two, Paperclip, X } from "lucide-react";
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

export function Time({ at, whole }: { at: number; whole?: boolean }) {
  const when = new Date(at);
  const today = when.toDateString() === new Date().toDateString();
  if (whole && !today) {
    const text = when.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    return <time dateTime={when.toISOString()}>{text}</time>;
  }
  return (
    <time dateTime={when.toISOString()}>
      {today
        ? when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : when.toLocaleDateString([], { day: "numeric", month: "short" })}
    </time>
  );
}

/** Why something did not happen. With a key in your words, you can still send them. */
export function Why({ said, error, anyway }: WhyProps) {
  if (said?.isKey && anyway) {
    return (
      <div role="alert">
        <p>{said.why}</p>
        <div className="ways">
          <Link to="/secrets">Put it into your secrets</Link>
          <button type="button" onClick={({ currentTarget }) => anyway(currentTarget.form)}>
            Send it anyway
          </button>
        </div>
      </div>
    );
  }
  if (said?.why) return <p role="alert">{said.why}</p>;
  if (error) return <p role="alert">No answer from the server. Try again: it counts once.</p>;
  return null;
}

type WhyProps = {
  readonly said?: { kind: string; why?: string; isKey?: true | undefined } | undefined;
  readonly error?: unknown;
  /** It gets the form that it is in. */
  readonly anyway?: (form: HTMLFormElement | null) => void;
};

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

const MARKS: Readonly<Record<string, string>> = { "+": "more", "-": "less", "@": "spot" };

/** A block with `diff` is a code change: you see what comes and what goes. */
function Lines({ className = "", children }: { className?: string; children?: ReactNode }) {
  if (!/\blang-(?:diff|patch)\b/.test(className) || typeof children !== "string") {
    return <code className={className}>{children}</code>;
  }
  return (
    <code className="change">
      {children.split("\n").map((line, i) => (
        <span key={i} className={/^(?:\+\+\+|---) /.test(line) ? "spot" : MARKS[line.charAt(0)]}>
          {line}
          {"\n"}
        </span>
      ))}
    </code>
  );
}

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

/** The save that has the files of some words. */
type From = { readonly thread: string; readonly save: string };

/** The way to a file that an agent named, as it was in this save. With `picture`, it shows. */
export function Kept({
  from,
  path,
  picture,
  children,
}: {
  from: From;
  path: string;
  picture?: string;
  children?: ReactNode;
}) {
  // Agents write the number of a line behind it, and the folder as they see it.
  const name = path.replace(/(?::\d+(?:[:-]\d+)*|#.*)$/, "").replace(/^(?:\/work\/|(?:\.\/)+)/, "");
  const query = new URLSearchParams({ thread: from.thread, path: name.replaceAll("%20", " ") });
  if (from.save) query.set("save", from.save);
  const address = `/files?${query}`;
  return (
    <a href={address} target="_blank" rel="noreferrer">
      {picture === undefined ? children : <img src={address} alt={picture} loading="lazy" />}
    </a>
  );
}

/** `https:`, `mailto:` and so on go out. Anything else is a file of the thread. */
const isOut = /^[a-z][a-z0-9+.-]*:/i;

function Out({
  href = "",
  from,
  children,
}: {
  href?: string;
  from?: From | undefined;
  children?: ReactNode;
}) {
  if (!isOut.test(href)) {
    return from ? (
      <Kept from={from} path={href}>
        {children}
      </Kept>
    ) : (
      <code>{children}</code>
    );
  }
  return (
    <a href={href} target="_blank" rel="noreferrer external">
      {children}
    </a>
  );
}

/** A picture of the thread shows. One from outside is only a link: to load it would tell another
 * server. */
function Picture({
  src = "",
  alt = "picture",
  from,
}: {
  src?: string;
  alt?: string;
  from?: From | undefined;
}) {
  if (isOut.test(src)) return <Out href={src}>{alt}</Out>;
  if (!from) return <small>{alt} (the picture comes when its files are saved)</small>;
  return <Kept from={from} path={src} picture={alt} />;
}

function Table({ children }: { children?: ReactNode }) {
  return (
    <div className="wide" tabIndex={0}>
      <table>{children}</table>
    </div>
  );
}

/** The words of an agent: text, lists, tables, code. No code of an agent runs here. */
export function Words({ text, from }: { text: string; from?: From | undefined }) {
  const options = {
    disableParsingRawHTML: true,
    forceBlock: true,
    overrides: {
      a: { component: Out, props: { from } },
      img: { component: Picture, props: { from } },
      pre: Code,
      code: Lines,
      table: Table,
    },
  };
  return (
    <div className="words">
      <Markdown options={options}>{text}</Markdown>
    </div>
  );
}

/** When it starts. Nothing here: now. */
export function When({ to }: { to: string }) {
  const draft = useData(hand.drafts.of({ for: to }));
  const change = useRun(hand.change);
  return (
    <label className="when">
      <Clock aria-hidden="true" />
      <input
        type="datetime-local"
        aria-label="It starts at"
        value={draft?.when ?? ""}
        onChange={(event) => change.run({ input: { for: to, when: event.target.value } })}
      />
    </label>
  );
}

/** Files and pictures for the next task. */
export function Files({ to }: { to: string }) {
  const attach = useRun(hand.attach);
  return (
    <label className="when">
      <Paperclip aria-hidden="true" />
      <input
        type="file"
        multiple
        aria-label="Add files"
        onChange={(event) => {
          attach.run({ input: { for: to, files: [...(event.target.files ?? [])] } });
          event.target.value = "";
        }}
      />
    </label>
  );
}

/** One thing that goes with the next task. A tap takes it away. */
function Chip({ name, children, drop }: { name: string; children: ReactNode; drop: () => void }) {
  return (
    <button className="quiet" type="button" aria-label={`Leave out ${name}`} onClick={drop}>
      <span>{children}</span>
      <X aria-hidden="true" />
    </button>
  );
}

/** What goes with the next task: its time, and its files. */
function Added({ to }: { to: string }) {
  const files = useData(hand.added.of({ for: to }))?.files ?? [];
  const when = useData(hand.drafts.of({ for: to }))?.when;
  const detach = useRun(hand.detach);
  const change = useRun(hand.change);
  if (!files.length && !when) return null;

  return (
    <p className="added">
      {when ? (
        <Chip name="the time" drop={() => change.run({ input: { for: to, when: "" } })}>
          Starts at <Time at={new Date(when).getTime()} whole />
        </Chip>
      ) : null}
      {files.map(({ name }, at) => (
        <Chip key={`${at} ${name}`} name={name} drop={() => detach.run({ input: { for: to, at } })}>
          {name}
        </Chip>
      ))}
    </p>
  );
}

/** Where you write. The words stay on this phone until the server has them. */
export function Write({
  to,
  label,
  first,
  children,
  busy,
}: {
  to: string;
  label: string;
  /** Above the words. */
  first?: ReactNode;
  children: ReactNode;
  busy: boolean;
}) {
  const draft = useData(hand.drafts.of({ for: to }));
  const change = useRun(hand.change);
  return (
    <div className="box">
      {first}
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
      <Added to={to} />
      {children}
    </div>
  );
}
