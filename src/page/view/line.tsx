import { Link } from "@tanstack/react-router";
import { useData } from "@tinkered/react";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import type { LineView } from "@/page/contract";
import { type Block, blocks, type Drawn } from "@/page/hand";
import type { Tokens } from "@/thread/shapes";

import { DrawnWords } from "./drawn";
import { Copy, Kept, Time, Words } from "./parts";

// How each kind of line looks.

/** The way to another thread. */
export function ToThread({ id, children = id }: { id: string; children?: ReactNode }) {
  return (
    <Link to="/t/$thread" params={{ thread: id }}>
      {children}
    </Link>
  );
}

/** A small remark that you can skip. */
function Note({ children }: { children: ReactNode }) {
  return <p className="note">{children}</p>;
}

const short = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** What a run read and wrote. */
function Used({ tokens: { fresh, written, cached, out, size } }: { tokens: Tokens }) {
  return (
    <Note>
      Context {short.format(size)} tokens · new {short.format(fresh + written)} · from the cache{" "}
      {short.format(cached)} · written {short.format(out)}
    </Note>
  );
}

/** The check of a task. What it wrote is there when it is not as it should be. */
function Checked({ when, passed, run, text }: Extract<LineView["body"], { kind: "checked" }>) {
  const says = `The check ${passed ? "passes" : "fails"} ${when} the work`;
  if (passed === (when === "after")) {
    return (
      <Note>
        {says}: <code>{run}</code>
      </Note>
    );
  }
  return (
    <div className="bad">
      <p>
        {says}: <code>{run}</code>
      </p>
      {text ? <pre>{text}</pre> : null}
    </div>
  );
}

function Steps({ steps }: { steps: Extract<Block, { kind: "steps" }>["steps"] }) {
  const last = steps.at(-1);
  return (
    <details className="steps">
      <summary>
        <ChevronRight aria-hidden="true" />
        {steps.length === 1 ? "1 step" : `${steps.length} steps`}
        <span>
          {last?.name} {last?.input}
        </span>
      </summary>
      <ol>
        {steps.map(({ n, by, name, input, end }) => (
          <li key={n}>
            {by ? <i>{by} </i> : null}
            <b>{name}</b> {input} <small>{end}</small>
          </li>
        ))}
      </ol>
    </details>
  );
}

const ENDS = {
  done: "Done",
  stopped: "Stopped",
  skipped: "Skipped",
  timeout: "Time over",
} as const;

type Ended = Extract<LineView["body"], { kind: "close" }>;

type Ran = Extract<LineView["body"], { kind: "run" }>;

/** What runs, and who pays. A backup is a thing that you must know. */
function Run({ body }: { body: Ran }) {
  const { agent, version, model, host, account, instead } = body;
  const why = { ended: "does not take calls any more", full: "is full" };
  return (
    <>
      {instead ? (
        <p className="bad">
          The account "{instead.account}" {why[instead.why]}. Now "{account}" pays.
        </p>
      ) : null}
      <Note>{[agent, version, model, host, account].filter(Boolean).join(" · ")}</Note>
    </>
  );
}

/** The end of a task, with its result. */
function End({
  line: { at, thread },
  body: { end, text },
  drawn,
}: {
  line: LineView;
  body: Ended;
  drawn?: Drawn | undefined;
}) {
  // It never began, so it is not the end of what you see above.
  if (end === "dropped") return <Note>A task that waited was dropped.</Note>;

  return (
    <div className="close">
      {drawn ? <DrawnWords thread={thread} drawn={drawn} /> : null}
      <footer>
        <small>
          {ENDS[end]} · <Time at={at} />
        </small>
        {text ? <Copy text={text} /> : null}
      </footer>
    </div>
  );
}

type Given = Extract<LineView["body"], { kind: "task" }>["task"];

