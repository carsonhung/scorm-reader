/* The page around a lesson. It gives the lesson its SCORM API and sends changes to the server. */
import { ERROR_TEXT, ScormData, type Data, type ScormVersion } from "./model.js";

interface Config { scos: { id: string; title: string }[]; appOrigin: string; returnUrl: string | null }
interface Started { attempt: string | null; run: number; version: ScormVersion; file: string; suffix: string; data: Data; fixed: Data; readOnly: boolean }

const AUTOSAVE_MS = 10_000;
const config = JSON.parse(document.body.dataset.config!) as Config;
const token = location.pathname.split("/").pop()!;
const stage = document.getElementById("stage")!;
const notice = document.getElementById("notice")!;
const lessons = document.getElementById("lessons")!;
const buttons: HTMLButtonElement[] = [];
let current = 0;
let session: Session | null = null;
/** True once this page is going away. Browsers then block waiting requests, but still deliver "keepalive" ones. */
let leaving = false;
/** True while a lesson's frame is being removed. Saves wait until it is gone, because the browser blocks them too. */
let removing = false;
const CLOSING_KEY = "scorm-reader-closing";

/** SCORM calls must answer at once, so this waits for the server. Status 202 means sent, 0 means it could not be sent. */
function post(path: string, body: unknown): { status: number; text: string } {
  const text = JSON.stringify(body);
  const url = `../api/${token}/${path}`;
  const request = new XMLHttpRequest();
  request.open("POST", url, false);
  request.setRequestHeader("Content-Type", "application/json");
  try {
    request.send(text);
    return { status: request.status, text: request.responseText };
  } catch {
    if (!leaving) return { status: 0, text: "" };
    fetch(url, { method: "POST", body: text, keepalive: true, headers: { "Content-Type": "application/json" } }).catch(() => {});
    sessionStorage.setItem(CLOSING_KEY, String(Date.now()));
    return { status: 202, text: "" };
  }
}

class Session {
  readonly model: ScormData;
  state: "waiting" | "running" | "ended" = "waiting";
  private readonly changed = new Set<string>();
  private timer = 0;
  /** The lesson has ended, but the server does not know yet. */
  private finalPending = false;

  constructor(readonly started: Started) {
    this.model = new ScormData(started.version, started.data, started.fixed);
  }

  set(name: string, value: string): string {
    const error = this.model.set(name, value);
    if (error === "0") {
      this.changed.add(name);
      this.timer ||= window.setTimeout(() => { if (this.state === "running") this.save(false); }, AUTOSAVE_MS);
    }
    return error;
  }

  save(final: boolean): boolean {
    window.clearTimeout(this.timer);
    this.timer = 0;
    if (this.started.readOnly) return true;
    this.finalPending ||= final;
    if (removing || (!this.finalPending && !this.changed.size)) return true;
    const status = this.send();
    if (status === 200 || status === 202) return true;
    if (status !== 0) return false;
    // Either the connection is down, or a page inside the lesson is closing. A moment later we know which.
    this.timer = window.setTimeout(() => {
      if (this.send() === 0) notice.textContent = "Your progress could not be saved. Check your connection.";
    });
    return true;
  }

  /** Sends what is still waiting, if anything. */
  flush(): void {
    if (this.state === "running" || this.finalPending) this.save(false);
  }

  private send(): number {
    const { attempt, run } = this.started;
    const final = this.finalPending;
    let changes = [...this.changed].map((name): [string, string] => [name, this.model.data[name]!]);
    // A closing page can only send about 64 KB at once, so long progress text goes separately.
    const suspend = leaving && JSON.stringify(changes).length > 30_000 ? changes.find(([name]) => name === "cmi.suspend_data") : undefined;
    if (suspend) changes = changes.filter((change) => change !== suspend);
    const { status, text } = post("commit", { attempt, run, changes, final });
    if (suspend) post("commit", { attempt, run, changes: [suspend], final: false });
    if (status === 200) {
      notice.textContent = "";
      this.changed.clear();
    } else if (status !== 0 && status !== 202) {
      notice.textContent = `Your progress could not be saved. ${status === 409 || status === 404 ? text : "Try again later."}`;
    }
    // Changes stay marked after 202: the lesson may still send its final message with all of them.
    if (status !== 0) this.finalPending = false;
    return status;
  }
}

type Calls = { init: string; get: string; set: string; commit: string; end: string };
/** Error for each call when it comes before the start ("waiting") or after the end ("ended"). */
const STATE_ERRORS: Record<ScormVersion, Record<"waiting" | "ended", Calls>> = {
  "1.2": {
    waiting: { init: "0", get: "301", set: "301", commit: "301", end: "301" },
    ended: { init: "0", get: "301", set: "301", commit: "301", end: "301" },
  },
  "2004": {
    waiting: { init: "0", get: "122", set: "132", commit: "142", end: "112" },
    ended: { init: "104", get: "123", set: "133", commit: "143", end: "113" },
  },
};

