"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { LOST_CONNECTION, reach } from "@/lib/client/reach";
import { dismissSuggestionAction } from "@/app/(app)/actions";
import { Block } from "@/components/Block";
import { NOTIFICATIONS_CHANGED } from "@/components/Bell";
import { safeInternalHref } from "@/lib/notify/poll";

export type CardData = { dedupeKey: string; title: string; body: string; href: string | null };

/** One suggestion. Text is plain React text (never HTML) and clamps with CSS. */
export function SuggestionCard({ card, onDismissed }: { card: CardData; onDismissed: () => void }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const href = safeInternalHref(card.href);

  function dismiss() {
    setError(null);
    start(async () => {
      const r = await reach(() => dismissSuggestionAction(card.dedupeKey));
      if (!r || !r.ok) {
        setError(r ? r.error : LOST_CONNECTION);
        return;
      }
      // matched: the notification is dismissed for good. Otherwise the card is only hidden until the page reloads.
      window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
      onDismissed();
    });
  }

  return (
    <div className="card">
      <p className="t clamp">{href ? <Link href={href} className="lnk">{card.title}</Link> : card.title}</p>
      <p className="s clamp">{card.body}</p>
      {error && <p className="s" role="alert">{error}</p>}
      <button type="button" className="x" aria-label={`Dismiss: ${card.title}`} disabled={pending} onClick={dismiss}>
        ×
      </button>
    </div>
  );
}

const HIDDEN_KEY = "tally:hiddenSuggestions";

function readHidden(): string[] {
  try {
    const v = JSON.parse(window.sessionStorage.getItem(HIDDEN_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Home's "Worth a look" block: up to 3 cards, hidden when none are left.
 * A dismissed card with no notification behind it stays hidden for the browser session, across pages.
 */
export function WorthALook({ cards }: { cards: CardData[] }) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setHidden(new Set(readHidden()));
    setReady(true);
  }, []);
  const hide = (key: string) => {
    setHidden((h) => new Set(h).add(key));
    try {
      window.sessionStorage.setItem(HIDDEN_KEY, JSON.stringify([...new Set([...readHidden(), key])].slice(-200)));
    } catch {
      /* storage unavailable: hidden for this page view only */
    }
  };
  const shown = cards.filter((c) => !hidden.has(c.dedupeKey));
  if (!ready || shown.length === 0) return null;
  return (
    <Block span={5}>
      <h2>Worth a look</h2>
      <div>
        {shown.map((c) => (
          <SuggestionCard key={c.dedupeKey} card={c} onDismissed={() => hide(c.dedupeKey)} />
        ))}
      </div>
    </Block>
  );
}
