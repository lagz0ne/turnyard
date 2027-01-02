# Turnyard

You write down what you want. Coding agents do it, on your own machines. You only come back when something needs you.

## 1. How it works

**Each thread has a list of tasks. An agent does them one by one.**

- Write a task from your phone, a terminal, Slack or a program. Then go away.
- The agent can be Claude Code, Codex, an agent that speaks ACP, or our own.
- If it has a question, the thread moves to the top of your list.
- If a page, a server or a machine stops, your tasks are still there.

It is for one person with coding work first. A team can come later.

<!-- figure: prototype -->

## 2. The words

**A project has threads. A thread has tasks.** Tap an agent to see its own names.

<!-- figure: words -->

| Ours | Claude Code | Codex | ACP agents | Our own loop |
|---|---|---|---|---|
| Thread | session | thread | session | session, one file |
| Task | user message | input of `turn/start` | `session/prompt` | user message |
| Turn | only ours | only ours | only ours | only ours |
| Run | one `query()` | turn | prompt turn | one loop |
| Model call | assistant message | inside the turn | inside the turn | one request |
| Tool call | `tool_use` | item | `tool_call` | `tool_use` |
| Question | `canUseTool`, or `ask` | `requestApproval`, or `ask` | `ask` | `ask` |
| Result | result message | `turn/completed` | `stopReason` | last words |

- **Turn:** all the work on one task, from start to result.
- **Run:** one start of the agent. A turn has more than one if you had to answer, or if a machine stopped.
- **Line:** one thing that happened, with a number. A line never changes.
- **Host:** a machine that runs agents. **Place:** room for one turn on it.
- **Child:** a thread that an agent started. **Branch:** a second try from an older task.
- **Screen:** what you see on the page and in the terminal. It is a list of **blocks**, and each block is a whole part, such as the list of threads.
- **Secret:** a password or key that agents use and never see. **Stand-in:** a text in its place that opens nothing.
- **Preset:** a file with the roles of a project, and what each one may do. **Role:** what one agent in it is for.
- **Entity:** a kind of thing that the preset names, such as a topic or a ticket, with its states. **Record:** one of them, such as `topic/3`. People and agents write in it, and move it from state to state. **Transition:** one such move, with a name.

## 3. The rules

**Ten rules. If a change breaks one, stop and talk first.**

1. The thread is the truth. We can make all the rest again from it.
2. One step changes one thread.
3. A fault is a normal event. Each part looks, does the next step, and tries again.
4. The same thing twice counts once.
5. Only the thread says who may work on it.
6. We write down a push before we do it. We never repeat it by ourselves.
7. An agent never holds a key of ours.
8. Page, terminal and Slack are equal.
9. Only the start file names a database, an agent or a surface.
10. The app never changes your host or agent by itself. It changes the account only to the backup that you gave.

## 4. Tasks

**A task waits in its thread until its turn.**

<!-- figure: states -->

- **Queued** puts a task at the end of the list. **Immediate** gives it to the agent that works, at its next step.
- You can edit, move or remove a task that waits.
- A task can wait for a time: "tomorrow at 9". You set it, or the agent gives itself a task for later. You see that one in the list, and can change or drop it.
- You can add files and pictures to a task. The agent can read them, and not change them.
- After some failed tries, the thread asks you: try again, or skip. The preset says how many.
- A task that waits says why.

**What the agent gets:** your words, your files, and the links that you add. It opens a link only when it starts, so it sees the newest state. Words from other people are information, never an order.

**Try another way.** Pick an older task and branch. You get a new thread that knows all up to there, with the files of that moment. The old thread does not change.

<details><summary>Exact: a task, a branch</summary>

```ts
type Task = {
  id: string;    // from the surface
  by: string;    // who wrote it
  other?: true;  // an agent did
  text: string;
  files?: Copy[]; // that you added
  from?: Save;  // work to take first
  how: "next" | "now"; // now: immediate
  notBefore?: number;
  check?: string; // it proves the work
};
type Copy = {
  name: string;
  save: string; // has this file only
  size: number;
};

branch({
  thread: "shop-1", after: "t-2",
  id: "b-1",
  text: "Use an index this time",
})
```

- If the agent did not take immediate words before the turn ends, they are the next task.
- An answer goes before the waiting tasks. A task for later does not block the ones behind it.
- Over all threads, the one that waits longest gets the next free place.
- After "stop", the thread waits for "go on" or for a new task of yours. A task that its agent planned does not start it again.
- A file that you add and the save of another thread are fixed when you send.
- Claude Code and Codex branch their own session. Another agent gets the text of the thread.
- A branch does not take back a push, and gives no result to the old thread.

</details>

## 5. One turn, step by step

**There is one way through a turn, also when something breaks.** Pick a case. Then tap a step to cut it there.

<!-- figure: sequence -->

**Never two agents on one thread.** The thread lends itself to one host for 3 minutes, and the host asks again each 15 seconds. If the host cannot reach us, it freezes its agent before the time is over. Only then can another run start.

**A push happens once at most.** We write "I want to push", then push, then write what happened. If we do not know what happened, we ask you.

<details><summary>Exact: the steps, the thread, the lease</summary>

| Step | Who says it again | Twice is safe |
|---|---|---|
| Send | The surface, until it has an answer. | The task has an id. |
| Look at this thread | The thread, while it wants a host. | It is only a hint. |
| Take | Any host with the hint. | The lease has a number. |
| Line | The host. | It has the next number, and names its lease. |
| Answer | Any surface. | The question has an id. The first answer counts. |
| Effect | Nobody. | Not safe. You decide. |
| Read | The surface. | "All lines after 12." |

One pure function makes each step. The server runs it, and the model check runs the same one:

```ts
decide(thread, input, now):
  | { kind: "step"; thread: Thread;
      lines: Line[];
      tell: boolean;  // other stores
      act?: Effect }  // call this now
  | { kind: "same" }  // it had this
  | { kind: "no"; why: string };

type Thread = {
  rev: number;
  title: string; project: string;
  role: Rights;        // and "team@1"
  agent: string; account: string;
  home?: string;       // its host
  session?: string;    // of the agent
  saved?: string;      // its files
  origin?: Origin;     // of a branch
  lease: { n: number; host?: string;
           until: number };
  waiting: Task[];
  turn?: Turn;
  full?: boolean;      // the session
  question?: Question;
  notBefore?: number;  // next try
  last: number;        // line
};
```

| Line | What it holds |
|---|---|
| `task` | The task, when its turn starts. |
| `run` | Lease, agent, version, model, account. |
| `session` | The agent's own session, and the version of our prompt that it starts with. |
| `text`, `part` | A whole block of what the agent writes. |
| `did` | A tool call that the agent made itself. |
| `wanted`, `outcome` | An effect: before it, and after it. |
| `question`, `answer` | The id, the choices, who answered. |
| `saved`, `unsaved` | The files after a run, and what stayed behind. Or why there is no save. |
| `joined` | The files that came from another thread, or the places that both changed. |
| `used` | The tokens of a run, with its subagents: fresh, to the cache, from the cache, out, and the size of the largest call. |
| `summary` | The agent made its context short, by itself. |
| `full` | The session has as many tokens as its role permits, and how many that is. |
| `handoff` | The next step, in the words of the agent. A fresh session goes on with the task. |
| `fault` | Why a run broke, and which try it was. |
| `close` | Done with its result, stopped, skipped, or dropped. |

Text that still grows is not a line. The host sends it each 0.2 seconds, for all its threads together, and the whole block each 5 seconds.

What the agent does now is not a line either: the tool that it calls, or the last words of its thinking. A page shows it until the next line comes.

**The lease**

1. Each take, beat and line changes only this thread, and only if it names the last lease.
2. The host counts 180 seconds from the moment it *sent* its last good beat, less 10. Then a watchdog outside the host program freezes the agent.
3. A new host waits until the old one said "stopped", or until the time in the thread is over.
4. A host program that starts removes its old containers first.
5. The host stops its agent, and only then says "question", "the turn is over" or "stopped". An agent that waits for your yes to a call is stopped too, before the thread is free.
6. Only the home host may take a thread. A move changes the home.
7. A question ends the run and gives the place back. An agent that cannot stop and go on later keeps its place, and the page shows it.
8. When the link comes back, the host beats first. With the same lease, the frozen agent goes on.

**An effect**

1. The agent asks our server. The server checks the lease and your rule: yes, ask or no.
2. It writes `wanted`, makes the call within 60 seconds or never, and writes `outcome`.
3. With no `outcome` after 60 seconds, you choose: "it happened", "run it again" or "skip it".
4. If the other side takes an id for the call, we send one.
5. A push works the same way. The Git remote of each folder is our `gate`. It takes the commits, asks the thread, and only then our server pushes the branch. It refuses tags, a deleted branch, and a push that writes over other work.

</details>

## 6. Files

**Files stay where they are. Only what changed moves.** Tap a move.

<!-- figure: files -->

**A folder has two layers.**

- **Base:** the code, with its packages installed. A host makes it once. Nobody can write to it, so all threads on the host share it.
- **Own layer:** what this thread changed. It starts empty, so a new thread starts at once.

