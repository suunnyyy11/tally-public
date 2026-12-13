import type { ReactNode } from "react";

export function Block({
  span = 12,
  tone,
  className = "",
  children,
}: {
  span?: 4 | 5 | 6 | 7 | 12;
  tone?: "red" | "ink";
  className?: string;
  children: ReactNode;
}) {
  const cls = ["blk", `s${span}`, tone === "red" ? "red" : tone === "ink" ? "recap" : "", className]
    .filter(Boolean)
    .join(" ");
  return <div className={cls}>{children}</div>;
}
