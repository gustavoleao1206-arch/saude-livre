import type { SessionContext } from "@sl/contracts";
import { brandImageSource } from "./network-brand";
import Image from "next/image";
import Link from "next/link";
// A arte branca deve ser usada somente sobre uma superfície azul-marinho.
// A rede com logotipo próprio aparece com ele (ADR-0029); sem logotipo, vale a marca da Saúde Livre (o nome da rede
// sozinho, em texto, fazia a marca sumir da barra).
export function BrandLogo({ compact = false, session }: { compact?: boolean; session?: SessionContext }) {
  const src = session?.brand ? brandImageSource(session.brand.logoUrl) : undefined;
  if (session?.brand && src) {
    return (
      <Link
        href="/dashboard"
        aria-label={`${session.brand.name} — início`}
        className="brand-logo flex min-h-14 min-w-0 items-center rounded-lg"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- Logotipo da API na mesma origem. */}
        <img
          src={src}
          alt=""
          className={compact ? "h-8 w-8 object-contain" : "max-h-16 w-auto max-w-full object-contain"}
        />
      </Link>
    );
  }
  return (
    <Link
      href="/dashboard"
      // Sem sessão (telas do login), o /dashboard não é pré-carregado: a resposta seria "vá para o login".
      prefetch={session ? undefined : false}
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
