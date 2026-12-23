"use client";
import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Breadcrumbs } from "@/components/ds/page-header";
import { usePatientsHref } from "@/features/patients/directory/rollout";
import { PersonPicker } from "@/features/sales/quick-sale-people";
import { dateLabel, formatMoney, LoadState, useCommerce, useLoad } from "@/features/sales/shared";
import { createPackageTermData } from "../term-data";
import type { Person } from "./choice";
import { TermStatus } from "./status";

/** O endereço da contratação e do termo de um pacote, no orçamento ou na venda. */
export const termHref = (saleId: string, itemId: string) => `/vendas/${saleId}/pacote/${itemId}`;

/** "Ver pacotes e termos" da ficha: só o que a sessão pode ver, e só desta pessoa. */
export function PatientContractsPage({ id }: { id: string }) {
  const { patients, can } = useCommerce();
  const list = usePatientsHref();
  const person = useLoad(useCallback(() => patients.get(id), [patients, id]));
  if (!can("sales.read")) return <p>Você não tem acesso a esta área</p>;
  return (
    <div className="min-w-0 space-y-4">
      <header className="space-y-2">
        <Breadcrumbs items={[{ label: "Pacientes", href: list }, { label: "Pacotes e termos" }]} />
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold tracking-tight">Pacotes e termos</h1>
            {person.data && <p className="break-words text-sm text-muted-foreground">{person.data.displayName}</p>}
          </div>
          <Button asChild variant="outline" className="min-h-11">
            <Link href={`/pacientes/${id}`}>Abrir o cadastro</Link>
          </Button>
        </div>
      </header>
      {(person.error || !person.data) && <LoadState state={person} />}
      {person.data && <ContractList personId={id} />}
    </div>
  );
}

export function ContractList({ personId }: { personId: string }) {
  const { session } = useCommerce();
  const api = useMemo(() => createPackageTermData(session), [session]);
  const state = useLoad(useCallback(() => api.contracts(personId), [api, personId]));
  const list = state.data;
  if (!list) return <LoadState state={state} />;
  if (!list.items.length)
    return (
      <p role="status" className="surface p-6 text-sm">
        Nenhum pacote desta pessoa nas unidades que você acessa.
      </p>
    );
  return (
    <div className="space-y-3">
      <ul className="space-y-3">
        {list.items.map((row) => (
          <li key={row.saleItemId} className="surface min-w-0 space-y-2 p-4 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="break-words font-semibold">{row.packageName}</h2>
                <p className="break-words">Para {row.beneficiaryName}</p>
              </div>
              <TermStatus status={row.term} />
            </div>
            <p className="break-words text-muted-foreground">
              {row.saleNumber === null ? "Orçamento" : `Venda nº ${row.saleNumber}`} · {dateLabel(row.date)} ·{" "}
              {row.unitName} · {formatMoney(row.total)}
              {row.saleStatus === "cancelled" && " · Venda cancelada"}
            </p>
            <p>Papel desta pessoa: {row.roles.map((r) => C.PACKAGE_CONTRACT_ROLE_LABELS[r]).join(", ")}</p>
            <Link
              prefetch={false}
              className="inline-flex min-h-10 items-center text-link underline"
              href={termHref(row.saleId, row.saleItemId)}
              aria-label={`Abrir contratação e termo de ${row.packageName}, ${
                row.saleNumber === null ? "orçamento" : `venda ${row.saleNumber}`
              }`}
            >
              Abrir contratação e termo
            </Link>
          </li>
        ))}
      </ul>
      {list.truncated && <p className="text-sm">Aparecem os {C.PACKAGE_CONTRACTS_MAX} mais recentes.</p>}
    </div>
  );
}

/** Em /pacotes/termo: achar o termo de uma pessoa sem passar pela venda. */
export function ContractSearch() {
  const [person, setPerson] = useState<Person | null>(null);
  return (
    <section aria-labelledby="termos-de-uma-pessoa" className="space-y-3 rounded-xl border bg-card p-5">
      <h2 id="termos-de-uma-pessoa" className="font-semibold">
        Termos de uma pessoa
      </h2>
      <div className="max-w-xl text-sm">
        <PersonPicker label="Paciente, contratante ou pagador" person={person} change={setPerson} />
      </div>
      {person && <ContractList key={person.personId} personId={person.personId} />}
    </section>
  );
}
