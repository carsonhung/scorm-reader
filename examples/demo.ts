/**
 * A tiny app that uses scorm-reader. It has no real login: anyone can pick a student.
 * For trying things out on your own computer only.
 */
import { mkdirSync } from "node:fs";
import express from "express";
import { PackageError, SqliteStore, createScormReader } from "../src/index.js";

const port = Number(process.env.PORT ?? 4200);
const folder = process.env.DEMO_DATA ?? "demo-data";
mkdirSync(folder, { recursive: true });
const app = express();
const appOrigin = `http://localhost:${port}`;
const reader = createScormReader({
  store: new SqliteStore(`${folder}/scorm.sqlite`),
  contentDir: `${folder}/packages`,
  appOrigin,
  // Browsers treat every name that ends in .localhost as this computer.
  contentBaseUrl: `http://scorm.localhost:${port}`,
  onResult: (result) => console.log("Result changed:", result),
});
app.use(reader.router);

const STUDENTS = [{ id: "s1", name: "Chan, Amy" }, { id: "s2", name: "Lee, Ben" }];
const escape = (text: string): string => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

app.get("/", async (_req, res) => {
  const sections = await Promise.all((await reader.listPackages()).map(async (pkg) => {
    const results = await reader.getResults(pkg.id);
    const links = STUDENTS.map((s) => `<li>${escape(s.name)}: ${["normal", "new", "review"].map((mode) =>
      `<a href="/open/${pkg.id}/${s.id}/${mode}">${{ normal: "Open", new: "New attempt", review: "Review" }[mode]}</a>`).join(" · ")}</li>`).join("");
    const rows = results.map((r) => `<tr><td>${escape(r.learnerId)}</td><td>${r.attemptNumber}</td><td>${escape(r.scoId)}</td><td>${r.completed ? "yes" : "no"}</td><td>${r.success ?? "-"}</td><td>${r.score ?? "-"}</td><td>${r.seconds}</td></tr>`).join("");
    return `<h2>${escape(pkg.title)} (SCORM ${pkg.version})</h2>${pkg.warnings.map((w) => `<p>Note: ${escape(w)}</p>`).join("")}<ul>${links}</ul>
<table border="1" cellpadding="4"><tr><th>Student<th>Attempt<th>Lesson<th>Completed<th>Result<th>Score<th>Seconds</tr>${rows}</table>`;
  }));
  res.send(`<!DOCTYPE html><meta charset="utf-8"><title>SCORM reader demo</title><style>body{font:1rem system-ui;max-width:50rem;margin:2rem auto}</style>
<h1>SCORM reader demo</h1><input type="file" id="zip" accept=".zip"> <span id="message"></span>${sections.join("")}
<script>document.getElementById("zip").onchange = async (e) => {
  const r = await fetch("/import", { method: "POST", body: e.target.files[0], headers: { "Content-Type": "application/zip" } });
  if (r.ok) location.reload(); else document.getElementById("message").textContent = await r.text();
};</script>`);
});

app.post("/import", express.raw({ type: "application/zip", limit: "500mb" }), async (req, res) => {
  try {
    res.json(await reader.importPackage(req.body as Buffer));
  } catch (error) {
    if (!(error instanceof PackageError)) throw error;
    res.status(400).type("text/plain").send(error.message);
  }
});

app.get("/open/:packageId/:studentId/:mode", async (req, res) => {
  const learner = STUDENTS.find((s) => s.id === req.params.studentId);
  if (!learner) { res.status(404).send("No such student"); return; }
  const { url } = await reader.createLaunch({
    packageId: req.params.packageId, learner, returnUrl: `${appOrigin}/`,
    mode: req.params.mode === "review" ? "review" : "normal", newAttempt: req.params.mode === "new",
  });
  res.redirect(url);
});

app.listen(port, "127.0.0.1", () => console.log(`Demo: ${appOrigin}`));
