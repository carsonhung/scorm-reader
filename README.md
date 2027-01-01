# scorm-reader

Adds SCORM to an Express app: import a SCORM 1.2 or SCORM 2004 zip, open it for a student, and keep the score, status and progress.

**Testing status:** checked with automated tests on Express 4 and 5, and in a Chromium browser with packages from `scorm-exporter` and packages made for the tests. It is an early version: it has not been tried with packages from tools such as Articulate Storyline or iSpring, with the official SCORM conformance tests, or in production.

## Try the demo

You need Node 22.13 or later and a copy of the [source](https://github.com/carsonhung/scorm-reader).

```sh
npm install
npm run demo
```

Open http://localhost:4200, choose a SCORM zip and open it as one of the two sample students. The demo has no login, so use it only on your own computer. Its data is in `demo-data/`.

## Add it to your app

```sh
npm install scorm-reader express
```

```ts
import express from "express";
import { SqliteStore, createScormReader } from "scorm-reader";

const reader = createScormReader({
  store: new SqliteStore("data/scorm.sqlite"),
  contentDir: "data/scorm-packages",          // private: do not serve it yourself
  appOrigin: "https://app.example.com",
  contentBaseUrl: "https://scorm.example.net", // another host name that reaches the same server
  onResult: async (result) => { /* save it, or send a grade */ },
});

const app = express();
app.use(reader.router); // before your own body parsers and routes

// Teacher: import a zip, from bytes or a file path. Check that the user is a teacher first.
const pkg = await reader.importPackage(zipBuffer);

// Student: check that they may open it, then send them to the link or use it as an iframe address.
const { url } = await reader.createLaunch({
  packageId: pkg.id,
  learner: { id: "user-42", name: "Chan, Amy" },
  returnUrl: "https://app.example.com/course/7",
});

const results = await reader.getResults(pkg.id, "user-42");
```

A result has `completed`, `success` (`"passed"`, `"failed"` or `null`), `score` (0 to 100 or `null`), `seconds` and `attemptNumber`. There is one result per attempt and lesson.

| | |
| --- | --- |
| `createLaunch({ newAttempt: true })` | Starts again instead of continuing. |
| `createLaunch({ mode: "review" })` | Shows the last attempt. Saves nothing. |
| `createLaunch({ mode: "browse" })` | A preview, for teachers. Saves nothing. |
| `deletePackage(id)` | Deletes the package **and all its results**. |
| `PackageError` | Thrown by `importPackage` with a message that you can show to the teacher. |

In an iframe, the Exit button sends `{ type: "scorm-reader", event: "closed" }` to your page with `postMessage`. Check that `event.origin` is your `contentBaseUrl`.

To use your own database, implement `ScormStore` from `src/store.ts` in place of `SqliteStore`.

## Security

- **Packages run their own scripts.** That is why they need another host name: on your app's own, a package could act as the signed-in user. The reader refuses the same host name. A separate domain is best. With a subdomain such as `scorm.example.com`, never set cookies for all of `.example.com`, and protect your app's forms against cross-site requests.
- **A launch link works like a key.** Whoever has it acts as that student until it expires (8 hours unless you set `launchMinutes`).
- **Only let teachers import.** Imports are limited in size and number of files, and unsafe file names are refused.
- **Students can fake SCORM scores,** because the browser reports them. This is true of every SCORM player. Do not rely on them alone for grades that matter.

## Send scores to Moodle with LTI

If Moodle opens your app through `lti-moodle-integration`, its `sendScore()` can pass the result on from `onResult`. Save the student's `platform`, `resourceLinkId` and `userExternalId` at launch, then look them up by `result.learnerId` and `result.packageId`:

```ts
onResult: async (result) => {
  if (!result.completed || result.score === null) return;
  const link = await findMyLtiLink(result.learnerId, result.packageId); // your own lookup
  const sent = await sendScore({ ...link, scoreGiven: result.score, scoreMaximum: 100 });
  if (!sent.success) console.error(sent.message);
},
```

This example has not been run. `onResult` is called once per lesson, so a package with several lessons needs your own rule for the overall grade.

## What it does and does not do

- Runs SCORM 1.2 and SCORM 2004 lessons, with progress, scores, time, objectives and interactions.
- Shows a menu when a package has several lessons.
- SCORM 1.2: the package's mastery score decides pass or fail when the lesson ends.
- SCORM 2004: a lesson that ends without asking to be continued starts a new attempt next time.
- Ignores rules about the order of lessons (SCORM 2004 sequencing and SCORM 1.2 prerequisites), and says so in `pkg.warnings`.
- Accepts up to 64,000 characters of progress in SCORM 1.2, above the official 4,096, because some tools store more.
- Saves every 10 seconds as well as when the lesson asks. If the browser closes, very long progress text (over about 60 KB) changed in the last few seconds can be lost.
- Keeps saves in order within one Node process. Several processes sharing one database are not supported.
- Does not play Tin Can (xAPI), cmi5 or AICC packages.

## License

[MIT](LICENSE)
