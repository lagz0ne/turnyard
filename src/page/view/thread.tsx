import { Link } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { ArrowLeft, ChevronRight, CircleQuestionMark, Ellipsis, Square } from "lucide-react";

import { chest } from "@/page/chest";
import { api, board, type ThreadView } from "@/page/contract";
import { groups, growing, hand, pages } from "@/page/hand";
import { endedBy } from "@/page/rack";
import { NEW, wishShape } from "@/secrets/shapes";

import { DrawnWords } from "./drawn";
import { Lines, ToThread } from "./line";
import { Files, Go, Say, Time, When, Why, Words, Write } from "./parts";
import { Closed } from "./secrets";

// One thread: its lines, what it asks you, what waits, and where you write.

type Asked = NonNullable<ThreadView["question"]>;

type Task = ThreadView["waiting"][number];

/** An answer in your own words. */
function Own({ thread, question: { id, choices } }: { thread: string; question: Asked }) {
  const tell = useRun(api["thread.tell"]);
  const clear = useRun(hand.clear);
  const to = `${thread} ${id}`;
  const value = useData(hand.drafts.of({ for: to }))?.text.trim();

  const say = async (anyway: boolean) => {
    if (!value) return;
    const tap = { kind: "answer", question: id, value } as const;
    const got = await tell.runAsync({ input: { thread, tap, anyway } }).catch(() => undefined);
    if (got?.kind === "done") clear.run({ input: { for: to } });
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void say(false);
      }}
    >
      <Write
        to={to}
        label={choices.length ? "Or your own words" : "Your answer"}
        busy={tell.isPending}
      >
        <Go name="Answer" disabled={tell.isPending || !value} />
      </Write>
      <Why said={tell.data} error={tell.error} anyway={() => void say(true)} />
    </form>
  );
}

/** An agent asks for a secret. You write it here, so it is not in the thread. */
function Give({ thread, question, call: { input: name, data = "" } }: GiveProps) {
  const give = useRun(chest.give);
  const wish = wishShape.safeParse(JSON.parse(data || "null"));
  if (!wish.success) return null;

  const { project, hosts } = wish.data;
  return (
    <form
      className="secret"
      onSubmit={(event) => {
        event.preventDefault();
        const given = new FormData(event.currentTarget);
        const text = String(given.get("text") ?? "");
        const places = { hosts: String(given.get("hosts") ?? ""), projects: [project] };
        give.run({ input: { thread, question, name, text, ...places } });
      }}
    >
      <Closed label={`The text of ${name}`} required={false} />
      <label>
        Addresses that it is for
        <input name="hosts" required defaultValue={hosts.join(" ")} spellCheck={false} />
      </label>
      <button disabled={give.isPending}>Keep it, and say yes</button>
      <Why said={give.data} error={give.error} />
    </form>
  );
}

type GiveProps = {
  readonly thread: string;
  readonly question: string;
  readonly call: Extract<Asked, { about: "may" }>["call"];
};

/** What you can answer with one tap. */
function Choices({ thread, question: { id, choices } }: { thread: string; question: Asked }) {
  if (!choices.length) return null;
  return (
    <div className="choices">
      {choices.map((value) => (
        <Say key={value} thread={thread} tap={{ kind: "answer", question: id, value }}>
          {value}
        </Say>
      ))}
    </div>
  );
}

/** How you answer. A new secret has a field of its own, which also says yes. */
function Answer({ thread, question }: { thread: string; question: Asked }) {
  if (question.about !== "may" || question.call.name !== NEW) {
    return <Choices thread={thread} question={question} />;
  }

  const choices = question.choices.filter((value) => value !== "yes");
  return (
    <>
      <Give thread={thread} question={question.id} call={question.call} />
      <Choices thread={thread} question={{ ...question, choices }} />
    </>
  );
}

