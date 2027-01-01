/*
 * The SCORM data model: which elements exist, what they accept and which error they give.
 * The browser uses it to answer lessons at once; the server uses it to check what the browser sends.
 */

export type ScormVersion = "1.2" | "2004";
export type Data = Record<string, string>;

type Check = (value: string) => "" | "type" | "range";
interface Element {
  access: "rw" | "r" | "w";
  check: Check;
  /** What reading gives before anything was stored. */
  initial?: string;
}

const matches = (pattern: RegExp): Check => (value) => (pattern.test(value) ? "" : "type");
const words = (...list: string[]): Check => (value) => (list.includes(value) ? "" : "type");
const text = (max: number): Check => (value) => (value.length <= max ? "" : "type");
const number = (min = -Infinity, max = Infinity, pattern = /^-?\d{1,10}(\.\d{1,18})?$/): Check => (value) => {
  if (!pattern.test(value)) return "type";
  return Number(value) >= min && Number(value) <= max ? "" : "range";
};
const either = (...checks: Check[]): Check => (value) => (checks.some((check) => !check(value)) ? "" : "type");

/** Some authoring tools store more than SCORM 1.2's 4096 characters, so 1.2 gets the 2004 limit too. */
const SUSPEND_LIMIT = 64000;
const TIME_12 = /^(\d{2,4}):([0-5]\d):([0-5]\d(?:\.\d{1,2})?)$/;
const TIME_2004 = /^P(?=\d|T\d)(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d{1,2})?)S)?)?$/;
const TIMESTAMP = /^\d{4}(-\d{2}(-\d{2}(T\d{2}(:\d{2}(:\d{2}(\.\d{1,2})?)?)?(Z|[+-]\d{2}(:\d{2})?)?)?)?)?$/;

function build12(): Record<string, Element> {
  const score: Element = { access: "rw", check: either(words(""), number(0, 100, /^-?\d{0,3}(\.\d+)?$/)) };
  const status = words("passed", "completed", "failed", "incomplete", "browsed");
  const id = matches(/^[\u0021-\u007E]{1,255}$/);
  const r: Element = { access: "r", check: text(0) };
  const w = (check: Check): Element => ({ access: "w", check });
  const rw = (check: Check, initial = ""): Element => ({ access: "rw", check, initial });
  return {
    "cmi.core.student_id": r, "cmi.core.student_name": r, "cmi.core.credit": r, "cmi.core.entry": r,
    "cmi.core.total_time": r, "cmi.core.lesson_mode": r,
    "cmi.core.lesson_location": rw(text(255)),
    "cmi.core.lesson_status": rw(status, "not attempted"),
    "cmi.core.score.raw": score, "cmi.core.score.min": score, "cmi.core.score.max": score,
    "cmi.core.exit": w(words("time-out", "suspend", "logout", "")),
    "cmi.core.session_time": w(matches(TIME_12)),
    "cmi.suspend_data": rw(text(SUSPEND_LIMIT)),
    "cmi.launch_data": r, "cmi.comments": rw(text(4096)), "cmi.comments_from_lms": r,
    "cmi.student_data.mastery_score": r, "cmi.student_data.max_time_allowed": r, "cmi.student_data.time_limit_action": r,
    "cmi.student_preference.audio": rw(number(-1, 100, /^-?\d+$/), "0"),
    "cmi.student_preference.language": rw(text(255)),
    "cmi.student_preference.speed": rw(number(-100, 100, /^-?\d+$/), "0"),
    "cmi.student_preference.text": rw(number(-1, 1, /^-?\d+$/), "0"),
    "cmi.objectives.n.id": rw(id),
    "cmi.objectives.n.score.raw": score, "cmi.objectives.n.score.min": score, "cmi.objectives.n.score.max": score,
    "cmi.objectives.n.status": rw(either(status, words("not attempted")), "not attempted"),
    "cmi.interactions.n.id": w(id),
    "cmi.interactions.n.objectives.n.id": w(id),
    "cmi.interactions.n.time": w(matches(/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,2})?$/)),
    "cmi.interactions.n.type": w(words("true-false", "choice", "fill-in", "matching", "performance", "sequencing", "likert", "numeric")),
    "cmi.interactions.n.correct_responses.n.pattern": w(text(4096)),
    "cmi.interactions.n.weighting": w(number()),
    "cmi.interactions.n.student_response": w(text(4096)),
    "cmi.interactions.n.result": w(either(words("correct", "wrong", "unanticipated", "neutral"), number())),
    "cmi.interactions.n.latency": w(matches(TIME_12)),
  };
}

