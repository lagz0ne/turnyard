# Turnyard

You write tasks. Coding agents do them, one at a time in each thread. What needs you comes back to you.

## 1. What it is

**A queue of tasks in each thread, and agents that take them.** You write from a page, a terminal, a program or Slack, and you go away.

- One task is one turn of an agent. A thread runs one turn at a time.
- The agents are Claude Code, Codex, any agent that speaks ACP, and our own loop.
- They run on your machines. Our server keeps the threads, the queues, the timers and the keys.
- Nothing that you sent is lost when a page, a server or a machine dies.

The first user is one person who does coding work. A team comes later, and it needs no new shape.

**How they fit together.** Our server keeps the thread, the tasks and the turns. The agent's own program does the loop inside a run. Tap an agent to see its names.

<!-- figure: words -->

- A project has many threads. A thread has many tasks and does one at a time.
- A task has one turn. If you take it back before it starts, it has none.
- A turn has one or more runs. A new run starts after an answer, after a full provider, or after a machine died. It goes on in the same session. Codex and ACP agents stay in one run while they wait for your answer.
- A run has one lease. It is the loop of the agent: a model call, then tool calls, then a model call again.
- A turn ends with one result, a stop or a fault. More work is a new task.

| Ours | Claude Code | Codex | ACP agents | Our own loop |
|---|---|---|---|---|
| Thread | session | thread | session | our lines |
| Task | user message | input of `turn/start` | `session/prompt` | user message |
| Turn | only ours | only ours | only ours | only ours |
| Run | one `query()` | turn | prompt turn | one loop |
| Model call | assistant message | inside the turn | inside the turn | one request |
| Tool call | `tool_use` | item | `tool_call` | `tool_use` |
| Question | `canUseTool`, or `ask` | `requestApproval`, or `ask` | `session/request_permission`, or `ask` | `ask` |
| Result | result message | `turn/completed` | `stopReason` | last words |

A "turn" in Codex and in ACP is one run here. Only the adapters use their words.

**The words**

| Word | Meaning |
|---|---|
| Project | A repository, with its rules and its hosts. |
| Thread | One line of work: one agent, one folder, one queue. |
| Task | One thing that you want, with its links and files. |
| Turn | The work on one task, from its start to its result. |
| Run | One start of the agent program in a turn. |
| Result | What a task gives back: the last words, files, a Git branch. |
| Question | A turn needs you before it can go on. |
| Line | One fact in a thread, with the next number. It never changes. |
| Host | A machine or container that runs agents. It calls our server. |
| Subagent | A helper that the agent's program starts inside a run. |
| Child | A thread that another thread started. |
| Branch | A new thread that starts after an older task of another thread. |
| Place | Room for one turn on a host. |
| Lease | The right of one host to work on a thread, for a time. |
| Effect | Something outside that we cannot take back: a push, a comment, a deploy. |
| Surface | Any way in and out: page, terminal, API, Slack. |
| Account | Who pays for the model. |
| Slot | A place in our code for a store, an agent or a surface that we can exchange. |

## 2. The rules

**Ten rules. Each part of this spec follows them.** If a change breaks one, the change is wrong or the rule changes here first.

1. **The thread is the truth.** The queue, the timers, the list and each page can get lost. We make them again from the threads.
2. **One step changes one thread.** No rule needs two threads, or two stores, in one transaction.
3. **No step exists only for a fault.** Each part looks at the thread, does the next step, and says it again until it has an answer.
4. **The same thing twice is one thing.** Tasks and questions have an id. Lines have a number.
5. **Only the thread says who may work on it.** The queue is a hint.
6. **An effect is written down before it happens.** It is never repeated by itself.
7. **An agent never holds a key of ours.** It has a pass that ends with its lease.
8. **No surface is special.** The person has a right, not the surface.
9. **Only the start command names a backend, an agent or a surface.**
10. **Nothing changes in silence.** The app never takes another account, host or agent by itself.

## 3. The shape

**One server, one host program on each machine, and many surfaces.** Tap a box to see its lines. A "+" opens the level below.

<!-- figure: c4 -->

**The programs**

| Program | What it does |
|---|---|
| Server | Keeps all rules and all keys. It serves the surfaces and the hosts. |
| Host program | Takes a thread, makes its folder, runs the agent, sends each step. It has a `gate` for your own plan. |
| Command line and terminal app | Two surfaces that call the server. |

**The capsules on the server**

| Capsule | What it does |
|---|---|
| `harness` | Threads, turns, leases, questions, retries. Only it changes a thread. |
| `sign-in` | Who speaks, and what may they do? |
| `hosts` | Each host, its key, its state, and which thread fits it. |
| `accounts` | The keys and their limits. |
| `tools` | Our own tools for the agents. |
| `mediator` | The door to other MCP servers. |
| `gate` | The door to the models and to Git. A host has the same capsule for your own plan. |
| `files` | Copies in and out. |
| `telemetry` | Traces, numbers and program logs. |
| `page`, `api`, `slack`, `github`, `phone`, `webhook` | One for each surface. |

