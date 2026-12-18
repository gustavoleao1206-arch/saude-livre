"use client";
import { useState } from "react";
import * as C from "@sl/contracts";
import { EmptyState } from "@/components/ds/empty-state";
import { selectClass } from "@/features/purchases/shared";
import { DistributionNotes } from "./distribution-notes";
import { DISTRIBUTION_TIME_ZONE, type DistributionPeriod } from "./distribution-shared";
import { DistributionSync } from "./distribution-sync";
import { FiscalPage, LoadState, SupplyError, useFiscal, useLoad } from "./shared";

export function FiscalDistributionPage() {
  return (
    <FiscalPage title="Notas emitidas e recebidas" distribution>
      <DistributionLoader />
    </FiscalPage>
  );
}

function DistributionLoader() {
  const { api } = useFiscal();
  const state = useLoad(api.distribution);
  if (!state.data) return <LoadState state={state} />;
  if (!state.data.items.length)
    return <EmptyState title="Nenhum CNPJ cadastrado" description="Cadastre o CNPJ da rede em Administração." />;
  return (
    <>
      <SupplyError error={state.error} reload={state.reload} />
      <Distribution syncs={state.data.items} reload={state.reload} />
    </>
  );
}

const entityLabel = ({ legalEntity: e }: C.FiscalDistributionSync) =>
  [e.tradeName ?? e.corporateName, e.units.join(", ")].filter(Boolean).join(" — ");

function Distribution({ syncs, reload }: { syncs: C.FiscalDistributionSync[]; reload: () => void }) {
  // A escolha inicial é feita uma vez: ligar ou desligar a busca não troca o CNPJ que está na tela.
  const [selected, setSelected] = useState(() => (syncs.find((s) => s.enabled) ?? syncs[0]!).legalEntity.id);
  const [period, setPeriod] = useState<DistributionPeriod>(() => ({
    month: C.localDateTimeOf(new Date(), DISTRIBUTION_TIME_ZONE).date.slice(0, 7),
    all: false,
  }));
  const sync = syncs.find((s) => s.legalEntity.id === selected) ?? syncs[0]!;
  const { id, cnpj } = sync.legalEntity;
  return (
    <>
      <section aria-label="Busca no Ambiente Nacional" className="surface min-w-0 space-y-5 p-4 sm:p-6">
        <div className="min-w-0 space-y-2">
          {syncs.length > 1 ? (
            <label className="grid min-w-0 gap-2 text-sm font-medium sm:max-w-xl">
              CNPJ
              <select className={selectClass} value={id} onChange={(event) => setSelected(event.target.value)}>
                {syncs.map((s) => (
                  <option key={s.legalEntity.id} value={s.legalEntity.id}>
                    {entityLabel(s)}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <h2 className="font-semibold">{entityLabel(sync)}</h2>
          )}
          <p className="text-sm text-muted-foreground">{C.formatCnpj(cnpj)}</p>
        </div>
        <DistributionSync key={id} sync={sync} reload={reload} />
      </section>
      <DistributionNotes key={`notas-${id}`} sync={sync} period={period} onPeriod={setPeriod} />
    </>
  );
}
