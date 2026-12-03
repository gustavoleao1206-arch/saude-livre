import Link from "next/link";
import { SettingsPage } from "@/features/admin/settings";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Configurações de segurança" };
export default async function Page() {
  // Valida a sessão nesta página (o layout não roda de novo numa navegação no cliente).
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <nav aria-label="Configurações da rede" className="flex flex-wrap gap-4 text-sm">
        {session.permissions.includes("admin.settings.manage") && (
          <Link className="rounded text-link underline underline-offset-4" href="/configuracoes/marca">
            Marca da rede
          </Link>
        )}
        {session.permissions.includes("admin.data.export") && (
          <Link className="rounded text-link underline underline-offset-4" href="/configuracoes/exportacao">
            Exportação da rede
          </Link>
        )}
      </nav>
      <SettingsPage />
    </>
  );
}