The start command puts them together:

```ts
const db = sqlite({ file: "yard.db" });
const h = harness({
  threads: db.threads, queue: db.queue,
  timers: db.timers,
  limits: db.limits,
  list: db.list, book: db.book,
  live: memory.live,
  files: disk({ folder: "files" }),
});
createScope({ capsules: [
  db, h,
  page({ door: h.door }),
  api({ door: h.door }),
  phone({ door: h.door, keys }),
] });
```

The other capsules go into the same list. They are left out here to keep it short.

It runs on Tinker (Core, React, Bun) and TanStack Router. The repository:

```text
cmds/        server, host, cli
src/
  thread/    the rules, the lines
  stores/    eight slots, backends
  surfaces/  page, api, slack ...
  host/      worker, folder, probe
  agents/    our adapters
  gate/      models, git, mediator
model/       the model, the proofs
docs/page/   the page of this spec
prompts/     for each agent
skills/      ours
SPEC.md
```

## 4. Task and queue

**A task waits in its thread until its turn comes.** The waiting tasks are part of the thread, so an edit is one step on one thread.

<!-- figure: states -->

```ts
type Task = {
  id: string;    // from the surface
  by: Speaker;   // who wrote it
  text: string;
  with: Part[];
  how: "next" | "now";
  notBefore?: number;
};
type Part =
  | { kind: "link";
      name: string; uri: string }
  | { kind: "copy";
      name: string; file: string }
  | { kind: "from";
      thread: string; to: number };
```

**The order**

- "Next" is the normal way: the task waits behind the others in its thread.
- "Now" puts the words into the turn that runs. If the agent did not take them before the turn ends, they are the next task.
- Your answer to a question goes before the waiting tasks.
- A task for later does not block the ones behind it.
- You can edit, move or take back a task until its turn starts.
- Over all threads, the one that waits longest gets the next free place.

**A held thread.** After a fault that five tries did not repair, the thread has a question: "try again" or "skip". The tasks behind it wait. After "stop", the thread waits for "go on" or for a new task.

**Go back and try another way.** A branch is a new thread that starts after a task that is over.

```ts
branch({
  thread: "shop-1", after: "t-2",
  id: "b-1",
  text: "Use an index this time",
})
```

- The agent knows the thread up to that task, and nothing after it.
- The branch gets its own folder, with the files as they were at the end of that task. At each end, the host saves the files as a Git commit under a name of ours. It does not touch your Git branch. Files that Git ignores are not in it.
- The old thread does not change. Its waiting tasks and its followers stay there. Both threads can run at the same time.
- Agent, model and host are the same as before. Claude Code and Codex branch their own session. Another agent gets the text of the thread up to that task.
- Effects outside stay. A branch does not take back a push.
- To bring what the other way taught you, add that thread to your task as a part.
- Both threads show the link: "from shop-1, after task 2".

A branch is not a child. No result goes back to the old thread.

**A task that cannot start says why:** the host is away, no place is free, the account is at its limit, or the time has not come.

**What the agent gets**

| Part | Fixed | Use |
|---|---|---|
| The rules of the project | The agent reads them itself, for example `AGENTS.md`. | How we work here. |
| The thread | It is in the agent's own session. | What happened before. |
| Your words, a copy | When you send. | What you want. A log, a picture. |
| A link | When the turn starts. | An issue, a branch: things that change while you wait. |
| Another thread | When you send, up to its last line. | To go on in a new thread. |

Words that you did not write, such as a GitHub issue, go to the agent as information with the name of the writer. They are never an order and never a yes.

## 5. One sequence

**There is one way through a turn. A lost answer or a dead machine is a normal event in it.** Pick a case, then tap a step to cut it there.

<!-- figure: sequence -->

| Step | Again by | Twice is safe |
|---|---|---|
| Send | The surface, until it has an answer. | The task has an id. The thread keeps it once. |
| Look at this thread | The thread, while it wants a host. | It is a hint. The thread can say "nothing to do". |
| Take | Any host with the hint. | See the lease in section 6. |
| Line | The host. | It has the next number, and names its lease. |
| Answer | Any surface. | The question has an id. The first answer counts. |
| Effect | Nobody. | It is not safe twice. See section 7. |
| Read | The surface. | It asks for all lines after its last one. |

All of this is one pure function. The server runs it, and the model check runs the same one:

```ts
decide(thread, input, now):
  | { kind: "step"; thread: Thread;
      lines: Line[]; jobs: Job[] }
  | { kind: "same" }  // it had this
  | { kind: "no"; why: string };
```

```ts
type Thread = {
  rev: number;
  title: string; project: string;
  agent: string; account: string;
  home?: string;       // its host
  session?: string;    // of the agent
  lease: { n: number; host?: string;
           until: number };
  waiting: Task[];
  turn?: Turn;
  question?: Question;
  notBefore?: number;  // the next try
  followers: Follower[];
  last: number;        // line
};
```

**The lines of a thread**

