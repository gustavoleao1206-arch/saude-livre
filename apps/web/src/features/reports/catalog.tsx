"use client";
import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { FileSpreadsheet, ArrowRight } from "lucide-react";
import * as C from "@sl/contracts";
import { PageHeader } from "@/components/ds/page-header";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { createReportsData } from "./data";
import { privacyText, ReportStatus, useReportResource } from "./shared";
export function ReportsCatalogPage() {
  const session = useSession();
  return <Catalog key={JSON.stringify(session)} session={session} />;
}
function Catalog({ session }: { session: C.SessionContext }) {
  const api = useMemo(() => createReportsData(session), [session]);
  const [attempt, setAttempt] = useState(0);
  const load = useCallback(() => {
    void attempt;
    return api.catalog();
  }, [api, attempt]);
  const state = useReportResource(load);
  return (
    <div className="min-w-0 space-y-6 break-words">
      <PageHeader
        title="Relatórios"
        description="Consulte os resultados da unidade ou da rede. Escolha um relatório para filtrar, baixar ou imprimir."
      />
      <ReportStatus {...state} />
      {!!state.error && (
        <Button variant="outline" onClick={() => setAttempt((v) => v + 1)}>
          Tentar novamente
        </Button>
      )}
      {state.data?.items.length === 0 && (
        <p role="status" className="surface p-6">
          Nenhum relatório disponível para o seu acesso
        </p>
      )}
      {C.REPORT_CATEGORIES.map((category) => {
        const items = state.data?.items.filter((item) => C.REPORT_CATALOG[item.code].category === category) ?? [];
        return (
          items.length > 0 && (
            <section key={category} aria-labelledby={`category-${category}`} className="space-y-3">
              <h2 id={`category-${category}`} className="text-lg font-semibold">
                {C.REPORT_CATEGORY_LABELS[category]}
              </h2>
              <div className="grid min-w-0 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {items.map((item) => {
                  const definition = C.REPORT_CATALOG[item.code];
                  const packageHref =
                    item.code === "packages"
                      ? "/pacotes/relatorios"
                      : item.code === "package-demand"
                        ? "/pacotes/demanda"
                        : undefined;
                  return (
                    <article key={item.code} className="surface flex min-w-0 flex-col gap-3 p-5">
                      <FileSpreadsheet className="size-6 text-primary" aria-hidden="true" />
                      <h3 className="text-lg font-semibold">
                        <Link
                          href={packageHref ?? `/relatorios/${definition.slug}`}
                          className="inline-flex min-h-6 items-center gap-2 rounded underline-offset-4 hover:underline"
                        >
                          {definition.title}
                          <ArrowRight className="size-4 shrink-0" aria-hidden="true" />
                        </Link>
                      </h3>
                      <p className="flex-1 text-sm leading-relaxed text-muted-foreground">{definition.description}</p>
                      {packageHref && <p className="text-sm text-muted-foreground">Abre na tela Pacotes</p>}
                      {item.exportUnitIds.length > 0 && (
                        <span className="self-start rounded border bg-secondary px-2 py-1 text-xs text-secondary-foreground">
                          Exporta CSV e impressão
                        </span>
                      )}
                    </article>
                  );
                })}
              </div>
            </section>
          )
        );
      })}
      <p className="text-sm text-muted-foreground">{privacyText}</p>
    </div>
  );
}