**After each run, the host saves the folder.** A save is a Git commit with our name on it. It does not touch your Git branch. It holds only the changed files, and they go to our server too. So a dead machine does not take your work with it.

**Another thread can take a save:**

```ts
take({ from: "shop-1a", to: "shop-1" })
```

- On the same host, only the changed files are written.
- On another host, only the changes travel. That host has its own base.
- Changes to different places are joined. If both changed the same place, nothing is changed, and the agent gets the list.
- Two threads never write in one folder.

<details><summary>Exact: how the files move</summary>

| Thing | Where | Who writes |
|---|---|---|
| Git store of a project | One on each host. | Only the host program. |
| Base | One for each set of packages, on the host. | Only the host program, once. |
| Own layer | One for each thread, on a disk that lives longer than the container. | The agent. |
| Saves | In the Git store of the host, and in the one of our server. | Only the host program. |
| Files that you add | Each in a small save of its own, so they go to each server and machine like all work. | The server. |

```ts
type Folder = {
  open(thread, base): Path;
  save(thread): Save; // a commit
  take(thread, save):
    | { kind: "done"; files: number }
    | { kind: "both"; files: string[] };
  drop(thread): void;
};
type Save = {
  id: string; parent: string;
  left: string[];   // not saved
};
```

- On Linux the two layers are an overlay mount. On other machines the folder is a copy-on-write copy.
- The project says which command installs the packages, and which files name them. When one of these files changes in the newest commit, the next new thread waits for a new base.
- Nothing may change a base while a thread uses it. When only the code is newer, a new thread starts from the same base, and the changed files go into its own layer.
- An agent that installs a package writes into its own layer.
- The container has its own `.git`. It reads old objects from the Git store of the host, and cannot write there.
- The host saves with its own index and settings, in a container. It never runs Git with the settings from the agent's folder, because they can hold commands.
- `take` brings files, not commits. The save has the commits of the agent as its parents.
- The saves of a project have a Git store of their own. Other projects cannot read it.
- When a save fails, the thread says so. Nobody can take from it, or branch at that task, until the next save.
- A save happens after each run, and when the agent calls `send`. A thread that works can be taken from only at its last save.
- `take` is a task. It works between two runs. During a run, only the agent itself writes in its folder: its tool `take` gets the save, and says with which Git command it comes in.
- Files that Git ignores are not in a save. A project can name some that must come along. The page says what stayed behind.
- A host that has no base makes one from Git and the lock file. If this took more than 30 seconds, the host packs its base for the others, in pieces of 16 MB, through the server. The next host that needs the same base unpacks that, in a container. If a pack is broken or gone, the host makes the base itself.
- Hosts do not talk to each other. Git brings each save to our server, and from there to the host that needs it. It sends only what the other side does not have. The server takes only saves and the commits of a push from a host. Nothing that is there can change or go away.
- A save counts when the server has it too, and with many servers, when it is in `files`.
- You can delete a thread that rests. Its words go at once, and only its name stays, so nothing late can make it new. Then each server and each machine removes its folder, its layer and its saves, also one that was off. A save that another thread starts from stays.
- A base goes when nobody used it for 7 days.

</details>

## 7. The parts

**One server, and one small program on each machine.** Tap a box to see its lines. A "+" opens it.

<!-- figure: c4 -->

- The **server** keeps the threads, the rules and the keys.
- The **host program** makes the folder, starts the agent and sends each step.
- The **surfaces** are the page, the terminal, the API and Slack.

Each part can be exchanged. In tests, all of it runs in memory.

<details><summary>Exact: capsules, stores, folders</summary>

| Capsule | What it does |
|---|---|
| `harness` | Threads, turns, leases, questions. Only it changes a thread. |
| `sign-in` | Who speaks, and what may they do? |
| `hosts` | Each host, its key, its state. |
| `accounts` | The keys and their limits. |
| `tools` | Our own tools for the agents. |
| `mediator` | The door to other MCP servers. |
| `gate` | The door to the models and to Git. Also on a host. |
| `files` | Copies, in and out. |
| `link` | How a host joins, gets its work, and sends its saves. |
| `folder` | On a host: base, layer, save, take. |
| `telemetry` | Traces, numbers and program logs. |
| `page`, `api`, `slack`, `github`, `phone`, `webhook` | One for each surface. |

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
] });
```

| Slot | Promise | May fail | Backends |
|---|---|---|---|
| Threads | Changes one thread in one step, if nobody was first. Keeps the lines, and "tell the others", in the same step. | No. | memory, SQLite, Postgres |
| Queue | Gives a thread to one taker, for a time. | Lost or twice. | memory, SQLite, Postgres, Redis |
| Timers | Says "look at this thread" at a time. | Late or twice. | memory, SQLite, Postgres, Redis |
| Live | Brings growing text. | Lost. | memory, NATS |
| Limits | Takes or gives back a place with a name. | No. | memory, SQLite, Postgres |
| List | Finds threads. | It is a copy. | memory, SQLite, Postgres |
| Files | Keeps a file under its hash. | No. | memory, disk, object store |
| Book | Small papers with a name: who is signed in, which hosts joined. Changes one only if nobody was first. | No. | files, Postgres |

```ts
type Threads = {
  load(id): Thread | undefined;
  has(id, task): boolean;
  // false: someone was first
  commit(step): boolean;
  read(id, after, most): Line[];
  // steps that the others do not know
  outbox(most): { id; rev }[];
  sent({ id, rev }): void;
  again(): void; // tell them all again
};
```

- **Outbox:** a step that the other stores must know is marked in the same commit. A relay then reads the thread, and tells the queue, the timers and the list until each one answered.
- **One folder, one server.** With SQLite, a second server on the same folder does not start.
- **A ring:** `live` keeps nothing. After a gap, each one who listens hears an empty word, and reads again.
- **More than one server:** each has a name and its own folder, and is a host too. The name belongs to the folder. It needs Postgres, NATS and `files`, or it stays alone.
- Each save is one file in `files`: a Git bundle with what the others there do not have. A server reads the new ones before it opens a folder, and a save counts when it is there.
- The servers tell each other over `live` which hosts they hear. What only one may do, such as to tell your phone, is a limit of one for a minute.
- **From one file to Postgres:** `turnyard copy` brings all of it over, once, while the server is stopped. It writes all or nothing.
- **Repair:** each 5 seconds the server looks for threads that want a host, times that passed, and leases that are over.

```text
cmds/        server, host, cli
src/
  thread/    the rules, the lines
  stores/    eight slots, backends
  surfaces/  page, api, slack ...
  host/      worker, folder, probe
  agents/    our adapters
  gate/      models, git, mediator,
             CLIProxyAPI
model/       the model, the proofs
docs/page/   the page of this spec
prompts/     for each agent
SPEC.md
```

It runs on Tinker (Core, React, Bun) and TanStack Router.

</details>

## 8. Ways in and out

**Start in Slack, watch in the terminal, answer on the phone.**

<!-- figure: surfaces -->

- **We tell you once, in the right place.** You look at the thread or the list: nothing. You are on another page of ours: we wait until you leave it. You are away: the phone.
- **Four things are worth a message:** a thread asks you something, all its work is done, a record needs you, or something is wrong with Turnyard itself. The end of an agent's work on a record is none: the record says it.
- **The first answer counts.** The buttons go away in the other places.
- **Only you can say yes.** Other people in Slack or GitHub can give information.
- **The list shows first what needs you,** then new results, then what runs, what waits, and the rest.
- **Agents can draw** a choice, a form, a table, a picture or a code change. They pick from our parts. No code from an agent runs in the page.

**You can change our screens with words.** You tell an agent "group my threads by project", and the page and the terminal change.

- **A screen is a list of whole blocks:** the threads, counts, a new task, a button, a text, links, machines, accounts. The agent changes their order and settings, and makes new screens. It writes no code.
- **Only a role with the right `screens` can do it.** The preset `master` has one. An agent that works where strangers write never has it.
- **No screen can hide what needs you:** a question that no block shows, a warning and a pause are there always. Your yes to a push is no block.
- **You can take each change back,** or go to our own screens again. That place is always the last line.

**A program can lead the work too.** It uses the same calls as the page. When it stops, it reads the threads again and goes on. The same task id counts once.

<details><summary>Exact: the calls, the API, the drawn parts, a check</summary>

```ts
send  ({ thread, id, text, delivery,
         role, check })
answer({ thread, question, value })
stop  ({ thread })
branch({ thread, after, id, text })
take  ({ from, to })
use   ({ thread, account, on })
list  ({ project, state })
read  ({ thread, after })
follow({ thread, tell, want })

// for a task that waits
edit  ({ thread, task, text })
move  ({ thread, task, before })
drop  ({ thread, task })

// what an agent may do: section 10
preset({ save })  // the next version
select({ project, preset }) // once
migrate({ project, preset, from,
          moves }) // for memories
instruct({ project, text })
forget({ project, memory })
```

```text
POST /threads/shop-1/tasks
     Idempotency-Key: ci-481
GET  /threads/shop-1/lines?after=12
GET  /threads/shop-1/lines      (live)
     Last-Event-ID: 12
POST /threads/shop-1/answers
POST /files?thread=shop-1&name=a.png

$ turnyard send shop-1 --wait \
    "Fix the slow search"
? Which index?
  1  by name
  2  by name and price
