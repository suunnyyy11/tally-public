import { timingSafeEqual } from "node:crypto";

/** True when the request carries `Authorization: Bearer ${CRON_SECRET}`. False when CRON_SECRET is unset. */
export function isCronAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const header = req.headers.get("authorization");
  if (!secret || !header) return false;
  const given = Buffer.from(header);
  const want = Buffer.from(`Bearer ${secret}`);
  return given.length === want.length && timingSafeEqual(given, want);
}
