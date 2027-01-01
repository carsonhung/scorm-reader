import { DOMParser, type Element } from "@xmldom/xmldom";
import type { ScormVersion } from "./player/model.js";

export interface Sco {
  id: string;
  title: string;
  /** Launch file inside the package. */
  file: string;
  /** Query string and fragment for the launch file, such as "?page=1". */
  suffix: string;
  /** False for an asset: a page that does not report to the LMS. */
  tracked: boolean;
  masteryScore?: string;
  scaledPassingScore?: string;
  completionThreshold?: string;
  launchData?: string;
  maxTimeAllowed?: string;
  timeLimitAction?: string;
}

export interface Manifest {
  title: string;
  version: ScormVersion;
  scos: Sco[];
  warnings: string[];
}

export class PackageError extends Error {
  override name = "PackageError";
}

const kids = (parent: Element, name: string): Element[] =>
  Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === name);
const textOf = (parent: Element, name: string): string => kids(parent, name)[0]?.textContent?.trim() ?? "";

export function parseManifest(xml: string, files: ReadonlySet<string>): Manifest {
  // Custom entities are never needed, and can be used to exhaust memory.
  if (/<!ENTITY/i.test(xml)) throw new PackageError("imsmanifest.xml must not define XML entities");
  let root: Element | null;
  try {
    const parser = new DOMParser({ onError: (_level, message) => { throw new Error(message); } });
    root = parser.parseFromString(xml.replace(/^\uFEFF/, "").trimStart(), "text/xml").documentElement;
  } catch (error) {
    throw new PackageError(`imsmanifest.xml is not valid XML: ${(error as Error).message}`);
  }
  if (root?.localName !== "manifest") throw new PackageError("The top element of imsmanifest.xml must be <manifest>");

  const warnings: string[] = [];
  const metadata = kids(root, "metadata")[0];
  const label = metadata ? textOf(metadata, "schemaversion") : "";
  let version: ScormVersion;
  if (/^1\.2$/.test(label)) version = "1.2";
  else if (/2004|^(CAM )?1\.3$/i.test(label)) version = "2004";
  else {
    version = xml.includes("http://www.adlnet.org/xsd/adlcp_v1p3") ? "2004" : "1.2";
    warnings.push(`The manifest does not name a known SCORM version, so it is treated as SCORM ${version}`);
  }

  const resourcesElement = kids(root, "resources")[0];
  const resources = new Map<string, Element>();
  for (const resource of resourcesElement ? kids(resourcesElement, "resource") : []) {
    resources.set(resource.getAttribute("identifier") ?? "", resource);
  }
  const base = (root.getAttribute("xml:base") ?? "") + (resourcesElement?.getAttribute("xml:base") ?? "");

  const organizations = kids(root, "organizations")[0];
  const all = organizations ? kids(organizations, "organization") : [];
  const organization = all.find((o) => o.getAttribute("identifier") === organizations!.getAttribute("default")) ?? all[0];
  if (!organization) throw new PackageError("The manifest has no organization, so there is nothing to launch");
  if (all.length > 1) warnings.push("The package has several organizations. Only the default one is used");
  if (root.getElementsByTagNameNS("*", "sequencingRules").length || root.getElementsByTagNameNS("*", "prerequisites").length) {
    warnings.push("The package has rules about the order of lessons. They are ignored, so students can open any lesson");
  }

  const scos: Sco[] = [];
  const visit = (item: Element): void => {
    const ref = item.getAttribute("identifierref");
    if (ref) {
      const resource = resources.get(ref);
      if (!resource) throw new PackageError(`An item points to a resource that does not exist: ${ref}`);
      scos.push(readSco(item, resource, base, files));
    }
    kids(item, "item").forEach(visit);
  };
  kids(organization, "item").forEach(visit);
  if (!scos.length) throw new PackageError("The manifest has no lesson to launch");
  if (new Set(scos.map((sco) => sco.id)).size !== scos.length) throw new PackageError("Two items have the same identifier");
  return { title: textOf(organization, "title") || scos[0]!.title, version, scos, warnings };
}

function readSco(item: Element, resource: Element, base: string, files: ReadonlySet<string>): Sco {
  const id = item.getAttribute("identifier");
  if (!id) throw new PackageError("An item has no identifier");
  const href = base + (resource.getAttribute("xml:base") ?? "") + (resource.getAttribute("href") ?? "");
  if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(href)) throw new PackageError(`Lessons must be inside the package, but ${id} opens ${href}`);
  const [, path, ownSuffix] = /^([^?#]*)(.*)$/s.exec(href.replace(/\\/g, "/"))!;
  let decoded = path!;
  try {
    decoded = decodeURIComponent(path!);
  } catch { /* A plain "%" in a file name. */ }
  const file = decoded.replace(/^(\.\/)+/, "");
  if (!file || !files.has(file)) throw new PackageError(`The launch file is not in the package: ${file || "(none)"}`);

  const type = Array.from(resource.attributes).find((a) => a.name.toLowerCase().endsWith("scormtype"))?.value;
  const sco: Sco = {
    id, title: textOf(item, "title") || id, file,
    suffix: joinParameters(ownSuffix!, item.getAttribute("parameters") ?? ""),
    tracked: type?.toLowerCase() !== "asset",
  };
  const numeric = (value: string | null | undefined): string | undefined => {
    const trimmed = value?.trim();
    return trimmed && Number.isFinite(Number(trimmed)) ? trimmed : undefined;
  };
  const put = (key: "masteryScore" | "scaledPassingScore" | "completionThreshold" | "launchData" | "maxTimeAllowed" | "timeLimitAction", value: string | undefined): void => {
    if (value) sco[key] = value;
  };
  put("masteryScore", numeric(textOf(item, "masteryscore")));
  put("launchData", textOf(item, "datafromlms") || textOf(item, "dataFromLMS"));
  put("maxTimeAllowed", textOf(item, "maxtimeallowed"));
  put("timeLimitAction", textOf(item, "timelimitaction") || textOf(item, "timeLimitAction"));

  // 4th Edition uses attributes; 3rd Edition puts the number in the element.
  const threshold = kids(item, "completionThreshold")[0];
  if (threshold?.getAttribute("completedByMeasure") === "true") {
    put("completionThreshold", numeric(threshold.getAttribute("minProgressMeasure")) ?? "1");
  } else put("completionThreshold", numeric(threshold?.textContent));

  const objective = kids(item, "sequencing").flatMap((s) => kids(s, "objectives")).flatMap((o) => kids(o, "primaryObjective"))[0];
  if (objective?.getAttribute("satisfiedByMeasure") === "true") {
    put("scaledPassingScore", numeric(textOf(objective, "minNormalizedMeasure")) ?? "1");
  }
  return sco;
}

/** Follows the rule in the SCORM specification for adding an item's parameters to its launch URL. */
function joinParameters(suffix: string, parameters: string): string {
  const extra = parameters.replace(/^[?&]+/, "");
  if (!extra) return suffix;
  if (extra.startsWith("#")) return suffix.includes("#") ? suffix : suffix + extra;
  const [query = "", fragment] = suffix.split("#", 2);
  return `${query}${query.includes("?") ? "&" : "?"}${extra}${fragment === undefined ? "" : `#${fragment}`}`;
}