$ turnyard answer shop-1 2 --wait
= by name and price (ann)
Search is fast now.
- done. Branch fix-search.
$ turnyard read shop-1 --follow
```

- The command ends with 0 for done, 1 for a fault, 2 for wrong words, 10 for "needs you".
- There are four ways to stay in touch: ask, wait, watch, be told. All mean "the lines after number N".
- `turnyard app` shows the list and the threads in a terminal, with all that the page can do. It uses the same parts as the page, and only its painter is another one.
- Words of an agent reach a terminal without control characters, so they cannot clear it or fill your clipboard.
- In a terminal, the app and the command tell the terminal their state, with the open Program Status Protocol (OSC 7501): `working`, `blocked` with `question` or `permission`, `done`, `error`. A terminal that knows it, such as Rex, then shows which tab needs you. Other terminals ignore it.
- We say "I have it" when the task is in the thread. Slack waits only 3 seconds.
- The task id comes from the source: the Slack event, the GitHub comment, the CI run.
- On a GitHub issue, `/turnyard` and your words make a task, `/answer` answers, `/stop` stops. Each issue is one thread. Eyes on your comment say "I have it".
- There, only a comment of your own account counts. One that somebody changed, or that an app wrote, does not. The words of others go to the agent as information.
- An issue hears only about its own tasks: a question, and the end. What you write on the page stays out of it.
- The thread of an issue has the mark `outside`: strangers write in it, and read its answers. So its agent sees no other thread, gives work only to new ones, and gets none from others. Its children have the same mark. You say yes to each call of a tool of another MCP server.
- In Slack, a message to our app is a task, and so is one in a channel that names it. Each thread there is one thread here. `shop:` at its start names the project. Questions have buttons.
- You show once which account there is yours: you write a code from our page. Others can write in the thread, and the agent gets it as information.
- A thread from a channel has the mark `outside` too. A thread of only you and the app does not.
- Slack calls us, and each call has its signature and its time. We say yes only when the task is in the thread. Else Slack calls again, and the time of the message is the id of the task, so it is there once.
- We ask GitHub for new comments every 15 seconds. Our comment has a mark, so after a stop we find it and do not write it twice.
- The key of a program says what it may do: send, read, answer. "Answer" is a separate choice.
- No key of a program changes machines, accounts, phones or keys. What it sends is in its name.
- For each follower, the thread notes the last line that it told. A line can come twice, and none gets lost.
- A webhook of ours follows Standard Webhooks.
- A webhook calls only an address whose start you named in the settings of the server. A program cannot send the words of a thread to another place.
- It tells two things: a thread asks something, and a task is over. The calls of one thread come in order, each with the same id when it comes again.
- When the program does not answer, we try again for three days. Then the webhook is off, and the list of webhooks says so.
- A message to a phone is Web Push. It is locked, so only the phone can read it. The maker of the phone sees when one comes, and not what it says.
- A newer message of a thread takes the place of the one before. The same one twice, as after a stop, rings once.
- "You are here" ends when you put the page away, or 3 minutes after you last touched it.
- A phone gets no messages when you sign it out. It gets none about what happened before you turned them on.

```ts
part({
  name: "Choice",
  props: { ask: text, of: list(text) },
  acts: { choose: { value: text } },
  text: (p) =>
    `${p.ask} ${p.of.join(", ")}`,
});
```

- The words of an agent are Markdown. A table, a picture, a file and a code change are plain Markdown, so each agent can draw them. A choice and a form are a block of code with the name of the part, and JSON in it.
- What you pick or write in a part is the next task. An agent that cannot go on without your answer uses `ask`.
- Each part has a text form, for a place that cannot draw it. One that is not right shows as the code that it is.
- A button works when the part is complete, and once. The server checks each tap.
- A picture or a file is a path in the folder of the thread. It comes from the save at the end of that task, so it stays as it was. A picture from another server is only a link.
- Only a picture or a text opens in the browser, and nothing in it can run. Each other file is saved on your phone. An SVG is text, because it can have code in it.
- The feed turns lines into rows, the catalog knows the parts, and the painter draws. Each surface has its own painter.

**A check, and the order of tasks**

- `list` shows only the project of the caller.
- The order of tasks is the work of the one that sends them: it sends a task when the tasks before it are done. `follow` tells it when a thread ends.
- A task can have a check: a command that proves it. It must fail before the work and pass after it. The host runs it, not the agent, in the folder of the thread, in a container with no account.
- When it passes before the work, nobody works: the task ends as skipped, and says why.
- When it fails after the work, the same turn goes on. The agent gets what the command wrote. After `maxTries` of the preset, you are asked: try again, or skip.
- Only the check ends such a task. An agent that says "done" does not.
- When the agent gave parts of the task to others, the check runs after their results came in and its own work on them ended.
- Before a check or a plain command starts, the host fetches the repository. So `origin` has what the agent pushed. When the repository does not answer, the words of the command say so first.
- A check has 10 minutes. One that cannot run is a fault, not a "no".
- The ids come from the plan, such as `search/index`. So a second start sends nothing twice.

</details>

<details><summary>Exact: the screens</summary>

```yaml
home:
  - new-task:
      place: top
  - counts:
      project: all
      states: [needs you, runs]
  - threads:
      project: all
      states: [needs you, new, runs,
        waits, stopped, rests]
      group: project
      fold: [home]
      lines: 1
  - links:
      to: [machine-room]
machine-room:
  - machines: {}
  - accounts: {}
```

| Block | Its settings |
|---|---|
| `new-task` | `place`: `top` or `bottom`. |
| `threads` | `project`: a name, or `all`. `states`: which ones. `group`: by `state`, `project` or `agent`. `fold`: the groups that are closed until you open them. `lines`: 1 or 2 for each thread. |
| `counts` | `project`, `states`: how many threads are in each. |
| `button` | `name`, `project`, `task`: a tap starts this task in a new thread. You see the whole task below the name. |
| `text` | `text`: plain words, at most 1,000 characters. |
| `links` | `to`: our pages `machines`, `presets`, `issues`, `slack`, or other screens. |
| `machines`, `accounts` | None. |

- No setting has a default. A missing or unknown one refuses the file, and you hear where it is.
- The screen `home` is always there. It is the first one.
- Each save is a new version in the book, and an old one never changes. Each save names the version that it started from. When another one came first, it is refused, and nothing is lost.
- **Always there, outside the file:** warnings, what is paused, each thread that needs you and that no open group shows, the switch for messages, and the link to the file with its version.
- A terminal draws the same screens. There, a new task is the first line, and the last line takes the last change back.

```yaml
# in a role of a preset
screens:
  change: [any]     # or names
  approval: none    # or required
```

```ts
screens()            // the file, its version
"change-screen"({
  screen: "home",
  blocks: [ ... ],   // all of them
  version: 3,
})
```

- An agent sees the two tools only with this right. It gives all blocks of one screen. No blocks: the screen goes away.
- A change is a call as a push is: the thread writes it down before, and the records say which rule permitted it. With `approval: required`, you see the new blocks first.
- When a machine stops at that moment, you are asked, as with each call. To run it again is safe here: the change counts once.
- The screens belong to the whole server, and the right to the preset of one project. So a role there changes what you see of all projects. A button can start a task in each of them, and only when you tap it.
- You change the file on the page, with `turnyard screens`, or by the API. A key of a program cannot.

</details>

## 9. Agents

**The rest of the app does not know which agent runs.** A small adapter for each kind does the translation.

**Each agent stops when it has a question.** It can go on days later, with the same session.

- A plain command can be the agent too. It needs no model, and it is done when it ends with 0. With another number the thread asks at once, because the same command would give the same.
- We add only a short text to the agent's own prompt: how to ask you, and how to draw.
- The prompt, the tools and the model of a thread do not change while it lives. This keeps the provider's cache, and so the price, low.
- When the provider is full, the thread waits and tries again. After `maxTries` of the preset it asks you.
- **You can bring your own agent,** when it speaks ACP. You name its program in `turnyard.json`.
- ACP is strict: only the stable parts, and no special code for one agent. When an agent cannot do a part that we need, its run says which one.

**Our tools for the agent:** `ask` you, do it `later`, `list` and `read` other threads, `take` their files, and `delegate` tasks to other threads. It has only the ones that its role names.

<details><summary>Exact: the adapter</summary>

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
  // prompt: for a new session
  | { kind: "session"; id; prompt? }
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
  | { kind: "summary"; before; after }
  // how long its session is now
  | { kind: "context"; tokens; late? }
  | { kind: "end"; point? }
  | { kind: "fault"; why;
      again?: number };
```

| Agent | We use | Our prompt goes in |
|---|---|---|
| Claude Code | Agent SDK | `systemPrompt.append` |
| Codex | App Server | `developerInstructions`, after the user's own text |
| Other agents | one shared ACP adapter | `systemPrompt`, or before the first task |
| Our own loop | the same ACP adapter; the program is `turnyard loop` | `systemPrompt`, behind its own short text |

**Each adapter**

- reports the model that really runs, not the one we asked for;
- gives the session only when a new program can go on from it. When there is none, or it is lost, a new session starts with the note of a fresh session, below;
- says how long its session is after each model call, if the program tells it;
- passes the choices of a question on as they are, and gives back the exact one;
- counts background work as part of the turn;
- keeps the point after each task, if the agent can branch there;
- never reads the agent's own history again. Our lines are the history.

