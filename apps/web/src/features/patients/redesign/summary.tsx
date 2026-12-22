"use client";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { createPackageTermData } from "@/features/packages/term-data";
import { useSession } from "@/lib/session/session-provider";
import { useLoad } from "@/features/purchases/shared";
import type { ReturnTarget } from "./return";

export type SummaryPerson = { key: string; name: string; note?: string };
/** Cada pendência leva ao campo dela; `vincular` abre o painel e `vinculos` leva à lista de responsáveis. */
export type Pendency = {
  field: "fullName" | "cpf" | "cpfPending" | "birthDate" | "sex" | "phones" | "vincular" | "vinculos";
  label: string;
  required: boolean;
};

/**
 * (ADR-0065) O resumo ao lado da ficha: quem é a pessoa, quem a representa, o contato financeiro e o que falta. Sem
 * contratação aberta, os vínculos são só sugestões para o próximo termo.
 */
export function RecordSummary({
  person,
  representatives,
  representation,
  financial,
  pendencies,
  onPendency,
  target,
}: {
  person: SummaryPerson;
  representatives: SummaryPerson[];
  /** O que dizer quando não há representante. */
  representation: string;
  financial: SummaryPerson[];
  pendencies: Pendency[];
  onPendency: (field: Pendency["field"]) => void;
  target?: ReturnTarget;
}) {
  const [open, setOpen] = useState(false);
  const count = pendencies.length;
  const contract = target?.place === "termo" && target.sale && target.item ? target : undefined;
  return (
    <aside aria-label="Resumo do cadastro" className="surface min-w-0 px-4 py-2 sm:px-5 lg:py-4 lg:sticky lg:top-24">
      <Button
        type="button"
        variant="ghost"
        className="h-auto min-h-11 w-full justify-between px-0 text-left hover:bg-transparent lg:hidden"
        aria-expanded={open}
        aria-controls="resumo-do-cadastro"
        onClick={() => setOpen(!open)}
      >
        <span className="font-semibold">
          Resumo · {count === 0 ? "sem pendências" : `${count} ${count === 1 ? "pendência" : "pendências"}`}
        </span>
        <span className="text-link">{open ? "Recolher" : "Abrir"}</span>
      </Button>
      <div id="resumo-do-cadastro" className={open ? "space-y-5 pt-3 lg:pt-0" : "hidden space-y-5 lg:block"}>
        <Block title="Paciente">
          <People people={[person]} />
        </Block>
        <Block title="Quem representa">
          {representatives.length ? <People people={representatives} /> : <p>{representation}</p>}
        </Block>
        <Block title="Contato financeiro">
          {financial.length ? <People people={financial} /> : <p>Nenhum vínculo financeiro.</p>}
        </Block>
        {contract ? (
          <ContractRoles sale={contract.sale!} item={contract.item!} />
        ) : (
          (representatives.length > 0 || financial.length > 0) && (
            <p className="text-sm text-muted-foreground">
              Estes vínculos são sugestões para o próximo termo. Quem contrata, paga e assume a dívida é escolhido em
              cada pacote.
            </p>
          )
        )}
        <Block title="Pendências">
          {count === 0 ? (
            <p>Nenhuma pendência no cadastro.</p>
          ) : (
            <ul className="space-y-1">
              {pendencies.map((p) => (
                <li key={p.label}>
                  <Button
                    type="button"
                    variant="link"
                    className="h-auto min-h-11 w-full justify-start whitespace-normal px-0 text-left lg:min-h-8"
                    onClick={() => onPendency(p.field)}
                  >
                    {p.label}
                    {p.required ? " (obrigatório)" : ""}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Block>
      </div>
    </aside>
  );
}
function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0 text-sm">
      <h2 className="mb-1 text-sm font-semibold">{title}</h2>
      <div className="min-w-0 break-words">{children}</div>
    </section>
  );
}
function People({ people }: { people: SummaryPerson[] }) {
  return (
    <ul className="space-y-2">
      {people.map((p) => (
        <li key={p.key}>
          <p className="break-words">{p.name}</p>
          {p.note && <p className="break-words text-muted-foreground">{p.note}</p>}
        </li>
      ))}
    </ul>
  );
}

/** Os papéis desta contratação, como estão gravados nela. */
function ContractRoles({ sale, item }: { sale: string; item: string }) {
  const session = useSession();
  const api = useMemo(() => createPackageTermData(session), [session]);
  const allowed = session.permissions.includes("sales.read");
  const state = useLoad(
    useCallback(() => (allowed ? api.view(sale, item) : Promise.resolve(null)), [api, allowed, sale, item]),
  );
  const view = state.data;
  if (!allowed || state.error) return null;
  if (!view)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Lendo a contratação…
      </p>
    );
  const { content } = view;
  const missing = "Ainda não escolhido";
  const roles: [string, string][] = [
    ["Quem contrata", content.contractor?.name ?? missing],
    ["Quem paga", content.payerIfDifferent ?? view.payer?.name ?? missing],
    [
      "Quem assume a dívida",
      (content.debtor === "financial_guardian" ? content.financialGuardian?.name : content.contractor?.name) ?? missing,
    ],
    [
      "Quem assina",
      view.signers.length
        ? view.signers.map((s) => `${s.name} (${C.PACKAGE_TERM_SIGNER_ROLE_LABELS[s.role].toLowerCase()})`).join(", ")
        : missing,
    ],
  ];
  return (
    <section aria-label="Nesta contratação" className="min-w-0 space-y-2 border-y py-4 text-sm">
      <h2 className="font-semibold">Nesta contratação: {content.packageName}</h2>
      <dl className="space-y-2">
        {roles.map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="break-words">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
