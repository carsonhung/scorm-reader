import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PackageError, createScormReader } from "../src/index.js";
import { fixture, manifest, setup, zip } from "./helpers.js";

test("imports the exporter's sample in both versions, from a path or bytes", async () => {
  const { reader } = await setup();
  const old = await reader.importPackage(fixture("sample-lesson-scorm12.zip"));
  assert.deepEqual([old.title, old.version, old.scos.length, old.scos[0]!.masteryScore], ["The Water Cycle", "1.2", 1, "75"]);
  const { readFileSync } = await import("node:fs");
  const recent = await reader.importPackage(readFileSync(fixture("sample-lesson-scorm2004.zip")));
  assert.deepEqual([recent.version, recent.warnings], ["2004", []]);
  assert.deepEqual((await reader.listPackages()).map((p) => p.id), [old.id, recent.id]);
});

test("reads nested items, parameters, folders and item settings", async () => {
  const { reader } = await setup();
  const pkg = await reader.importPackage(zip({
    "a/start page.html": "x", "b.html": "x",
    "imsmanifest.xml": manifest({
      items: `<item identifier="unit"><title>Unit</title>
        <item identifier="i1" identifierref="r1" parameters="?page=2"><title>One</title><adlcp:masteryscore>60</adlcp:masteryscore><adlcp:datafromlms>hello</adlcp:datafromlms></item>
        <item identifier="i2" identifierref="r2"><title>Two</title></item></item>`,
      resources: `<resource identifier="r1" adlcp:scormtype="sco" xml:base="a/" href="start%20page.html?x=1#top"/>
        <resource identifier="r2" adlcp:scormtype="asset" href="b.html"/>`,
    }),
  }));
  assert.deepEqual(pkg.scos, [
    { id: "i1", title: "One", file: "a/start page.html", suffix: "?x=1&page=2#top", tracked: true, masteryScore: "60", launchData: "hello" },
    { id: "i2", title: "Two", file: "b.html", suffix: "", tracked: false },
  ]);
});

test("2004: reads the passing score and completion threshold", async () => {
  const { reader } = await setup();
  const pkg = await reader.importPackage(zip({
    "index.html": "x",
    "imsmanifest.xml": manifest({
      version: "2004 4th Edition",
      items: `<item identifier="i1" identifierref="r1"><title>One</title><adlcp:completionThreshold completedByMeasure="true" minProgressMeasure="0.9"/>
        <imsss:sequencing><imsss:objectives><imsss:primaryObjective satisfiedByMeasure="true"><imsss:minNormalizedMeasure>0.7</imsss:minNormalizedMeasure></imsss:primaryObjective></imsss:objectives></imsss:sequencing></item>`,
    }),
  }));
  assert.equal(pkg.scos[0]!.scaledPassingScore, "0.7");
  assert.equal(pkg.scos[0]!.completionThreshold, "0.9");
});

test("refuses bad and hostile packages, and leaves nothing behind", async () => {
  const { reader, dir } = await setup({ limits: { maxFiles: 5, maxBytes: 100_000 } });
  const ok = { "imsmanifest.xml": manifest(), "index.html": "x" };
  // A zip that claims its file is tiny, in both places where a zip records the size.
  const liar = zip({ ...ok, "big.txt": "a".repeat(50_000) });
  const size = Buffer.alloc(4);
  size.writeUInt32LE(50_000);
  for (let at = liar.indexOf(size); at >= 0; at = liar.indexOf(size, at)) liar.writeUInt32LE(10, at);

  const cases: [string, Buffer, RegExp][] = [
    ["not a zip", Buffer.from("hello"), /not a readable zip/],
    ["no manifest", zip({ "index.html": "x" }), /no imsmanifest/],
    ["nested manifest", zip({ "course/imsmanifest.xml": manifest() }), /top of the zip.*course/],
    ["path outside", zip({ ...ok, "../evil.txt": "x" }), /unsafe|invalid/],
    ["absolute path", zip({ ...ok, "/evil.txt": "x" }), /unsafe|absolute/],
    ["drive path", zip({ ...ok, "C:/evil.txt": "x" }), /unsafe|absolute/],
    ["device name", zip({ ...ok, "con.txt": "x" }), /unsafe/],
    ["hidden stream", zip({ ...ok, "index.html:x": "x" }), /unsafe/],
    ["same name, other case", zip({ ...ok, "INDEX.html": "x" }), /twice/],
    ["too many files", zip({ ...ok, a: "", b: "", c: "", d: "" }), /more than 5 files/],
    ["too big", zip({ ...ok, "big.txt": "a".repeat(200_000) }), /larger than/],
    ["false size", liar, /could not be unzipped/],
    ["entities", zip({ ...ok, "imsmanifest.xml": `<!DOCTYPE m [<!ENTITY a "b">]>${manifest()}` }), /entities/],
    ["bad XML", zip({ ...ok, "imsmanifest.xml": "<manifest><a></manifest>" }), /not valid XML/],
    ["missing launch file", zip({ "imsmanifest.xml": manifest() }), /launch file is not in the package/],
    ["outside site", zip({ ...ok, "imsmanifest.xml": manifest({ resources: '<resource identifier="r1" href="https://evil.test/"/>' }) }), /inside the package/],
  ];
  for (const [name, data, why] of cases) {
    await assert.rejects(reader.importPackage(data), (error: Error) => {
      assert.ok(error instanceof PackageError, `${name}: ${error}`);
      assert.match(error.message, why, name);
      return true;
    });
  }
  assert.deepEqual(readdirSync(join(dir, "packages")), []);
  assert.ok(!existsSync(join(dir, "evil.txt")));
  assert.deepEqual(await reader.listPackages(), []);
});

test("refuses to run packages on the app's own host name", () => {
  const options = { store: {} as never, contentDir: "x", appOrigin: "https://app.test", contentBaseUrl: "https://app.test:8443/scorm" };
  assert.throws(() => createScormReader(options), /another host name/);
  createScormReader({ ...options, allowSameHost: true });
});