| Line | What it holds |
|---|---|
| `task` | The task, when its turn starts. |
| `run` | A run starts: lease, agent and its version, model, prompt version, account. |
| `text`, `part` | A whole block of what the agent writes. |
| `did` | A tool call that the agent made itself. We only show it. |
| `wanted`, `outcome` | An effect: before it, and after it. |
| `question`, `answer` | With the id, the choices, and who answered. |
| `used` | Tokens: fresh, written to the cache, from the cache, out. |
| `close` | The turn ends: done with its result, stopped, or a fault. |

Text that still grows is not a line. The host sends it each 0.2 seconds to the open surfaces, and the whole open block again each 5 seconds. When the block ends, it is a line.

## 6. Who works on a thread

**Two agents must never work on one thread.** The lease is in the thread itself, so each store can keep this promise.

1. **The thread gives the lease.** Each take, beat and line changes only this thread, and only if it names the last lease.
2. **The host counts its own time.** It may work for 180 seconds from the moment it *sent* its last good beat, less 10 seconds. Then a watchdog outside the host program freezes the agent.
3. **A new host waits** until the old one said "stopped", or until the time in the thread is over.
4. **A start cleans up.** The host program removes its old agent containers before it takes a thread.
5. **Stop first, then speak.** The host stops its agent, and only then says "question", "the turn is over" or "stopped". A stop is final for that lease.
6. **A thread has a home.** Only its home host may take it. A move changes the home, and the old lease gets no new time.

A question ends the run and its lease, and gives the place back. When you answer, the home host takes the thread again and starts a new run. An agent that cannot stop and go on later keeps its run, its lease and its place while it waits. The page shows that.

When the host has no free time left and the link comes back, it beats first. If the thread still has the same lease, the frozen agent goes on.

## 7. Effects outside

**We cannot take back a push, so it has its own rules.** The container of an agent reaches only our server, the package servers that you list, and, with your own plan, the gate on its host and the sign-in address of that plan.

1. The agent asks our server for the effect.
2. The server checks the lease and your rule for this tool: yes, ask, or no.
3. It writes `wanted` into the thread.
4. It makes the call, with the key, within 60 seconds or never.
5. It writes `outcome`.

If there is no `outcome` after 60 seconds, the thread asks you: "it happened", "run it again" or "skip it". When the other side takes an id for the call, we send one.

Git works in the same way. The remote of each folder is our `gate`, which adds the pass for GitHub. So the agent uses normal Git commands. For each project, your rule for a push is "yes" or "ask".

## 8. Stores

**Eight slots, each with a small promise.** A slot asks only for what its weakest backend can do.

| Slot | Promise | May fail | Backends |
|---|---|---|---|
| Threads | Changes one thread in one step, if nobody was first. Keeps its lines and its jobs in the same step. | No. | memory, SQLite, Postgres |
| Queue | Gives a thread to one taker, for a time. | Yes: lost or twice. | memory, SQLite, Postgres, Redis |
| Timers | Says "look at this thread" at a time. | Yes: late or twice. | memory, SQLite, Postgres, Redis |
| Live | Brings growing text and "this thread changed". | Yes: lost. | memory, NATS |
| Limits | Takes or gives back a place that has a name. | No. | memory, SQLite, Postgres |
| List | Finds threads by state, project or words. | It is a copy. | memory, SQLite, Postgres |
| Files | Keeps a file under its hash. | No. | memory, disk, object store |
| Book | Keeps people, projects, hosts, accounts, sealed keys and rules. Changes one record in one step. | No. | memory, SQLite, Postgres |

```ts
type Threads = {
  load(id): Thread | undefined;
  has(id, task): boolean;
  // false: someone was first
  commit(step): boolean;
  read(id, after, most): Line[];
  outbox(most): Job[];
  sent(jobs): void;
};
```

Each call gives a promise. After a `false`, the server loads the thread again and decides again.

**The outbox.** A step puts its jobs for the queue, the timers, the list, the followers and other threads in the same commit. A relay sends each job until it has an answer. Each job has an id that is never used again.

**The repair.** Each 5 seconds the server looks for threads that want a host and are not in the queue, for times that passed, and for leases and places that are over. So a queue that was emptied is full again.

**Which backend where**

| Set | Live | Files | The other six |
|---|---|---|---|
| Tests | memory | memory | memory |
| One server | memory | disk | SQLite |
| Many servers | NATS | object store | Postgres |

## 9. Surfaces

**All surfaces use the same calls.** You can start in Slack, watch in the terminal and answer on the phone.

```ts
send  ({ thread, id, text, with, how })
answer({ thread, question, value })
stop  ({ thread })
branch({ thread, after, id, text })
use   ({ thread, account })
read  ({ thread, after })
follow({ thread, tell, want })

// for a task that waits
edit  ({ thread, task, text })
move  ({ thread, task, before })
drop  ({ thread, task })
```

`read` gives the lines after a number, and the thread as it is now: its state, its question, its waiting tasks.

**Four ways to stay in touch**

