import Link from "next/link";

export function BrandMark({ href = "/" }: { href?: string }) {
  return (
    <Link href={href} className="flex items-center gap-3">
      <div className="brih-mark" aria-hidden>
        B
      </div>
      <div>
        <p className="font-display text-xl tracking-tight text-[var(--brih-ink)]">Brih</p>
        <p className="text-xs text-[var(--brih-mute)]">Agent spend preflight</p>
      </div>
    </Link>
  );
}
