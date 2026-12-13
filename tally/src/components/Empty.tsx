import type { ReactNode } from "react";
import type { Mood } from "@/lib/money/mascot";
import { Mascot } from "./Mascot";

/** An empty state: Paisa beside a short line of text. */
export function Empty({ children, mood = "happy" }: { children: ReactNode; mood?: Mood }) {
  return (
    <div className="empty empty-m">
      <Mascot mood={mood} size={40} />
      <p>{children}</p>
    </div>
  );
}
