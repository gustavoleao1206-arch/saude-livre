import { cookies } from "next/headers";
import { AppShell } from "@/components/shell/app-shell";
import { getSessionContext } from "@/lib/session/server";
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Contexto da sessão para o shell (GET /me). NÃO protege as páginas: numa navegação no cliente
  // este layout não roda de novo — cada página chama `await requireSession()` (lib/session/server.ts).
  const session = await getSessionContext();
  const defaultOpen = (await cookies()).get("sidebar_state")?.value !== "false";
  return (
    <AppShell session={session} defaultOpen={defaultOpen}>
      {children}
    </AppShell>
  );
}