function build2004(): Record<string, Element> {
  const r: Element = { access: "r", check: text(0) };
  const rw = (check: Check, initial?: string): Element => ({ access: "rw", check, ...(initial === undefined ? {} : { initial }) });
  const completion = words("completed", "incomplete", "not attempted", "unknown");
  const success = words("passed", "failed", "unknown");
  const id = matches(/^\S{1,4000}$/);
  const time = matches(TIMESTAMP);
  const scores = (prefix: string): Record<string, Element> => ({
    [`${prefix}.scaled`]: rw(number(-1, 1)), [`${prefix}.raw`]: rw(number()),
    [`${prefix}.min`]: rw(number()), [`${prefix}.max`]: rw(number()),
  });
  return {
    "cmi.learner_id": r, "cmi.learner_name": r, "cmi.credit": r, "cmi.entry": r, "cmi.mode": r, "cmi.total_time": r,
    "cmi.launch_data": r, "cmi.completion_threshold": r, "cmi.scaled_passing_score": r,
    "cmi.max_time_allowed": r, "cmi.time_limit_action": r,
    "cmi.completion_status": rw(completion, "unknown"), "cmi.success_status": rw(success, "unknown"),
    "cmi.progress_measure": rw(number(0, 1)),
    ...scores("cmi.score"),
    "cmi.location": rw(text(1000)), "cmi.suspend_data": rw(text(SUSPEND_LIMIT)),
    "cmi.exit": { access: "w", check: words("time-out", "suspend", "logout", "normal", "") },
    "cmi.session_time": { access: "w", check: matches(TIME_2004) },
    "cmi.learner_preference.audio_level": rw(number(0), "1"), "cmi.learner_preference.language": rw(text(250), ""),
    "cmi.learner_preference.delivery_speed": rw(number(0), "1"),
    "cmi.learner_preference.audio_captioning": rw(words("-1", "0", "1"), "0"),
    "cmi.comments_from_learner.n.comment": rw(text(4250)), "cmi.comments_from_learner.n.location": rw(text(250)),
    "cmi.comments_from_learner.n.timestamp": rw(time),
    "cmi.comments_from_lms.n.comment": r, "cmi.comments_from_lms.n.location": r, "cmi.comments_from_lms.n.timestamp": r,
    "cmi.objectives.n.id": rw(id), ...scores("cmi.objectives.n.score"),
    "cmi.objectives.n.success_status": rw(success, "unknown"), "cmi.objectives.n.completion_status": rw(completion, "unknown"),
    "cmi.objectives.n.progress_measure": rw(number(0, 1)), "cmi.objectives.n.description": rw(text(500)),
    "cmi.interactions.n.id": rw(id),
    "cmi.interactions.n.type": rw(words("true-false", "choice", "fill-in", "long-fill-in", "matching", "performance", "sequencing", "likert", "numeric", "other")),
    "cmi.interactions.n.objectives.n.id": rw(id), "cmi.interactions.n.timestamp": rw(time),
    "cmi.interactions.n.correct_responses.n.pattern": rw(text(8000)), "cmi.interactions.n.weighting": rw(number()),
    "cmi.interactions.n.learner_response": rw(text(8000)),
    "cmi.interactions.n.result": rw(either(words("correct", "incorrect", "unanticipated", "neutral"), number())),
    "cmi.interactions.n.latency": rw(matches(TIME_2004)), "cmi.interactions.n.description": rw(text(500)),
    // Accepted so that lessons do not fail, but navigation between lessons is the reader's job.
    "adl.nav.request": rw(matches(/^(continue|previous|exit|exitAll|abandon|abandonAll|suspendAll|_none_|\{target=[^}]+\}(choice|jump))$/), "_none_"),
    "adl.nav.request_valid.continue": { ...r, initial: "unknown" }, "adl.nav.request_valid.previous": { ...r, initial: "unknown" },
  };
}

