"use client";
import { useCallback, useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { CalendarDays, Check, Search, UserRound, UsersRound, X } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dateLabel, dateTime, LoadState, selectClass, useCommerce, useDebounced, useLoad } from "./shared";
import { asPerson, countLabel, type Cart, type Person } from "./quick-sale-model";
import { ScheduleDose } from "./quick-sale-shortcut";
import { usable } from "./pdv/doses";
import type { OpenRecord } from "@/features/packages/contract/parties";
import { usePatientRedesign } from "@/features/patients/redesign/rollout";

export function PersonPicker({
  label,
  person,
  patient = false,
  change,
}: {
  label: string;
  person: Person | null;
  patient?: boolean;
  change: (next: Person | null) => void;
}) {
  const { can, patients } = useCommerce();
  // (ADR-0065) Com a ficha nova: nascimento e CPF mascarado separam os homônimos, e o Enter não escolhe por ninguém.
  const careful = usePatientRedesign();
  const [query, setQuery] = useState(""),
    [marked, setIndex] = useState<number>();
  const id = useId();
  const term = useDebounced(query.trim(), 250);
  const state = useLoad(
    useCallback(async () => {
      if (!can("patients.read") || term.length < 3 || person) return [];
      const data = await patients.search({ query: term });
      return data.items.filter((p) => p.status === "active" && (!patient || p.isPatient));
    }, [term, patients, can, patient, person]),
  );
  const options = (term === query.trim() ? state.data : undefined) ?? [];
  const index = marked ?? (careful && options.length > 1 ? -1 : 0);
  function select(next: Person | null) {
    setQuery("");
    setIndex(undefined);
    change(next);
  }
  return (
    <div className="min-w-0 space-y-1">
      <label className="block text-xs font-medium text-muted-foreground" htmlFor={id}>
        {label}
      </label>
      {person ? (
        <div className="flex items-center gap-2 rounded-lg border border-primary/25 bg-primary/5 pl-3">
          <UserRound className="size-4 shrink-0 text-primary" aria-hidden />
          <span className="min-w-0 flex-1 break-words font-medium">{person.name}</span>
          <Button
            id={id}
            type="button"
            variant="ghost"
            size="icon"
            aria-label={"Trocar " + label}
            onClick={() => select(null)}
          >
            <X aria-hidden />
          </Button>
        </div>
      ) : !can("patients.read") ? (
        <p>Solicite permissão para consultar pacientes.</p>
      ) : (
        <>
          <div className="relative">
            <Search aria-hidden className="pointer-events-none absolute top-3 left-3 size-4 text-muted-foreground" />
            <Input
              id={id}
              value={query}
              autoComplete="off"
              maxLength={100}
              className="pl-9"
              placeholder="Digite ao menos 3 letras"
              role="combobox"
              aria-autocomplete="list"
              aria-controls={id + "-list"}
              aria-expanded={!!options.length}
              aria-activedescendant={options[index] ? id + "-" + index : undefined}
              onChange={(e) => {
                setQuery(e.target.value);
                setIndex(undefined);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") setQuery("");
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  const next = Math.max(0, Math.min(index + (e.key === "ArrowDown" ? 1 : -1), options.length - 1));
                  setIndex(next);
                  document.getElementById(id + "-" + next)?.scrollIntoView?.({ block: "nearest" });
                }
                // Dentro de um formulário, o Enter da busca nunca envia o que está em volta.
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (options[index]) select(asPerson(options[index]));
                }
              }}
            />
          </div>
          <div
            id={id + "-list"}
            role="listbox"
            aria-label={label}
            hidden={!options.length}
            className="max-h-48 overflow-y-auto rounded-lg border"
          >
            {options.map((p, i) => (
              <button
                key={p.id}
                type="button"
                role="option"
                id={id + "-" + i}
                tabIndex={-1}
                className="block w-full break-words px-3 py-2 text-left hover:bg-muted aria-selected:bg-primary/10"
                onClick={() => select(asPerson(p))}
                aria-selected={i === index}
              >
                {p.displayName}
                {careful && (
                  <span className="block text-xs text-muted-foreground">
                    {p.birthDate ? `Nascimento ${dateLabel(p.birthDate)}` : "Sem data de nascimento"} ·{" "}
                    {p.cpfHint ?? "Sem CPF"}
                  </span>
                )}
              </button>
            ))}
          </div>
          {term.length >= 3 && term === query.trim() && (
            <div className="text-xs text-muted-foreground">
              <LoadState state={state} />
              {!state.loading && !state.error && (
                <p role="status">
                  {options.length ? countLabel(options.length, "resultado") : "Nenhum cadastro ativo encontrado."}
                </p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function Identification({
  cart,
  person,
  choose,
  edit,
  locked,
  contracts,
  contract,
  records,
  children,
}: {
  cart: Cart;
  person: Person | null;
  choose: (p: Person | null) => void;
  edit: (patch: Partial<Cart>) => void;
  locked: boolean;
  contracts: C.CompanyContractListItem[];
  contract?: C.CompanyContract | null;
  /** (ADR-0065) Com a ficha nova: abre o cadastro com a volta para esta venda. */
  records?: { open: OpenRecord; create: () => void };
  /** (ADR-0067) A escolha do convênio, na venda à pessoa. */
  children?: ReactNode;
}) {
  const { can, patients } = useCommerce();
  const payerId = cart.payer?.personId,
    personId = person?.personId;
  const selected = useLoad(
    useCallback(
      async () => (personId && can("patients.read") ? patients.get(personId) : null),
      [can, patients, personId],
    ),
  );
  const other = useLoad(
    useCallback(
      async () => (payerId && payerId !== personId && can("patients.read") ? patients.get(payerId) : null),
      [can, patients, payerId, personId],
    ),
  );
  const payer = payerId && payerId === personId ? selected.data : other.data;
  const company = cart.customerKind === "company";
  const linked =
    selected.data?.guardians.filter(
      (g) => !g.endedAt && g.guardian.status === "active" && (g.legalEffective || g.isFinancial),
    ) ?? [];
  const dependents =
    payer?.dependents.filter((d) => d.dependent.status === "active" && d.dependent.id !== personId) ?? [];
  return (
    <section className="surface min-w-0 space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <UsersRound aria-hidden className="size-4 text-primary" />
          Identificação
        </h2>
        {can("companies.read") && (
          <div className="flex rounded-xl bg-muted p-1">
            {(["person", "company"] as const).map((kind) => (
              <button
                key={kind}
                aria-pressed={kind === cart.customerKind}
                disabled={locked || (kind === "company" && cart.rows.some((r) => r.itemKind === "package"))}
                className="rounded-lg px-3 py-1 text-xs font-medium aria-pressed:bg-background aria-pressed:shadow-sm disabled:opacity-70"
                onClick={() => {
                  if (kind !== cart.customerKind)
                    edit({ customerKind: kind, payer: null, contractId: "", agreement: undefined });
                }}
              >
                {kind === "company" ? "Empresa" : "Particular"}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="grid min-w-0 items-start gap-3 sm:grid-cols-2">
        <div className="min-w-0 space-y-1">
          <PersonPicker label="Paciente para novos itens" person={person} change={choose} patient />
          <LoadState state={selected} />
          {selected.data && (!selected.data.isPatient || selected.data.status !== "active") && (
            <p role="alert" className="text-danger">
              Revise o cadastro do beneficiário.
            </p>
          )}
          {!!dependents.length && (
            <div className="flex flex-wrap items-center gap-1 text-xs">
              Dependentes
              {dependents.map((d) => (
                <Button size="sm" variant="outline" key={d.id} onClick={() => choose(asPerson(d.dependent))}>
                  {d.dependent.displayName}
                </Button>
              ))}
            </div>
          )}
        </div>
        {company ? (
          <label className="min-w-0 space-y-1 text-xs font-medium text-muted-foreground">
            Contrato ativo da unidade
            <select
              disabled={locked}
              className={selectClass + " text-foreground"}
              value={cart.contractId}
              onChange={(e) => edit({ contractId: e.target.value })}
            >
              <option value="">Selecione o contrato</option>
              {contracts.map((c) => (
                <option key={c.id} value={c.id}>
                  Nº {c.number} · {c.company.corporateName}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <div className="min-w-0 space-y-1">
            <PersonPicker label="Pagador" person={cart.payer} change={(payer) => edit({ payer })} />
            <LoadState state={other} />
            {payer && !payer.cpfHint && (
              <p role="alert" className="text-danger">
                Pagador sem CPF no cadastro.
              </p>
            )}
            {payer && !payer.cpfHint && records && can("patients.write") && (
              <Button
                size="sm"
                variant="link"
                className="h-auto min-h-9 px-0"
                onClick={() => records.open(payer.id, "cpf")}
              >
                Completar o cadastro do pagador
              </Button>
            )}
            {payer && payer.status !== "active" && (
              <p role="alert" className="text-danger">
                Selecione um pagador ativo.
              </p>
            )}
            {!cart.payer && !!linked.length && (
              <div className="flex flex-wrap items-center gap-1 text-xs">
                Responsáveis
                {linked.map((g) => (
                  <Button size="sm" variant="outline" key={g.id} onClick={() => edit({ payer: asPerson(g.guardian) })}>
                    {g.guardian.displayName}
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {!company && ((person && !cart.payer) || (!person && payer?.isPatient)) && (
          <Button variant="secondary" size="sm" onClick={() => (person ? edit({ payer: person }) : choose(cart.payer))}>
            <Check aria-hidden />O pagador é o paciente
          </Button>
        )}
        <p className="min-w-0 break-words text-xs text-muted-foreground">
          Tomador fiscal ·{" "}
          <strong className="font-medium text-foreground">
            {company ? (contract?.company.corporateName ?? "Empresa do contrato") : (cart.payer?.name ?? "Pagador")}
          </strong>
        </p>
        {can("patients.write") && records && (
          <Button size="sm" variant="link" className="h-auto min-h-9 px-0 text-xs" onClick={records.create}>
            Novo cadastro
          </Button>
        )}
        {can("patients.write") && !records && (
          <Link
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs font-medium text-link underline"
            href="/pacientes/novo"
          >
            Novo cadastro
          </Link>
        )}
      </div>
      {company && (
        <p className="text-xs text-muted-foreground">
          Preço fixo do contrato e recebimento pelo Financeiro. Sem beneficiário, o direito fica com a empresa.
          {contract &&
            " Fatura em " +
              countLabel(contract.installments, "parcela") +
              (contract.paymentTermDays === 0
                ? ", com primeiro vencimento no dia da venda."
                : ", com primeiro vencimento em " + countLabel(contract.paymentTermDays, "dia") + ".")}
        </p>
      )}
      {children}
      {locked && (
        <p className="text-xs text-muted-foreground">
          Tipo de cliente e contrato ficam definidos no primeiro salvamento.
        </p>
      )}
    </section>
  );
}

export function Commitments({
  person,
  context,
  saleId,
  focusPackage,
  importAppointment,
  busy,
  used = [],
  use,
}: {
  person: Person;
  context: C.SaleContext;
  saleId?: string;
  focusPackage?: string;
  importAppointment: (id: string) => void;
  busy: boolean;
  /** (ADR-0063) Doses já pagas escolhidas para este atendimento, e como escolher mais uma. */
  used?: readonly string[];
  use?: (id: string) => void;
}) {
  const { timezone, can } = useCommerce();
  const drafts = context.drafts.filter((d) => d.id !== saleId);
  const doses = context.entitlements.filter(
    (e) => !e.package?.expired && ["pending", "scheduled", "reserved"].includes(e.status),
  );
  const current = doses.filter((e) => e.saleItemId === focusPackage);
  const sorted = [...current, ...doses.filter((e) => e.saleItemId !== focusPackage)];
  if (!context.truncated && !doses.length && !context.appointments.length && !drafts.length && !focusPackage)
    return null;
  return (
    <section className="space-y-2 rounded-xl border border-primary/20 bg-primary/5 p-3 text-sm">
      <h3 className="flex items-center gap-2 break-words font-semibold">
        <CalendarDays aria-hidden className="size-4 shrink-0 text-primary" />
        {person.name}
      </h3>
      {!!drafts.length && (
        <div role="status" className="space-y-1 rounded-lg border border-warning/30 bg-warning-soft p-2">
          <p>Possível atendimento duplicado. Confira os rascunhos desta unidade.</p>
          {drafts.map((d) => (
            <Link className="block font-medium underline" key={d.id} href={`/vendas/${d.id}/editar`}>
              Retomar · {dateTime(d.updatedAt, timezone)}
            </Link>
          ))}
        </div>
      )}
      {focusPackage && !current.length && (
        <p>Esse pacote não tem doses ativas disponíveis nesta consulta. Confira o extrato do paciente.</p>
      )}
      {context.truncated && (
        <p role="alert">Consulta parcial. Confira os demais direitos e compromissos no cadastro antes de prosseguir.</p>
      )}
      {!!sorted.length && (
        <details open={!!current.length || sorted.length < 4}>
          <summary className="cursor-pointer py-1 font-medium">
            {countLabel(sorted.length, "dose contratada", "doses contratadas")} · usar sem nova cobrança
          </summary>
          <ul className="max-h-60 divide-y overflow-auto">
            {sorted.map((e) => (
              <li key={e.id} className="space-y-1 py-2">
                <div className="break-words font-medium">
                  {e.vaccineName} · {e.package?.packageName ?? "Avulsa"} · {C.DOSE_ENTITLEMENT_STATUS_LABELS[e.status]}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
                  {use &&
                    (used.includes(e.id) ? (
                      <span className="inline-flex items-center gap-1 font-medium">
                        <Check aria-hidden className="size-4" />
                        Neste atendimento
                      </span>
                    ) : usable(e) ? (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => use(e.id)}>
                        {e.package ? "Usar dose do pacote" : "Usar dose já comprada"}
                      </Button>
                    ) : (
                      e.saleId &&
                      e.paid === false && (
                        <Link
                          className="font-medium text-link underline"
                          href={`/vendas/${e.saleId}?acao=receber`}
                          prefetch={false}
                        >
                          {e.package ? "Receber o pacote antes de usar" : "Receber ou encaminhar pela venda"}
                        </Link>
                      )
                    ))}
                  {!e.saleId && (
                    <span>Direito de outra unidade{use && " · pagamento a conferir na unidade da venda"}</span>
                  )}
                  {e.saleId && can("sales.read") && (
                    <Link className="font-medium text-link underline" href={`/vendas/${e.saleId}`}>
                      Venda {e.saleNumber} · {e.paid ? "paga" : "conferir saldo"}
                    </Link>
                  )}
                  {e.package && <span>Previsão {dateTime(e.package.dueAt, timezone).split(",")[0]}</span>}
                  {e.status === "pending" && <ScheduleDose personId={person.personId} entitlementId={e.id} />}
                  {can("applications.write") && (
                    <Link className="font-medium text-link underline" href={`/aplicacoes?entitlementId=${e.id}`}>
                      Abrir sala
                    </Link>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
      {can("appointments.read") &&
        context.appointments.map((a) => (
          <div key={a.id} className="flex flex-wrap items-center justify-between gap-1 border-t pt-2">
            <Link
              target="_blank"
              rel="noopener noreferrer"
              className="text-link underline"
              href={`/agendamentos/${a.id}`}
            >
              {dateTime(a.startsAt, timezone)} · {C.APPOINTMENT_STATUS_LABELS[a.status]}
            </Link>
            {!!a.vaccineIds.length && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => importAppointment(a.id)}>
                Trazer itens em aberto
              </Button>
            )}
          </div>
        ))}
    </section>
  );
}
