"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState, type ReactNode } from "react";
import { BadgeCheck, CalendarClock, Pencil } from "lucide-react";
import { toast } from "sonner";
import * as C from "@sl/contracts";
import { RecordActions } from "@/components/ds/record-actions";
import { Button } from "@/components/ui/button";
import {
  Chip,
  Choice,
  Facts,
  Loading,
  Panel,
  plural,
  Problem,
  shortDate,
  type Tone,
} from "@/features/finance/workspace/ui";
import { Stamp, useCommerce, useLoad } from "@/features/sales/shared";
import { cn } from "cn";
import { NEEDS_OTHER } from "../activation";
import { ContractWithholding } from "../contract-withholding";
import { Amendments } from "./amendments";
import { ContractDialog } from "./contract-form";
import { ActivateContractDialog, CloseContractDialog } from "./contract-status";
import { contractActions } from "./contracts";
import { CompaniesFrame, CompaniesGate, ImportButton, importHref } from "./frame";
import { PriceTable } from "./price-table";
import { Documents, History } from "./records";
import { period, StatusChip } from "./view";

const BACK = { path: "/empresas/contratos", label: "Contratos" };

export function ContractWorkspace({ id }: { id: string }) {
  return (
    <CompaniesGate title="Contrato">
      <Contract id={id} />
    </CompaniesGate>
  );
}
function Contract({ id }: { id: string }) {
  const router = useRouter();
  const { companies, network } = useCommerce();
  const manage = network("companies.manage");
  const state = useLoad(useCallback(() => companies.contract(id), [companies, id]));
  const [task, setTask] = useState<"edit" | "activate" | "close" | null>(null);
  const [round, setRound] = useState(0);
  const c = state.data;
  if (!c)
    return (
      <CompaniesFrame title="Contrato" back={BACK}>
        <Problem state={state} />
        {!state.error && <Loading />}
      </CompaniesFrame>
    );
  const refresh = (message: string) => {
    setTask(null);
    state.reload();
    setRound((n) => n + 1);
    toast.success(message);
  };
  const stale = () => {
    setTask(null);
    state.reload();
    toast.warning("O contrato mudou enquanto você olhava. Confira os dados de novo.");
  };
  const amend = () => router.push(importHref({ contractId: c.id }));
  const pending = c.amendments.some((a) => a.status === "pending");
  return (
    <CompaniesFrame
      title={`Contrato nº ${c.number}`}
      back={BACK}
      description={
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Link href={`/empresas/${c.company.id}`} className="font-medium text-link hover:underline">
            {c.company.corporateName}
          </Link>
          <StatusChip contract={c} />
          {C.contractValidityLabel(c) && <span>{C.contractValidityLabel(c)}</span>}
        </span>
      }
      action={
        manage && (
          <>
            {c.status === "draft" && (
              <>
                {!c.activationNeedsOther && (
                  <Button className="flex-1 sm:flex-none" onClick={() => setTask("activate")}>
                    <BadgeCheck aria-hidden="true" />
                    Ativar contrato
                  </Button>
                )}
                <Button variant="outline" className="bg-card" onClick={() => setTask("edit")}>
                  <Pencil aria-hidden="true" />
                  Editar rascunho
                </Button>
              </>
            )}
            {c.status === "active" && !pending && (
              <ImportButton from={{ contractId: c.id }} label="Importar aditivo" className="flex-1 sm:flex-none" />
            )}
            <RecordActions
              label={`contrato nº ${c.number}`}
              items={contractActions(c, manage, {
                amend,
                edit: () => setTask("edit"),
                close: () => setTask("close"),
              }).filter((a) => a.key === "close")}
            />
          </>
        )
      }
    >
      <Problem state={state} />
      <Use contract={c} />
      <div className="grid items-start gap-4 @4xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          {c.amendments.length > 0 && (
            <Panel title="Aditivos">
              <Amendments contract={c} onDone={refresh} onConflict={stale} />
            </Panel>
          )}
          <Panel title="Preços">
            <PriceTable contract={c} />
          </Panel>
          <Panel title="Condições">
            <div className="@container space-y-5 p-4">
              <Conditions contract={c} />
            </div>
          </Panel>
          <Panel title="Documentos">
            <Documents of="contract" id={c.id} />
          </Panel>
        </div>
        <div className="min-w-0 space-y-4">
          <Panel title="Prazos e avisos">
            <Deadlines contract={c} manage={manage} onSaved={refresh} />
          </Panel>
          {/* O mesmo cartão da tela anterior, na medida dos vizinhos. */}
          <div className="[&>section]:p-4 [&>section]:text-sm [&>section]:shadow-none [&>section>h2]:text-base">
            <ContractWithholding contract={c} onSaved={refresh} />
          </div>
          <Panel title="Histórico">
            <Milestones contract={c} />
            <History of="contract" id={c.id} refresh={round} />
          </Panel>
        </div>
      </div>
      {task === "edit" && (
        <ContractDialog
          contractId={c.id}
          onClose={() => setTask(null)}
          onDone={() => refresh("Rascunho atualizado.")}
        />
      )}
      {task === "activate" && (
        <ActivateContractDialog contract={c} onClose={() => setTask(null)} onDone={refresh} onConflict={stale} />
      )}
      {task === "close" && (
        <CloseContractDialog contract={c} onClose={() => setTask(null)} onDone={refresh} onConflict={stale} />
      )}
    </CompaniesFrame>
  );
}

