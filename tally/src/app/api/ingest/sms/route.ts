import { NextResponse } from "next/server";
import { getSmsRuntime } from "@/lib/ingest/runtime";
import { ingestSms, isUpiDebitSms, SMS_MAX_CHARS, userIdForToken } from "@/lib/ingest/sms";
import { lazyExtractor } from "@/lib/ingest/extract";

export const maxDuration = 60;

// Authenticates by per-user bearer token (no session): the phone's forwarder app calls this.
export async function POST(req: Request) {
  const rt = getSmsRuntime();
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "");
  if (!m) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  try {
    const admin = rt.admin();
    const userId = await userIdForToken(admin, m[1]);
    if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

    // Read as text and refuse anything over 4 KB before parsing it.
    const raw = await req.text();
    if (raw.length > 4096) return NextResponse.json({ error: "too_large" }, { status: 413 });
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return NextResponse.json({ error: "bad_request" }, { status: 400 });
    }
    const { text, receivedAt } = (body ?? {}) as { text?: unknown; receivedAt?: unknown };
    if (typeof text !== "string" || text.trim() === "") return NextResponse.json({ error: "bad_request" }, { status: 400 });
    if (text.length > SMS_MAX_CHARS) return NextResponse.json({ error: "too_large" }, { status: 413 });
    if (!isUpiDebitSms(text)) return NextResponse.json({ logged: false, reason: "not_upi_debit" });

    const r = await ingestSms(
      // Built on first use, after the SMS is queued: a bad AI config leaves it queued (202), never lost.
      { admin, extractor: lazyExtractor(() => rt.extractor()), now: () => rt.now(), sleep: rt.sleep, budgetMs: rt.budgetMs },
      userId,
      text,
      typeof receivedAt === "string" ? receivedAt : undefined,
    );
    switch (r.kind) {
      case "logged":
        return NextResponse.json({ logged: true, added: r.added, linked: r.linked, flagged: r.flagged });
      case "ignored":
        return NextResponse.json({ logged: false, reason: r.reason });
      case "rate_limited":
        return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "retry-after": "3600" } });
      case "queued":
        return NextResponse.json({ queued: true }, { status: 202 });
    }
  } catch (e) {
    console.error("sms ingest failed", e);
    return NextResponse.json({ error: "server_error" }, { status: 500 });
  }
}
