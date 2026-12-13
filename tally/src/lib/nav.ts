const SAFE_FROM = /^\/[A-Za-z0-9._~%:@,+=&*?\/-]*$/;
const MAX_FROM = 1500;

/** A same-origin path to return to ("/history?q=a"), or null. Rejects "//host", schemes, backslashes, spaces and anything odd. */
export function safeFrom(v: unknown): string | null {
  if (typeof v !== "string" || v.length === 0 || v.length > MAX_FROM) return null;
  if (!SAFE_FROM.test(v)) return null;
  // Only the path part is checked for "//" and dot segments; the query may contain either.
  const path = v.split("?")[0];
  if (path.includes("//")) return null;
  if (path.split("/").some((seg) => seg === "." || seg === "..")) return null;
  return v;
}
