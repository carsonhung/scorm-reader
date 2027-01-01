import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import * as yauzl from "yauzl";
import { PackageError, parseManifest, type Manifest } from "./manifest.js";

export interface ImportLimits {
  /** Most files in one package. Default 10000. */
  maxFiles?: number;
  /** Most bytes after unzipping. Default 1 GiB. */
  maxBytes?: number;
}

const WINDOWS_DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/** True for names that stay inside the folder on Windows, macOS and Linux. */
function isSafeName(name: string): boolean {
  return name.length <= 1000 && name.split("/").every((part) =>
    part !== "" && part !== "." && part !== ".." && !/[<>:"|?*\\\u0000-\u001f]/.test(part) && !/[. ]$/.test(part) && !WINDOWS_DEVICE.test(part));
}

/** Unzips a package into its own folder under contentDir, then reads its manifest. Leaves nothing behind on failure. */
export async function unpack(source: Buffer | string, contentDir: string, limits: ImportLimits = {}): Promise<Manifest & { id: string }> {
  const maxFiles = limits.maxFiles ?? 10_000;
  const maxBytes = limits.maxBytes ?? 1024 ** 3;
  const id = randomUUID();
  const temporary = join(contentDir, `.import-${id}`);
  const files = new Set<string>();
  const taken = new Set<string>();
  await mkdir(temporary, { recursive: true });
  try {
    let zip: yauzl.ZipFile;
    try {
      zip = typeof source === "string"
        ? await yauzl.openPromise(source, { autoClose: false }) : await yauzl.fromBufferPromise(source);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw error;
      throw new PackageError("The file is not a readable zip");
    }
    try {
      let bytes = 0;
      for await (const entry of zip.eachEntry()) {
        const name = entry.fileName;
        if (name.endsWith("/")) continue;
        if (!isSafeName(name)) throw new PackageError(`The package has an unsafe file name: ${name}`);
        // Windows and macOS would write both to the same file.
        if (taken.has(name.toLowerCase())) throw new PackageError(`The package has the same file twice: ${name}`);
        taken.add(name.toLowerCase());
        files.add(name);
        bytes += entry.uncompressedSize;
        if (files.size > maxFiles) throw new PackageError(`The package has more than ${maxFiles} files`);
        if (bytes > maxBytes) throw new PackageError(`The package is larger than ${maxBytes} bytes when unzipped`);
        const target = join(temporary, name);
        await mkdir(dirname(target), { recursive: true });
        // The stream stops with an error if a file is bigger than the zip says.
        await pipeline(await zip.openReadStreamPromise(entry), createWriteStream(target, { flags: "wx" }));
      }
    } catch (error) {
      if (error instanceof PackageError) throw error;
      throw new PackageError(`The package could not be unzipped: ${(error as Error).message}`);
    } finally {
      zip.close();
    }
    if (!files.has("imsmanifest.xml")) {
      const nested = [...files].find((name) => /(^|\/)imsmanifest\.xml$/i.test(name));
      throw new PackageError(nested
        ? `imsmanifest.xml must be at the top of the zip, but it is at ${nested}` : "The zip has no imsmanifest.xml");
    }
    const manifest = parseManifest(await readFile(join(temporary, "imsmanifest.xml"), "utf8"), files);
    await rename(temporary, join(contentDir, id));
    return { id, ...manifest };
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
}
