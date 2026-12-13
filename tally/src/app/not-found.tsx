import type { Metadata } from "next";
import Link from "next/link";
import { BrandMark } from "@/components/BrandMark";
import { Mascot } from "@/components/Mascot";

export const metadata: Metadata = { title: "Page not found · Tally" };

/** Shown for any address Tally doesn't have, in the app's own dark style instead of Next's default page. */
export default function NotFound() {
  return (
    <>
      <header className="top">
        <div className="wrap">
          <div className="brand"><BrandMark />Tally</div>
        </div>
      </header>
      <main className="wrap">
        <section className="band login-wrap">
          <Mascot mood="worried" size={88} />
          <p className="lab">Error 404</p>
          <h1>This page isn’t here.</h1>
          <p className="sub">The link may be old, or the entry may have been deleted.</p>
          <p>
            <Link href="/" className="linkbtn">Go to Home</Link>
          </p>
        </section>
      </main>
    </>
  );
}