function createApi(version: ScormVersion, sco: string): Record<string, (...args: unknown[]) => string> {
  let error = "0";
  const answer = (code: string): string => { error = code; return code === "0" ? "true" : "false"; };
  const blocked = (call: keyof Calls): string => {
    const state = session!.state;
    return state === "running" ? (call === "init" ? (version === "1.2" ? "101" : "103") : "0") : STATE_ERRORS[version][state][call];
  };
  const badArgument = (arg: unknown): boolean => arg !== "" && arg !== undefined && arg !== null;

  const api = {
    initialize: (arg: unknown): string => {
      if (badArgument(arg)) return answer("201");
      const code = blocked("init");
      if (code !== "0") return answer(code);
      // Some SCORM 1.2 lessons finish and start again on every page.
      if (session!.state === "ended") {
        session!.flush();
        const started = begin(sco);
        if (!started) return answer("101");
        session = new Session(started);
      }
      session!.state = "running";
      return answer("0");
    },
    get: (name: unknown): string => {
      error = blocked("get");
      if (error !== "0") return "";
      const result = session!.model.get(String(name));
      error = result.error;
      return result.value;
    },
    set: (name: unknown, value: unknown): string => {
      const code = blocked("set");
      return answer(code === "0" ? session!.set(String(name), String(value)) : code);
    },
    commit: (arg: unknown): string => {
      if (badArgument(arg)) return answer("201");
      const code = blocked("commit");
      if (code !== "0") return answer(code);
      return answer(session!.save(false) ? "0" : version === "1.2" ? "101" : "391");
    },
    terminate: (arg: unknown): string => {
      if (badArgument(arg)) return answer("201");
      const code = blocked("end");
      if (code !== "0") return answer(code);
      const request = session!.model.data["adl.nav.request"];
      // Stays open when saving fails, so the lesson can try again.
      if (!session!.save(true)) return answer(version === "1.2" ? "101" : "111");
      session!.state = "ended";
      if (request && !leaving) setTimeout(() => navigate(request));
      return answer("0");
    },
    lastError: (): string => error,
    errorText: (code: unknown): string => ERROR_TEXT[version][String(code)] ?? "",
  };
  return version === "1.2" ? {
    LMSInitialize: api.initialize, LMSGetValue: api.get, LMSSetValue: api.set, LMSCommit: api.commit, LMSFinish: api.terminate,
    LMSGetLastError: api.lastError, LMSGetErrorString: api.errorText, LMSGetDiagnostic: api.errorText,
  } : {
    Initialize: api.initialize, GetValue: api.get, SetValue: api.set, Commit: api.commit, Terminate: api.terminate,
    GetLastError: api.lastError, GetErrorString: api.errorText, GetDiagnostic: api.errorText,
  };
}

function begin(sco: string): Started | null {
  const { status, text } = post("start", { sco });
  if (status === 200) return JSON.parse(text) as Started;
  notice.textContent = status === 404 ? text : "The lesson could not be opened. Check your connection and reload the page.";
  return null;
}

/** Removing the frame tells the lesson to finish. Lessons that say nothing keep what they stored. */
function close(): void {
  removing = true;
  stage.replaceChildren();
  removing = false;
  session?.flush();
  session = null;
}

function open(index: number): void {
  close();
  current = index;
  buttons.forEach((button, i) => { if (i === index) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current"); });
  const { id, title } = config.scos[index]!;
  const started = begin(id);
  if (!started) return;
  session = new Session(started);
  const globals = window as unknown as Record<string, unknown>;
  delete globals.API;
  delete globals.API_1484_11;
  globals[started.version === "1.2" ? "API" : "API_1484_11"] = createApi(started.version, id);
  const frame = document.createElement("iframe");
  frame.title = title;
  frame.allow = "fullscreen; autoplay";
  frame.src = `../content/${token}/${started.file.split("/").map(encodeURIComponent).join("/")}${started.suffix}`;
  stage.append(frame);
}

function navigate(request: string): void {
  if (request === "continue" && current + 1 < config.scos.length) open(current + 1);
  else if (request === "previous" && current > 0) open(current - 1);
  else if (["exitAll", "abandonAll", "suspendAll"].includes(request)) exit();
}

function exit(): void {
  close();
  if (window.parent !== window) window.parent.postMessage({ type: "scorm-reader", event: "closed" }, config.appOrigin);
  if (config.returnUrl) location.href = config.returnUrl;
  else {
    const message = document.createElement("p");
    message.textContent = "The lesson is closed. You can close this window.";
    stage.append(message);
  }
}

document.getElementById("exit")!.addEventListener("click", exit);
window.addEventListener("pagehide", () => {
  leaving = true;
  // The lesson may still send its final message after this, so nothing is marked as sent.
  session?.flush();
});
window.addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });

if (config.scos.length > 1) {
  lessons.hidden = false;
  config.scos.forEach((sco, i) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = sco.title;
    button.addEventListener("click", () => open(i));
    buttons.push(button);
    lessons.append(button);
  });
}
// After a reload, the old page's last message may still be on its way.
const closing = Date.now() - Number(sessionStorage.getItem(CLOSING_KEY) ?? 0);
sessionStorage.removeItem(CLOSING_KEY);
if (closing >= 0 && closing < 3000) setTimeout(() => open(0), 700);
else open(0);