const MODELS: Record<ScormVersion, Record<string, Element>> = { "1.2": build12(), "2004": build2004() };

/** Names of everything directly inside each group, for the _children keyword. */
function childrenOf(model: Record<string, Element>): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const name of Object.keys(model)) {
    const parts = name.split(".");
    for (let i = 1; i < parts.length; i++) {
      const child = parts[i]!;
      const group = parts.slice(0, i).join(".");
      if (child === "n") continue;
      const list = groups.get(group) ?? [];
      if (!list.includes(child)) list.push(child);
      groups.set(group, list);
    }
  }
  return groups;
}
const GROUPS = { "1.2": childrenOf(MODELS["1.2"]), "2004": childrenOf(MODELS["2004"]) };

const CODES = {
  "1.2": { unknown: "201", noChildren: "202", noCount: "203", keyword: "402", readOnly: "403", writeOnly: "404", type: "405", range: "405", getIndex: "201", setIndex: "201", unset: "0", dependency: "0" },
  "2004": { unknown: "401", noChildren: "301", noCount: "301", keyword: "404", readOnly: "404", writeOnly: "405", type: "406", range: "407", getIndex: "301", setIndex: "351", unset: "403", dependency: "408" },
} as const;

export const ERROR_TEXT: Record<ScormVersion, Record<string, string>> = {
  "1.2": {
    "0": "No error", "101": "General exception", "201": "Invalid argument error", "202": "Element cannot have children",
    "203": "Element not an array - cannot have count", "301": "Not initialized", "401": "Not implemented error",
    "402": "Invalid set value, element is a keyword", "403": "Element is read only", "404": "Element is write only",
    "405": "Incorrect data type",
  },
  "2004": {
    "0": "No error", "101": "General exception", "102": "General initialization failure", "103": "Already initialized",
    "104": "Content instance terminated", "111": "General termination failure", "112": "Termination before initialization",
    "113": "Termination after termination", "122": "Retrieve data before initialization", "123": "Retrieve data after termination",
    "132": "Store data before initialization", "133": "Store data after termination", "142": "Commit before initialization",
    "143": "Commit after termination", "201": "General argument error", "301": "General get failure", "351": "General set failure",
    "391": "General commit failure", "401": "Undefined data model element", "402": "Unimplemented data model element",
    "403": "Data model element value not initialized", "404": "Data model element is read only",
    "405": "Data model element is write only", "406": "Data model element type mismatch",
    "407": "Data model element value out of range", "408": "Data model dependency not established",
  },
};

/** One lesson's data. `fixed` holds the values that the LMS provides and the lesson cannot change. */
export class ScormData {
  private readonly counts = new Map<string, number>();

  constructor(readonly version: ScormVersion, readonly data: Data = {}, readonly fixed: Data = {}) {
    for (const name of Object.keys(data)) this.countUp(name);
  }

  /** Error "0" means success, as in SCORM. */
  get(name: string): { value: string; error: string } {
    const codes = CODES[this.version];
    const fail = (error: string): { value: string; error: string } => ({ value: "", error });
    if (this.version === "2004" && name === "cmi._version") return { value: "1.0", error: "0" };
    const { pattern, lists } = parse(name);
    if (lists.some(({ list, index }) => index >= this.count(list))) return fail(codes.getIndex);
    const group = pattern.replace(/\.[^.]*$/, "");
    if (pattern.endsWith("._children")) {
      const children = GROUPS[this.version].get(group) ?? GROUPS[this.version].get(`${group}.n`);
      return children ? { value: children.join(","), error: "0" } : fail(codes.noChildren);
    }
    if (pattern.endsWith("._count")) {
      return GROUPS[this.version].has(`${group}.n`) ? { value: String(this.count(name.slice(0, -7))), error: "0" } : fail(codes.noCount);
    }
    const element = lookup(this.version, pattern);
    if (!element) return fail(codes.unknown);
    if (element.access === "w") return fail(codes.writeOnly);
    const value = this.judged(name) ?? this.fixed[name] ?? this.data[name] ?? element.initial;
    return value === undefined ? fail(codes.unset) : { value, error: "0" };
  }