/** A question holds the thread. So its answer is the largest thing here. */
function Ask({ thread, question }: { thread: string; question: Asked }) {
  const { ask, about } = question;
  const note = about === "may" || about === "happened" ? question.call.note : undefined;
  return (
    <section className="ask" aria-label="Question">
      <div className="asks">
        <CircleQuestionMark aria-hidden="true" />
        <Words text={ask} />
      </div>
      {note ? <pre tabIndex={0}>{note}</pre> : null}
      <Answer thread={thread} question={question} />
      {about === "agent" ? <Own thread={thread} question={question} /> : null}
    </section>
  );
}

/** Other words for a task that waits. */
function Change({ thread, task }: { thread: string; task: Task }) {
  const tell = useRun(api["thread.tell"]);
  const edit = useRun(hand.edit);

  const say = async (form: HTMLFormElement | null, anyway: boolean) => {
    const text = form && new FormData(form).get("text");
    if (typeof text !== "string" || !text.trim()) return;

    const tap = { kind: "edit", task: task.id, text: text.trim() } as const;
    const got = await tell.runAsync({ input: { thread, tap, anyway } }).catch(() => undefined);
    if (got?.kind === "done") edit.run({ input: { task: null } });
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void say(event.currentTarget, false);
      }}
    >
      <textarea name="text" aria-label="The words of this task" defaultValue={task.text} rows={2} />
      <div className="row">
        <button className="quiet" type="button" onClick={() => edit.run({ input: { task: null } })}>
          Cancel
        </button>
        <button disabled={tell.isPending}>Save</button>
      </div>
      <Why said={tell.data} error={tell.error} anyway={(form) => void say(form, true)} />
    </form>
  );
}

