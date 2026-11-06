import Link from "next/link";
export function BrandLogo({ compact = false }: { compact?: boolean }) {
  return (
    <Link
      href="/dashboard"
      aria-label="Saúde Livre CRM — início"
      className="flex min-h-14 items-center gap-3 rounded-lg"
    >
      <span
        aria-hidden="true"
        className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-gold-500 text-lg font-bold tracking-tight text-navy-900"
      >
        SL
      </span>
      {!compact && (
        <span className="whitespace-nowrap text-sm font-semibold tracking-wide">
          SAÚDE LIVRE
          <span className="block text-[10px] font-normal tracking-[0.24em] opacity-80">CRM · GESTÃO INTEGRADA</span>
        </span>
      )}
    </Link>
  );
}