/** A resposta à pergunta do balcão: este contrato vale hoje na venda? */
function Use({ contract: c }: { contract: C.CompanyContract }) {
  const where = c.units.map((u) => u.name).join(" e ");
  const how = c.payer === "beneficiary" ? "no caixa, como convênio" : "na venda para a empresa";
  const text =
    c.status === "draft"
      ? `Rascunho: os preços ainda não valem. ${c.activationNeedsOther ? NEEDS_OTHER : "Confira e ative o contrato."}`
      : c.status !== "active"
        ? "Fora de uso: os preços não valem para vendas novas. As vendas feitas continuam como estão."
        : c.validity === "starts_later"
          ? `Os preços passam a valer ${how} em ${shortDate(c.startsOn)}, em ${where}.`
          : c.validity === "expired"
            ? "A vigência terminou: os preços não valem para vendas novas."
            : `Os preços valem hoje ${how}, em ${where}.`;
  const tone =
    c.status === "active" && c.validity === "in_force"
      ? "border-success/30 bg-success-soft text-success"
      : c.status === "active" && c.validity === "expired"
        ? "border-danger/30 bg-danger-soft text-danger"
        : c.status === "active"
          ? "border-info/30 bg-info-soft text-info"
          : c.status === "draft"
            ? "border-warning/40 bg-warning-soft text-warning"
            : "bg-muted text-muted-foreground";
  return <p className={cn("rounded-lg border px-4 py-2.5 text-sm font-medium", tone)}>{text}</p>;
}