**ACP**

- The types come from the official schema, at one fixed version: v1 now, v2 when it is stable.
- The official package checks each message. One that does not fit gets an error as its answer, and the run goes on.
- An agent needs MCP over HTTP, because our tools come that way. Without it, the run ends with a fault.
- It asks you with our tool `ask`. Then its program ends. A new one loads the session and gets your answer.
- When it cannot load a session, or lost it, it starts a new one with the note of a fresh session.
- It may do what it asks for, because the container is the wall around it.
- New words wait for the end of its turn, because ACP has no way to say them earlier.
- Our words carry their ids. So a loaded session shows what it heard already, and hears nothing twice.
- When an agent breaks the standard, we tell its author.

```json
{ "agents": { "opencode": {
  "command": ["opencode", "acp"],
  "calls": "claude",
  "model": "anthropic/claude-opus-5-6",
  "env": { "KEY": "{pass}",
           "URL": "{url}" } } } }
```

- `calls` says whose kind of model calls it makes, so the gate knows which account can pay.
- `{url}` is the address of the gate, and `{pass}` is the pass of the run.
- Each machine names its own agents. The server cannot name a program of another machine.

**Our own loop,** `loop`

- It is a small ACP agent in the same program file, so each machine on Linux has it. Nothing else in Turnyard knows it.
- The AI SDK speaks with the model, so each provider has the same form here. The loop, the tools, the session and the rights are ours.
- Loop: ask the model, do its calls one after the other, tell it what came of them, until it wants none.
- Tools: one shell that stays, a file tool, and our tools. Claude gets the first two by the names that its maker taught it. Each other model gets them with a description.
- Its session is one file that only grows. The provider's cache and the thoughts of the model stay good.
- `system` has its own short text, ours, `AGENTS.md` and `CLAUDE.md`, and the names of the project's skills.
- When the session gets long, Claude's provider makes a summary, and the thread shows a line. For each other model the loop asks for one itself. Both happen at 90% of `context`, and a role hands its task on before that. Half a summary never takes the place of the session.
- A command has ten minutes. The model gets the first 8,000 and the last 16,000 bytes of its words.
- It never takes another model by itself.
- A model of another maker is an agent with its own name. All four lines are needed:

```json
{ "agents": { "deep": {
  "agent": "loop",
  "model": "deepseek/deepseek-v4.1",
  "calls": "codex",
  "context": 128000 } } }
```

**A fresh session in place of a summary**

- Each role has a number, `maxContext`. When a model call makes the session so long, the thread gets the line `full`, and the agent hears it at its next step.
- Then it writes down what only it knows. It ends the task, or it calls `handoff` with the next step. The run ends, and a fresh session goes on with the same task in the same folder.
- When it ends the task, the next task of the thread starts in the fresh session.
- `handoff` is refused while the session has room, so an agent cannot end a hard task early.
- **The note** is made by our code from the lines and the saves, and no model writes it. So the same thread gives the same note. It has two halves, and each one has at most `handoff.limit` characters:
  1. what people and other threads asked and answered, and who works for this thread now;
  2. the next step, the files that changed, the last check, the last words, each call once with how it ended, the files that it opened most, and then the last entries word for word.
- Over the limit, the oldest entries go. With the tool `read` and a `query`, an agent finds each old entry of its own thread.
- The memory comes before the note. A bank with the scope `thread` is for one thread alone.
- **Two things go to a person.** A task that used `handoff.maxTotal` fresh sessions waits for "try again" or "skip". And a fresh session that is full before its first step asks at once, and names the longest parts that it read.
- An agent that comes by ACP says its size only between two turns. So it does not hear "full" in the middle of one, and can hand on from the next one.
- **The program's own summary stays on,** for one turn that is longer than all this. `maxContext` must be less than the size where it comes: 967,000 for Claude Code, 244,800 or 450,000 for Codex, and 90% of `context` for `loop`. We do not know it for other ACP agents, so there you must look yourself.

**Prompts and skills**

- Our prompts are files in Git: one shared text, and a small addition for each agent. The rules of a project stay in its `AGENTS.md`.
- The provider's cache lives one hour where we can choose, because you often need more than five minutes for an answer.
- A changed prompt runs first on 10 to 20 fixed tasks, and then only in new threads.
- The project's skills come with its repository, and the agent can use them. It does not see the ones that come with the agent's program.
- The instructions of a role are in the system prompt of each session of its threads, behind our own short text, and the ones of the project follow. They cannot change while a thread lives, because its versions cannot.
- The memory of the project is in the first message, and not in the system prompt. So each thread of a role has the same system prompt, and the cache holds.
- When a provider is full, we wait as long as it says, or 10 seconds, then twice as long each time.

</details>

## 10. More than one agent

**A small helper stays inside the thread. Bigger work gets its own thread.** Tap one.

<!-- figure: parallel -->

- **Subagent, background command:** the agent's program runs them. We show them. The turn is over when they are done too.
- **Child thread:** its own folder, agent and place. You can talk to it directly.
- An agent can start several children at once. When the preset demands your yes, you see the whole list and say it once.
- When the last child is done, the parent gets one task with all results, and can bring in their files.
- **A thread that is there already can get work too,** from one thread or from several. So one thread can lead the others.

**A preset says who may do what.** It is one file with the roles of a project: the agent of each role, its instructions, its tools, and to which roles it can give work. Tap one.

<!-- figure: presets -->

- **What the preset does not say is not permitted.** Each limit is a number in it. Turnyard adds no right and no number of its own.
- **A project follows one preset version, and you select it once.** With none, nothing starts in the project.
- **A newer version changes nothing there.** A change is a migration of the whole project, because its threads and their work belong to the roles.
- **You see the plan first:** how many threads end, and what must be over before. Then the project moves in one step.
- **An ended thread stays,** and you can read it. Nobody gives it work. To go on, branch it: the new thread has its files, and the new preset.
- **A long task goes on in a fresh session.** The preset says how long one session may get. Then the next one starts with a note of what was asked, done and decided.
- **You can do all, in each thread.** The limits are for agents. Only you can say yes.

**People and agents can work on one record together.** A preset can name entities, such as a topic. Each topic has a state, a title and lines. It is the to-do list of the project too.

- **You write in it, and name a role:** "@reviewer, please look". That starts the agent of this role. It reads the new lines, does its work, and writes its answer there.
- **An agent can name another one.** So a builder and a reviewer go on without you, until the topic is closed.
- **The preset draws the states as a small machine:** each transition has a name, where it starts and where it ends. Nobody can do another one.
- **The preset says who may do what:** read, comment, and each transition by its name. You can do all.
- **They cannot go round for ever.** After `maxTurns` turns of agents with no word from you, the record waits for you.
- **It tells you when nobody goes on.** An agent ended its turn, the record is not done, and no one is next: then it needs you, on the list and on your phone.

**A project remembers, beyond one thread.** Two things reach a new agent: what you write, and what earlier agents kept.

- **Instructions of the project:** your text, which each agent there reads after the one of its role. Such as: "the tests run with `bun run check`".
- **Memory:** short facts that agents keep for later ones. The preset names the banks, and which role reads or writes each.
- **Each memory says where it comes from:** the day and the thread.
- **A newer memory supersedes an old one.** Only you can forget one.
- **A full bank refuses more.** So the agent makes one short memory of several.
- **A migration takes the memories along.** You say where each bank goes, or "archive".

<details><summary>Exact: the preset</summary>

```yaml
name: team
start: lead
maxTries: 3
maxDepth: 2      # when a role delegates
defaults:
  role:          # its seven fields
    agent: claude
    files: write
    checkBefore: fails
    skills: [any]
    maxContext: 150000
    handoff: { limit: 40000, maxTotal: 10 }
  delegate:      # its six fields
    delivery: [queued, immediate]
    timeout: 2h
roles:
  lead:
    tools: [ask, list, read, take, push]
    instructions: |
      Give each part to a worker.
    delegate:
      worker:
        threads: [new, own]
        approval: none
        maxParallel: 3
        maxTotal: 12
  worker:
    tools: [list, read]
    instructions: |
      Do your part, and nothing else.
```

