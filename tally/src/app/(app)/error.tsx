"use client";

import { Block } from "@/components/Block";

export default function AppError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="band bento">
      <Block span={12}>
        <h2>Something went wrong</h2>
        <p className="sub">Your data is safe. Check your connection and try again.</p>
        <button type="button" className="go" style={{ width: "auto", padding: "0 18px", marginTop: 14 }} onClick={reset}>
          Try again
        </button>
      </Block>
    </div>
  );
}
