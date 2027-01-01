import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Router } from "express";
import { unpack, type ImportLimits } from "./importer.js";
import type { Sco } from "./manifest.js";
import { ScormData, formatTime, parseTime, type Data, type ScormVersion } from "./player/model.js";
import { toResult, type ScormResult } from "./results.js";
import { createRouter } from "./router.js";
import type { Attempt, Launch, LaunchMode, ScormStore, StoredPackage } from "./store.js";

export interface ScormReaderOptions {
  store: ScormStore;
  /** Private folder for unzipped packages. Do not serve it yourself. */
  contentDir: string;
  /** Your app's address, such as https://app.example.com. */
  appOrigin: string;
  /**
   * Where the router is reached, such as https://scorm.example.net. It must use another host name than your app,
   * because packages contain scripts that could otherwise act as the signed-in user.
   */
  contentBaseUrl: string;
  /** How long a launch link works, in minutes. Default 480. */
  launchMinutes?: number;
  limits?: ImportLimits;
  /** Called when a student's result changes, for example to send a grade. Errors are logged and do not stop the lesson. */
  onResult?: (result: ScormResult) => void | Promise<void>;
  /** Turns off the host name rule. Only for packages that you trust as much as your own code. */
  allowSameHost?: boolean;
}

export interface LaunchRequest {
  packageId: string;
  learner: { id: string; name: string };
  /** normal saves results, review shows the last attempt, browse is a preview. Only normal changes anything. */
  mode?: LaunchMode;
  /** Starts again instead of continuing the last attempt. */
  newAttempt?: boolean;
  /** A page of your app for the Exit button. */
  returnUrl?: string;
}

/** What the player needs to run one SCO. */
export interface StartedSession {
  /** null when nothing is saved. */
  attempt: string | null;
  run: number;
  version: ScormVersion;
  file: string;
  suffix: string;
  data: Data;
  fixed: Data;
  readOnly: boolean;
}

export interface CommitRequest {
  attempt: string;
  run: number;
  changes: [string, string][];
  final: boolean;
}

export class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const MAX_DATA = 2_000_000;
/** Values that only matter for the session in which they were set. */
const SESSION_ONLY = ["cmi.core.exit", "cmi.core.session_time", "cmi.exit", "cmi.session_time", "adl.nav.request"];
const SUSPEND = "cmi.suspend_data";

export class ScormReader {
  readonly contentDir: string;
  readonly contentHost: string;
  readonly appOrigin: string;
  /** Mount this in Express so that it is reached at contentBaseUrl. */
  readonly router: Router;
  private readonly baseUrl: string;
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(private readonly options: ScormReaderOptions) {
    const app = new URL(options.appOrigin);
    const content = new URL(options.contentBaseUrl);
    if (app.hostname === content.hostname && !options.allowSameHost) {
      throw new Error("contentBaseUrl must use another host name than appOrigin, because packages run their own scripts");
    }
    this.appOrigin = app.origin;
    this.contentHost = content.hostname;
    this.baseUrl = content.href.replace(/\/$/, "");
    this.contentDir = resolve(options.contentDir);
    this.router = createRouter(this);
  }

  /** Imports a zip, given as bytes or as a file path. Throws PackageError when the package is not usable. */
  async importPackage(zip: Buffer | string): Promise<StoredPackage> {
    await mkdir(this.contentDir, { recursive: true });
    const unpacked = await unpack(zip, this.contentDir, this.options.limits);
    const pkg: StoredPackage = { ...unpacked, importedAt: new Date().toISOString() };
    try {
      await this.options.store.savePackage(pkg);
    } catch (error) {
      await rm(join(this.contentDir, pkg.id), { recursive: true, force: true });
      throw error;
    }
    return pkg;
  }

  listPackages(): Promise<StoredPackage[]> { return this.options.store.listPackages(); }

  /** Deletes the package with all its attempts and results. */
  async deletePackage(id: string): Promise<void> {
    const pkg = await this.requirePackage(id);
    await this.options.store.deletePackage(pkg.id);
    await rm(join(this.contentDir, pkg.id), { recursive: true, force: true });
  }

  /** One result per attempt and SCO, oldest first. */
  async getResults(packageId: string, learnerId?: string): Promise<ScormResult[]> {
    const pkg = await this.requirePackage(packageId);
    const attempts = await this.options.store.listAttempts({ packageId, ...(learnerId === undefined ? {} : { learnerId }) });
    return attempts.filter((attempt) => attempt.state !== "new").map((attempt) => toResult(pkg, attempt));
  }

