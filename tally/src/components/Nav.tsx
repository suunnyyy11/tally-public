"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS: { href: string; label: string; short?: string }[] = [
  { href: "/", label: "Home" },
  { href: "/insights", label: "Insights" },
  { href: "/report", label: "Report" },
  { href: "/subscriptions", label: "Subscriptions", short: "Subs" },
  { href: "/budgets", label: "Budgets" },
  { href: "/history", label: "History" },
];

export function Nav() {
  const pathname = usePathname();
  return (
    <nav className="nav" aria-label="Sections">
      {TABS.map((t) => {
        const active = t.href === "/" ? pathname === "/" : pathname.startsWith(t.href);
        return (
          <Link key={t.href} href={t.href} aria-current={active ? "page" : undefined} data-short={t.short}>
            {t.short ? <span className="long">{t.label}</span> : t.label}
          </Link>
        );
      })}
    </nav>
  );
}
