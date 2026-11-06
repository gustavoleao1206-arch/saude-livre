import Link from "next/link";
import { PageHeader } from "@/components/ds/page-header";
import { EmptyState } from "@/components/ds/empty-state";
import { Button } from "@/components/ui/button";
export const metadata = { title: "Configurações" };
export default function Page() {
  return (
    <>
      <PageHeader
        title="Configurações"
        breadcrumb={[{ label: "Início", href: "/dashboard" }, { label: "Configurações" }]}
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