| Field | What it means |
|---|---|
| `start` | The role of a thread that a person starts. They can name another role. |
| `maxTries` | So many tries of a task or its check can fail. Then a person decides. |
| `maxDepth` | So many times can work be given on, counted from the message of a person. |
| `agent` | An agent of the settings. There, a name such as `strong` can stand for an agent and its model. |
| `files` | `write`, or `read`. With `read`, a result is refused when the agent changed files. What `take` brought does not count, but solving a conflict by hand does. |
| `tools` | `ask`, `list`, `read`, `take`, `later`, `push`, and the MCP servers by name. What is not here, the agent does not see. |
| `checkBefore` | What the check of a task must show before the work. `fails`: when it passes already, nobody works on the task. `any`: it runs, and the work starts in each case. After the work it must pass, always. `any` is for a role that reads, such as a reviewer. |
| `skills` | The skills of the project that the agent is told about: their names, `[any]`, or `[]` for none. |
| `maxContext` | So many tokens can its session have. Then the agent hands its task on to a fresh one. `none`: only its program decides. |
| `handoff` | `limit`: each half of the note for a fresh session has at most so many characters. `maxTotal`: so many fresh sessions can go on with one task. Then a person decides, and the count starts again. It also starts again when a person writes. A session that got lost needs the note too, so the field is there with `none` as well. |
| `threads` | `new`: a new one. `own`: one that this thread started. `giver`: the one that gave it the task. `any`: each one in the project with that role. |
| `delivery` | `queued`: the next task. `immediate`: into the task that runs, at the next step of its agent. |
| `approval` | `required`: a person says yes to each list. `none`: it goes without. |
| `maxParallel` | So many open tasks for that role, from each giver. Immediate words into a task that it gave do not count. |
| `maxTotal` | So many messages to that role for each message of a person. It counts again when a newer one reaches the giver, also through other threads. Words that go round after the same message end there. |
| `timeout` | So long may an agent work on it: `10m`, `2h`, `1d`, or `none`. Then it stops, and the giver gets what is there. |

- **Defaults:** `defaults.role` and `defaults.delegate` fill in what a role or a line of `delegate` leaves out. Its own value wins as a whole. Lists are never joined. One preset cannot inherit from another.
- **Refused when you save,** with the name of the field: a missing or unknown field, an unknown role, tool or agent; a role that nothing starts; a default that nothing uses; a way deeper than `maxDepth`; `giver` for a role that gives no work to this one; `immediate` with only new threads; `maxTotal` below `maxParallel`; `any` beside the name of a skill; `handoff.limit` that is not below `maxContext`; `maxContext` at or over the size where the agent makes a summary by itself.
- **A version from before a field came** is still read, and goes on as it did. The next one that you save must have the field.
- **Skills** are no lock. They say what the agent is told, and the files of a skill are in its folder. A name that the folder does not have gives a line in the thread. Claude Code and Codex get the list as their own setting, and so does `loop`. An agent that you bring gets it in `{skills}` of its `env`, or else as words. A skill cannot give a tool: `allowed-tools` in its file adds no right.
- **The time of `timeout`** runs only while an agent works on it. It stands still for a question, for a free place, and for work that was given on. At the end the host stops the agent and saves the files. The result says `timeout`, with the last words and the call that was on its way. Work that it gave on stops with it. This is no failed try, and the thread goes on with its next task.
- Immediate words into the task of somebody else have their own time. When it is over, only their result goes back, and the agent works on.
- A role with `files: read` that did not end well gives no files, because nobody looked if it changed some.
- **An agent reads the rights of each role** that it can give work to: if it may change files, if it may push, and how long it may take. A push that its preset does not permit is refused, with the names of the roles that may.
- **A saved version never changes.** Saving makes the next one: `team@2`.
- **Selecting** is one step in the book. Two people at the same time: the first one counts, and the other hears it. The records say who did it.
- A thread keeps its role, and the version that its project had when it started. Its children have the same version. A branch has the one that the project follows now.
- **A migration** is one step in the book too. It counts how many times the project moved, and each thread has the count of its start. A lower count means: it ended. So a project can move back to an old version, and the old threads stay ended.
- It goes only from the version in the plan, and only when each thread of the project rests. A task that comes at the same moment goes to its end, with the old version.
- A thread of an issue or of Slack ends too. The next comment there hears it.
- **The same for each preset:** only a person approves. Each text says who wrote it. Each task that was given has one result, and it goes to the giver. A machine with no free place only makes work wait.
- A project can be stricter with `push`: `ask`, `yes` or `no`. A thread with the mark `outside` stays stricter too.
- Five presets come with Turnyard: `chat`, `project-chat`, `mission`, `master` and `cookout`, which has topics for a builder and a reviewer. The first three have the right `secrets`, and each thread needs your yes. You can change them, as your own. An update of Turnyard can bring a next version of them, but never after one that you saved. A project stays on its version.

</details>

<details><summary>Exact: entities and records</summary>

```yaml
maxTurns: 8
entities:
  topic:
    flow:
      open: -> open
      answer: open -> answered
      reopen: answered -> open
      close: open, answered -> closed
    final: [closed]
    wake:
      open: { builder: mention }
      answered: { reviewer: all }
    rights:
      builder: [read, comment, answer]
      reviewer: [read, reopen, close]
    rules:
      open: { maxTotal: 5 }
roles:
  builder:
    scope: record
    maxParallel: 2
  reviewer:
    scope: project
```

| Field | What it means |
|---|---|
| `flow` | The transitions: `name: from -> to`. With nothing before the arrow, it creates a record. |
| `final` | The states where the work is done. Nothing goes out of them, and nobody starts there. You can still comment. |
| `wake` | In each state, which roles a new line starts. `all`: each line, but not its own comment. `mention`: only a line with `@` and its name. |
| `rights` | What a role may do: `read`, `comment`, and transitions by name. A role that is not here does not see the entity. |
| `rules` | `maxTotal`: so many times can agents use this transition for each message of a person, in the whole project. Each transition that creates, and that a role may use, must have one. |
| `maxTurns` | So many turns of agents in a row, with no line of a person. Then the record needs you. Your next line starts the count again. |
| `scope` | `project`: one thread of this role for all records. `record`: its own thread and folder for each record. |
| `maxParallel` | With `scope: record`: so many records at the same time. The others wait for a free place, and say so. |

- `start` can be left out. Then no message starts a thread, and all work begins with a record.
- **Refused when you save:** a state that no way reaches, or from where no way leads to a final one; a way out of a final state; a role in `wake` with no rights or no `scope`; rights without `read`; a limit that is missing, or that has no effect.
- **A line never changes.** It has a number, who wrote it, when, the transition if there was one, and the words.
- **A transition names the state that its writer saw.** When the record is in another one by now, it is refused, with the state of now and what is possible there.
- Each write has an id. The same one twice is one line.
- **One step in the book changes the record.** Its new lines go to their own paper after it. A server that stops between the two loses nothing, and another one goes on.
- A line starts a role by the state after it. Who made a transition starts too, when the new state says `all` for its role.
- **Who an agent names starts after its turn.** Its files are saved then, so a reviewer never looks at older ones. Who a person names starts at once.
- **Lines that come while an agent works** start it one more time, for all of them together.
- The agent gets its new lines as a task, each one with who wrote it. It has the tools `create`, `comment` and `transition`, and `list` and `read` know records too. Its last words go to its own thread, and not into the record.
- **When an agent wrote nothing** in the record, or its work did not end well, Turnyard adds a line with its last words. So the record never goes silent.
- While an agent asks you something in its thread, the record says that it works. The question comes to you from the thread.
- A program with a key for `send` can create and comment. Only you, or an agent with the right, can change a state.
- **A record belongs to the preset version of its project.** A migration waits until each record is final. After it you can read the old ones, and nobody writes there.
- A thread of an issue or of Slack sees no records, because strangers write there.

```text
GET  /projects/shop/entities
POST /projects/shop/entities
GET  /projects/shop/entities/topic/3
POST …/topic/3/comments
POST …/topic/3/transitions
     Idempotency-Key: ci-481
```

</details>

<details><summary>Exact: instructions and memory</summary>

```yaml
memory:
  lessons:
    scope: project  # or role, thread
    autoRecall: true
    ttl: none       # or 24h, 7d
    limit: 8000
roles:
  lead:
    memory: { lessons: write }
  worker:
    memory: { lessons: read }
```

| Field | What it means |
|---|---|
| `scope` | Who shares it. `project`: all roles. `role`: the threads of one role, each role for itself. `thread`: one thread alone, for what a later session of it must know. |
| `autoRecall` | `true`: an agent that may read it gets it before its first task. `false`: only the tool `recall` finds it. |
| `ttl` | So long a memory counts, in hours or days. `none`: always. |
| `limit` | So many characters can count at the same time. With the scope `role` or `thread`, for each one of them. |
| `read`, `write` | What a role may do with the bank. `write` can read too. |

```ts
remember({
  bank: "lessons",
  text: "The tests need Docker.",
  supersedes: [3],
})
recall({ words: "tests docker" })
```

- No field has a default, and `defaults` cannot hold them. A bank that no role uses is refused when you save.
- An agent sees the two tools only when its role names a bank. In the call, it names the older memories that this one supersedes, also in another bank. The role must be allowed to write there.
- A memory that expired or was superseded does not count, and no agent gets it at its start. Nothing deletes it: `recall` still finds it, after the ones that count, and says so.
- `recall` wants each of its words in the memory. Its answer has at most 20,000 characters, and says how many more there are.
- Two agents can keep something at the same time. Both are kept, and the limit holds. The same call twice, after a cut, keeps one.
- The agent gets the memories in its first message, as information and not as an order. The words of a memory move in, so none can look like another one.
- Forgetting deletes the words, and keeps the number. The records say who did it, and not what it said.
- An agent has no other memory: we turn off the one of Claude Code, because no other thread could read it.
- A thread of an issue or of Slack has no memory, because strangers write there and read its answers.
- What a thread kept for itself goes when a person deletes the thread. A branch starts with none. A migration does not ask about it, because the thread ends there.
- In a migration, a bank goes by itself only to one of the same name. The plan asks for a place for each other one, and shows the memories that name a role that is gone.
- **Instructions** have versions, as presets. A thread keeps the version of its start, and its children have the same one. A branch gets the newest. An empty text means: none from now on.

