import { createHash } from "crypto";
import { createReadStream, existsSync, statSync } from "fs";
import { extname } from "path";
import { resolvePath, tildifyPath } from "./config";

export interface SourceReference {
  source: string;
  sourceId: string;
  sourceType: string;
  sourceHash?: string;
}

export interface SourceReferenceOptions {
  sourceId?: string;
  sourceType?: string;
  sourceHash?: string;
}

function sourceTypeFor(locator: string): string {
  let pathname = locator;
  if (/^https?:\/\//i.test(locator)) {
    try {
      const url = new URL(locator);
      if (url.hostname === "slack.com" || url.hostname.endsWith(".slack.com")) {
        return "slack";
      }
      pathname = url.pathname;
    } catch {
      return "url";
    }
  }

  const extension = extname(pathname).toLowerCase();
  if (extension === ".pdf") return "pdf";
  if (
    [".avif", ".bmp", ".gif", ".heic", ".jpeg", ".jpg", ".png", ".svg", ".tif", ".tiff", ".webp"].includes(extension)
  ) {
    return "image";
  }
  return /^https?:\/\//i.test(locator) ? "url" : "file";
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

export async function prepareSourceReference(
  locatorValue: string,
  options: SourceReferenceOptions = {},
): Promise<SourceReference> {
  const locator = locatorValue.trim().replace(/\s+/g, " ");
  if (!locator) throw new Error("source locator cannot be empty");

  const isUrl = /^https?:\/\//i.test(locator);
  const normalizedPath = isUrl ? undefined : tildifyPath(resolvePath(locator));
  const localPath = isUrl ? undefined : resolvePath(locator);
  const isFile =
    localPath !== undefined &&
    existsSync(localPath) &&
    statSync(localPath).isFile();
  const providedHash = options.sourceHash?.trim().toLowerCase();
  if (providedHash && !/^[a-f0-9]{64}$/.test(providedHash)) {
    throw new Error("source hash must be a SHA-256 hex digest");
  }
  const sourceHash =
    isFile && localPath ? await hashFile(localPath) : providedHash;

  const source = isUrl ? locator : normalizedPath!;
  const sourceId =
    options.sourceId?.trim().replace(/\s+/g, " ") ||
    (sourceHash ? `sha256:${sourceHash}` : source);
  const sourceTypeValue = options.sourceType?.trim().toLowerCase();
  const sourceType = sourceTypeValue
    ? sourceTypeValue.replace(/\s+/g, "-")
    : sourceTypeFor(source);
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(sourceType)) {
    throw new Error(
      'source type must start with a letter and contain only letters, numbers, or hyphens',
    );
  }

  return {
    source,
    sourceId,
    sourceType,
    ...(sourceHash ? { sourceHash } : {}),
  };
}
