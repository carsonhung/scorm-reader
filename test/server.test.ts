import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fixture, manifest, setup, zip } from "./helpers.js";

const V = {
  "1.2": { file: "sample-lesson-scorm12.zip", entry: "cmi.core.entry", total: "cmi.core.total_time", raw: "cmi.core.score.raw", exit: "cmi.core.exit", time: { "cmi.core.session_time": "0000:01:00.00" }, place: "cmi.core.lesson_location", twoMinutes: "0000:02:00.00" },
  "2004": { file: "sample-lesson-scorm2004.zip", entry: "cmi.entry", total: "cmi.total_time", raw: "cmi.score.raw", exit: "cmi.exit", time: { "cmi.session_time": "PT1M" }, place: "cmi.location", twoMinutes: "PT0H2M0S" },
} as const;

for (const [version, v] of Object.entries(V)) {
  test(`${version}: saves progress, resumes after suspend and after a crash, and adds up time`, async () => {
    const { reader, launch } = await setup();
    const pkg = await reader.importPackage(fixture(v.file));
    const sco = pkg.scos[0]!.id;
    const first = await launch(pkg.id);
    let s = (await first.start(sco)).json();
    assert.equal(s.fixed[v.entry], "ab-initio");
    assert.equal(s.version, version);
    assert.equal((await first.commit(s, { [v.place]: "2", "cmi.suspend_data": "abc", [v.exit]: "suspend", ...v.time }, true)).status, 200);

    // Same link again, as after a page reload. This time the browser "crashes" without a final message.
    s = (await first.start(sco)).json();
    assert.equal(s.fixed[v.entry], "resume");
    assert.equal(s.data[v.place], "2");
    assert.equal(s.data[v.exit], undefined);
    await first.commit(s, { [v.place]: "3", ...v.time });

    s = (await (await launch(pkg.id)).start(sco)).json();
    assert.equal(s.fixed[v.entry], "resume");
    assert.equal(s.data[v.place], "3");
    assert.equal(s.data["cmi.suspend_data"], "abc");
    assert.equal(s.fixed[v.total], v.twoMinutes);
    const results = await reader.getResults(pkg.id, "s1");
    assert.deepEqual(results.map((r) => [r.attemptNumber, r.completed, r.seconds]), [[1, false, 120]]);
    assert.deepEqual(await reader.getResults(pkg.id, "someone else"), []);
  });
}

test("1.2: the package's mastery score decides pass or fail at the end, and onResult hears each change once", async () => {
  const { reader, launch, results } = await setup();
  const pkg = await reader.importPackage(fixture(V["1.2"].file));
  const l = await launch(pkg.id);
  const s = (await l.start(pkg.scos[0]!.id)).json();
  await l.commit(s, { "cmi.core.lesson_status": "completed", "cmi.core.score.raw": "50", "cmi.core.score.max": "100" });
  await l.commit(s, { "cmi.core.lesson_location": "4" });
  await l.commit(s, {}, true);
  assert.deepEqual(results.map((r) => [r.completed, r.success, r.score]), [[true, null, 50], [true, "failed", 50]]);
});

test("1.2: a lesson that reports nothing is completed when it finishes", async () => {
  const { reader, launch } = await setup();
  const pkg = await reader.importPackage(zip({ "imsmanifest.xml": manifest(), "index.html": "x" }));
  const l = await launch(pkg.id);
  const s = (await l.start("i1")).json();
  await l.commit(s, {}, true);
  const [result] = await reader.getResults(pkg.id);
  assert.deepEqual([result!.completed, result!.success, result!.score], [true, null, null]);
});

test("2004: ending without suspend starts a new attempt next time, and keeps the old result", async () => {
  const { reader, launch } = await setup();
  const pkg = await reader.importPackage(fixture(V["2004"].file));
  const sco = pkg.scos[0]!.id;
  const l = await launch(pkg.id);
  let s = (await l.start(sco)).json();
  await l.commit(s, { "cmi.completion_status": "completed", "cmi.success_status": "passed", "cmi.score.scaled": "0.9", "cmi.exit": "normal" }, true);
  s = (await l.start(sco)).json();
  assert.equal(s.fixed["cmi.entry"], "ab-initio");
  assert.deepEqual(s.data, {});
  const results = await reader.getResults(pkg.id);
  assert.deepEqual(results.map((r) => [r.attemptNumber, r.success, r.score]), [[1, "passed", 90], [2, null, null]]);
});