  /**
   * Makes a private link that opens a package for one student. Check first that the student may open it:
   * anyone with the link acts as that student until it expires.
   */
  async createLaunch(request: LaunchRequest): Promise<{ url: string; expiresAt: Date }> {
    const pkg = await this.requirePackage(request.packageId);
    const { learner, mode = "normal" } = request;
    if (!learner.id) throw new Error("learner.id is required");
    if (request.returnUrl && new URL(request.returnUrl).origin !== this.appOrigin) throw new Error("returnUrl must be a page of your app");
    const now = Date.now();
    await this.options.store.deleteExpiredLaunches(now);
    if (request.newAttempt && mode === "normal") {
      await this.inOrder(pkg.id, learner.id, async () => {
        for (const sco of pkg.scos) await this.addAttempt(pkg, sco, learner.id);
      });
    }
    const token = randomBytes(32).toString("base64url");
    const expiresAt = now + (this.options.launchMinutes ?? 480) * 60_000;
    await this.options.store.saveLaunch({
      tokenHash: hash(token), packageId: pkg.id, learnerId: learner.id, learnerName: learner.name, mode,
      returnUrl: request.returnUrl ?? null, expiresAt,
    });
    return { url: `${this.baseUrl}/launch/${token}`, expiresAt: new Date(expiresAt) };
  }

  // ---- Used by the router --------------------------------------------------

  /** @internal */
  async openLaunch(token: string): Promise<{ launch: Launch; pkg: StoredPackage }> {
    const launch = await this.options.store.getLaunch(hash(token));
    const pkg = launch && launch.expiresAt > Date.now() ? await this.options.store.getPackage(launch.packageId) : undefined;
    if (!launch || !pkg) throw new RequestError(404, "This lesson link has expired. Open the lesson again from your course.");
    return { launch, pkg };
  }

  /** @internal */
  async start(token: string, scoId: unknown): Promise<StartedSession> {
    const first = await this.openLaunch(token);
    return this.inOrder(first.pkg.id, first.launch.learnerId, async () => {
      const { launch, pkg } = await this.openLaunch(token);
      const sco = pkg.scos.find((s) => s.id === scoId);
      if (!sco) throw new RequestError(404, "The package has no such lesson");
      const normal = launch.mode === "normal";
      const attempts = launch.mode === "browse" ? []
        : await this.options.store.listAttempts({ packageId: pkg.id, learnerId: launch.learnerId, scoId: sco.id });
      let attempt = attempts.at(-1);
      let entry = "";
      if (normal) {
        // SCORM 2004: a lesson that ended without "suspend" starts a new attempt next time.
        if (!attempt || (attempt.state === "ended" && pkg.version === "2004")) attempt = await this.addAttempt(pkg, sco, launch.learnerId);
        if (attempt.state === "new") entry = "ab-initio";
        else if (attempt.state !== "ended") entry = "resume";
        // A session that was cut off still counts its time.
        closeSession(pkg.version, attempt);
        attempt.state = "open";
        attempt.run += 1;
        attempt.updatedAt = new Date().toISOString();
        if (!sco.tracked) attempt.data[pkg.version === "1.2" ? "cmi.core.lesson_status" : "cmi.completion_status"] = "completed";
        await this.options.store.saveAttempt(attempt);
        if (!sco.tracked) await this.announce(toResult(pkg, attempt));
      }
      return {
        attempt: normal ? attempt!.id : null, run: attempt?.run ?? 0, version: pkg.version, file: sco.file, suffix: sco.suffix, data: attempt?.data ?? {},
        fixed: fixedValues(pkg.version, sco, launch, entry, attempt?.totalTime ?? 0), readOnly: !normal,
      };
    });
  }

  /** @internal */
  async commit(token: string, body: unknown): Promise<void> {
    const first = await this.openLaunch(token);
    if (first.launch.mode !== "normal") return;
    const request = readCommit(body);
    await this.inOrder(first.pkg.id, first.launch.learnerId, async () => {
      const { launch, pkg } = await this.openLaunch(token);
      const attempt = await this.options.store.getAttempt(request.attempt);
      if (!attempt || attempt.packageId !== pkg.id || attempt.learnerId !== launch.learnerId) throw new RequestError(404, "No such attempt");
      if (attempt.run !== request.run) throw new RequestError(409, "This lesson was opened again in another window");
      // A closing page sends long progress text on its own, which can arrive after the final message.
      const late = attempt.state !== "open" && !request.final && request.changes.every(([name]) => name === SUSPEND);
      if (attempt.state !== "open" && !late) throw new RequestError(409, "This lesson is already closed");

      const sco = pkg.scos.find((s) => s.id === attempt.scoId)!;
      const before = resultKey(toResult(pkg, attempt));
      const model = new ScormData(pkg.version, attempt.data);
      for (const [name, value] of request.changes) {
        const error = model.set(name, value);
        if (error !== "0") throw new RequestError(400, `${name} was refused with SCORM error ${error}`);
      }
      if (JSON.stringify(attempt.data).length > MAX_DATA) throw new RequestError(413, "The lesson stored too much data");
      if (request.final) finish(pkg.version, sco, attempt);
      attempt.updatedAt = new Date().toISOString();
      await this.options.store.saveAttempt(attempt);
      const result = toResult(pkg, attempt);
      if (resultKey(result) !== before) await this.announce(result);
    });
  }

