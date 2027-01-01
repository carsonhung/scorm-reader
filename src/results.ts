import type { StoredPackage, Attempt } from "./store.js";

export interface ScormResult {
  packageId: string;
  scoId: string;
  learnerId: string;
  attemptId: string;
  attemptNumber: number;
  /** True once the lesson is finished, whether passed or failed. */
  completed: boolean;
  /** null when the lesson does not decide pass or fail. */
  success: "passed" | "failed" | null;
  /** 0 to 100, or null when the lesson gave no score. */
  score: number | null;
  /** Time spent, in finished sessions. */
  seconds: number;
  startedAt: string;
  updatedAt: string;
}

/** Turns either version's SCORM data into one simple result. */
export function toResult(pkg: StoredPackage, attempt: Attempt): ScormResult {
  const { data } = attempt;
  const sco = pkg.scos.find((s) => s.id === attempt.scoId);
  let completed: boolean;
  let success: ScormResult["success"];
  let score: number | null;
  if (pkg.version === "1.2") {
    const status = data["cmi.core.lesson_status"] ?? "";
    completed = ["passed", "failed", "completed"].includes(status);
    success = status === "passed" || status === "failed" ? status : null;
    score = percent(data["cmi.core.score.raw"], data["cmi.core.score.min"], data["cmi.core.score.max"]);
  } else {
    const scaled = data["cmi.score.scaled"];
    const progress = data["cmi.progress_measure"];
    const limit = sco?.scaledPassingScore;
    const threshold = sco?.completionThreshold;
    completed = threshold !== undefined && progress !== undefined
      ? Number(progress) >= Number(threshold) : data["cmi.completion_status"] === "completed";
    const own = data["cmi.success_status"];
    if (limit !== undefined && scaled !== undefined) success = Number(scaled) >= Number(limit) ? "passed" : "failed";
    else success = own === "passed" || own === "failed" ? own : null;
    score = scaled === undefined
      ? percent(data["cmi.score.raw"], data["cmi.score.min"], data["cmi.score.max"]) : tidy(Number(scaled) * 100);
  }
  return {
    packageId: pkg.id, scoId: attempt.scoId, learnerId: attempt.learnerId, attemptId: attempt.id, attemptNumber: attempt.number,
    completed, success, score, seconds: attempt.totalTime / 100, startedAt: attempt.startedAt, updatedAt: attempt.updatedAt,
  };
}

function percent(raw?: string, min?: string, max?: string): number | null {
  if (!raw) return null;
  const low = Number(min || 0);
  const high = Number(max || 100);
  return high > low ? tidy(((Number(raw) - low) / (high - low)) * 100) : tidy(Number(raw));
}

const tidy = (value: number): number => Math.round(Math.min(100, Math.max(0, value)) * 100) / 100;