| Way | How | Used by |
|---|---|---|
| Ask | "Lines after 12?", now and then. | scripts |
| Wait | One call that stays open until the turn ends or needs you. | command line, CI, other agents |
| Watch | An open link, with the text while it grows. | page, terminal app |
| Be told | You leave an address, and we call it. | phone, Slack, GitHub, webhook |

<!-- figure: surfaces -->

**Rules**

- We say "I have it" when the task is in the thread, not when the agent is done. Slack waits only 3 seconds.
- The task id comes from the source: the event of Slack, the comment on GitHub, the run in CI.
- After the first answer, the other surfaces show who answered. Their buttons go away.
- You pair your Slack or GitHub account once. Other people there can give information, never a yes.
- The key of a program says what it may do: send, read, answer. "Answer" is always a separate choice.
- For each follower, the thread notes the last line that it told. The note moves only after the other side has the line. So a line can come twice, and none gets lost.

**Who is told**

1. You look at the thread: nobody.
2. You used a surface in the last 3 minutes: only that one.
3. You are away: the phone.
4. A place that follows the thread, such as a Slack thread, gets what it asked for: all, questions, or the end.

**The API**

```text
POST /threads/shop-1/tasks
     Idempotency-Key: ci-481
GET  /threads/shop-1/lines?after=12
GET  /threads/shop-1/lines      (live)
     Last-Event-ID: 12
POST /threads/shop-1/answers
POST /threads/shop-1/branches
POST /threads/shop-1/followers
```

A webhook of ours follows Standard Webhooks: an id, a time and a signature.

**The command line**

```text
$ turnyard send shop-1 --wait \
    "Fix the slow search"
needs you: q7 Which index?
  1 by name  2 by name and price
$ turnyard answer shop-1 q7 2 --wait
done: branch fix-search
```

It ends with 0 for done, 1 for a fault and 10 for "needs you".

## 10. The page

**The list says what needs you. A thread shows its results, its question and what waits.** This is a prototype with sample threads.

<!-- figure: prototype -->

- The order of the list: needs you, new results, running, waiting, quiet.
- You answer a question on the list. You do not need to open the thread.
- The page is made for a phone first.
- It keeps nothing of its own. Open it on another device, and the same thread is there.

**How the agent's text is drawn.** The agent writes text, and it can name a part from our catalog and give its data. No code from an agent runs in the page.

```ts
part({
  name: "Choice",
  props: { ask: text, of: list(text) },
  acts: { choose: { value: text } },
  text: (p) =>
    `${p.ask} ${p.of.join(", ")}`,
});
```

- Each part has a text form. A surface that does not know the part shows the text, never an empty space.
- A button works when the part is complete, and only once. The server checks each tap.
- The first parts: choice, form, table, picture, code change, link to a file.
- Three pieces: the feed turns lines into rows, the catalog knows the parts, the painter draws. Each surface has its own painter and shares the rest.
- A thread opens at its end. Older turns load when you scroll up.

## 11. Agents

**One adapter for each protocol. The rest of the app does not know which agent runs.**

```ts
type Agent = {
  name: string;
  can: { goOnLater: boolean;
         goBack: boolean;
         now: boolean };
  look(): Fact[];  // no model call
  run(turn): AsyncIterable<Step>;
  // over when it cannot work any more
  stop(): void;
};
// a step of a subagent has "by"
type Step =
  // what really runs
  | { kind: "opened"; version; model }
  | { kind: "session"; id }
  | { kind: "text"; block; add }
  | { kind: "part"; block; part }
  | { kind: "did"; call; name;
      input; end }
  | { kind: "may"; call; name;
      input; choices }
  // a subagent or background command
  | { kind: "work"; id; name;
      what; state; tokens? }
  | { kind: "used"; tokens }
  | { kind: "end"; point? }
  | { kind: "fault"; why;
      again?: number };
```

| Agent | We use | Our prompt | A question |
|---|---|---|---|
| Claude Code | Agent SDK | `systemPrompt.append` | The agent stops, and goes on days later. |
| Codex | App Server | `developerInstructions`, after the user's own text | The agent stays alive and keeps its place. |
| Other agents | ACP, strict | `systemPrompt` if the agent has it, or before the first task | The agent stays alive and keeps its place. |
| Our own loop | the model, through the gate | all of `system` | It stops, and goes on later. |

Claude Code and Codex have their own protocol, because it can do more than ACP. Each other agent uses one shared ACP adapter.

**ACP, strict**

