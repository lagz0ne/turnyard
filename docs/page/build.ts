// The page is made from SPEC.md. Nothing is written twice: the figures only add pictures.
// The picture of the sequence runs the checked model itself.
const here = import.meta.dir;
const read = (name: string) => Bun.file(`${here}/figures/${name}`).text();
const built = await Bun.build({ entrypoints: [`${here}/figures/sequence.ts`], format: "iife" });
const sequence = await built.outputs[0]!.text();

const figures: Record<string, string> = {
  words: `<div id="terms"><div class="acts" id="wacts" role="group" aria-label="Agent"></div><div id="wpic" aria-live="polite"></div></div>`,
  c4: `<div id="c4" class="one"><div class="acts" id="c4tabs" role="group" aria-label="Level"></div><h3 id="c4title"></h3><p class="small" id="c4say" style="margin-top:0"></p><div id="c4pic" class="c4" role="group"></div><div class="key c4key"><span>ours</span><span class="x" id="c4out">not ours</span></div><div class="c4side" id="c4side" aria-live="polite"></div></div>`,
  states: await read("states.svg"),
  sequence: `<div id="sequence"><div class="acts" id="seqacts" role="group" aria-label="What happens"></div><div class="lanes" aria-hidden="true"><span></span><span><i>Surface</i><i>Thread</i><i>Queue</i><i>Host</i><i>Outside</i></span></div><ol class="rows" id="seqrows"></ol><p id="seqend" aria-live="polite" style="margin-top:9px;font-weight:600"></p></div>`,
  presets: `<div id="presets"><div class="acts" id="preacts" role="group" aria-label="Preset"></div><div class="fit" id="pre" aria-live="polite"></div><pre style="margin-top:12px"><code id="precode"></code></pre></div>`,
  surfaces: `<div id="surfaces"><div class="acts" id="suracts" role="group" aria-label="Surface"></div><div class="fit" id="sur" aria-live="polite"></div><pre style="margin-top:12px"><code id="surcode"></code></pre></div>`,
  parallel: `<div id="parallel"><div class="acts" id="paracts" role="group" aria-label="Kind of work"></div><div id="par" aria-live="polite"></div></div>`,
  files: `<div id="files"><div class="acts" id="fileacts" role="group" aria-label="Move"></div><div class="key filekey"><span class="r">read</span><span class="n2">written</span></div><div id="filepic"></div><p id="filesay" aria-live="polite"></p></div>`,
  trace: `<div id="trace"><div class="acts" id="tracts" role="group" aria-label="View"></div><div id="tr"></div></div>`,
  prototype: `<div class="top proto"><div class="phone" id="phone" aria-label="Prototype of the page"></div><div class="side"><div class="go"><button id="next" class="on">Let the agents work</button><button id="play" aria-pressed="false">Play</button><button id="again">Start again</button></div><div class="ctl one" style="margin-top:10px"><div><p>Places</p><div class="step"><button data-d="-1" aria-label="Fewer places">&minus;</button><output id="places"></output><button data-d="1" aria-label="More places">+</button></div></div></div><h3>What happens inside</h3><ul class="feed" id="feed" aria-live="off"></ul></div></div>`,
};

