"use client";
import { useCallback, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import * as C from "@sl/contracts";
import { EmptyState } from "@/components/ds/empty-state";
import { Button } from "@/components/ui/button";
import { Panel, RowsLoading } from "@/features/finance/workspace/ui";
import { useSession } from "@/lib/session/session-provider";
import { sendsHref } from "../return";
import { CredentialArea } from "../settings";
import { matrixData } from "./data";
import { Diagnosis, MoreChecks } from "./diagnosis";
import { beforeEnabling, beforeTest, joined } from "./model";
import { useMatrixView } from "./rollout";
import { useReading } from "./use-reading";

/** (ADR-0075) O diagnóstico e a credencial da matriz, e de mais nenhuma unidade. Nenhum segredo aparece aqui. */
export function MatrixSettings() {
  const s = useSession();
  const unit = s.units.find((u) => u.id === s.activeUnitId)!;
  return (
    <div className="@container min-w-0 space-y-4">
      <header>
        <Link
          href={sendsHref()}
          className="mb-1 inline-flex min-h-6 items-center gap-1.5 text-sm font-medium text-link hover:underline"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          Envio ao DATASUS
        </Link>
        <h1 className="text-2xl leading-8 font-bold tracking-tight sm:text-[28px] sm:leading-9">
          Configuração da matriz
        </h1>
        <p className="mt-0.5 text-sm">
          <span className="font-medium">{unit.name}</span>
          <span className="text-muted-foreground"> · CNPJ {C.formatCnpj(unit.legalEntityCnpj)}</span>
        </p>
      </header>
      {s.networkPermissions.includes("admin.units.manage") ? (
        <Settings key={[s.tenant.id, s.user.id, unit.id].join(":")} unit={unit} />
      ) : (
        <EmptyState
          title="Você não tem acesso a esta área"
          description="Só quem administra as unidades da rede configura o envio. Procure o administrador."
        />
      )}
    </div>
  );
}

function Settings({ unit }: { unit: C.SessionContext["units"][number] }) {
  const session = useSession();
  const view = useMatrixView();
  const [data] = useState(() => matrixData(session));
  const state = useReading(useCallback(() => data.settings(), [data]));
  /** A resposta de salvar ou testar, que vale até a próxima leitura. */
  const [saved, setSaved] = useState<{ from: unknown; value: C.OfficialRecordUnitSettings }>();
  const settings = state.data;
  const value = saved && saved.from === settings ? saved.value : settings?.units.find((u) => u.unit.id === unit.id);
  const failure = !!state.error && (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger"
    >
      <p>
        <strong className="font-semibold">Não foi possível atualizar.</strong>{" "}
        {settings ? "O que aparece abaixo pode estar desatualizado." : "Nenhuma configuração foi alterada."}
      </p>
      <Button variant="outline" size="sm" className="text-sm" loading={state.loading} onClick={state.reload}>
        Tentar novamente
      </Button>
    </div>
  );
  if (!settings) return failure || <RowsLoading rows={5} />;
  if (!value)
    return (
      <EmptyState
        title="A configuração da matriz não veio na consulta"
        description="Nada de outra unidade é mostrado no lugar. Atualize a página ou procure o administrador."
      />
    );
  const missing = beforeTest(value.checks);
  return (
    <>
      {failure}
      <div className="grid items-start gap-4 @4xl:grid-cols-2">
        <Panel title="Diagnóstico">
          <div className="@container px-4 py-4">
            <Diagnosis value={value} />
          </div>
        </Panel>
        <Panel title="Credencial e envio" id="credencial" className="scroll-mt-24">
          <div className="space-y-4 px-4 py-4">
            <p className="text-sm text-muted-foreground">
              Vale só para as doses aplicadas nesta unidade. As outras enviam com o próprio CNES, credencial e
              certificado.
            </p>
            <CredentialArea
              value={value}
              environment={settings.environment}
              data={data}
              onSaved={(next) => setSaved({ from: settings, value: next })}
              onStale={state.reload}
              beforeTest={missing.length ? `Para testar, falta ${joined(missing)}.` : undefined}
              beforeEnabling={`Para ligar, falta ${joined(beforeEnabling(value)) || "conferir o diagnóstico"}.`}
            />
          </div>
        </Panel>
      </div>
      <MoreChecks value={value} terminology={settings.terminology} />
      {view.available && (
        <p className="text-sm text-muted-foreground print:hidden">
          <button
            type="button"
            onClick={view.toggle}
            className="min-h-6 underline underline-offset-2 hover:text-foreground"
          >
            Usar a tela anterior dos envios
          </button>
        </p>
      )}
    </>
  );
}
