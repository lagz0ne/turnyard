import { ended, finish, next, start, type State, type Step } from "../../../model/protocol";

type Row = { readonly before: State; readonly step: Step; readonly times: number };
type Want = (step: Step, s: State) => boolean;

const lanes = ["page", "thread", "queue", "host", "outside"];
const lost = (kind: string, at = 0): Want => (x, s) => x.kind === kind && x.cut === "The answer gets lost" && s.at === at;
const hostDies: Want = (x, s) => x.cut === "The host dies" && s.at === 1;
const serverDies = (did: boolean): Want => (x, s) => x.cut === "The app server dies" && s.call?.did === did;
const cases: { readonly name: string; readonly wants: readonly Want[] }[] = [
  { name: "nothing is cut", wants: [] },
  { name: "your send gets no answer", wants: [lost("send")] },
  { name: "the host dies", wants: [hostDies] },
  { name: "a line gets no answer", wants: [lost("write")] },
  { name: "the question gets no answer", wants: [lost("write", 1)] },
  { name: "the server dies before the push", wants: [serverDies(false)] },
  { name: "the server dies after the push", wants: [serverDies(true)] },
  { name: "the queue is emptied", wants: [(x) => x.cut === "The queue is emptied"] },
  { name: "the queue says it twice", wants: [(x, s) => x.cut === "The queue says it twice" && s.runs.length > 0] },
  { name: "the database is away", wants: [(x, s) => x.kind === "away" && s.at === 1 && s.runs.length > 0] },
  { name: "you press stop", wants: [(x, s) => x.kind === "stop" && s.at === 1 && s.runs.length > 0] },
  { name: "many at once", wants: [lost("send"), lost("take"), hostDies, serverDies(true)] },
];

const begin = () => start([["line", "ask", "push", "close"]], 9, 1);
let rows: Row[] = [];
let picked = 0;
let open = -1;

const add = (to: Row[], before: State, step: Step) => {
  const last = to.at(-1);
  if (step.kind === "time" && last?.step.kind === "time") to[to.length - 1] = { before: last.before, step, times: last.times + 1 };
  else to.push({ before, step, times: 1 });
};
/** Goes on in the plain way. At the first place where the next wish can happen, it happens. */
const run = (from: State, to: Row[], wants: readonly Want[]): Row[] => {
  let s = from;
  let left = [...wants];
  while (!ended(s)) {
    const want = left[0];
    const wish = want && next(s).find((x) => want(x, s));
    const step = wish ?? finish(s)?.[0];
    if (!step) break;
    if (wish) left = left.slice(1);
    add(to, s, step);
    s = step.next;
  }
  return to;
};

const $ = (id: string) => document.getElementById(id);
const safe = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const words = (r: Row) => (r.step.cut === "" ? r.step.say : r.step.say === "" ? `${r.step.cut}.` : `${r.step.say}${/[.?]$/.test(r.step.say) ? "" : "."} ${r.step.cut}.`);
const picture = (r: Row) => {
  const red = r.step.cut !== "" || r.step.kind === "stop";
  const color = red ? "var(--red)" : "var(--ink)";
  const x = (place: string) => 30 + lanes.indexOf(place) * 60;
  const life = lanes.map((_, i) => `<path d="M${30 + i * 60} 0V26" stroke="var(--line)"/>`).join("");
  const a = x(r.step.from), b = x(r.step.to);
  if (r.step.kind === "time") return life;
  if (a === b) return `${life}<rect x="${a - 5}" y="8" width="10" height="10" fill="${red ? color : "#fff"}" stroke="${color}" stroke-width="1.5"/>`;
  const d = b > a ? 1 : -1;
  // A lost answer: the words arrive, and the way back is cut.
  const back = r.step.cut === "The answer gets lost" ? `<path d="M${b - d * 4} 19H${(a + b) / 2}" stroke="${color}" stroke-dasharray="3 3" stroke-width="1.5"/><path d="M${(a + b) / 2 - 4} 15l8 8m0-8l-8 8" stroke="${color}" stroke-width="1.5"/>` : "";
  const y = back === "" ? 13 : 7;
  return `${life}<circle cx="${a}" cy="${y}" r="3" fill="${color}"/><path d="M${a} ${y}H${b - d * 5}" stroke="${color}" stroke-width="1.5"/><path d="M${b} ${y}l${-d * 7} -4v8z" fill="${color}"/>${back}`;
};
const cutsAt = (r: Row) => next(r.before).filter((x) => x.cut !== "" || x.kind === "stop");
const cutName = (x: Step) => (x.kind === "stop" ? "You press stop" : x.say === "" ? x.cut : `${x.cut}: ${x.say}`);

const draw = () => {
  const acts = $("seqacts"), list = $("seqrows"), end = $("seqend");
  if (!acts || !list || !end) return;
  acts.innerHTML = cases.map((c, i) => `<button data-case="${i}" class="${i === picked ? "on" : ""}" aria-pressed="${i === picked}">${c.name}</button>`).join("");
  list.innerHTML = rows
    .map((r, i) => {
      const cut = r.step.cut !== "" || r.step.kind === "stop";
      const more = i === open ? `<div class="acts">${cutsAt(r).map((x, j) => `<button data-cut="${j}">${safe(cutName(x))}</button>`).join("")}</div>` : "";
      const label = r.step.kind === "time" ? "Time goes by." : safe(words(r));
      return `<li class="${cut ? "cut" : ""}${i === open ? " open" : ""}"><button data-row="${i}" aria-expanded="${i === open}"><b>${i + 1}</b><span>${label}</span><svg viewBox="0 0 300 26" aria-hidden="true">${picture(r)}</svg></button>${more}</li>`;
    })
    .join("");
  const s = rows.at(-1)?.step.next;
  if (!s) return;
  const pushes = s.pushes[0] ?? 0;
  const cuts = rows.filter((r) => r.step.cut !== "").length;
  end.textContent = `${rows.length} steps, ${cuts === 0 ? "no cut" : cuts === 1 ? "1 cut" : `${cuts} cuts`}. The task was kept ${s.copies[0]} time, it is ${s.phase[0] === "done" ? "done" : "stopped"}, and the push happened ${pushes === 1 ? "1 time" : `${pushes} times`}.`;
};

$("sequence")?.addEventListener("click", (e) => {
  const b = e.target instanceof Element ? e.target.closest("button") : null;
  if (!b) return;
  if (b.dataset.case !== undefined) {
    picked = Number(b.dataset.case);
    open = -1;
    rows = run(begin(), [], cases[picked]?.wants ?? []);
  } else if (b.dataset.row !== undefined) {
    const i = Number(b.dataset.row);
    open = open === i ? -1 : i;
  } else if (b.dataset.cut !== undefined) {
    const r = rows[open];
    const step = r && cutsAt(r)[Number(b.dataset.cut)];
    if (!r || !step) return;
    const to = rows.slice(0, open);
    add(to, r.before, step);
    rows = run(step.next, to, []);
    picked = -1;
    open = -1;
  }
  draw();
});
rows = run(begin(), [], []);
draw();
