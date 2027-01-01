import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import { strToU8, zipSync } from "fflate";
import { SqliteStore, createScormReader, type ScormReaderOptions, type ScormResult } from "../src/index.js";

export const fixture = (name: string): string => fileURLToPath(new URL(`../../test/fixtures/${name}`, import.meta.url));

export function manifest(options: { version?: string; items?: string; resources?: string } = {}): string {
  const old = (options.version ?? "1.2") === "1.2";
  const ns = old ? "http://www.adlnet.org/xsd/adlcp_rootv1p2" : "http://www.adlnet.org/xsd/adlcp_v1p3";
  return `<?xml version="1.0"?><manifest identifier="m" xmlns="http://www.imsproject.org/xsd/imscp_rootv1p1p2" xmlns:adlcp="${ns}" xmlns:imsss="http://www.imsglobal.org/xsd/imsss">
<metadata><schema>ADL SCORM</schema><schemaversion>${options.version ?? "1.2"}</schemaversion></metadata>
<organizations default="o"><organization identifier="o"><title>Course</title>${options.items ?? '<item identifier="i1" identifierref="r1"><title>One</title></item>'}</organization></organizations>
<resources>${options.resources ?? `<resource identifier="r1" type="webcontent" adlcp:${old ? "scormtype" : "scormType"}="sco" href="index.html"><file href="index.html"/></resource>`}</resources></manifest>`;
}

export const zip = (files: Record<string, string | Uint8Array>): Buffer =>
  Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === "string" ? strToU8(v) : v]))));

export interface Reply { status: number; headers: Record<string, string | string[] | undefined>; text: string; json(): any }

export async function setup(extra: Partial<ScormReaderOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "scorm-reader-"));
  const store = new SqliteStore(join(dir, "db.sqlite"));
  const results: ScormResult[] = [];
  const reader = createScormReader({
    store, contentDir: join(dir, "packages"), appOrigin: "http://app.test", contentBaseUrl: "http://scorm.test",
    onResult: (result) => { results.push(result); }, ...extra,
  });
  const app = express();
  app.use(reader.router);
  app.use((_req, res) => { res.status(200).send("the app"); });
  const server: Server = createServer(app).listen(0, "127.0.0.1");
  await new Promise((ready) => server.once("listening", ready));
  after(() => {
    server.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const call = (method: string, path: string, body?: unknown, host = "scorm.test", headers = {}): Promise<Reply> => new Promise((done, fail) => {
    const req = request({
      method, path, port: (server.address() as AddressInfo).port, host: "127.0.0.1",
      headers: { host, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (part: Buffer) => parts.push(part));
      res.on("end", () => {
        const text = Buffer.concat(parts).toString("latin1");
        done({ status: res.statusCode!, headers: res.headers, text, json: () => JSON.parse(text) });
      });
    });
    req.on("error", fail);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const launch = async (packageId: string, options = {}) => {
    const { url } = await reader.createLaunch({ packageId, learner: { id: "s1", name: "Chan, Amy" }, ...options });
    const token = url.split("/").pop()!;
    return {
      token, url,
      start: (sco: string) => call("POST", `/api/${token}/start`, { sco }),
      commit: (s: { attempt: string; run: number }, changes: Record<string, string>, final = false) =>
        call("POST", `/api/${token}/commit`, { attempt: s.attempt, run: s.run, changes: Object.entries(changes), final }),
    };
  };
  return { dir, store, reader, results, call, launch };
}