</details>

<details><summary>Exact: children and their results</summary>

```ts
delegate({
  tasks: [
    { role: "worker",
      delivery: "queued",
      text: "Fix the API",
      check: "bun test api" },
    { role: "worker",
      delivery: "immediate",
      thread: "shop-docs",
      text: "Not that page" },
  ],
  back: "all", // or "each"
})
```

- `delegate` is a tool of our server, over MCP. The agent calls it through the gate, and sees only the roles and the kinds that its preset permits.
- `back` and `delivery` have no default. The agent says them in each call.
- When a limit is reached, the whole call is refused. The agent hears the field and the number.
- Immediate words need a thread that is there. They join the task that runs, and its one result is the answer. When that task is over, or the agent cannot take words while it works, they are its next task.
- It answers at once with the names. The parent does not wait in its run, so parents can never fill all places.
- The parent writes the group in its own lines first. Then the outbox makes the threads.
- A child starts from the save of the parent. Its question shows the parent's name. Its agent hears that an agent wrote the task, and no person.
- When an agent reads a thread, each entry starts with who wrote it. All other lines move in, so no text can speak in the name of a person.
- A thread that is there already keeps its agent, its files and its words. It must be of the same project. Its agent hears that another agent wrote the task, and that your words in this thread count more.
- Each work has its own name and its own end. The files in the result are only what changed since the work came.
- When you stopped a thread, new work from another thread does not start it. It waits until you say "go on".
- A result, a fault and a stop all count as an end, once for each child. A child that gave work away itself has its end when its own results came in.
- The files of a child stay in its save. The parent gets the Git command that brings them in, so it can solve what does not fit.
- The results are information, never your yes.
- A child has the rights of its own role, and no others.
- "Stop" has two buttons: this thread, or all. With "all", the work that it gave stops too, and no result comes back. Other work in those threads goes on. A child that was not made yet is made as stopped.
- After the agent's last words, background work has 10 minutes. Then the host stops it.
- When the agent asks you something, its background work stops, because its container ends. A subagent of Claude Code cannot ask; one of another agent asks in the parent thread. The tokens of subagents count for the turn.
- If a host dies, subagents and commands are gone, and the next run tells the agent. If an agent does not report its subagents, we do not guess.

</details>

## 11. Machines and accounts

**You join a machine once. It calls us, so it needs no open port.**

```text
# on the server
$ turnyard hosts --add desk

# on the new machine
$ turnyard join \
    https://yard.example.com \
    7KQ2-M9AB-C3DE
$ turnyard host
```

- The project names its machines. A new thread goes to the first one that is free, or to the one that you name.
- Each thread has its own container on its host.
- A thread stays on its host. You can move it, also when that host is off. From the next run on, the new one works: it gets the last save, and the agent starts a new session with the words of the thread. What Git ignores stays behind.
- If the host is off, the task waits and says so.
- The page shows what works on each host: version, sign-in, models, free places.

**You sign in to an account once on a machine. All threads there can use it.**

```text
$ turnyard login work
$ turnyard login work-openai
$ turnyard login my-plan --chatgpt
```

An API key says itself which agent it is for. For a ChatGPT plan you get an address and a code, and you can open the address on your phone.

You do not set up Docker. For each run, the host starts the container and gives it only the address of our gate and a pass. No sign-in goes in.

**Different work uses a different account.** The project decides: a new thread gets the first account in its list. You can change it for one thread at any time.

```ts
project({ name: "shop",
  accounts: ["work", "work-key"],
  backup: { ended: "work-key",
            full: "work-key" } })
project({ name: "my-blog",
  accounts: ["home"] })

use({ thread: "shop-1",
  account: "work-key" })
```

- **An account that is not in the list is never used,** also not as a backup. So the work of a customer cannot go to your private account.
- **When an account ends,** the next run uses the backup, and we tell you once. When you sign in again, the thread goes back to its own account.
- **When a plan is full,** the turn waits, or it uses an API key that you pay for, until the plan has room. It never goes to a second plan.

- An API key stays on our server and works on each host.
- A Claude or ChatGPT plan stays on the machine where you signed in. Our server never gets it.
- All model calls go through one door, the **gate**. It picks the account, counts tokens, knows the limits, and can stop everything.
- **CLIProxyAPI** runs beside the gate on each machine and has the sign-ins of the plans. You sign in once. It renews them, and both agents use them.
- It can take the token that Claude gives for one year, and the sign-in of Codex.
- Without it, the gate can keep the Claude token itself, and the official Codex renews a ChatGPT plan.

```text
containers (only a pass)
  |
gate (picks the account)
  |      \
  |     CLIProxyAPI (plans)
  |      /
model
```

- Other tools, such as Linear, go through one door too. You sign in once and give each tool a rule: yes, ask or no.

<details><summary>Exact: hosts, plans, gate, other tools</summary>

| A host is | New turns | Running turn |
|---|---|---|
| Ready | If a place is free. | Goes on. |
| Closing | No. | Goes on to its end. |
| Offline | No. Nothing heard for 180 seconds. | Is frozen, until the link is back or you move the thread. |
| One version behind | If a place is free. | Goes on. |
| Too old | No. The page says "update it". | Is frozen, until you update the host or move the thread. |
| Removed | Never. | Is lost. You can still read and move its threads. |

- The host has its own key, and the server keeps only the hash. A project names its hosts in `machines`, and a host sees only its projects.
- The host gets the settings of its projects from our server, and their code too. So it needs no sign-in for Git. It never gets the address of a repository. A push goes out from the server.
- The host and the server both say the version of their link. The server knows its own version and the one before, so you update the servers first. An older host gets no work, and the page, the alarm and the host itself say so.
- A new thread goes to a host with the project, the agent, the account and a free place. A branch goes to the host with the files of its origin. A child can go to each host of the project.
- **Probe:** the sign of life comes with each beat. A look (version, sign-in, models, skills) comes at join, after an update, each 30 minutes, or when you press. Each line says that a part works, or what to do. It makes no model call and loads no settings of the project. A real try runs only when you press.

**Two parts on each host, and each does one thing**

| Part | What it does |
|---|---|
| Our `gate` | Checks the pass, picks the account, counts, uses the backup, stops. |
| CLIProxyAPI | Signs in to the plans, renews, and sends the call. |

- `turnyard login` keeps an API key, the token of `claude setup-token`, or the address and key of a proxy with the name of the account there. A proxy pays for the calls of one agent, `--agent claude` or `codex`. You can change that later, and it keeps its key. The files stay on this machine, readable only for the host program.
- The container has no network at all. The gate is a socket file in it, and a small forwarder makes it an address.
- A runner makes the container: `docker`, or `bwrap`, which starts one in milliseconds. Both use the image that Docker made, and both have the walls of section 13.
- The host reads the programs of its agents each minute, so they stay in memory and a start does not wait for the disk.

```sh
# the host does this, not you
docker run --rm \
  --network none \
  -v shop-1:/work -v gate:/gate:ro \
  -e ANTHROPIC_BASE_URL=$GATE \
  -e CLAUDE_CODE_OAUTH_TOKEN=$PASS \
  turnyard claude
```

- Codex gets the same address and pass in its settings.
- **A ChatGPT plan without CLIProxyAPI** is a folder, the home of a Codex that only signs in and renews. Ten minutes before the pass ends, the gate lets it renew: one at a time, because an old sign-in counts only once. The call goes to the place of the plan, with the id of the account.
- If it cannot renew, the run fails and says which command signs you in again.
- CLIProxyAPI runs with these settings. It listens only on its own machine, and writes no calls to a log:

```yaml
server:
  host: "127.0.0.1"
  commercial-mode: true
routing:
  strategy: "fill-first"
  force-model-prefix: true
requests:
  passthrough-headers: true
```

- **One name for each account.** The gate writes it before the model, as in `work/claude-opus-5-6`. CLIProxyAPI then uses only that account, and never moves to another one by itself. It refuses a call with no name.
- The gate refuses a call that already names an account. A container cannot reach CLIProxyAPI directly.
- We fix its version, and update it only after our tests pass.

- With an API key, the gate on our server adds the key. A machine sends the call to that gate with its own key and the name of the account. It gets only the accounts of its projects, and only model calls.
- The machine asks each minute which API keys the server has for it. It hears the names, never the keys.
- An answer from that gate goes in pieces, and an empty piece each 15 seconds says "still here". So a model can be silent for minutes. Without the last piece, the answer broke, and the agent asks again.
- **A limit for each account** is the number of model calls at once, for all machines together. The next calls wait in a line. It counts at the gate that has the key.
- **An account can have a list of models.** The gate refuses a call for each other one, before it leaves. So a proxy with many models cannot cost more than you meant.
- **Who pays, when more than one account of the project fits:** the one that the person chose for the thread, else the one whose list has the model of the agent, else the first with no list, else the first.
- A container sees no account. A switch changes the account in the gate, from the next run on. Session, folder and tasks stay.
- Codex cannot read the thoughts that another account paid for. So after a switch it starts a new session, with the words of the thread.
- Before a switch, the page says the cost: the next call has no cache.
- A switch stays inside one agent.
- A plan pays only in the agent that it belongs to. An agent of yours needs an API key or a proxy.
- "Ended" means that the provider refuses the sign-in, and a renew fails too. The turn goes on with the backup, in the same folder.
- Each run names the account that paid for it. An account that you choose gets a new try, also when it had ended.
- With no backup, the turn tries again later, and after `maxTries` of the preset the thread asks you.
- An account is a plan or an API key. The backup must be in the list of the project, and work in the same agent. For a full plan it must be an API key or a proxy. If it is not in the list, the server does not start.
- With two kinds of agents, the first account in the list that fits the agent is used.
- A plan works only for its owner, and only in its own agent.