  private async requirePackage(id: string): Promise<StoredPackage> {
    const pkg = await this.options.store.getPackage(id);
    if (!pkg) throw new Error(`No such package: ${id}`);
    return pkg;
  }

  private async addAttempt(pkg: StoredPackage, sco: Sco, learnerId: string): Promise<Attempt> {
    const last = (await this.options.store.listAttempts({ packageId: pkg.id, learnerId, scoId: sco.id })).at(-1);
    if (last?.state === "new") return last;
    const now = new Date().toISOString();
    const attempt: Attempt = {
      id: randomUUID(), packageId: pkg.id, scoId: sco.id, learnerId, number: (last?.number ?? 0) + 1,
      data: {}, totalTime: 0, state: "new", run: 0, startedAt: now, updatedAt: now,
    };
    await this.options.store.saveAttempt(attempt);
    return attempt;
  }

  private async announce(result: ScormResult): Promise<void> {
    try {
      await this.options.onResult?.(result);
    } catch (error) {
      console.error("scorm-reader: onResult failed", error);
    }
  }

  /** Runs one student's changes to one package strictly one after another. */
  private async inOrder<T>(packageId: string, learnerId: string, work: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([packageId, learnerId]);
    const turn = (this.queues.get(key) ?? Promise.resolve()).then(work, work);
    const settled = turn.catch(() => {});
    this.queues.set(key, settled);
    try {
      return await turn;
    } finally {
      if (this.queues.get(key) === settled) this.queues.delete(key);
    }
  }
}

const hash = (token: string): string => createHash("sha256").update(token).digest("hex");
const resultKey = (r: ScormResult): string => JSON.stringify([r.completed, r.success, r.score]);

function readCommit(body: unknown): CommitRequest {
  const { attempt, run, changes, final } = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const valid = typeof attempt === "string" && Number.isInteger(run) && typeof final === "boolean" && Array.isArray(changes) && changes.length <= 20_000
    && changes.every((c) => Array.isArray(c) && c.length === 2 && typeof c[0] === "string" && typeof c[1] === "string");
  if (!valid) throw new RequestError(400, "The request is not valid");
  return { attempt, run, changes, final } as CommitRequest;
}

/** Adds the session's time to the total and drops values that belong to that session only. */
function closeSession(version: ScormVersion, attempt: Attempt): void {
  const time = attempt.data[version === "1.2" ? "cmi.core.session_time" : "cmi.session_time"];
  if (time) attempt.totalTime += parseTime(version, time);
  for (const name of SESSION_ONLY) delete attempt.data[name];
}

/** What an LMS must do when a lesson ends. */
function finish(version: ScormVersion, sco: Sco, attempt: Attempt): void {
  const { data } = attempt;
  const suspended = data[version === "1.2" ? "cmi.core.exit" : "cmi.exit"] === "suspend";
  if (version === "1.2") {
    // A lesson that never reports a status is done when it ends, unless it asked to be continued later.
    data["cmi.core.lesson_status"] ??= suspended ? "incomplete" : "completed";
    const raw = data["cmi.core.score.raw"];
    if (sco.masteryScore !== undefined && raw) {
      data["cmi.core.lesson_status"] = Number(raw) >= Number(sco.masteryScore) ? "passed" : "failed";
    }
  }
  closeSession(version, attempt);
  attempt.state = suspended ? "suspended" : "ended";
}

function fixedValues(version: ScormVersion, sco: Sco, launch: Launch, entry: string, totalTime: number): Data {
  const credit = launch.mode === "normal" ? "credit" : "no-credit";
  const time = formatTime(version, totalTime);
  const values: Record<string, string | undefined> = version === "1.2" ? {
    "cmi.core.student_id": launch.learnerId, "cmi.core.student_name": launch.learnerName, "cmi.core.credit": credit,
    "cmi.core.entry": entry, "cmi.core.total_time": time, "cmi.core.lesson_mode": launch.mode, "cmi.launch_data": sco.launchData,
    "cmi.student_data.mastery_score": sco.masteryScore, "cmi.student_data.max_time_allowed": sco.maxTimeAllowed,
    "cmi.student_data.time_limit_action": sco.timeLimitAction,
  } : {
    "cmi.learner_id": launch.learnerId, "cmi.learner_name": launch.learnerName, "cmi.credit": credit, "cmi.entry": entry,
    "cmi.total_time": time, "cmi.mode": launch.mode, "cmi.launch_data": sco.launchData,
    "cmi.scaled_passing_score": sco.scaledPassingScore, "cmi.completion_threshold": sco.completionThreshold,
    "cmi.time_limit_action": sco.timeLimitAction,
  };
  return Object.fromEntries(Object.entries(values).filter((pair): pair is [string, string] => pair[1] !== undefined));
}