  /** Stores a value and returns the SCORM error code, "0" for success. */
  set(name: string, value: string): string {
    const codes = CODES[this.version];
    const { pattern, lists } = parse(name);
    if (/\._(children|count|version)$/.test(pattern)) return codes.keyword;
    const element = lookup(this.version, pattern);
    if (!element) return codes.unknown;
    if (element.access === "r") return codes.readOnly;
    if (lists.some(({ list, index }) => index > this.count(list))) return codes.setIndex;
    // In SCORM 2004 an objective or interaction needs its id before anything else.
    if (this.version === "2004" && lists[0] && lookup("2004", `${lists[0].pattern}.n.id`)) {
      const idName = `${lists[0].list}.${lists[0].index}.id`;
      if (name !== idName && this.data[idName] === undefined) return codes.dependency;
    }
    const problem = element.check(value);
    if (problem) return codes[problem];
    this.data[name] = value;
    this.countUp(name);
    return "0";
  }

  /** SCORM 2004 status that the LMS works out itself when the package sets a threshold. */
  private judged(name: string): string | undefined {
    if (this.version !== "2004") return undefined;
    const compare = (limit: string | undefined, value: string | undefined, yes: string, no: string): string | undefined =>
      (limit === undefined || value === undefined ? undefined : Number(value) >= Number(limit) ? yes : no);
    if (name === "cmi.success_status") {
      return compare(this.fixed["cmi.scaled_passing_score"], this.data["cmi.score.scaled"], "passed", "failed");
    }
    if (name === "cmi.completion_status") {
      return compare(this.fixed["cmi.completion_threshold"], this.data["cmi.progress_measure"], "completed", "incomplete");
    }
    return undefined;
  }

  private count(list: string): number { return this.counts.get(list) ?? 0; }

  private countUp(name: string): void {
    for (const { list, index } of parse(name).lists) this.counts.set(list, Math.max(this.count(list), index + 1));
  }
}

function lookup(version: ScormVersion, pattern: string): Element | undefined {
  return Object.hasOwn(MODELS[version], pattern) ? MODELS[version][pattern] : undefined;
}

/** cmi.objectives.2.id becomes cmi.objectives.n.id plus the list cmi.objectives at position 2. */
function parse(name: string): { pattern: string; lists: { list: string; pattern: string; index: number }[] } {
  const parts = name.split(".");
  const pattern: string[] = [];
  const lists: { list: string; pattern: string; index: number }[] = [];
  parts.forEach((part, i) => {
    if (/^(0|[1-9]\d{0,5})$/.test(part)) {
      lists.push({ list: parts.slice(0, i).join("."), pattern: pattern.join("."), index: Number(part) });
      pattern.push("n");
    } else pattern.push(part === "n" ? "?" : part);
  });
  return { pattern: pattern.join("."), lists };
}

/** Reads a SCORM time span as hundredths of a second. */
export function parseTime(version: ScormVersion, value: string): number {
  const match = (version === "1.2" ? TIME_12 : TIME_2004).exec(value);
  if (!match) return 0;
  const parts = match.slice(1).map((part) => Number(part ?? 0));
  const [y, mo, d, h, m, s] = version === "1.2" ? [0, 0, 0, ...parts] : parts;
  return Math.round((((((y! * 365 + mo! * 30 + d!) * 24 + h!) * 60 + m!) * 60) + s!) * 100);
}

export function formatTime(version: ScormVersion, hundredths: number): string {
  const seconds = (hundredths % 6000) / 100;
  const minutes = Math.floor(hundredths / 6000) % 60;
  const hours = Math.floor(hundredths / 360000);
  if (version === "2004") return `PT${hours}H${minutes}M${seconds}S`;
  const pad = (n: number, size = 2): string => String(n).padStart(size, "0");
  return `${pad(Math.min(hours, 9999), 4)}:${pad(minutes)}:${seconds.toFixed(2).padStart(5, "0")}`;
}
