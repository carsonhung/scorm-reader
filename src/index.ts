import { ScormReader, type ScormReaderOptions } from "./reader.js";

export function createScormReader(options: ScormReaderOptions): ScormReader { return new ScormReader(options); }

export type { ScormReader, ScormReaderOptions, LaunchRequest } from "./reader.js";
export type { ScormResult } from "./results.js";
export type { ImportLimits } from "./importer.js";
export { PackageError, type Sco } from "./manifest.js";
export { SqliteStore, type Attempt, type Launch, type LaunchMode, type ScormStore, type StoredPackage } from "./store.js";