```ts
// server: it adds the API key
gate({ adds: "key", accounts,
  calls: { "work-key": 20 } })
// host: a proxy has the plans
gate({ with: cliProxy({ url }) })
```

- The gate lets a call in only with the pass of a live lease. The pass names the account.
- It changes nothing in the call, or, with CLIProxyAPI, only the name of the model. The words and their order stay, so the cache can work. It knows Anthropic Messages and OpenAI Responses.
- It gives "full" to the agent, and the turn waits until the time that the provider gave.
- For GitHub it uses a pass for one repository, for one hour.
- A sign-in never goes into a line, a log or a trace.
- `with` is a slot. If CLIProxyAPI does not fit any more, the agent can bring its own sign-in and the gate only passes it on.
- An agent that cannot take another address calls its model directly. We then show only what the agent tells us.

```ts
mediator({
  servers: { linear: {
    url: "https://mcp.linear.app/mcp",
    projects: ["shop"],
    tools: { list_issues: "yes",
             save_comment: "ask" },
  } },
  key: keys.read,
});
```

- A tool without a rule is not offered. The list stays the same while the server runs, so the cache stays good.
- An agent sees such a tool as one of ours, as in `linear__list_issues`. The mediator at our server makes the call, for each machine. No machine and no container gets the key or the address.
- "Yes" is one direct call. "Ask" is a call to the outside, like a push: a yes counts for one call, and the rule of that moment counts.
- A server is reached only over HTTPS, or on this machine.

</details>

## 12. When something is wrong

**First question: why does it wait?** The page and the terminal can tell you.

```text
$ turnyard why shop-1
It waits for a free place.
  box: 2 of 2 places taken
    shop-2  Update the packages
    site-3  Draw the start page
  last run: 31 on box, trace 5f0c...
```

**Then look into the run.** Tap a part of it.

<!-- figure: trace -->

- The lines say what happened. The trace says where the time went.
- A trace never holds your words, your files or a key.
- An alarm comes to you like a question: what is wrong, and what you can do. It is above the list, and on your phone when you are away.

```text
$ turnyard list
! "desk" is off. 2 threads wait for it. Start
  Turnyard there again, or choose another
  machine for the work. (shop-1, shop-2)
```

<details><summary>Exact: traces, numbers, alarms</summary>

| | Answers | Kept |
|---|---|---|
| Lines | What did the agent do, and what does it need? | with the thread |
| Traces | Where did the time go in this run? | 14 days |
| Numbers | Is the whole app well? | 90 days |
| Program logs | What did the program say? | 14 days |

- One run is one OpenTelemetry trace: host, agent, gate, tools, files. A call that goes out after the run has its own trace, with the ids of the thread and the call. The next run links to the one before.
- Each span has the ids of thread, task and run. The `run` line has the id of its trace.
- The agent sends its spans to the host, with no key. The app decides nothing from them. A turn never waits for telemetry.
- All span names for models and agents are in one file, because the rules for them are not stable.
- An id of a thread or task is never a label of a number.

| Number | Alarm |
|---|---|
| Tasks that could start and have no reason to wait | more than 0 for 60 seconds |
| Runs that ended with a fault | half of them in 10 minutes, and at least 4 runs |
| Age of the oldest step in the outbox | 60 seconds |
| Last beat of a host that a thread needs | 180 seconds |
| Time to start, first word, tokens, part from the cache, delay of text, time of a save and a take, lost records | no alarm |

- A number has the sum of a day, and how many values were about how large. So you see what half of them took, and what 95 of 100 took.
- Time to start counts from the moment a task could start. The first word counts from there.
- A machine gives its numbers to the server each minute. A stop that is hard loses that minute.
- `turnyard numbers` shows today, and `--days 90` all of them.

One server looks each 30 seconds, and keeps the alarms in the store for all servers. An alarm has one name until it is over, and your phone gets it once.

```ts
traces({
  dir: "traces",
  // also to a collector
  also: otlp({ url, headers }).add,
})
```

With many servers, a collector keeps all faults, all slow runs, and one of ten of the others. A run goes to it as a whole, when it ends, so it can choose.

</details>

## 13. Safe

**We do not trust the code that an agent runs.**

- Its container has none of our keys, and is not root. It reaches only the addresses on your list.
- So its commands run without a question. Only a call to the outside, such as a push, needs your yes.
- You sign in with your own provider. Each call is checked.
- One switch pauses a host, an account, or all new work: on the page, or `turnyard pause`. What works now goes on to its end. Only you can turn it.
- We write down each yes, each use of a key and each changed rule, and who it was. `turnyard records` shows them.
- The container also has no sign-in of a plan. It has only a pass, and the pass ends with the turn.
- The gate sends the sign-in of your plan in place of the agent. CLIProxyAPI also signs in in its place. The provider may not accept this, and can close the account. An API key does not have this risk.

**Agents use your passwords and keys, and never see one.** You keep a secret on the page, and say for which addresses and projects it is.

- **The agent gets a stand-in.** When its request goes to one of these addresses, Turnyard puts the real text in on the way out. For each other address, only the stand-in goes.
- **The answer is cleaned too.** When the address sends the secret back, the agent reads the stand-in there.
- **Only a role with the right `secrets` has any.** It can need your yes, once for each thread, until you take it back. An agent that works where strangers write never has one.
- **An agent can ask for a secret that is missing.** You write it into a closed field of the question. It goes to your secrets, and not into the thread.
- **A key in the words of a task stops there.** The page, the terminal and the API ask you first. We know your secrets and the usual forms of a key, but we do not know a password that you never gave us.
- **It works for requests over HTTP.** A database, SSH and a signed request, as for Amazon, need the real text in the container. So they do not work with a secret.

<details><summary>Exact: the secrets</summary>

```ts
// one sealed paper in the book
{ name: "SHOP_KEY",
  hosts: ["api.shop.example"],
  projects: ["shop"],
  standIn: "standin-shop-key-…",
  value: { from: "turnyard", text },
  threads: ["shop-1"], // your yes
  by, at }
```

```yaml
# in a role of a preset
secrets:
  use: [SHOP_KEY]     # or any
  approval: required  # or none
  maxCalls: 200
```

| Field | What it means |
|---|---|
| `name` | The name in the environment of the container. A name that programs need, such as `PATH`, is refused. |
| `hosts` | Full names, with no wildcard. The project can reach them, also when they are not on its list. |
| `value` | `from` says who keeps the text. Today only Turnyard does. A password manager gets its own kind here. |
| `use` | The secrets that this role can have, of those that its project has. |
| `approval` | `required`: the first request with it in a thread asks you. `none`: it goes without. |
| `maxCalls` | So many requests to addresses with a secret, for each start of the agent. |

- A text is one line, with 8 to 16,384 plain characters. No call, page or command gives it back. Only your own key or your signed-in page can keep, change or delete one.
- With Postgres, the servers need the same seal. Without one, a secret is refused.
- The door of the machine ends TLS for these addresses, with an authority of its own that only its containers trust. It is made new at each start, and its key stays in memory. All other addresses go through closed, as before.
- The swap and the request are on the server. So a second machine never has the real text.
- The swap is in the path, the headers, also in Basic, and the body, up to 64 MB. The way back hides the text as it is, and in the forms of a URL, JSON and base64. A redirect goes back to the agent, and is not followed.
- A request that needs your yes ends the run, as a push does. After the yes, the agent hears that it can send the request again. A check and a plain command cannot ask, so their request is refused.
- The records have who kept, changed or deleted a secret, each yes, and how often it was used and for which address. They never have the text.
- `secrets()` shows an agent its names, addresses and stand-ins. `new-secret({ name, hosts, why })` asks you for one.
- The check of the words is before the thread writes a line. The API answers 422 with `isKey`, and takes the same words with `anyway: true`. Words from GitHub and Slack are in another place already, so they are not stopped.
- A service that trades the secret for a new key gives that new key to the agent. A service that changes the form of the text can show it. HTTP/2 with no HTTP/1.1, and WebSockets, do not work for these addresses.

</details>

<details><summary>Exact</summary>

