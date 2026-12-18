"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  DATA_IMPORT_KINDS,
  DATA_IMPORT_MAX_ROWS,
  DATA_IMPORT_READY_MINUTES,
  type DataImport,
  type DataImportKind,
  type SessionContext,
} from "@sl/contracts";
import { PageHeader } from "@/components/ds/page-header";
import { Button } from "@/components/ui/button";
import { createImportsData, isWorking } from "@/features/admin/imports-data";
import { MotherLinksCard } from "./mother-links-card";
import { SexBackfillCard } from "./sex-backfill-card";
import { ImportCard } from "./import-card";
import { importErrorMessage } from "./import-error";
import { number } from "./import-summary";

export function ImportsPage({ session }: { session: SessionContext }) {
  return (
    <div className="min-w-0 space-y-6">
      <PageHeader
        title="Importar planilhas"
        description="Envie a planilha, confira a prévia e cadastre. A conferência não grava nada."
      />
      {session.networkPermissions.includes("admin.data.import") ? (
        <ImportsContent key={`${session.tenant.id}:${session.user.id}:${session.activeUnitId}`} session={session} />
      ) : (
        <p role="alert">Esta área é do Administrador da rede.</p>
      )}
    </div>
  );
}

function ImportsContent({ session }: { session: SessionContext }) {
  const data = useMemo(() => createImportsData(session), [session]);
  const [items, setItems] = useState<DataImport[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let disposed = false;
    data
      .list()
      .then((list) => {
        if (!disposed) {
          setItems(list.items);
          setError(null);
          setLoading(false);
        }
      })
      .catch((cause) => {
        if (!disposed) {
          setError(importErrorMessage(cause));
          setLoading(false);
        }
      });
    return () => {
      disposed = true;
    };
  }, [data, attempt]);
  const update = useCallback((kind: DataImportKind, item: DataImport | null) => {
    setItems((previous) => [...(item ? [item] : []), ...previous.filter((entry) => entry.kind !== kind)]);
  }, []);
  const blocked = items.some((item) => isWorking(item.status) || item.status === "ready");
  return (
    <>
      <div className="space-y-2 text-sm text-muted-foreground">
        <p>
          Até 5 MB e {number(DATA_IMPORT_MAX_ROWS)} linhas, em .xlsx (Excel) ou .csv. Uma importação por vez na rede.
        </p>
        <p>A prévia vale por {DATA_IMPORT_READY_MINUTES} minutos. Enviar de novo não duplica os cadastros.</p>
        <p>
          O arquivo fica só na memória da API. As importações saem da lista após algumas horas ou quando o servidor
          reinicia.
        </p>
      </div>
      {error && (
        <div className="space-y-2">
          <p role="alert" className="text-destructive">
            {error}
          </p>
          <Button
            variant="outline"
            onClick={() => {
              setLoading(true);
              setAttempt((value) => value + 1);
            }}
          >
            Tentar carregar novamente
          </Button>
        </div>
      )}
      <div className="grid min-w-0 gap-6 xl:grid-cols-2">
        {DATA_IMPORT_KINDS.map((kind) => (
          <ImportCard
            key={kind}
            kind={kind}
            session={session}
            data={data}
            item={
              items.filter((entry) => entry.kind === kind).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ??
              null
            }
            loading={loading}
            blocked={
              error
                ? "Carregue a lista de importações antes de enviar."
                : blocked
                  ? "Há uma importação aberta na rede. Cadastre, cancele ou espere terminar antes de enviar outra."
                  : null
            }
            onChange={update}
          />
        ))}
      </div>
      <MotherLinksCard session={session} />
      <SexBackfillCard session={session} />
    </>
  );
}