const percent = (value: string) => (Number(value) ? `${value.replace(".", ",")}%` : "Sem cobrança");
const days = (n: number | null, one = "dia", many = "dias") => (n === null ? null : plural(n, one, many));
function Conditions({ contract: c }: { contract: C.CompanyContract }) {
  const t = c.terms;
  const long = (
    [
      // Muitos contratos dizem as duas coisas na mesma frase: ela aparece uma vez só.
      ...(t.beneficiaries === t.eligibility
        ? ([["Quem tem direito e o que apresentar", t.eligibility]] as const)
        : ([
            ["Beneficiários", t.beneficiaries],
            ["O que apresentar", t.eligibility],
          ] as const)),
      ["Descontos previstos", t.discountNotes],
      ["Objeto", t.object],
      ["Rescisão", t.terminationNotes],
      ["Observações", c.notes],
    ] as const
  ).filter(([, text]) => text);
  const adjustment = [
    t.adjustmentIndex,
    t.adjustmentMonths && `a cada ${plural(t.adjustmentMonths, "mês", "meses")}`,
  ].filter(Boolean);
  return (
    <>
      <Facts
        items={[
          ["Tipo", C.CONTRACT_KIND_LABELS[t.kind]],
          t.externalNumber !== null && ["Número no contrato", t.externalNumber],
          ["Vigência", t.indefinite ? `Desde ${shortDate(c.startsOn)}, prazo indeterminado` : period(c)],
          t.signedOn !== null && ["Assinatura", shortDate(t.signedOn)],
          ["Unidade responsável", c.unitName],
          ["Unidades atendidas", c.units.map((u) => u.name).join(", ")],
          ["Quem paga", C.CONTRACT_PAYER_LABELS[t.payer]],
          t.receivingUnitName !== null && ["Recebimento centralizado em", t.receivingUnitName],
          t.paymentMethod !== null && ["Forma de pagamento", C.CONTRACT_PAYMENT_METHOD_LABELS[t.paymentMethod]],
          [
            "Prazo de pagamento",
            [
              days(c.paymentTermDays),
              t.paymentTermEvent && `contados de: ${C.CONTRACT_TERM_EVENT_LABELS[t.paymentTermEvent].toLowerCase()}`,
            ]
              .filter(Boolean)
              .join(", "),
          ],
          ["Parcelas", plural(c.installments, "parcela", "parcelas")],
          ["Multa por atraso", percent(c.lateFinePercent)],
          ["Juros ao mês", percent(c.lateInterestPercent)],
          t.renewal !== null && ["Renovação", C.CONTRACT_RENEWAL_LABELS[t.renewal]],
          t.renewalNoticeDays !== null && [
            "Prazo para renovar",
            `${days(t.renewalNoticeDays)} antes do fim${t.renewalNeedsPriceTable ? ", com tabela nova" : ""}`,
          ],
          adjustment.length > 0 && ["Reajuste", adjustment.join(", ")],
          t.terminationNoticeDays !== null && ["Aviso prévio para rescindir", days(t.terminationNoticeDays)],
          t.representativeName !== null && [
            "Representante",
            [t.representativeName, t.representativeRole].filter(Boolean).join(", "),
          ],
        ]}
      />
      {long.length > 0 && (
        <dl className="space-y-3 border-t pt-4 text-sm">
          {long.map(([label, text]) => (
            <div key={label}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="mt-0.5 break-words whitespace-pre-wrap">{text}</dd>
            </div>
          ))}
        </dl>
      )}
      {t.parties.length > 0 && (
        <dl className="space-y-2 border-t pt-4 text-sm">
          <div className="text-xs text-muted-foreground">
            <dt className="font-semibold">Partes citadas no contrato</dt>
            <dd className="sr-only">{plural(t.parties.length, "parte", "partes")}</dd>
          </div>
          {t.parties.map((p, i) => (
            <div key={i}>
              <dt className="inline text-muted-foreground">{C.CONTRACT_PARTY_ROLE_LABELS[p.role]}: </dt>
              <dd className="inline font-medium break-words">
                {p.name}
                {p.cnpj && <span className="font-normal text-muted-foreground"> · {C.formatCnpj(p.cnpj)}</span>}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}

const deadlineTones: Record<C.ContractDeadline["state"], Tone> = {
  upcoming: "neutral",
  alert: "warning",
  overdue: "danger",
  done: "neutral",
};
function Deadlines({
  contract: c,
  manage,
  onSaved,
}: {
  contract: C.CompanyContract;
  manage: boolean;
  onSaved: (message: string) => void;
}) {
  const { companies } = useCommerce();
  const people = useLoad(
    useCallback(async () => (manage ? (await companies.responsibles()).items : []), [companies, manage]),
  );
  const [error, setError] = useState<unknown>();
  const current = c.terms.responsible;
  return (
    <div className="space-y-4 p-4">
      <ol className="space-y-3">
        {c.deadlines.map((d) => (
          <li key={d.kind} className="flex gap-3 text-sm">
            <CalendarClock
              aria-hidden="true"
              className={cn(
                "mt-0.5 size-4 shrink-0",
                d.state === "overdue" ? "text-danger" : d.state === "alert" ? "text-warning" : "text-muted-foreground",
              )}
            />
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
                {C.CONTRACT_DEADLINE_LABELS[d.kind]}
                <span className="tabular-nums">{shortDate(d.on)}</span>
                {(d.state === "alert" || d.state === "overdue") && (
                  <Chip tone={deadlineTones[d.state]}>
                    {d.state === "alert" ? "No prazo de aviso" : "Passou do prazo"}
                  </Chip>
                )}
              </p>
              {d.kind !== "starts" && <p className="text-xs break-words text-muted-foreground">{d.message}.</p>}
              {d.alertOn && d.state === "upcoming" && (
                <p className="text-xs text-muted-foreground">Aviso na central em {shortDate(d.alertOn)}.</p>
              )}
            </div>
          </li>
        ))}
      </ol>
      <div className="space-y-2 border-t pt-4">
        {manage && people.data ? (
          <Choice
            label="Avisar"
            className="w-full"
            value={current?.userId ?? ""}
            options={[
              ["", "Quem cuida das empresas"],
              ...people.data.map((p) => [p.userId, p.name] as const),
              ...(current && !people.data.some((p) => p.userId === current.userId)
                ? [[current.userId, current.name] as const]
                : []),
            ]}
            onChange={async (v) => {
              setError(undefined);
              try {
                await companies.setResponsible(c.id, { responsibleUserId: v || null });
                onSaved("Responsável pelos avisos atualizado.");
              } catch (failure) {
                setError(failure);
              }
            }}
          />
        ) : (
          <p className="text-sm text-muted-foreground">Avisos para {current?.name ?? "quem cuida das empresas"}.</p>
        )}
        <Problem state={{ error, reload: () => setError(undefined) }} />
        <p className="text-xs text-muted-foreground">
          Os avisos aparecem na central de notificações. O sistema não renova o contrato sozinho.
        </p>
      </div>
    </div>
  );
}

function Milestones({ contract: c }: { contract: C.CompanyContract }) {
  const rows: [string, ReactNode][] = [["Criado", <Stamp key="c" value={c.created} unitId={c.unitId} />]];
  if (c.activated) rows.push(["Ativado", <Stamp key="a" value={c.activated} unitId={c.unitId} />]);
  for (const [label, stamp] of [
    ["Encerrado", c.ended],
    ["Cancelado", c.cancelled],
  ] as const)
    if (stamp)
      rows.push([
        label,
        <span key={label}>
          <Stamp value={stamp} unitId={c.unitId} />
          <span className="block break-words">Motivo: {stamp.reason}</span>
        </span>,
      ]);
  return (
    <div className="space-y-3 border-b p-4">
      <Facts items={[...rows, ["Vendas pelo contrato", plural(c.salesCount, "venda", "vendas")]]} />
    </div>
  );
}
