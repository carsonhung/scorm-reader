import { DatabaseSync } from "node:sqlite";
import type { Manifest } from "./manifest.js";
import type { Data } from "./player/model.js";

export interface StoredPackage extends Manifest {
  id: string;
  importedAt: string;
}

/** One student's try at one SCO. */
export interface Attempt {
  id: string;
  packageId: string;
  scoId: string;
  learnerId: string;
  number: number;
  /** Values the lesson stored, by SCORM element name. */
  data: Data;
  /** Hundredths of a second, from earlier sessions. */
  totalTime: number;
  /** new: never opened. open: in use, or the browser closed without warning. */
  state: "new" | "open" | "suspended" | "ended";
  /** Goes up each time the lesson opens, so an old window cannot overwrite a newer one. */
  run: number;
  startedAt: string;
  updatedAt: string;
}

export type LaunchMode = "normal" | "review" | "browse";

export interface Launch {
  /** SHA-256 of the token in the launch URL. The token itself is not stored. */
  tokenHash: string;
  packageId: string;
  learnerId: string;
  learnerName: string;
  mode: LaunchMode;
  returnUrl: string | null;
  expiresAt: number;
}

/** Implement this to keep the data in your own database. */
export interface ScormStore {
  savePackage(pkg: StoredPackage): Promise<void>;
  getPackage(id: string): Promise<StoredPackage | undefined>;
  listPackages(): Promise<StoredPackage[]>;
  /** Also deletes the package's attempts and launches. */
  deletePackage(id: string): Promise<void>;
  /** Adds or replaces. */
  saveAttempt(attempt: Attempt): Promise<void>;
  getAttempt(id: string): Promise<Attempt | undefined>;
  /** Oldest first. */
  listAttempts(filter: { packageId: string; learnerId?: string; scoId?: string }): Promise<Attempt[]>;
  /** Adds or replaces. */
  saveLaunch(launch: Launch): Promise<void>;
  getLaunch(tokenHash: string): Promise<Launch | undefined>;
  deleteExpiredLaunches(now: number): Promise<void>;
}

type Row = Record<string, unknown>;

/** Keeps everything in one SQLite file, using the SQLite that is built into Node. */
export class SqliteStore implements ScormStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS scorm_packages (id TEXT PRIMARY KEY, imported_at TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS scorm_attempts (
        id TEXT PRIMARY KEY,
        package_id TEXT NOT NULL REFERENCES scorm_packages(id) ON DELETE CASCADE,
        sco_id TEXT NOT NULL, learner_id TEXT NOT NULL, number INTEGER NOT NULL, data TEXT NOT NULL,
        total_time INTEGER NOT NULL, state TEXT NOT NULL, run INTEGER NOT NULL, started_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE (package_id, learner_id, sco_id, number));
      CREATE TABLE IF NOT EXISTS scorm_launches (
        token_hash TEXT PRIMARY KEY,
        package_id TEXT NOT NULL REFERENCES scorm_packages(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL, json TEXT NOT NULL);`);
  }

  close(): void { this.db.close(); }

  async savePackage(pkg: StoredPackage): Promise<void> {
    this.db.prepare("INSERT INTO scorm_packages (id, imported_at, json) VALUES (?, ?, ?)").run(pkg.id, pkg.importedAt, JSON.stringify(pkg));
  }
  async getPackage(id: string): Promise<StoredPackage | undefined> {
    const row = this.db.prepare("SELECT json FROM scorm_packages WHERE id = ?").get(id) as Row | undefined;
    return row && (JSON.parse(row.json as string) as StoredPackage);
  }
  async listPackages(): Promise<StoredPackage[]> {
    const rows = this.db.prepare("SELECT json FROM scorm_packages ORDER BY imported_at, rowid").all() as Row[];
    return rows.map((row) => JSON.parse(row.json as string) as StoredPackage);
  }
  async deletePackage(id: string): Promise<void> {
    this.db.prepare("DELETE FROM scorm_packages WHERE id = ?").run(id);
  }

  async saveAttempt(a: Attempt): Promise<void> {
    this.db.prepare(`INSERT INTO scorm_attempts
      (id, package_id, sco_id, learner_id, number, data, total_time, state, run, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET data = excluded.data, total_time = excluded.total_time, state = excluded.state, run = excluded.run, updated_at = excluded.updated_at`)
      .run(a.id, a.packageId, a.scoId, a.learnerId, a.number, JSON.stringify(a.data), a.totalTime, a.state, a.run, a.startedAt, a.updatedAt);
  }
  async getAttempt(id: string): Promise<Attempt | undefined> {
    const row = this.db.prepare("SELECT * FROM scorm_attempts WHERE id = ?").get(id) as Row | undefined;
    return row && toAttempt(row);
  }
  async listAttempts(filter: { packageId: string; learnerId?: string; scoId?: string }): Promise<Attempt[]> {
    const learner = filter.learnerId ?? null;
    const sco = filter.scoId ?? null;
    const rows = this.db.prepare(`SELECT * FROM scorm_attempts
      WHERE package_id = ? AND (? IS NULL OR learner_id = ?) AND (? IS NULL OR sco_id = ?) ORDER BY number, rowid`)
      .all(filter.packageId, learner, learner, sco, sco) as Row[];
    return rows.map(toAttempt);
  }

  async saveLaunch(launch: Launch): Promise<void> {
    this.db.prepare(`INSERT INTO scorm_launches (token_hash, package_id, expires_at, json) VALUES (?, ?, ?, ?)
      ON CONFLICT (token_hash) DO UPDATE SET json = excluded.json`)
      .run(launch.tokenHash, launch.packageId, launch.expiresAt, JSON.stringify(launch));
  }
  async getLaunch(tokenHash: string): Promise<Launch | undefined> {
    const row = this.db.prepare("SELECT json FROM scorm_launches WHERE token_hash = ?").get(tokenHash) as Row | undefined;
    return row && (JSON.parse(row.json as string) as Launch);
  }
  async deleteExpiredLaunches(now: number): Promise<void> {
    this.db.prepare("DELETE FROM scorm_launches WHERE expires_at <= ?").run(now);
  }
}

function toAttempt(row: Row): Attempt {
  return {
    id: row.id as string, packageId: row.package_id as string, scoId: row.sco_id as string, learnerId: row.learner_id as string,
    number: row.number as number, data: JSON.parse(row.data as string) as Data, totalTime: row.total_time as number,
    state: row.state as Attempt["state"], run: row.run as number, startedAt: row.started_at as string, updatedAt: row.updated_at as string,
  };
}
