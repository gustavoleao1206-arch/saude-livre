import Link from "next/link";
export function BrandLogo({ compact = false }: { compact?: boolean }) {
  return (
    <Link
      href="/dashboard"
      aria-label="Saúde Livre CRM — início"
      className="brand-logo flex min-h-14 items-center rounded-lg font-heading"
    >
      {compact ? (
        <span aria-hidden="true" className="text-lg font-bold">
          SL
        </span>
      ) : (
        // O arquivo oficial de public/brand/ substituirá apenas este bloco de texto.
        // Preservar a proporção da imagem e largura mínima de 120 px; compacto segue textual.
        <span className="block min-w-[120px] whitespace-nowrap">
          <span className="block text-lg font-bold">Saúde Livre</span>
          <span className="brand-logo-caption block text-[10px] font-normal">CRM · Gestão integrada</span>
        </span>
      )}
    </Link>
  );
}
