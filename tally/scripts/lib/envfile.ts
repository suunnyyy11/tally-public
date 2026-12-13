import { parseEnv } from "node:util";

/** Parses NAME=value lines (a leading UTF-8 BOM, CRLF, quotes and inline comments are handled). */
export function parseEnvFile(text: string): Record<string, string | undefined> {
  return parseEnv(text.replace(/^\uFEFF/, ""));
}

/** Reads an env file as bytes. Throws a fixed-text Error for UTF-16 files or unreadable paths (never echoes content). */
export function readEnvFile(path: string, fs: { readFileSync(p: string): Buffer }): Record<string, string | undefined> {
  let buf: Buffer;
  try {
    buf = fs.readFileSync(path);
  } catch {
    throw new Error("Could not read that env file. Check the path.");
  }
  if (buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))) {
    throw new Error("That env file is not plain text: save the file as UTF-8 (Notepad: Save As, Encoding UTF-8).");
  }
  return parseEnvFile(buf.toString("utf8"));
}
