import { cookies } from "next/headers";
import { AppShell } from "@/components/shell/app-shell";
import { getSessionContext } from "@/lib/session/server";
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // Sessão real (GET /me); sem sessão válida, getSessionContext redireciona ao login ou ao passo pendente.
  const session = await getSessionContext();
  const defaultOpen = (await cookies()).get("sidebar_state")?.value !== "false";
  return (
    <AppShell session={session} defaultOpen={defaultOpen}>
      {children}
    </AppShell>
  );
}
