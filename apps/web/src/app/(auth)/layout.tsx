import { BrandLogo } from "@/components/shell/brand-logo";
import { NetworkBrand } from "@/components/shell/network-brand";
import { ThemeMenu } from "@/components/shell/theme-menu";
import { publicBrand } from "@/lib/api/public-brand";
// (ADR-0029) No endereço de uma rede, o cabeçalho mostra a marca dela no lugar da marca do produto, em todas as telas
// de acesso (login, MFA, primeiro acesso). A marca é pública: só o nome e o logotipo do domínio.
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const brand = await publicBrand();
  return (
    <main className="flex min-h-svh flex-col items-center justify-center px-4 py-8 sm:py-12">
      <div className="w-full max-w-md">
        <header className="mb-6 flex items-center justify-between gap-3">
          {brand.tenant ? (
            <NetworkBrand brand={brand.tenant} />
          ) : (
            <div className="rounded-xl bg-brand-900 p-4">
              <BrandLogo />
            </div>
          )}
          <ThemeMenu />
        </header>
        <div className="surface brand-accent-strip border-t-4 border-t-transparent p-5 sm:p-8">{children}</div>
        <p className="mt-6 text-center text-xs text-muted-foreground">Saúde Livre CRM · Gestão integrada</p>
      </div>
    </main>
  );
}