const md = await Bun.file(`${here}/../../SPEC.md`).text();
// The table with the names of each agent is in the text. The page shows it as a picture.
const names = md.match(/\| Ours \|[\s\S]*?\n\n/)![0];
const rows = names.trim().split("\n").filter((_, i) => i !== 1).map((l) => l.split("|").slice(1, -1).map((x) => x.trim().replaceAll("`", "")));
const used = new Set<string>();
const html = Bun.markdown.html(md.replace(names, ""), { tables: true }).replace(/<!-- figure: (\w+) -->/g, (_, n: string) => { const f = figures[n]; if (!f) throw new Error(n); used.add(n); return f; });
if (used.size !== Object.keys(figures).length) throw new Error("a figure is not used");
// Each table cell knows the name of its column, for a phone.
const tables = html.replace(/<table>[\s\S]*?<\/table>/g, (t) => {
  const heads = [...t.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ""));
  return t.replace("<table>", heads.length === 2 ? '<table class="st pairs">' : '<table class="st">').replace(/<tr>([\s\S]*?)<\/tr>/g, (row) => { let i = 0; return row.replace(/<td[^>]*>([\s\S]*?)<\/td>/g, (_, x: string) => (i++ === 0 ? `<td>${x}</td>` : `<td data-l="${heads[i - 1]}"><span>${x}</span></td>`)); });
});
const [top, ...parts] = tables.split(/<h2[^>]*>/);
const name = (h: string) => h.replace(/^\d+\. /, "");
const id = (h: string) => name(h).toLowerCase().replace(/[^a-z]+/g, "-");
const sections = parts.map((p) => {
  const [head, rest] = [p.slice(0, p.indexOf("</h2>")), p.slice(p.indexOf("</h2>") + 5).trim()];
  const end = rest.indexOf("</p>") + 4;
  return { head, id: `s-${id(head)}`, html: `<section id="s-${id(head)}"><div class="in"><div class="rail"><h2>${head}</h2>${rest.slice(0, end)}</div><div class="field">${rest.slice(end)}</div></div></section>` };
});
const lead = top!.replace(/<h1[^>]*>([\s\S]*?)<\/h1>/, "<h1>$1</h1>").replace("<p>", '<p class="lead">');
const extra = `
#terms{display:grid;gap:12px}
.w{border:1px solid var(--ink);padding:8px 10px 10px;display:grid;gap:8px;background:#fff}
.w>p{font-size:13.5px;line-height:1.35}.w>p b{font-size:15px}.w>p i{font:12.5px/1.4 "JetBrains Mono",ui-monospace,monospace;color:var(--red);display:block;overflow-wrap:anywhere}
.w>p span{color:var(--mute)}
.w.soft{border-color:var(--line)}.w.theirs{border-style:dashed;border-color:var(--ink);background:var(--pale)}
.w.row{display:grid;grid-template-columns:1fr 1fr;gap:8px;border:0;padding:0;background:none}
.wkey{flex-wrap:wrap;gap:4px 18px}.wkey span::before{background:#fff}.wkey .x::before{border-style:dashed;background:var(--pale)}
.wq{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
@media(min-width:760px){.wruns{display:grid;grid-template-columns:1.2fr .9fr 1.2fr;gap:8px;align-items:stretch}}
.wruns>*+*{margin-top:0}@media(max-width:759px){.wruns{display:grid;gap:8px}}
header .in{padding-block:22px 20px}
.rail strong{color:var(--ink)}
table+p,ul+p{margin-top:16px}
.field>p{margin-top:10px}.field>ul,.field>ol{margin-top:8px}.field>pre{margin-top:12px}.field>table{margin-top:12px}.field>:first-child{margin-top:0}
.field>.chart{margin-top:0}.one{display:grid;gap:12px}.one h3{margin:4px 0 0}
.proto{padding:0!important;margin:0 0 14px}
@media(min-width:900px){.proto{grid-template-columns:minmax(0,1fr) 380px}}
@media(max-width:640px){.st.pairs td:not(:first-child){display:block}.st.pairs td:not(:first-child)::before{content:none}}
.contents{columns:2;column-gap:24px;list-style:none;padding:0;margin:14px 0 0;border-top:1px solid var(--ink);padding-top:8px;font-size:14px}.contents li{margin:0;padding:3px 0;break-inside:avoid}
@media(min-width:760px){.contents{columns:4}}
@media print{nav{position:static}}
.bars{display:grid;border-top:1px solid var(--ink);margin-top:12px}
.bar1{padding:6px 0 8px;border:0;border-bottom:1px solid var(--line);display:grid;gap:4px;width:100%;text-align:left;background:#fff;font-weight:400;font-size:14px;min-height:0}
.bar1 .n{display:flex;gap:4px 10px;flex-wrap:wrap;line-height:1.3}.bar1 .n b{font-weight:600}.bar1 .n span{color:var(--mute);font-size:13px}
.trk{position:relative;height:20px;background:linear-gradient(var(--line),var(--line)) center/100% 1px no-repeat}
.trk i{position:absolute;top:0;bottom:0;border:1px solid var(--ink);background:var(--ink);color:#fff;font:500 12px/18px Inter,Arial,sans-serif;padding-inline:4px;overflow:hidden;white-space:nowrap}
.trk .wait{background:#fff;color:var(--ink);border-style:dashed}.trk .you{background:var(--red);border-color:var(--red)}.trk .soft{background:var(--pale);color:var(--ink)}
.use{display:flex;height:24px;border:1px solid var(--ink)}.use i{font:500 13px/22px Inter,Arial,sans-serif;text-align:center;border-right:1px solid var(--line);min-width:0}.use i:last-child{border:0}
@media(min-width:760px){.bar1{grid-template-columns:250px minmax(0,1fr);align-items:center}.bar1 .n{display:grid;gap:0}}
.say{margin:12px 0 0;padding-left:20px}.say li{margin:3px 0}
button.bar1.on{background:var(--pale);color:var(--ink);box-shadow:inset 3px 0 var(--red)}button.bar1{padding-left:8px}button.bar1 .trk{height:14px}
button.bar1:hover{background:var(--pale)}
.tdet{border:1px solid var(--ink);padding:10px 12px;margin-top:12px}.tdet p{margin:0 0 4px}.tdet p:last-child{margin:0}
.lns{list-style:none;padding:0;margin:12px 0 0;border-top:1px solid var(--ink)}.lns li{display:grid;grid-template-columns:34px 1fr;margin:0;padding:6px 0;border-bottom:1px solid var(--line);font-size:14px}.lns b{color:var(--mute);font-weight:400}
/* the file moves */
#filepic{display:grid;gap:8px;margin-top:8px}.fh{border:1px solid var(--line);padding:7px 8px 8px;display:grid;gap:6px;align-content:start}.fh h4{font-size:12.5px;font-weight:500;color:var(--mute)}
.f2{display:grid;grid-template-columns:1fr 1fr;gap:6px}.fs{display:grid;align-content:center}
.fb{border:1.5px solid var(--ink);padding:5px 8px;line-height:1.25;background:#fff}.fb b{display:block;font-size:13.5px}.fb span{font-size:12.5px;color:var(--mute)}
.fb.read{background:var(--ink);color:#fff}.fb.read span{color:#ddd}.fb.new{background:var(--red);border-color:var(--red);color:#fff}.fb.new span{color:#fff}
.fb.off{border-style:dashed;border-color:#999;color:#999}.fb.off span{color:#999}.fb.stop{border-color:var(--red);color:var(--red)}
.filekey .r::before{background:var(--ink)}.filekey .n2::before{background:var(--red);border-color:var(--red)}
#filesay{margin-top:8px}#filesay b{display:block}
@media(min-width:760px){#filepic{grid-template-columns:1.5fr .9fr 1.1fr}}
/* compact */
body{font-size:14px;line-height:1.42}h1{font-size:clamp(26px,4vw,36px)}h2{font-size:17px}h3{font-size:14px;margin:14px 0 4px}
.lead{font-size:15px;margin-top:6px;max-width:60ch}header .in{padding-block:14px 12px}
nav .in{gap:14px;font-size:13px}nav a{padding:7px 0}html{scroll-padding-top:40px}
section{border-top-width:1px}section>.in{gap:8px 24px;padding-block:11px 16px}
.rail p{margin-top:4px}ul,ol{padding-left:15px}li{margin:1px 0}table{font-size:13.5px}th,td{padding:4px 12px 4px 0}
.field>p,.field>ul+p,.field>table+p{margin-top:8px}.field>ul,.field>ol{margin-top:5px}.field>pre,.field>table{margin-top:8px}
pre{padding:7px 10px}code{font-size:12.5px;line-height:1.45}
.acts{gap:5px;margin-top:0}.acts button{min-height:34px;padding:0 10px;font-size:13px}
.key{margin-top:7px;font-size:12.5px}.fit>div{padding:5px 0}.rows button{min-height:32px}
.phone{height:470px;border-width:1.5px}.proto{padding-block:0!important;gap:10px 28px}.feed{height:120px}.go{margin-top:0}.go button{min-height:36px;padding:0 8px;font-size:13px}.step button{min-height:36px}
@media(min-width:900px){.feed{height:290px}.proto{grid-template-columns:minmax(0,1fr) 360px}}
@media(max-width:640px){.st tr{padding:4px 0}.st td:not(:first-child){grid-template-columns:5.6em minmax(0,1fr)}}
details{margin-top:9px;border-block:1px solid var(--line)}summary{cursor:pointer;padding:7px 0;font-size:13px;font-weight:500;color:var(--mute);list-style:none;display:flex;gap:7px}
summary::-webkit-details-marker{display:none}summary::before{content:"+";color:var(--red);font-weight:700;width:9px}details[open]>summary::before{content:"\\2212"}summary:hover{color:var(--ink)}
details[open]{padding-bottom:9px;border-color:var(--ink)}details>*+*{margin-top:8px}details>summary+*{margin-top:0}
@media print{details>*{display:block}}
`;
const pictures = await Promise.all(["words", "prototype", "sequence", "surfaces", "presets", "c4", "parallel", "trace", "files"].map(async (n) => `<script>\n${n === "sequence" ? sequence : await read(`${n}.js`)}</script>`));
const page = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Turnyard: the spec</title>
<meta name="claude:search" content="The spec of Turnyard, an app with a queue of tasks in each thread, done by coding agents such as Claude Code and Codex on your own machines. Words, rules, tasks, the steps of a turn, files between containers and machines, parts and stores, surfaces, agents, child threads, machines and accounts, traces, safety, many servers, limits, tests and build order.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400&display=swap" rel="stylesheet">
<style>
${await read("style.css")}${extra}</style>
</head>
<body>
<header><div class="in">${lead}</div></header>
<nav aria-label="Sections"><div class="in">${sections.map((s) => `<a href="#${s.id}">${name(s.head)}</a>`).join("")}</div></nav>
<main>${sections.map((s) => s.html).join("\n")}</main>
<script>const NAMES=${JSON.stringify(rows)}</script>
${pictures.join("\n")}
</body>
</html>
`;
await Bun.write(`${here}/index.html`, page);
console.log(sections.length, "sections", page.length);
const strange = page.match(/\b(proof|the study|Fable|Astra|draft|harness app|I tried|I measured)\b[^<]{0,50}/gi);
console.log("words to look at:", strange);