function Waiting({ thread, tasks }: { thread: string; tasks: readonly Task[] }) {
  const editing = useData(hand.editing);
  const edit = useRun(hand.edit);
  return (
    <details className="waiting">
      <summary>
        <ChevronRight aria-hidden="true" />
        {tasks.length === 1 ? "1 task waits" : `${tasks.length} tasks wait`}
        <span>{tasks[0]?.text}</span>
      </summary>
      <ol>
        {tasks.map((task, at) => (
          <li key={task.id}>
            {editing === task.id ? (
              <Change thread={thread} task={task} />
            ) : (
              <>
                <p>{task.text}</p>
                {task.notBefore === undefined ? null : (
                  <small>
                    {task.other ? "The agent wants this at " : "Starts at "}
                    <Time at={task.notBefore} whole />
                  </small>
                )}
                {task.files ? (
                  <small>With {task.files.map(({ name }) => name).join(", ")}</small>
                ) : null}
                <div className="row">
                  <button
                    className="quiet"
                    type="button"
                    onClick={() => edit.run({ input: { task: task.id } })}
                  >
                    Change
                  </button>
                  <Say className="quiet" thread={thread} tap={{ kind: "drop", task: task.id }}>
                    Drop
                  </Say>
                  {at > 0 ? (
                    <Say
                      className="quiet"
                      thread={thread}
                      tap={{ kind: "move", task: task.id, before: tasks[at - 1]?.id }}
                    >
                      Up
                    </Say>
                  ) : null}
                </div>
              </>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}

/** Who pays for this thread. The cost of a change is in the list, so you see it before you pick. */
function Pays({ state: { id: thread, project, agent, account } }: { state: ThreadView }) {
  const tell = useRun(api["thread.tell"]);
  const starts = useData(board.starts) ?? [];
  const mine = starts.find((one) => one.project === project && one.agent === agent);
  const accounts = mine?.accounts ?? [];
  if (accounts.length < 2) return <span>{agent}</span>;

  return (
    <span>
      <select
        aria-label="The account that pays"
        value={account ?? accounts[0]}
        disabled={tell.isPending}
        onChange={(event) =>
          tell.run({ input: { thread, tap: { kind: "use", account: event.target.value } } })
        }
      >
        <optgroup label="After a change, it reads all again">
          {accounts.map((name) => (
            <option key={name} value={name}>
              {agent} · {name}
            </option>
          ))}
        </optgroup>
      </select>
      <Why said={tell.data} error={tell.error} />
    </span>
  );
}

/** Which machine works on it. What stays behind is in the list, so you see it before you pick. */
function Place({ state: { id: thread, project, agent, place } }: { state: ThreadView }) {
  const tell = useRun(api["thread.tell"]);
  const starts = useData(board.starts) ?? [];
  const mine = starts.find((one) => one.project === project && one.agent === agent);
  const machines = mine?.machines ?? [];
  if (machines.length < 2) return null;

  return (
    <span>
      <select
        aria-label="The machine that works on it"
        value={place ?? ""}
        disabled={tell.isPending}
        onChange={(event) =>
          tell.run({ input: { thread, tap: { kind: "on", host: event.target.value } } })
        }
      >
        {place === undefined ? <option value="">each machine</option> : null}
        <optgroup label="Files that Git ignores stay behind">
          {machines.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </optgroup>
      </select>
      <Why said={tell.data} error={tell.error} />
    </span>
  );
}

/** Ends the turn. A thread that started others can stop them too. */
function Stop({ state: { id: thread, children } }: { state: ThreadView }) {
  if (!children) {
    return (
      <Say className="go stop" aria-label="Stop" thread={thread} tap={{ kind: "stop" }}>
        <Square aria-hidden="true" />
      </Say>
    );
  }
  return (
    <span className="stops">
      <Say className="quiet" thread={thread} tap={{ kind: "stop" }}>
        Stop this one
      </Say>
      <Say className="quiet" thread={thread} tap={{ kind: "stop", all: true }}>
        Stop all {children + 1}
      </Say>
    </span>
  );
}

/** What you can set for the next task: to tell it now, or who pays and where. */
function Sets({ state }: { state: ThreadView }) {
  const { id: thread } = state;
  const change = useRun(hand.change);
  const draft = useData(hand.drafts.of({ for: thread }));
  if (state.state !== "runs") {
    return (
      <span className="picks">
        <Pays state={state} />
        <Place state={state} />
      </span>
    );
  }

  return (
    <label>
      <input
        type="checkbox"
        checked={draft?.how === "now"}
        onChange={(event) =>
          change.run({ input: { for: thread, how: event.target.checked ? "now" : "next" } })
        }
      />
      Tell it immediately
    </label>
  );
}

function More({ state }: { state: ThreadView }) {
  const { id: thread } = state;
  const send = useRun(hand.send);
  const draft = useData(hand.drafts.of({ for: thread }));
  const busy = state.state === "runs" || state.state === "waits";

  return (
    <form
      className="write"
      onSubmit={(event) => {
        event.preventDefault();
        send.run({ input: { for: thread } });
      }}
    >
      <Why
        said={send.data}
        error={send.error}
        anyway={() => send.run({ input: { for: thread, anyway: true } })}
      />
      <Write to={thread} label="The next task" busy={send.isPending}>
        <div className="row">
          <Sets state={state} />
          <Files to={thread} />
          {draft?.text && draft.how === "next" ? <When to={thread} /> : null}
          {busy && !draft?.text ? (
            <Stop state={state} />
          ) : (
            <Go name="Send" disabled={send.isPending} />
          )}
        </div>
      </Write>
    </form>
  );
}

/** What comes now: the words that grow, or what the agent does before them. */
function Grows({ thread }: { thread: string }) {
  const { drawn, now } = useData(growing({ thread }));
  const text = drawn.pieces.length > 0;
  const runs = useData(board.threads.of({ id: thread }))?.state === "runs";
  return (
    <>
      {text ? (
        <div className="text grows">
          <DrawnWords thread={thread} drawn={drawn} />
        </div>
      ) : null}
      {runs && (now || !text) ? (
        <p className="now" role="status">
          <i aria-hidden="true" />
          <span>{now || "Works"}</span>
        </p>
      ) : null}
    </>
  );
}

/** All that a thread is, from the oldest line that you look at to the newest. */
function Story({ thread }: { thread: string }) {
  const { more, all } = useData(pages({ thread }));
  const earlier = useRun(hand.earlier);
  return (
    // The browser holds the lower end of a box with this order, so new words stay in view.
    <main className="story">
      <div>
        {more ? (
          <button
            className="quiet"
            type="button"
            onClick={() => earlier.run({ input: { thread } })}
          >
            Earlier
          </button>
        ) : null}
        {all.map((page) => (
          <Lines key={page} thread={thread} page={page} />
        ))}
        <Grows thread={thread} />
      </div>
    </main>
  );
}

/** Back to the list, with the number of other threads that need you. */
function Back({ thread }: { thread: string }) {
  const need = useData(groups)?.find(({ name }) => name === "needs you");
  const others = need?.rows.filter(({ id }) => id !== thread).length;
  return (
    <Link to="/" aria-label="All threads">
      <ArrowLeft aria-hidden="true" />
      {others ? <b>{others}</b> : null}
    </Link>
  );
}

/** What the thread does now. */
function State({ state: { id, state, parent } }: { state: ThreadView }) {
  return (
    <p data-state={state}>
      {parent === undefined ? null : <ToThread id={parent}>for {parent}</ToThread>}
      <span>{state}</span>
      {state === "stopped" ? (
        <Say className="quiet" thread={id} tap={{ kind: "go" }}>
          Go on
        </Say>
      ) : null}
    </p>
  );
}

/** Deletes a thread that rests. It asks first: nobody can bring it back. */
function Delete({ thread }: { thread: string }) {
  const remove = useRun(api["thread.remove"]);
  return (
    <details className="delete">
      <summary aria-label="More">
        <Ellipsis aria-hidden="true" />
      </summary>
      <div>
        <p>All words, files and saves of this thread go, for good.</p>
        <button
          type="button"
          disabled={remove.isPending}
          onClick={() => remove.run({ input: { thread } })}
        >
          Delete this thread
        </button>
        <Why said={remove.data} error={remove.error} />
      </div>
    </details>
  );
}

/** The right side of the name: what the thread does, and how you delete it. */
function Side({ state }: { state: ThreadView }) {
  return (
    <div className="side">
      <State state={state} />
      {["rests", "stopped"].includes(state.state) ? <Delete thread={state.id} /> : null}
    </div>
  );
}

/** Its project moved to another preset, so nobody writes here. */
function Ended({ state: { id, project }, to }: { state: ThreadView; to: string }) {
  return (
    <p className="ended">
      This thread ended when {project} moved to {to}. <Link to="/">Start a new one</Link>, or keep
      its files and what it knows: <code>turnyard branch {id} &lt;new&gt; &lt;words&gt;</code>
    </p>
  );
}

/** What you can do in this thread. */
function Hands({ state }: { state: ThreadView }) {
  const { id, question, waiting } = state;
  const to = useData(endedBy({ thread: id }));
  return (
    <>
      {question ? <Ask key={question.id} thread={id} question={question} /> : null}
      {waiting.length ? <Waiting thread={id} tasks={waiting} /> : null}
      {question ? null : to === undefined ? (
        <More state={state} />
      ) : (
        <Ended state={state} to={to} />
      )}
    </>
  );
}

export function Thread({ thread }: { thread: string }) {
  const read = board.threads.of({ id: thread });
  const [state, status] = useData([read, board.status(read)]);
  const gone = !state && status?.status === "ready";

  return (
    <>
      <header>
        <Back thread={thread} />
        <h1>{state?.title ?? thread}</h1>
        {state ? <Side state={state} /> : null}
      </header>
      {gone ? (
        <main>
          <p className="empty">There is no thread "{thread}".</p>
        </main>
      ) : (
        <Story thread={thread} />
      )}
      {state ? <Hands state={state} /> : null}
    </>
  );
}
