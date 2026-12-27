// Proof: a surface that is told by us (Slack, a phone, a webhook) never misses a line. It can get a line twice.
// Two servers may tell the same surface at the same time, and each answer can get lost.
let head = 0; // the last line of the thread
let told = 0; // the last line that the thread knows as told. It is a note in the thread.
let shown = 0; // the last line that the surface has

let aLine = 0; // the line that server a carries now. 0 is none.
let bLine = 0;

export const threadGrows = () => {
  head = head + 1;
};
export const aReads = () => {
  if (told >= head) return;
  aLine = told + 1;
};
export const bReads = () => {
  if (told >= head) return;
  bLine = told + 1;
};
/** The news arrives. The same line again changes nothing. */
export const aTells = () => {
  if (aLine <= shown) return;
  shown = aLine;
};
export const bTells = () => {
  if (bLine <= shown) return;
  shown = bLine;
};
/** Only after the surface said "I have it", and only from the line before. */
export const aNotes = () => {
  if (aLine === 0 || aLine > shown || told !== aLine - 1) return;
  told = aLine;
};
export const bNotes = () => {
  if (bLine === 0 || bLine > shown || told !== bLine - 1) return;
  told = bLine;
};
/** A server dies, or the answer gets lost. */
export const aLoses = () => {
  aLine = 0;
};
export const bLoses = () => {
  bLine = 0;
};

/** The rule: the next line that arrives is never one after a gap. */
export const noGap = () => aLine <= shown + 1 && bLine <= shown + 1;
export const notedMeansShown = () => told <= shown;
export const nothingInvented = () => shown <= head;

// Why it is so.
export const carriesTheNext = () => aLine <= told + 1 && bLine <= told + 1;
export const carriesARealLine = () => aLine <= head && bLine <= head;
/** No number goes below zero. */
export const notNegative = () => told >= 0;