test("newAttempt starts again; review shows the last attempt without changing it", async () => {
  const { reader, launch } = await setup();
  const pkg = await reader.importPackage(fixture(V["1.2"].file));
  const sco = pkg.scos[0]!.id;
  const first = await launch(pkg.id);
  await first.commit((await first.start(sco)).json(), { "cmi.core.score.raw": "80", "cmi.core.exit": "suspend" }, true);

  const review = await launch(pkg.id, { mode: "review" });
  const seen = (await review.start(sco)).json();
  assert.deepEqual([seen.readOnly, seen.data["cmi.core.score.raw"], seen.fixed["cmi.core.lesson_mode"], seen.fixed["cmi.core.credit"]], [true, "80", "review", "no-credit"]);
  assert.equal((await review.commit(seen, { "cmi.core.score.raw": "100" }, true)).status, 200);
  assert.deepEqual((await reader.getResults(pkg.id)).map((r) => r.score), [80]);

  await launch(pkg.id, { newAttempt: true });
  const again = await launch(pkg.id, { newAttempt: true });
  assert.deepEqual((await again.start(sco)).json().data, {});
  assert.deepEqual((await reader.getResults(pkg.id)).map((r) => [r.attemptNumber, r.score]), [[1, 80], [2, null]]);
});

test("an old window cannot overwrite a newer one, and late progress text is still kept", async () => {
  const { reader, launch } = await setup();
  const pkg = await reader.importPackage(fixture(V["1.2"].file));
  const sco = pkg.scos[0]!.id;
  const l = await launch(pkg.id);
  const old = (await l.start(sco)).json();
  const current = (await l.start(sco)).json();
  assert.equal((await l.commit(old, { "cmi.core.score.raw": "1" })).status, 409);
  assert.equal((await l.commit(current, { "cmi.core.score.raw": "90", "cmi.core.exit": "suspend" }, true)).status, 200);
  assert.equal((await l.commit(current, { "cmi.core.score.raw": "2" })).status, 409);
  assert.equal((await l.commit(current, { "cmi.suspend_data": "late" })).status, 200);
  const s = (await l.start(sco)).json();
  assert.deepEqual([s.data["cmi.suspend_data"], s.data["cmi.core.score.raw"]], ["late", "90"]);
});

test("a late final message from one link does not close the lesson in a newer link", async () => {
  const { reader, launch } = await setup();
  const pkg = await reader.importPackage(fixture(V["1.2"].file));
  const sco = pkg.scos[0]!.id;
  const [a, b] = [await launch(pkg.id), await launch(pkg.id)];
  const old = (await a.start(sco)).json();
  const current = (await b.start(sco)).json();
  assert.equal((await a.commit(old, {}, true)).status, 409);
  assert.equal((await b.commit(current, { "cmi.core.score.raw": "70" }, true)).status, 200);
});

test("many saves at once all arrive", async () => {
  const { reader, launch } = await setup();
  const pkg = await reader.importPackage(zip({ "imsmanifest.xml": manifest({ version: "2004 4th Edition" }), "index.html": "x" }));
  const l = await launch(pkg.id);
  const s = (await l.start("i1")).json();
  await l.commit(s, Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`cmi.objectives.${i}.id`, `o${i}`])));
  const replies = await Promise.all(Array.from({ length: 20 }, (_, i) => l.commit(s, { [`cmi.objectives.${i}.success_status`]: "passed" })));
  assert.ok(replies.every((r) => r.status === 200));
  const { data } = (await l.start("i1")).json();
  assert.equal(Object.values(data).filter((value) => value === "passed").length, 20);
});

test("refuses tampered, malformed and expired requests", async () => {
  const { reader, launch, call, store } = await setup();
  const pkg = await reader.importPackage(fixture(V["1.2"].file));
  const l = await launch(pkg.id);
  const s = (await l.start(pkg.scos[0]!.id)).json();
  assert.equal((await l.commit(s, { "cmi.core.student_id": "someone" })).status, 400);
  assert.equal((await l.commit(s, { "cmi.core.score.raw": "500" })).status, 400);
  assert.equal((await call("POST", `/api/${l.token}/commit`, { ...s, changes: "x", final: false })).status, 400);
  assert.equal((await call("POST", `/api/${l.token}/commit`, { ...s, changes: [["a"]], final: false })).status, 400);
  assert.equal((await l.start("nope")).status, 404);
  const other = await launch(pkg.id, { learner: { id: "s2", name: "Lee, Ben" } });
  assert.equal((await other.commit(s, { "cmi.core.score.raw": "100" })).status, 404, "another student's attempt");
  for (const path of ["/launch/wrong", "/content/wrong/index.html"]) assert.equal((await call("GET", path)).status, 404);

  const { createHash } = await import("node:crypto");
  const saved = (await store.getLaunch(createHash("sha256").update(l.token).digest("hex")))!;
  await store.deleteExpiredLaunches(saved.expiresAt);
  assert.equal((await l.start(pkg.scos[0]!.id)).status, 404);
  await assert.rejects(reader.createLaunch({ packageId: pkg.id, learner: { id: "s1", name: "A" }, returnUrl: "https://evil.test/" }), /returnUrl/);
});