function Task({
  task: { results, text, check, by, other, files = [], at },
  thread,
}: {
  task: Given;
  thread: string;
}) {
  if (results) return <Note>The results of {results.join(", ")}</Note>;
  return (
    <div className="task">
      <p>{text}</p>
      {check ? (
        <p>
          Done when this passes: <code>{check.run}</code>
        </p>
      ) : null}
      {files.length ? (
        <p className="added">
          {files.map(({ name, save }) => (
            <Kept key={save} from={{ thread, save }} path={name}>
              {name}
            </Kept>
          ))}
        </p>
      ) : null}
      <small>
        {other ? `The agent of ${by}` : by} · <Time at={at} />
      </small>
    </div>
  );
}

function Line({ line, drawn }: { line: LineView; drawn?: Drawn | undefined }) {
  const { at, thread, body } = line;
  switch (body.kind) {
    case "task":
      return <Task task={body.task} thread={thread} />;
    case "run":
      return <Run body={body} />;
    case "session":
      return null;
    case "text":
      return (
        <div className="text">{drawn ? <DrawnWords thread={thread} drawn={drawn} /> : null}</div>
      );
    case "did":
      return <Steps steps={[{ n: 0, ...body }]} />;
    case "work":
      return (
        <Note>
          {body.name} {body.what} · {body.state}
        </Note>
      );
    case "used":
      return <Used tokens={body} />;
    case "summary":
      return <Note>Its context got too long. It goes on with a summary.</Note>;
    case "full":
      return (
        <Note>
          Its session is full: {body.size} tokens, and its preset permits {body.most}. The next turn
          starts a fresh one.
        </Note>
      );
    case "handoff":
      return <Note>Goes on in a fresh session. Next: {body.next}</Note>;
    case "lacks":
      return <p className="bad">Its folder has no skill {body.skills.join(", ")}</p>;
    case "saved":
      return body.left.length ? <Note>Saved, without {body.left.join(", ")}</Note> : null;
    case "unsaved":
      return <p className="bad">The files are not saved. {body.why}</p>;
    case "joined":
      return body.both.length ? (
        <p className="bad">Both threads changed {body.both.join(", ")}</p>
      ) : (
        <Note>
          From {body.from}: {body.files.join(", ") || "nothing new"}
        </Note>
      );
    case "takes":
      return <Note>Takes the files of {body.from}</Note>;
    case "changed":
      return (
        <p className="bad">
          Its role may not change files, and it changed {body.files.join(", ")}{" "}
          <small>try {body.tries}</small>
        </p>
      );
    case "checked":
      return <Checked {...body} />;
    case "moved":
      return (
        <Note>
          From {body.from} to {body.to}, with its last save.
          {body.lost ? " The work after it is only on the old machine." : ""}
        </Note>
      );
    case "shared":
      return (
        <ul className="shared">
          {body.threads.map(({ id, agent, role, text }) => (
            <li key={id}>
              <ToThread id={id} /> <small>{role ? `${role} · ${agent}` : agent}</small>
              <p>{text}</p>
            </li>
          ))}
        </ul>
      );
    case "back":
      return (
        <Note>
          <ToThread id={body.thread} /> · {body.end.how}
        </Note>
      );
    case "wanted":
      return (
        <Note>
          {body.name} {body.input}
        </Note>
      );
    case "outcome":
      return body.end === "done" ? <Note>{body.text}</Note> : <p className="bad">{body.text}</p>;
    case "question":
      return (
        <div className="asked">
          <Words text={body.question.ask} />
        </div>
      );
    case "answer":
      return (
        <div className="task">
          <p>{body.value}</p>
          <small>
            {body.by} · <Time at={at} />
          </small>
        </div>
      );
    case "fault":
      return (
        <p className="bad">
          {body.why} <small>try {body.tries}</small>
        </p>
      );
    case "close":
      return <End line={line} body={body} drawn={drawn} />;
  }
}

/** One page of a thread. */
export function Lines({ thread, page }: { thread: string; page: number }) {
  const all = useData(blocks({ thread, page }));
  return (
    <>
      {all.map((block) =>
        block.kind === "steps" ? (
          <Steps key={block.n} steps={block.steps} />
        ) : (
          <Line key={block.n} line={block.line} drawn={block.drawn} />
        ),
      )}
    </>
  );
}