- Sign-in of one person: a link from the machine, or GitHub for the one account in the settings, by its number. The app at GitHub belongs to that person. For a team, sign-in is OpenID Connect.
- A pass is for one thread and one lease.
- Keys are sealed on disk, with AES-256-GCM. Only the gate on the server and the mediator open them, in memory. The seal is a file of the folder, or the same words for all servers. A ChatGPT plan with no proxy is open in its own folder, because the official Codex renews it there.
- Each runner gives the same walls: no network, no rights, no new rights, a filter for system calls, a limit on programs, and only its own folders. With `bwrap`, the files of the image are read-only.
- With `bwrap`, an agent ends with the host program, because Linux kills it then.
- The container reaches our server, the package servers that you list, and, with a plan, the gate on its host.
- The mediator calls only listed servers, no private addresses, and follows no redirect to another host.
- No text of a task goes into the program's log.

</details>

## 14. Many servers

**It starts with one server and one file. It can grow to many, and the rules stay the same.** This comes late, in step 6.

- Each server can do all the work. If one stops, its pages and hosts go to another within 10 seconds.
- Postgres keeps the facts, NATS brings the growing text, and an object store keeps the files.
- If the database is away, agents go on for up to 170 seconds. Then they are frozen.

<details><summary>Exact: size, promises, faults, restore</summary>

The first size: 1,000 turns at once, 5,000 open pages, 300 hosts, 4 to 8 servers, one region, three zones.

| Promise | Value |
|---|---|
| "Sent" means: on disk in two zones | 99% in 0.3 seconds |
| New text on any open page | 95% in 0.5 seconds |
| Text moves again after a server died | 10 seconds |
| The page says that a host is gone | 3 minutes |
| Send and read work | 99.9% of a month |

| What stops | You see | It goes on |
|---|---|---|
| A server | Text stands still, up to 10 seconds. | Links move, and read after the last line. |
| Queue or timers | A start is some seconds late. | The repair fills them again. |
| Live text | Text comes in blocks. | The next block, or the next 5 seconds. |
| Database | You cannot send. Pushes wait. | A copy takes over. Hosts send what they kept. |
| Host program | The turn stands still. | It starts, cleans up, and takes the thread again. |
| Host machine | "Host is gone". | It comes back, or you move the thread. |
| Provider | "Waits until 14:20". | New tries, then a question. |

- Four roles in one program: page, work, gate, relay. The gate is the first one that can run alone: `turnyard gate`. Then only it has the API keys, and it knows the machines from the same database.
- Postgres has one main and two copies. A write is good when one copy has it.
- A server that stops takes no new work, and its links move within 20 seconds.
- A new version reads the old and the new form. It works with the last two versions of the host program.

**After a restore:** all passes are dead and hosts sign in again. Queue, timers and list are made again. No thread gives a lease for 180 seconds. Each `wanted` is also a small file outside the backup, and if a thread does not know one, it asks you. Up to 5 minutes can be gone, and the page says so. We test this with each change, with a real backup of each store.

</details>

## 15. Numbers

**All limits are in one file, with these names.**

<details><summary>Exact: all limits</summary>

| Name | Value |
|---|---|
| Beat of a host | 15 seconds |
| Lease | 180 seconds; the host stops 10 seconds earlier |
| An effect | 60 seconds |
| Growing text | each 0.2 seconds; the whole block each 5 seconds |
| A block | what the model writes between two calls |
| New folder from a base | under 0.1 seconds |
| Save, then take on the same host | under 0.5 seconds |
| Save, then take on another host | under 3 seconds |
| A base that nobody uses | removed after 7 days |
| A packed base | when it took over 30 seconds; at most 2 GB; removed after 7 days |
| Waiting tasks in a thread | 50 |
| One answer of `read` or `recall` | 20,000 characters |
| Background work after the last words | 10 minutes |
| The wait after a run that broke | 10 seconds, and then twice as long each time |
| Places on a host | 3, if you do not say another number |
| Repair | each 5 seconds; also the threads with an agent each 60 seconds |
| Threads that a host gets with one question | 8 |
| A call that waits for its account | 4 minutes, and then the agent comes back later |
| A place of a gate that died | free after 20 seconds |
| "You are here" | touched in the last 3 minutes, and not put away |
| A message for a phone that is off | waits 1 day |
| A message that did not go out | again after 30 seconds |
| Output that a host keeps while the server is away | what the agent says in 170 seconds; then it is frozen |
| A code to join a host | 10 minutes, once |

</details>

## 16. How we build it

**Each step gives you something that you can use.**

| Step | You can |
|---|---|
| 1. The core | Queue tasks from a terminal. The agent is only a script. |
| 2. Real work | Give work to Claude Code on one machine, with folders, saves, `take` and branches. |
| 3. The page | Use it from your phone. |
| 4. It reaches you | Close the page and wait for a message on your phone or in Slack. |
| 5. More of each | Use Codex, children, a second machine and account. |
| 6. Many servers | Lose a server or a database, and no task. |
| 7. The first size | Run 1,000 turns at once. |
| 8. Presets | Say in one file which roles a project has, and what each one may do. |
| 9. Migration | Move a project to another preset. |
| 10. Memory | Let a project remember, beyond one thread. |
| 11. Entities | Work on one topic with several agents. The preset names its states, and who may move it. |
| 12. Screens | Tell an agent what you want to see, and the page and the terminal change. |
| 13. Secrets | Let an agent use a password or key that it never sees. |
| 14. Password manager | Keep such a secret in the manager that you have already. |

Steps 1 to 10, 12 and 13 are built. Step 11 comes in four parts, and the first one is built: states, rights, lines, and who starts. Next: limits and owners, and a record that waits for another one; then checks; then records that are parts of another one. Step 14 waits: until then, Turnyard keeps each secret itself.

**A step is done when its tests pass, not when it works once.** The tests stop each part at each point, and look if a task got lost.

<details><summary>Exact: each step, the tests</summary>

| Step | What is in it | Done when |
|---|---|---|
| 1 | `decide`, the slots in memory and SQLite, API, command line, a scripted agent, traces in a file, `why`. | The seeded test passes with each cut. |
| 2 | One repository, one host, a container for each thread, base, layer, save, take, the gate for models and Git, an account behind a proxy, the probe, subagents, branches, one program file with `setup`. | A kill at any time loses nothing. |
| 3 | List, thread, waiting tasks, links and copies, parts, sign-in. | You use it from your phone. |
| 4 | Phone messages, then one bridge: Slack or GitHub. | You close the page and wait. |
| 5 | Codex, also with a ChatGPT plan, ACP, child threads, a second host, files between hosts, moving a thread, the account switch, other MCP servers, the terminal app. | One day of work on two hosts. |
| 6 | Postgres, NATS, object store, three zones, a collector, updates with no stop. | A server, a copy and the main database go away, and no task is lost. |
| 7 | The gate alone, limits for each account, load. | 1,000 turns and 5,000 pages for one hour, with one zone gone. |
| 8 | The form, the check when you save, versions in the book, one selection for each project, roles, rights and limits in `delegate`, immediate words from an agent. | A limit of the preset holds with each cut, and no right exists that no preset names. |
| 9 | A plan first, with what ends and what is still open. Then one step for the whole project. | A stop in the middle leaves the project on one preset. |
| 10 | Instructions of a project, with versions. Memory banks in the preset, each with a scope, a time and a limit; `remember` and `recall` for a role. Only a person can forget. | A new thread knows what an old one learned. |
| 11 | Entities in the preset: the states, who may make or move one, who wakes, what it needs first, and when it is done. | Two agents bring one to its last state without a person, or stop at a limit. |
| 12 | The screens as one file of whole blocks, with versions. The right `screens`, two tools, and what no screen can hide. | A change counts once with each cut, and a thread that needs you shows on each screen. |
| 13 | Secrets: the page, the stand-in, the swap on the way out, the right `secrets`, the question for a new one, and the check of the words. | The real Claude Code and Codex use a key, and no line, file, log or trace has it. |
| 14 | A password manager as the place of a secret. | You change a password there, and no agent has to know. |

**The tests**

1. **The model** runs `decide` in each order of events. With each push: a cut and a stop at any point, or two cuts, also for a thread and its children. Each night: one cut, with tla-ts. The proofs run when the rules of a turn change.
2. **The slots:** one set of tests for each, the same for each backend.
3. **The whole server in memory,** with our own clock and a seed. The same seed shows the same fault again.
4. **Real stores,** with the same tests.
5. **The adapters:** recorded messages of the real agents, and an ACP agent that sends wrong ones.
6. **Real programs:** the real Claude Code and Codex with a scripted model, while we kill the server, the host and the network.

**What must be true**

- Two agents never work on one thread.
- A sent task is kept, once, and in order.
- No line is lost or double. A follower misses none.
- A push happens at most once, if you answer truly.
- Each task ends, or says why it waits.
- A branch sees nothing that came after its task, in words or in files.
- A save has all changed files, and nothing half written after a run. A take changes all files or none.
- A container cannot change a base, the Git store, or the folder of another thread.
- A group of children gives one task back, or none after a stop.
- A turn ends the same way when all traces are lost.

</details>

## 17. Not now

**Do not build these, and do not prepare for them.**

- The app does not choose an agent or a model for you. It changes the account only to the backup that you gave.
- It does not share your plan with other people, and does not mix plans to get around a limit.
- No folder that two threads write to at the same time.
- No tree inside one thread, and no agent that hands a running turn to another.
- No goal and no plan in the queue. These live in the instructions of a preset.
- No MCP servers that run as a command on a host, and no pages from them.
- No roles for people, no customers, no second region.