test("serves lessons only on their own host, only from their own folder, and supports video seeking", async () => {
  const { reader, launch, call } = await setup();
  const pkg = await reader.importPackage(zip({
    "imsmanifest.xml": manifest(), "index.html": Buffer.from([0xb4, 0xfa]), "a b/c#1.txt": "deep", "v.mp4": "0123456789", ".hidden/x.js": "1",
  }));
  const { token, url } = await launch(pkg.id);
  const at = `/content/${token}`;
  const page = await call("GET", `${at}/index.html`);
  assert.equal(page.headers["content-type"], "text/html", "no charset, so the page's own one counts");
  assert.match(String(page.headers["content-security-policy"]), /frame-ancestors 'self' http:\/\/app\.test/);
  assert.equal(page.headers["referrer-policy"], "no-referrer");
  assert.equal((await call("GET", `${at}/a%20b/c%231.txt`)).text, "deep");
  assert.equal((await call("GET", `${at}/.hidden/x.js`)).status, 200);
  const part = await call("GET", `${at}/v.mp4`, undefined, undefined, { range: "bytes=2-4" });
  assert.deepEqual([part.status, part.text], [206, "234"]);
  for (const path of ["/missing.html", "/..%2f..%2fdb.sqlite", "/%2e%2e/%2e%2e/db.sqlite", "/..%5c..%5cdb.sqlite", "/"]) {
    assert.equal((await call("GET", at + path)).status, 404, path);
  }
  assert.equal((await call("GET", `${at}/%ff`)).status, 400);
  assert.equal((await call("POST", `${at}/index.html`, {})).status, 405);
  assert.equal((await call("GET", `${at}/index.html`, undefined, "app.test")).text, "the app");
  assert.equal((await call("GET", "/", undefined, "scorm.test")).status, 404);

  const launchPage = await call("GET", new URL(url).pathname);
  assert.equal(launchPage.status, 200);
  for (const file of ["player.js", "model.js", "player.css"]) assert.equal((await call("GET", `/player/${file}`)).status, 200, file);
  assert.equal((await call("GET", "/player/index.js")).status, 404);
});

test("titles cannot add HTML to the player page", async () => {
  const { reader, launch, call } = await setup();
  const items = '<item identifier="i1" identifierref="r1"><title>&lt;/body&gt;"&gt;&lt;script&gt;alert(1)&lt;/script&gt;</title></item>';
  const pkg = await reader.importPackage(zip({ "imsmanifest.xml": manifest({ items }).replace("<title>Course", "<title>&lt;img src=x&gt;"), "index.html": "x" }));
  const page = (await call("GET", new URL((await launch(pkg.id)).url).pathname)).text;
  assert.doesNotMatch(page, /<img|<script>/);
});

test("deleting a package removes its files, attempts and links", async () => {
  const { reader, launch, dir, store } = await setup();
  const pkg = await reader.importPackage(fixture(V["1.2"].file));
  const l = await launch(pkg.id);
  await l.start(pkg.scos[0]!.id);
  await reader.deletePackage(pkg.id);
  assert.ok(!existsSync(join(dir, "packages", pkg.id)));
  assert.deepEqual(await store.listAttempts({ packageId: pkg.id }), []);
  assert.equal((await l.start(pkg.scos[0]!.id)).status, 404);
  await assert.rejects(reader.deletePackage("../.."), /No such package/);
});

test("a failing onResult does not stop the lesson", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { reader, launch } = await setup({ onResult: () => { throw new Error("grade server is down"); } });
  const pkg = await reader.importPackage(fixture(V["1.2"].file));
  const l = await launch(pkg.id);
  const s = (await l.start(pkg.scos[0]!.id)).json();
  assert.equal((await l.commit(s, { "cmi.core.score.raw": "90" }, true)).status, 200);
  assert.equal(log.mock.callCount(), 1);
});