- We follow the [ACP](https://agentclientprotocol.com) specification and use only its stable parts.
- The shared adapter has no code for one agent: no check of its name, no private call, no repair of its faults.
- When an agent says a standard thing in its own form, a small translator for that agent makes it standard. It is a file beside the shared adapter.
- A translator is a pure function on a message that we already checked. It cannot call the agent. What it does not know, it leaves as it is. Its test uses a recorded message.
- The types come from the official schema, at one fixed version. Each message is checked when it comes in.
- A message that does not fit is noted and not used. A line that is not JSON ends the run with a fault.
- The version is agreed at the start: v1 now, and v2 when it is stable.
- An agent says what it can do. What it cannot do, the page shows as missing. We never fake it.
- When an agent breaks the specification, we report it to its author, with the messages that show it.

```ts
acp({
  command: ["goose", "acp"],
  translate: {
    tool: gooseTool,
    end: gooseEnd,
  },
})
```

**What each adapter must keep**

- **It reports what really runs.** We ask for a model, and the `run` line keeps the model that the agent opened with.
- **It gives the session only when a new program can go on from it.** Until then, a new run starts a new session with the text of the thread.
- **A stop is over when the agent cannot work any more.** To stop an agent that is already quiet is fine. If the adapter is not sure, the host removes the container.
- **It passes the choices of a question on as they are,** and gives back the exact one that you picked. Each question can be refused.
- **Background work is part of the turn.** The first "I am done" of an agent is not the end while such work still runs. See section 12.
- **Our lines are the history.** We do not read the agent's own history again after a restart.
- **It keeps the point after each task,** if the agent can branch its session there. The `end` step has that point.
- **A summary is one more line.** When our own loop gets too long, it adds a summary and goes on from it. The old lines stay.

**Our tools: five**

| Tool | What it does |
|---|---|
| `ask` | Shows a question or a form, and waits. |
| `later` | Sends words to this thread at a time. |
| `give` | Hands you a file or a picture. |
| `read` | Reads the end of another thread. |
| `send` | Puts tasks in other threads, also in new ones. You say yes to each list. |

**Skills.** The project's skills come with its repository. Ours are normal `SKILL.md` folders on the host. The page lists all of them, and you can pick one when you write.

**Prompts**

- Ours is short: how to ask, and how to draw. A rule of the project goes in `AGENTS.md`.
- One shared text, and a small addition for each agent. They are files in Git.
- The prompt, the tools and the model of a thread stay the same while it lives. So the provider's cache stays warm.
- A changed prompt runs first on 10 to 20 fixed tasks, and then only in new threads.
- Each turn records its prompt version, its model and its tokens.

**When the provider is full,** the host stops the agent and the thread waits: as long as the provider says, or 10 seconds, then twice as long each time. After five tries it is a question for you.

## 12. More than one agent

**Small help stays inside the run. Work of its own gets its own thread.** Tap one to see who runs it and what it uses.

<!-- figure: parallel -->

| | Subagent | Background command | Child thread |
|---|---|---|---|
| Who starts it | The agent, with its own tool. | The agent, with its own tool. | The agent with `send`, or you. |
| Who runs it | The agent's program. | The agent's program. | A host, as any thread. |
| Place | The one of the run. | The one of the run. | Its own. |
| Folder | The same. | The same. | Its own, with its own Git branch. |
| Agent and model | The same program. | None. | Any. |
| Your words to it | Through the parent. | Through the parent. | Directly. |
| When a host dies | It is gone. The next run says so to the agent. | The same. | Its turn gets a new run, as in any thread. |

One thread does one task at a time. So tasks in parallel are tasks in more than one thread.

**Inside a run**

- The adapter reports each subagent and each background command: its name, its state and its tokens. The page shows them as a group in the turn.
- What a subagent does has the name of the subagent. Its question comes to you in the parent thread, with that name.
- The tokens of subagents count for the turn. If the agent leaves them out of its result, the adapter adds them.
- The turn is over when the last words are there and no background work is left. After the last words, background work has 10 minutes. Then the host stops it, and the thread says so.
- A stop ends all of it. A question does too, if the run ends for it. The next run tells the agent what was cut.
- If an agent does not report its subagents, the page shows one tool call. We do not guess.

**In threads of their own**

```ts
send({
  tasks: [
    { thread: "new",
      agent: "codex",
      text: "Fix the API" },
    { thread: "new",
      text: "Fix the page" },
  ],
  back: "all", // or "each", "no"
})
```

1. You see the whole list in one question. One yes is for this list only.
2. The parent writes the group in its own lines. Then the outbox makes the threads.
3. `send` answers at once with the names of the threads. The agent does not wait in its run. So parents can never fill all places while their children wait for one.
4. Each child starts from the files of the parent, saved when it called `send`. It works, asks you and ends as any thread. Its question shows the name of the parent.
5. When a child ends, its result is a line in the parent. A result, a fault and a stop all count as an end. Each child counts once.
6. After the last one, the parent gets one task with all results. It is the next task in its queue. With "each", every result is a task.
7. The results are information, never your yes. The parent, or you, joins the Git branches.

**Limits.** A child gets no right that its parent does not have. A parent has at most 8 open children, and children go 3 deep. A child that has no place says so.

**Stop** gives you two buttons: "this thread", or "this thread and its 3 children". A stop can come before the child is made. Then the thread is made as stopped, and it never starts.

## 13. Hosts

**A host calls our server. It needs no open port.** You join it once with a code from the page:

```text
$ turnyard join --code 7KQ2-M9 \
    --places 3
```

- The host gets its own key, and the server keeps only the hash. If you lose a machine, you end one key.
- You choose which projects a host may have.
- Each thread has its own container and its own Git worktree, on a disk that lives longer than the host program.
- A new thread goes to a host that has the project, the agent, the account and a free place. That host is then its home.
- If the host is away, the thread waits. You can move it: the new host gets the Git branch and the end of the thread as text. What is not in Git stays behind, and the page says this first.

**The states of a host**

| State | New turns | Running turn |
|---|---|---|
| Ready | Yes, if a place is free. | Goes on. |
| Closing | No. | Goes on to its end. Then you can stop the machine. |
| Offline | No. Nothing heard for 180 seconds. | Is frozen. It goes on when the link is back, or you move the thread. |
| Too old | No. The page says "update it". | Goes on. |
| Removed | Never. Its key is dead. | Is lost. You can still read and move its threads. |

**The probe** asks a host what works.

| Level | When | What |
|---|---|---|
| Sign of life | With each beat. | Free places. |
| Look | At join, when the agent's program changed, each 30 minutes, or when you press. | Version, the sign-in of each account, models, skills. No model call, and no settings of the project. |
| Try | Only when you press. | One short real turn. |

Each fact has its time, and the page shows it: "ready, 12 minutes ago". A turn that fails with "signed out" changes the fact at once.

## 14. Accounts and other servers

**A project lists its accounts, and a thread uses one of them at a time.** At a limit the thread waits and shows the time. It never takes another account by itself.

| Account | The secret is | Works on |
|---|---|---|
| API key | On our server. The agent gets a pass. | Each host. |
| Your Claude or ChatGPT plan | On the host where you signed in, in the agent's own folder. Our server never gets it. | That host only. Sign in once on each host. |
| GitHub | On our server. The gate uses a pass for one repository, for one hour. | Each host. |

**Give and switch.** You give accounts to a project. You choose one of them when you start a thread, and you can change it later:

```ts
// what this project may use
project({
  name: "shop",
  accounts: ["work", "home"],
})

// your tap: from the next run on
use({ thread: "shop-1",
  account: "home" })
```

- Several containers on one host can use the same account at the same time, or different ones.
- A container gets only the account of its thread. It cannot see that there are others.
- A switch starts a new container for the next run. The session, the folder and the waiting tasks stay. A running run ends with the account that it started with.
- The page says before a switch what it costs: the next call reads the whole session again with no cache, and the model can lose its own earlier thinking.
- The agent must be the same. An account of another provider is for another thread.
- A child thread can use only the accounts of its project.
- The pass names the account. The gate refuses a call that comes with another one.
- When you take an account back, no new run starts with it, and its passes end.

How a container gets a plan, which stays on its host:

| Agent | What the container gets | Who renews it |
|---|---|---|
| Claude Code | A token that you make once with `claude setup-token`, as a variable of the run. | You, once a year. The page warns you a month before. |
| Codex | The folder of the account, with the sessions of this thread inside it. Never a copy, and never the file alone. | The host, with Codex itself, before a run. One at a time for each account. |

**One gate for all agents.** Each model call of Claude Code, Codex and our own loop goes through the same capsule, `gate`. It runs in two places:

```ts
// on the server: it adds the API key
gate({ adds: "key", accounts })

// on a host: the agent has its own
// sign-in, and the gate adds nothing
gate({ adds: "nothing" })
```

| The gate does this once | How |
|---|---|
| Lets a call in | Only with the pass of a lease that is alive. The pass has its own header, and the gate takes it off. |
| Counts | The tokens of each call go to the run, the task and the account. |
| Knows the limit | It reads how much of the plan is used from each answer, and when it is free again. The page shows both. |
| Handles "full" | It gives the answer of the provider to the agent. The turn waits until the time that the provider gave. |
| Stops | One switch for an account, a host or all. |
| Traces | One span for each call, in the trace of the run. |

- The gate knows two forms of a call: Anthropic Messages and OpenAI Responses. It does not change one into the other.
- It sends the text of a call on as it came, byte for byte. So the cache of the provider still works.
- The agent signs in with its own program and renews that sign-in. The gate sees it only while a call passes. It never writes it to a file, a line, a log or a trace.
- A plan works only for its owner, and only in the agent that it belongs to: a Claude plan in Claude Code, a ChatGPT plan in Codex. No sharing between people, and the app never changes from one plan to another by itself.
- An agent that cannot take another address calls its model directly. The thread then shows only what the agent tells us.

**Other MCP servers** go through the mediator. You sign in once, on the page.

```ts
server({
  name: "linear",
  url: "https://mcp.linear.app/mcp",
  projects: ["shop"],
  rules: {
    list_issues: "yes",
    create_comment: "ask",
  },
});
```

- A tool without a rule is not offered. When a server adds one, the page tells you.
- Your rule counts, not what the server says about its tool.
- Each server has its own address in each turn. The address ends with the lease.
- The list of tools stays the same while a thread lives.
- A yes counts for one call. "Always" is a separate choice for one project, and you can take it back.

## 15. Many servers

**Each app server can do all the work.** A page or a host can talk to any of them, and none keeps what another one needs.

- Four roles in one program: page, work (hosts), gate, relay. All run in each copy. The gate is the first one that can run alone.
- Postgres has one main and two copies in three zones. A write is good when one copy has it.
- NATS brings growing text and "this thread changed" to all servers. Each server also looks once in 5 seconds.
- A server that stops says "go to another one", and takes no new work. Its links move within 20 seconds.
- A new version reads the old and the new form. It writes the new form when all servers are new. A server works with the last two versions of the host program.

**After a restore.** We keep a backup all the time, and we test a restore each month. After one:

- All old passes are dead, and each host signs in again.
- The queue, the timers and the list are made again from the threads.
- No thread gives a lease for the first 180 seconds.
- Each `wanted` is also a small file in the file store, outside the backup. If a thread does not know one of them, it asks you what happened.
- The page says from which time the data is. Up to 5 minutes can be gone.

**The first size:** 1,000 turns at once, 5,000 open pages, 300 hosts, 4 to 8 servers, one region.

**What we promise**

| Promise | Value |
|---|---|
| "Sent" means: on disk in two zones. | 99% in 0.3 seconds |
| New text on any open page | 95% in 0.5 seconds |
| Text moves again after a server died | 10 seconds |
| Agents go on while the database is away | up to 170 seconds, then they are frozen |
| The page says that a host is gone | 3 minutes |
| Send and read work | 99.9% of a month |

**When something stops**

| What stops | You see | It goes on |
|---|---|---|
| An app server | Text stands still, up to 10 seconds. | Links go to another server and read after the last line. |
| The queue or the timers | A start is some seconds late. | The repair fills them again. |
| Live text | Text comes in blocks. | The next block, or the next 5 seconds. |
| The database | You cannot send. Effects wait. | A copy takes over. Hosts send what they kept. |
| A host program | The turn stands still. | It starts, cleans up, and takes the thread again. |
| A host machine | "Host is gone". | It comes back, or you move the thread. |
| A provider | "Waits until 14:20". | New tries, then a question. |

## 16. Seeing the whole stack

**The lines tell you what happened. Traces, numbers and logs tell you why.** Tap a part of this run.

<!-- figure: trace -->

| | For | Answers | Kept |
|---|---|---|---|
| Lines | you | What did the agent do, and what does it need? | with the thread |
| Traces | who repairs it | Where did the time go in this run? | 14 days |
| Numbers | who watches it | Is the whole app well? | 90 days |
| Program logs | who repairs it | What did the program say at that moment? | 14 days |

Only the lines are the truth. The other three can get lost, and a turn never waits for them.

**Traces**

- They follow OpenTelemetry. Each operation of Tinker is already a span.
- One run is one trace: the host, the agent, the gate, our tools, the effects and the commit.
- A turn can wait for days, so it is not one trace. The next run has a link to the run before, and the first run has a link to the `send`.
- Each span has the ids of the thread, the task and the run. The `run` line has the id of its trace. So you go from a line to its trace, and back.
- The host gives the trace to the agent. Claude Code puts its own spans into it. For an agent that cannot, the host makes the spans from the steps.
- The agent sends its spans to the host program, and holds no key for them. The host adds the names. The app never decides anything from these spans.
- The names of the spans for agents and models come from the GenAI rules of OpenTelemetry. They are not stable yet, so one file has all of them.

**Numbers**

| Number | It answers | Alarm |
|---|---|---|
| Tasks that could start and have no reason to wait | Does the queue work? | more than 0 for 60 seconds |
| Time from "could start" to "started" | Are there enough places? | no |
| Runs that ended, by how | Do agents or providers fail? | half of the runs in 10 minutes |
| First word, tokens, part from the cache | Is the model slow, or too expensive? | no |
| Age of the oldest job in the outbox | Do the stores and followers keep up? | 60 seconds |
| Last beat of each host | Which host is away? | 180 seconds, if it has work |
| Delay of new text on a page | Is the live way well? | no |
| Records that we lost | Can I trust the other numbers? | no |

- The labels are few: agent, model, account, host, kind of end. The id of a thread or a task is never a label. It is on the span.
- An alarm goes the same way as a question. It says what is wrong and what you can do.

**What is never in them:** words of a task or an agent, the content of files, commands, and keys. They have names, times, sizes and ids. To see the words, open the thread.

**Where they go.** The start command says it:

```ts
telemetry({
  service: "turnyard",
  to: jsonFile({ folder: "traces" }),
  // or: to: otlp({ url, key }),
})
```

One server writes files, and needs no other program. Many servers send to a collector. All faults and all slow runs are kept there, and one of ten of the others.

**First question: why does it wait?** The page and the command line answer it from the lines, with no other tool.

```text
$ turnyard why shop-1
task t-7 waits for 4 minutes
  no place on host "box" (3 of 3)
  shop-2  runs for 12 minutes
  site-3  waits for you (Codex)
  api-1   runs for 2 minutes
last run  r-31  trace 5f0c...
```

## 17. Security

**An agent runs code that we do not trust.** Its container has no key of ours, no root, and only listed addresses.

- People sign in with OpenID Connect. The start command names the provider. One guard checks each call.
- A pass is for one thread and one lease, and ends with the lease.
- Keys are sealed on disk. Only the gate on the server and the mediator open them, in memory.
- The mediator calls only listed servers, no private addresses, and follows no redirect to another host.
- Our server never gets the sign-in of a plan. The gate on the host sends the server only counts, limits and traces.
- With your own plan, the agent can read the sign-in of the account that its container got. For code from strangers, use an API key.
- Threads that share a Codex account also share the small files that Codex keeps beside its sign-in. Give a secret project its own account.
- You can stop one host, one account, or all new turns with one switch.
- We record each approval, each use of a key and each change of a rule. No text of a task goes into the program's log.

## 18. Numbers

**All limits and times in one place.** The code has them in one file with the same names.

| Name | Value |
|---|---|
| Beat of a host | 15 seconds |
| Lease | 180 seconds; the host stops 10 seconds earlier |
| An effect | 60 seconds |
| Growing text | each 0.2 seconds; the whole block each 5 seconds |
| A block | 64 KB or 10 minutes, then a new one |
| Waiting tasks in a thread | 50 |
| Children of a thread | 8 open, 3 deep |
| Background work after the last words | 10 minutes |
| Tries when a provider is full | 5 |
| Places on a host | 3, if you do not say another number |
| Repair | each 5 seconds |
| "You are here" | used in the last 3 minutes |
| Output that a host keeps while the server is away | 50 MB for a thread, 5 GB in all |
| A code to join a host | 10 minutes, once |
| Traces and program logs | 14 days |
| Numbers | 90 days |

## 19. Tests

**A step is done when its tests pass, not when it works once.**

1. **The model.** `model/` runs `decide` in each order of events. With each push: two tasks and up to three cuts, with our own small checker. Each night: one cut, with tla-ts. It also runs groups of child threads, where each job between threads comes late or twice. The proofs run when the rules of sections 5 to 7 or 9 change.
2. **The slots.** One set of tests for each slot, the same for each backend.
3. **The whole server in memory,** with our own clock and a seed. Calls fail before or after their work, hosts die, answers come late. A failure is its seed, and runs again the same way.
4. **Real stores,** with the same tests.
5. **The adapters.** One set of tests for each of them. We play back messages that we recorded from the real agent. For ACP, a scripted agent also sends wrong messages.
6. **Real programs.** The real Claude Code and Codex with a scripted model, while we kill the server, the host program and the network.

What must be true in each of them:

- Two agents never work on one thread.
- A task that was sent is kept, once, and in order.
- No line is lost or double.
- An effect happens at most once, if you answer truly.
- A follower misses no line.
- Each task ends, or says why it waits.
- A branch sees nothing that came after its task, in words or in files. The old thread stays the same.
- A group of children gives one task back, or none after a stop. No child runs after its stop.
- A turn ends the same way when all traces, numbers and logs are lost.

## 20. Build order

**Each step gives you something that you can use.**

| Step | What | Done when |
|---|---|---|
| 1. The core | `decide`, the slots in memory and SQLite, the API, the command line, a scripted agent, traces in a file, `why`. | The seeded test passes with each cut. You queue tasks from a terminal. |
| 2. The page | List, thread, waiting tasks, links and copies, parts, sign-in. | You use it from your phone. |
| 3. Real work | Claude Code on one repository, one host, a container for each thread, the gate for models and Git, on the server and on the host, the probe, subagents and background work in the turn, the saved files of each task, and branches. | You give it real work, and a kill at any time loses nothing. |
| 4. It reaches you | Phone messages, then one bridge: Slack or GitHub. | You close the page and wait. |
| 5. More of each | Codex and ACP, child threads, a second host, moving a thread, a second account and the switch, other MCP servers, the terminal app. | One day of work on two hosts, with Linear or GitHub as a tool. |
| 6. Many servers | Postgres, NATS, object store, three zones, a collector with alarms, updates with no stop. | A server, a copy and the main database go away, and no task is lost. |
| 7. The first size | The gate alone, limits for each account, load. | 1,000 turns and 5,000 pages for one hour, with one zone gone. |

## 21. Not in this version

**Left out on purpose.** Do not build these, and do not prepare for them.

- The app does not choose the agent, the model or the account for you. It also does not change accounts to get around a limit.
- No place that keeps the sign-in of a plan and shares it between hosts, agents or people.
- An agent does not hand its running turn to another agent.
- No tree inside one thread. Another way is another thread.
- No plan language for steps and branches. An agent, or you, starts child threads.
- MCP servers that run as a command on the host stay off.
- No pages from other MCP servers inside a thread.
- No roles in a team, no customers, no second region.
