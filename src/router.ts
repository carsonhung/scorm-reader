import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express, { type NextFunction, type Request, type Response, type Router } from "express";
import { RequestError, type ScormReader } from "./reader.js";

const PLAYER_DIR = fileURLToPath(new URL("../player/", import.meta.url));
const PLAYER_FILES = ["player.js", "model.js", "player.css"];
/** Sent without a charset, so a page's own <meta charset> still counts. Older packages are not always UTF-8. */
const TEXT_TYPES: Record<string, string> = { ".html": "text/html", ".htm": "text/html", ".js": "text/javascript", ".css": "text/css" };

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function createRouter(reader: ScormReader): Router {
  const router = express.Router();
  const handle = (work: (req: Request, res: Response) => Promise<void>) =>
    (req: Request, res: Response, next: NextFunction): void => { work(req, res).catch(next); };
  const token = (req: Request): string => String(req.params.token);

  // Packages must never be served from your app's own host name.
  router.use((req, res, next) => {
    if (req.hostname !== reader.contentHost) return next("router");
    res.set({
      "X-Content-Type-Options": "nosniff",
      // The address holds the private token, so it must not reach other sites.
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "private, no-store",
    });
    next();
  });

  router.get("/player/:file", (req, res, next) => {
    const file = String(req.params.file);
    if (!PLAYER_FILES.includes(file)) return next();
    res.sendFile(file, { root: PLAYER_DIR, cacheControl: false });
  });

  router.get("/launch/:token", handle(async (req, res) => {
    const { launch, pkg } = await reader.openLaunch(token(req));
    const config = { scos: pkg.scos.map(({ id, title }) => ({ id, title })), appOrigin: reader.appOrigin, returnUrl: launch.returnUrl };
    res.set("Content-Security-Policy", `default-src 'self'; frame-ancestors 'self' ${reader.appOrigin}; base-uri 'none'; form-action 'none'`);
    res.type("html").send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${escapeHtml(pkg.title)}</title>
<link rel="stylesheet" href="../player/player.css">
<script type="module" src="../player/player.js"></script>
</head>
<body data-config="${escapeHtml(JSON.stringify(config))}">
<header><h1>${escapeHtml(pkg.title)}</h1><p id="notice" role="status">${launch.mode === "normal" ? "" : "Results are not saved in this view."}</p><button type="button" id="exit">Exit</button></header>
<nav id="lessons" aria-label="Lessons" hidden></nav>
<main id="stage"></main>
</body>
</html>
`);
  }));

  const json = express.json({ limit: "3mb" });
  router.post("/api/:token/start", json, handle(async (req, res) => {
    const body = req.body as { sco?: unknown } | undefined;
    res.json(await reader.start(token(req), body?.sco));
  }));
  router.post("/api/:token/commit", json, handle(async (req, res) => {
    await reader.commit(token(req), req.body);
    res.json({ ok: true });
  }));

  router.use("/content/:token", handle(async (req, res) => {
    const { pkg } = await reader.openLaunch(token(req));
    if (req.method !== "GET" && req.method !== "HEAD") throw new RequestError(405, "Only reading is allowed");
    res.set("Content-Security-Policy", `frame-ancestors 'self' ${reader.appOrigin}`);
    res.set("Cache-Control", "private, max-age=3600");
    let path: string;
    try {
      path = decodeURIComponent(req.path).replace(/^\/+/, "");
    } catch {
      throw new RequestError(400, "The address is not valid");
    }
    if (!path) throw new RequestError(404, "File not found");
    const type = TEXT_TYPES[extname(path).toLowerCase()];
    if (type) res.setHeader("Content-Type", type);
    await new Promise<void>((done, fail) => {
      // sendFile refuses paths that leave the root folder, and supports seeking in video.
      res.sendFile(path, { root: join(reader.contentDir, pkg.id), dotfiles: "allow", cacheControl: false }, (error?: Error) => {
        if (!error || res.headersSent) return done();
        fail(new RequestError(404, "File not found"));
      });
    });
  }));

  router.use((_req, _res, next) => next(new RequestError(404, "Page not found")));
  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error);
    const status = (error as { status?: unknown }).status;
    const known = error instanceof RequestError || (typeof status === "number" && status >= 400 && status < 500);
    if (!known) console.error("scorm-reader:", error);
    res.status(known ? (status as number) : 500).type("text/plain").send(known ? (error as Error).message : "Something went wrong");
  });
  return router;
}
