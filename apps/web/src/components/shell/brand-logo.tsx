import type { SessionContext } from "@sl/contracts";
import { brandImageSource } from "./network-brand";
import Image from "next/image";
import Link from "next/link";
// A arte branca deve ser usada somente sobre uma superfície azul-marinho.
export function BrandLogo({ compact = false, session }: { compact?: boolean; session?: SessionContext }) {
  if (session?.brand) {
    const { name, logoUrl } = session.brand;
    const src = brandImageSource(logoUrl);
    return (
      <Link
        href="/dashboard"
        aria-label={`${name} — início`}
        className="brand-logo flex min-h-14 min-w-0 items-center rounded-lg"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- Logotipo da API na mesma origem. */}
        {src ? (
          <img
            src={src}
            alt=""
            className={compact ? "h-8 w-8 object-contain" : "max-h-16 w-auto max-w-full object-contain"}
          />
        ) : (
          <span className={compact ? "truncate text-xs" : "break-words font-semibold"}>{name}</span>
        )}
      </Link>
    );
  }
  return (
    <Link
      href="/dashboard"
      aria-label="Saúde Livre CRM — início"
      className="brand-logo flex min-h-14 shrink-0 items-center rounded-lg"
    >
      {compact ? (
        <Image
          src="/brand/saude-livre-simbolo-branco.png"
          width={512}
          height={486}
          sizes="34px"
          alt=""
          className="h-8 w-auto shrink-0"
        />
      ) : (
        <Image
          src="/brand/saude-livre-marca-branca.png"
          width={1200}
          height={441}
          sizes="176px"
          alt=""
          className="h-auto w-44 min-w-[120px] shrink-0"
        />
      )}
    </Link>
  );
}
