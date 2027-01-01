import assert from "node:assert/strict";
import { test } from "node:test";
import { ScormData, formatTime, parseTime } from "../src/player/model.js";

test("1.2: defaults, formats and error codes", () => {
  const d = new ScormData("1.2", {}, { "cmi.core.student_id": "s1" });
  assert.deepEqual(d.get("cmi.core.lesson_status"), { value: "not attempted", error: "0" });
  assert.deepEqual(d.get("cmi.core.score.raw"), { value: "", error: "0" });
  assert.deepEqual(d.get("cmi.core.student_id"), { value: "s1", error: "0" });
  const cases: [string, string, string][] = [
    ["cmi.core.lesson_status", "passed", "0"], ["cmi.core.lesson_status", "done", "405"],
    ["cmi.core.score.raw", "87.5", "0"], ["cmi.core.score.raw", "", "0"], ["cmi.core.score.raw", "101", "405"], ["cmi.core.score.raw", "abc", "405"],
    ["cmi.core.session_time", "0000:01:05.00", "0"], ["cmi.core.session_time", "PT1M", "405"],
    ["cmi.core.lesson_location", "x".repeat(256), "405"], ["cmi.suspend_data", "x".repeat(5000), "0"],
    ["cmi.core.student_id", "x", "403"], ["cmi.core._children", "x", "402"], ["cmi.nothing", "x", "201"], ["__proto__", "x", "201"],
  ];
  for (const [name, value, error] of cases) assert.equal(d.set(name, value), error, `${name} = ${value.slice(0, 20)}`);
  assert.equal(d.get("cmi.core.exit").error, "404");
  assert.match(d.get("cmi.core._children").value, /lesson_status/);
  assert.equal(d.get("cmi.core.lesson_status._children").error, "202");
  assert.equal(d.get("cmi.core._count").error, "203");
});

test("2004: defaults, formats and error codes", () => {
  const d = new ScormData("2004");
  assert.deepEqual(d.get("cmi.completion_status"), { value: "unknown", error: "0" });
  assert.equal(d.get("cmi.location").error, "403");
  assert.equal(d.get("cmi._version").value, "1.0");
  const cases: [string, string, string][] = [
    ["cmi.score.scaled", "0.8", "0"], ["cmi.score.scaled", "1.5", "407"], ["cmi.score.scaled", "x", "406"],
    ["cmi.session_time", "PT1H2M3.45S", "0"], ["cmi.session_time", "P1Y2M3DT4H", "0"],
    ["cmi.session_time", "P", "406"], ["cmi.session_time", "PT", "406"], ["cmi.session_time", "0000:01:00", "406"],
    ["cmi.learner_id", "x", "404"], ["cmi.nothing", "x", "401"],
    ["adl.nav.request", "continue", "0"], ["adl.nav.request", "{target=a}choice", "0"], ["adl.nav.request", "fly", "406"],
  ];
  for (const [name, value, error] of cases) assert.equal(d.set(name, value), error, `${name} = ${value}`);
  assert.equal(d.get("cmi.exit").error, "405");
});

test("lists grow one at a time, and keep their counts after a reload", () => {
  const old = new ScormData("1.2");
  assert.equal(old.set("cmi.interactions.1.id", "q"), "201");
  assert.equal(old.set("cmi.interactions.0.id", "q1"), "0");
  assert.equal(old.set("cmi.interactions.0.correct_responses.0.pattern", "a"), "0");
  assert.equal(old.get("cmi.interactions._count").value, "1");
  assert.equal(old.get("cmi.interactions.0.correct_responses._count").value, "1");
  assert.equal(old.get("cmi.objectives._count").value, "0");

  const d = new ScormData("2004");
  assert.equal(d.set("cmi.objectives.0.success_status", "passed"), "408");
  assert.equal(d.set("cmi.objectives.0.id", "o1"), "0");
  assert.equal(d.set("cmi.objectives.0.success_status", "passed"), "0");
  assert.equal(d.set("cmi.objectives.2.id", "o3"), "351");
  assert.equal(d.get("cmi.objectives.1.id").error, "301");
  assert.match(d.get("cmi.objectives._children").value, /id,score/);
  assert.equal(new ScormData("2004", { ...d.data }).get("cmi.objectives._count").value, "1");
});

test("2004: thresholds from the package decide the status", () => {
  const d = new ScormData("2004", {}, { "cmi.scaled_passing_score": "0.8", "cmi.completion_threshold": "0.5" });
  d.set("cmi.success_status", "passed");
  assert.equal(d.get("cmi.success_status").value, "passed");
  d.set("cmi.score.scaled", "0.7");
  d.set("cmi.progress_measure", "0.6");
  assert.equal(d.get("cmi.success_status").value, "failed");
  assert.equal(d.get("cmi.completion_status").value, "completed");
});

test("times convert both ways", () => {
  assert.equal(parseTime("1.2", "0001:02:03.45"), 372345);
  assert.equal(parseTime("2004", "PT1H2M3.45S"), 372345);
  assert.equal(parseTime("2004", "P1DT1S"), 8640100);
  assert.equal(formatTime("1.2", 372345), "0001:02:03.45");
  assert.equal(formatTime("2004", 372345), "PT1H2M3.45S");
});
