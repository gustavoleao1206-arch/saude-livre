import Link from "next/link";
import { PageHeader } from "@/components/ds/page-header";
import { EmptyState } from "@/components/ds/empty-state";
import { Button } from "@/components/ui/button";
import { requireSession } from "@/lib/session/server";
import { SessionSync } from "@/lib/session/session-provider";
export const metadata = { title: "Estoque de vacinas" };
export default async function Page() {
  // Valida a sessão nesta página (o layout não roda de novo numa navegação no cliente).
  const session = await requireSession();
  return (
    <>
      <SessionSync session={session} />
      <PageHeader
        title="Estoque de vacinas"
        breadcrumb={[{ label: "Início", href: "/dashboard" }, { label: "Estoque de vacinas" }]}
      />
      <div className="surface">
        <EmptyState
          title="Módulo em construção"
          description="Esta área estará disponível em uma próxima etapa. Você está em um ambiente de demonstração."
          action={
            <Button asChild variant="outline">
              <Link href="/dashboard">Voltar ao dashboard</Link>
            </Button>
          }
        />
      </div>
    </>
  );
}
