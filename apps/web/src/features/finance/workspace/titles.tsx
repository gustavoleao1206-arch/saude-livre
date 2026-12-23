"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ChevronDown, FileUp, Link2, PencilLine, ReceiptText, WalletCards } from "lucide-react";
import { toast } from "sonner";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Modal, optionsFor, useCommerce, useDebounced, useLoad } from "@/features/sales/shared";
import { BoletoLinkDialog } from "../boletos/link-dialog";
import { ObligationParcels, OpenBoletoDrafts } from "../boletos/obligation";
import { useBoletoLinking } from "../boletos/rollout";
import { groupingIssue } from "../calculations";
import { useDocumentReadingStatus } from "../document-reader";
import { DocumentTitleDialog } from "../documents/flow";
import { SettlementForm } from "../settlements";
import { Filter } from "../shared";
import { TitleForm, useFinanceOptions } from "../title-form";
import { SettledTitleForm, type TitleTask } from "../titles";
import { FinanceFrame, FinanceGate } from "./frame";
import { TitleDrawer } from "./title-drawer";
import { dueLabel, dueText, identity, selectable, situation, sumOpen } from "./title-view";
import {
  AppliedFilters,
  Cell,
  Chip,
  Choice,
  DataTable,
  DateBox,
  ListFooter,
  Metrics,
  Money,
  MoreFilters,
  Panel,
  plural,
  Problem,
  Row,
  SearchBox,
  shortDate,
  Toolbar,
  type Applied,
} from "./ui";
import { oneOf, useFinanceScope, useFinanceUrl, useRemembered, validDate, validId } from "./url";
import { useList } from "./use-list";
import { cn } from "cn";

const VIEWS = [
  "abertas",
  "conferir",
  "aprovar",
  "aprovadas",
  "parciais",
  "pagas",
  "pagas-conferir",
  "canceladas",
  "todas",
] as const;
type View = (typeof VIEWS)[number];
/** As situações com saldo: só nelas a janela de vencimento faz sentido. */
const OPEN_VIEWS: readonly View[] = ["abertas", "conferir", "aprovar", "aprovadas", "parciais"];
const viewLabels = (payable: boolean): Record<View, string> => ({
  abertas: "Em aberto",
  conferir: "A conferir",
  aprovar: "A aprovar",
  aprovadas: "Aprovadas",
  parciais: payable ? "Pagas em parte" : "Recebidas em parte",
  pagas: payable ? "Pagas" : "Recebidas",
  "pagas-conferir": "Pagas, a conferir",
  canceladas: "Canceladas",
  todas: "Todas",
});
const viewQuery: Record<View, Partial<C.FinanceTitleSearchRequest>> = {
  abertas: { openOnly: true },
  conferir: { status: "to_review" },
  aprovar: { approvalPending: true },
  aprovadas: { status: "approved" },
  parciais: { status: "partially_settled" },
  pagas: { status: "settled" },
  "pagas-conferir": { postReviewPending: true },
  canceladas: { status: "cancelled" },
  todas: {},
};
const DUE_PARAMS = {
  overdue: "vencidas",
  today: "hoje",
  next7: "7-dias",
  later: "adiante",
  no_due: "sem-data",
} as const;
const dueFromParam = (value: string | null) =>
  (Object.entries(DUE_PARAMS).find(([, param]) => param === value)?.[0] as C.FinanceDueWindow | undefined) ?? null;
const PARTIES = { fornecedor: "supplierId", empresa: "companyId", adquirente: "acquirerId" } as const;
type Party = keyof typeof PARTIES;

export function TitlesWorkspace({ direction }: { direction: C.FinanceTitleDirection }) {
  const title = direction === "payable" ? "Contas a pagar" : "Contas a receber";
  return (
    <FinanceGate title={title}>
      <Titles direction={direction} title={title} />
    </FinanceGate>
  );
}

function Titles({ direction, title }: { direction: C.FinanceTitleDirection; title: string }) {
  const payable = direction === "payable";
  const { finance, session, canAt } = useCommerce();
  const scope = useFinanceScope();
  const { params, update } = useFinanceUrl();
  const options = useFinanceOptions();
  const [search, setSearch] = useRemembered(direction);
  const settledSearch = useDebounced(search);
  const [picked, setPicked] = useState<readonly string[]>([]);
  /** As contas da baixa em lote, fixas enquanto a janela está aberta: a lista que recarrega atrás não mexe no que foi digitado. */
  const [batch, setBatch] = useState<C.FinanceTitleListItem[]>([]);
  const [dialog, setDialog] = useState<"new" | "settled" | "batch" | null>(null);
  const [task, setTask] = useState<TitleTask | null>(null);
  /** Muda quando uma janela fecha: a conferência de boletos pode ter ficado guardada. */
  const [closed, setClosed] = useState(0);
  const linking = useBoletoLinking(session.activeUnitId) && payable;

  // ?conferencia=pendente e ?recurringId= já eram atalhos de outras telas: continuam valendo.
  const recurringId = validId(params.get("recurringId"));
  const legacyReview = payable && params.get("conferencia") === "pendente";
  const view: View =
    oneOf(VIEWS, params.get("situacao")) ?? (legacyReview ? "pagas-conferir" : recurringId ? "todas" : "abertas");
  const withBalance = OPEN_VIEWS.includes(view);
  const due = withBalance ? dueFromParam(params.get("prazo")) : null;
  const from = validDate(params.get("de"));
  const to = validDate(params.get("ate"));
  const badRange = !!from && !!to && from > to;
  const range = params.get("prazo") === "periodo" || !!from || !!to;
  const origin = oneOf(C.FINANCE_TITLE_ORIGINS, params.get("origem"));
  const partyKind = (Object.keys(PARTIES) as Party[]).find((k) => validId(params.get(k)));
  const party = partyKind ? validId(params.get(partyKind)) : null;
  const order = params.get("ordem") === "distantes" ? "due_desc" : "due_asc";
  const { unitId } = scope;

  const list = useList(
    useCallback(
      (cursor?: string) =>
        finance.searchTitles({
          direction,
          search: settledSearch.trim(),
          unitId,
          ...viewQuery[view],
          due,
          dueFrom: due || badRange ? null : from,
          dueTo: due || badRange ? null : to,
          origin,
          recurringPayableId: recurringId,
          ...(partyKind && party ? { [PARTIES[partyKind]]: party } : {}),
          order,
          cursor,
        }),
      [
        finance,
        direction,
        settledSearch,
        unitId,
        view,
        due,
        from,
        to,
        badRange,
        origin,
        recurringId,
        partyKind,
        party,
        order,
      ],
    ),
  );
  const summary = useLoad(
    useCallback(() => finance.titleSummary({ direction, ...(unitId ? { unitId } : {}) }), [finance, direction, unitId]),
  );
  // Só entra na baixa o que está à vista e ainda pode ser baixado: trocar a unidade ou voltar no navegador muda a lista.
  const selected = list.items.filter((t) => picked.includes(t.id) && selectable(t, canAt(t.unitId, "finance.write")));
  const change = (values: Record<string, string | null>) => {
    setPicked([]);
    update(values);
  };
  const clear = () => {
    setSearch("");
    change({
      situacao: null,
      prazo: null,
      de: null,
      ate: null,
      origem: null,
      ordem: null,
      conferencia: null,
      recurringId: null,
      fornecedor: null,
      empresa: null,
      adquirente: null,
    });
  };
  const refresh = () => {
    list.reload();
    summary.reload();
    setClosed((n) => n + 1);
  };
  const finished = (message: string) => {
    setDialog(null);
    setPicked([]);
    refresh();
    toast.success(message);
  };
  const chooseDue = (value: C.FinanceDueWindow | null) =>
    change({
      prazo: value && DUE_PARAMS[value],
      de: null,
      ate: null,
      // A janela conta só saldo em aberto: com "Pagas" na tela, as duas escolhas não combinam.
      ...(value && !withBalance ? { situacao: recurringId ? "abertas" : null, conferencia: null } : {}),
    });
  const labels = viewLabels(payable);
  const views = VIEWS.filter((v) => payable || !["aprovar", "aprovadas", "pagas-conferir"].includes(v));
  const partyName =
    party &&
    (partyKind === "adquirente"
      ? options.data?.acquirers.find((a) => a.id === party)?.name
      : (partyKind === "fornecedor" ? options.data?.suppliers : options.data?.companies)?.find((p) => p.id === party)
          ?.corporateName);
  const applied: Applied[] = [
    view !== "abertas" && {
      key: "situacao",
      label: labels[view],
      onRemove: () => change({ situacao: recurringId ? "abertas" : null, conferencia: null }),
    },
    due && { key: "prazo", label: C.FINANCE_DUE_WINDOW_LABELS[due], onRemove: () => chooseDue(null) },
    !due &&
      (from || to) && {
        key: "periodo",
        label: `Vencimento ${from ? `de ${shortDate(from)}` : ""}${from && to ? " " : ""}${to ? `até ${shortDate(to)}` : ""}`,
        onRemove: () => chooseDue(null),
      },
    origin && {
      key: "origem",
      label: C.FINANCE_TITLE_ORIGIN_LABELS[origin],
      onRemove: () => change({ origem: null }),
    },
    party && {
      key: "contraparte",
      label: partyName ?? "Uma contraparte",
      onRemove: () => change({ fornecedor: null, empresa: null, adquirente: null }),
    },
    recurringId && {
      key: "recorrencia",
      label: "Uma despesa fixa",
      onRemove: () => change({ recurringId: null }),
    },
  ].filter((f): f is Applied => !!f);

  const canWrite = canAt(session.activeUnitId, "finance.write");
  const today = summary.data?.today ?? "";
  const data = summary.data;
  // (ADR-0071) Uma compra em três parcelas é uma conta só: o quadro diz as duas contagens, e as linhas são parcelas.
  const split = linking && !!data && data.accounts !== data.open.count;
  const noun: readonly [string, string] = split ? ["parcela", "parcelas"] : ["conta", "contas"];
  const opened = validId(params.get("conta"));
  const issue = selected.length ? groupingIssue(selected) : null;

  return (
    <FinanceFrame
      title={title}
      scoped
      description={
        data
          ? split
            ? `${plural(data.accounts, "conta", "contas")} em aberto, em ${plural(data.open.count, "parcela", "parcelas")}`
            : plural(data.open.count, "conta em aberto", "contas em aberto")
          : payable
            ? "O que a clínica tem a pagar"
            : "O que a clínica tem a receber"
      }
      action={
        canWrite &&
        (payable ? (
          <NewExpense
            options={options.data}
            onManual={() => setDialog("new")}
            onSettled={() => setDialog("settled")}
            onDone={finished}
            onChange={refresh}
          />
        ) : (
          <NewIncome ready={!!options.data} onManual={() => setDialog("new")} onSettled={() => setDialog("settled")} />
        ))
      }
    >
      <Problem state={options} />
      <Problem state={summary} />
      {!summary.error && (
        <Metrics
          label={payable ? "Saldo a pagar por vencimento" : "Saldo a receber por vencimento"}
          items={(["overdue", "today", "next7", payable ? "no_due" : "later"] as const).map((key) => ({
            key,
            label: C.FINANCE_DUE_WINDOW_LABELS[key],
            value: data ? <Money value={data.due[key].amount} /> : <span className="text-muted-foreground">…</span>,
            hint: data ? plural(data.due[key].count, ...noun) : "\u00a0",
            tone:
              !data || !data.due[key].count
                ? "neutral"
                : key === "overdue"
                  ? "danger"
                  : key === "today" || key === "no_due"
                    ? "warning"
                    : "neutral",
            active: due === key,
            onSelect: () => chooseDue(due === key ? null : key),
          }))}
        />
      )}
      {data && (data.toReview.count > 0 || data.toApprove.count > 0) && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span className="text-muted-foreground">Falta decidir:</span>
          {(
            [
              ["conferir", data.toReview, "a conferir"],
              ["aprovar", data.toApprove, "a aprovar"],
            ] as const
          ).map(
            ([key, bucket, text]) =>
              bucket.count > 0 && (
                <button
                  key={key}
                  type="button"
                  aria-pressed={view === key}
                  onClick={() => change({ situacao: view === key ? null : key, prazo: null, conferencia: null })}
                  className={cn(
                    "min-h-8 rounded-md border bg-card px-2.5 font-medium outline-none hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring",
                    view === key && "border-primary ring-1 ring-primary",
                  )}
                >
                  {bucket.count} {text}
                </button>
              ),
          )}
        </div>
      )}
      {linking && canWrite && (
        <OpenBoletoDrafts
          unitId={session.activeUnitId!}
          options={options.data}
          refreshKey={closed}
          onChange={refresh}
        />
      )}
      <div className="space-y-2">
        <Toolbar>
          <SearchBox
            label={payable ? "Buscar conta a pagar" : "Buscar conta a receber"}
            placeholder={payable ? "Fornecedor, documento ou descrição" : "Cliente, empresa, convênio ou documento"}
            value={search}
            onChange={(v) => {
              setPicked([]);
              setSearch(v);
            }}
          />
          <Choice
            label="Situação"
            value={view}
            options={views.map((v) => [v, labels[v]] as const)}
            onChange={(v) =>
              change({
                situacao: v === "abertas" && !recurringId ? null : v,
                conferencia: null,
                ...(OPEN_VIEWS.includes(v) || range ? {} : { prazo: null }),
              })
            }
          />
          <Choice
            label="Vencimento"
            value={due ?? (range ? "range" : "")}
            options={[
              ["", "Qualquer data"],
              ...(withBalance ? C.FINANCE_DUE_WINDOWS.map((w) => [w, C.FINANCE_DUE_WINDOW_LABELS[w]] as const) : []),
              ["range", "Escolher datas"],
            ]}
            onChange={(v) =>
              v === "range" ? change({ prazo: "periodo" }) : chooseDue((v || null) as C.FinanceDueWindow | null)
            }
          />
          <MoreFilters count={(origin ? 1 : 0) + (party ? 1 : 0) + (order === "due_desc" ? 1 : 0)}>
            <Filter
              label="Origem"
              emptyLabel="Todas"
              value={origin ?? ""}
              onChange={(v) => change({ origem: v })}
              options={Object.fromEntries(
                C.FINANCE_TITLE_ORIGINS.filter((o) =>
                  payable ? !RECEIVABLE_ONLY.includes(o) : !PAYABLE_ONLY.includes(o),
                ).map((o) => [o, C.FINANCE_TITLE_ORIGIN_LABELS[o]]),
              )}
            />
            {(payable ? (["fornecedor", "empresa", "adquirente"] as const) : (["empresa", "adquirente"] as const)).map(
              (kind) => (
                <Filter
                  key={kind}
                  label={{ fornecedor: "Fornecedor", empresa: "Empresa cliente", adquirente: "Adquirente" }[kind]}
                  emptyLabel="Todos"
                  value={partyKind === kind ? party! : ""}
                  onChange={(v) => change({ fornecedor: null, empresa: null, adquirente: null, [kind]: v })}
                  options={
                    kind === "adquirente"
                      ? optionsFor(options.data?.acquirers ?? [])
                      : Object.fromEntries(
                          ((kind === "fornecedor" ? options.data?.suppliers : options.data?.companies) ?? []).map(
                            (p) => [p.id, p.corporateName],
                          ),
                        )
                  }
                />
              ),
            )}
            <Filter
              label="Ordem"
              value={order}
              onChange={(v) => change({ ordem: v === "due_desc" ? "distantes" : null })}
              options={{ due_asc: "Vencimento mais próximo primeiro", due_desc: "Vencimento mais distante primeiro" }}
            />
          </MoreFilters>
        </Toolbar>
        {range && !due && (
          <div className="flex flex-wrap items-center gap-2">
            <DateBox label="De" value={from ?? ""} onChange={(v) => change({ prazo: "periodo", de: v })} />
            <DateBox label="Até" value={to ?? ""} onChange={(v) => change({ prazo: "periodo", ate: v })} />
            {badRange && (
              <p role="alert" className="text-sm text-danger">
                O fim precisa ser igual ou posterior ao início.
              </p>
            )}
          </div>
        )}
        <AppliedFilters items={applied} onClear={clear} />
      </div>

      <Panel>
        {list.items.length > 0 && (
          <DataTable
            caption={title}
            columns={[
              ...(canWrite ? [{ label: "Selecionar", kind: "check" } as const] : []),
              { label: "Vencimento", kind: "date" },
              { label: payable ? "Fornecedor e documento" : "Cliente e origem", kind: "main" },
              { label: payable ? "Saldo a pagar" : "Saldo a receber", kind: "money" },
              { label: "Situação", kind: "aux" },
              { label: "Ação", kind: "action" },
            ]}
          >
            {list.items.map((t) => (
              <TitleRow
                key={t.id}
                title={t}
                today={today}
                network={scope.all}
                checkbox={canWrite}
                canWrite={canAt(t.unitId, "finance.write")}
                canApprove={session.networkPermissions.includes("finance.approve")}
                canPostReview={canAt(t.unitId, "finance.approve")}
                selected={selected.some((s) => s.id === t.id)}
                open={opened === t.id}
                onSelect={(on) => setPicked((old) => (on ? [...old, t.id] : old.filter((id) => id !== t.id)))}
                onOpen={(next) => {
                  setTask(next);
                  update({ conta: t.id });
                }}
              />
            ))}
          </DataTable>
        )}
        <ListFooter
          list={list}
          noun={noun}
          filtered={applied.length > 0 || !!search.trim()}
          onClear={clear}
          empty={{
            title: payable ? "Nenhuma conta em aberto" : "Nada a receber em aberto",
            description: payable
              ? "As notas de compra chegam aqui sozinhas. As outras despesas entram por “Ler documento”."
              : "As vendas a prazo e as faturas das empresas chegam aqui sozinhas.",
          }}
        />
      </Panel>

      {selected.length > 0 && (
        <div
          role="region"
          aria-label="Contas selecionadas"
          className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary bg-card px-4 py-3 shadow-lg"
        >
          <div className="min-w-0 text-sm">
            <p className="font-semibold">
              {plural(selected.length, "conta selecionada", "contas selecionadas")} ·{" "}
              <Money value={sumOpen(selected)} />
            </p>
            <p className={issue ? "text-danger" : "text-muted-foreground"}>{issue ?? selected[0]!.counterparty.name}</p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setPicked([])}>
              Limpar
            </Button>
            <Button
              disabled={!!issue || !options.data}
              onClick={() => {
                setBatch(selected);
                setDialog("batch");
              }}
            >
              {payable ? "Pagar selecionadas" : "Receber selecionadas"}
            </Button>
          </div>
        </div>
      )}

      {opened && (
        <TitleDrawer
          key={opened}
          id={opened}
          direction={direction}
          task={task}
          options={options.data}
          onClose={() => {
            setTask(null);
            update({ conta: null });
          }}
          onChange={refresh}
        />
      )}
      {dialog && options.data && (
        <Modal
          title={
            dialog === "batch"
              ? payable
                ? "Pagar as contas selecionadas"
                : "Receber as contas selecionadas"
              : dialog === "settled"
                ? payable
                  ? "Despesa já paga"
                  : "Receita já recebida"
                : payable
                  ? "Nova despesa"
                  : "Nova receita"
          }
          description={
            dialog === "batch"
              ? `${plural(batch.length, "conta", "contas")} de ${batch[0]?.counterparty.name ?? ""}. Confira a soma e a conta bancária antes de confirmar.`
              : "Escolha a unidade e confira os dados antes de confirmar."
          }
          onClose={() => setDialog(null)}
        >
          {dialog === "batch" ? (
            <SettlementForm
              titles={batch}
              options={options.data}
              onDone={(b) =>
                finished(
                  `${payable ? "Pagamento registrado" : "Recebimento registrado"}: ${plural(b.lines.length, "conta", "contas")}.`,
                )
              }
            />
          ) : dialog === "settled" ? (
            <SettledTitleForm
              direction={direction}
              options={options.data}
              onDone={() => finished(payable ? "Despesa paga registrada." : "Receita recebida registrada.")}
            />
          ) : (
            <TitleForm
              direction={direction}
              options={options.data}
              onDone={() =>
                finished(
                  payable ? "Despesa lançada. Outra pessoa precisa aprovar antes do pagamento." : "Receita lançada.",
                )
              }
            />
          )}
        </Modal>
      )}
    </FinanceFrame>
  );
}
const RECEIVABLE_ONLY: readonly C.FinanceTitleOrigin[] = ["sale_invoice", "card", "counter_pix", "counter_transfer"];
const PAYABLE_ONLY: readonly C.FinanceTitleOrigin[] = [
  "sale_credit",
  "acquirer_debit",
  "stock_receipt",
  "refund",
  "received_note",
  "tax_assessment",
];

function TitleRow({
  title: t,
  today,
  network,
  checkbox,
  canWrite,
  canApprove,
  canPostReview,
  selected,
  open,
  onSelect,
  onOpen,
}: {
  title: C.FinanceTitleListItem;
  today: string;
  network: boolean;
  checkbox: boolean;
  canWrite: boolean;
  canApprove: boolean;
  canPostReview: boolean;
  selected: boolean;
  open: boolean;
  onSelect: (on: boolean) => void;
  onOpen: (task: TitleTask | null) => void;
}) {
  const payable = t.direction === "payable";
  const due = today ? dueText(t, today) : null;
  const state = situation(t);
  const details = identity(t, network);
  // O próximo passo da conta: um botão só. O resto fica no detalhe.
  const next: readonly [TitleTask | null, string] =
    canWrite && t.status === "to_review"
      ? ["review", "Conferir"]
      : canApprove && t.approvalRequired && !t.approvalNeedsOther && t.status === "open"
        ? ["approve", "Aprovar"]
        : selectable(t, canWrite)
          ? ["settle", payable ? "Pagar" : "Receber"]
          : canPostReview && t.flags.includes("paid_upfront") && !t.postReviewed
            ? ["postReview", "Conferir"]
            : [null, "Abrir"];
  const name = `${t.counterparty.name}, ${t.description}`;
  const expandable = useBoletoLinking(t.unitId) && payable && t.installments > 1;
  const [expanded, setExpanded] = useState(false);
  const parcelsId = useId();
  const row = (
    <Row data-open={open} data-selected={selected}>
      {checkbox && (
        <Cell kind="check">
          {selectable(t, canWrite) && (
            <label className="-m-2 flex size-10 cursor-pointer items-center justify-center">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                aria-label={`Selecionar ${name}`}
                checked={selected}
                onChange={(e) => onSelect(e.target.checked)}
              />
            </label>
          )}
        </Cell>
      )}
      <Cell kind="date" label={t.dueOn ? "Vencimento" : undefined}>
        <span className="font-medium">{dueLabel(t)}</span>
        {due && (
          <span
            className={cn(
              "text-xs @min-[44rem]:block",
              due.tone === "danger"
                ? "font-medium text-danger"
                : due.tone === "warning"
                  ? "font-medium text-warning"
                  : "text-muted-foreground",
            )}
          >
            {" "}
            {due.text}
          </span>
        )}
      </Cell>
      <Cell kind="main">
        <button
          type="button"
          onClick={() => onOpen(null)}
          className="text-left font-semibold break-words underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t.counterparty.name}
          <span className="sr-only">: abrir {t.description}</span>
        </button>
        <span className="block text-xs break-words text-muted-foreground">
          {[t.description, details].filter(Boolean).join(" · ")}
        </span>
        {expandable && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={expanded ? parcelsId : undefined}
            onClick={() => setExpanded((on) => !on)}
            className="inline-flex min-h-6 items-center gap-1 text-xs text-link outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            {expanded ? "Fechar" : "Ver"} as {t.installments} parcelas
            <span className="sr-only"> de {t.counterparty.name}</span>
            <ChevronDown aria-hidden="true" className={cn("size-3.5", expanded && "rotate-180")} />
          </button>
        )}
      </Cell>
      <Cell kind="money" lead className="font-semibold">
        {["settled", "cancelled"].includes(t.status) ? (
          <Money value={t.amount} />
        ) : (
          <Money value={t.origin === "acquirer_debit" ? `-${t.openAmount}` : t.openAmount} />
        )}
        {t.status === "partially_settled" && (
          <span className="block text-xs font-normal text-muted-foreground">
            de <Money value={t.netAmount ?? t.amount} />
          </span>
        )}
      </Cell>
      <Cell kind="aux">
        <Chip tone={state.tone}>{state.text}</Chip>
        {canApprove && t.approvalNeedsOther && t.status === "open" && (
          <span className="ml-1 text-xs text-muted-foreground">por outra pessoa</span>
        )}
        {t.flags.includes("possible_duplicate") && <span className="ml-1 text-xs text-warning">pode ser repetida</span>}
      </Cell>
      <Cell kind="action">
        <Button
          size="sm"
          variant="outline"
          className="h-9 px-3"
          aria-label={`${next[1]}: ${name}`}
          onClick={() => onOpen(next[0])}
        >
          {next[1]}
        </Button>
      </Cell>
    </Row>
  );
  if (!expanded) return row;
  return (
    <>
      {row}
      <Row id={parcelsId}>
        <Cell kind="wide" colSpan={checkbox ? 6 : 5}>
          <ObligationParcels titleId={t.id} />
        </Cell>
      </Row>
    </>
  );
}

/** "Ler documento" à vista e as outras formas no mesmo botão. Soltar um arquivo na página também começa a leitura. */
function NewExpense({
  options,
  onManual,
  onSettled,
  onDone,
  onChange,
}: {
  options?: Parameters<typeof DocumentTitleDialog>[0]["options"];
  onManual: () => void;
  onSettled: () => void;
  onDone: (message: string) => void;
  /** Boletos vinculados ou uma conferência guardada: a lista e o resumo recarregam. */
  onChange: () => void;
}) {
  const status = useDocumentReadingStatus();
  const { session } = useCommerce();
  const linking = useBoletoLinking(session.activeUnitId);
  const [boletos, setBoletos] = useState<{ files?: File[] } | null>(null);
  const [reading, setReading] = useState<{ file?: File } | null>(null);
  const [over, setOver] = useState(false);
  const busy = useRef(false);
  useEffect(() => {
    busy.current = !!reading || !!boletos;
  }, [reading, boletos]);
  useEffect(() => {
    // Sem isto, o arquivo solto fora de uma área própria abriria no lugar do sistema e a pessoa perderia o que digitou.
    const loose = (e: DragEvent) =>
      !e.defaultPrevented &&
      !!e.dataTransfer?.types.includes("Files") &&
      !(e.target instanceof HTMLInputElement && e.target.type === "file");
    const free = () => !busy.current && !document.querySelector("[role=dialog]");
    const drag = (e: DragEvent) => {
      if (!loose(e)) return;
      e.preventDefault();
      if (free()) setOver(true);
      else e.dataTransfer!.dropEffect = "none";
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setOver(false);
    };
    const drop = (e: DragEvent) => {
      setOver(false);
      if (!loose(e)) return;
      e.preventDefault();
      const files = [...(e.dataTransfer?.files ?? [])];
      if (!files[0] || !free()) return;
      // Vários arquivos de uma vez só fazem sentido como boletos; um só passa pela leitura, que descobre o que ele é.
      if (linking && files.length > 1) setBoletos({ files });
      else setReading({ file: files[0] });
    };
    window.addEventListener("dragover", drag);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", drag);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [linking]);
  return (
    <>
      <div className="flex">
        <Button disabled={!options} className="rounded-r-none" onClick={() => setReading({})}>
          <FileUp aria-hidden="true" />
          Ler documento
        </Button>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button disabled={!options} className="rounded-l-none border-l-primary-foreground/30 px-3">
              Nova despesa
              <ChevronDown aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-2rem)] motion-reduce:animate-none">
            <MenuOption
              icon={FileUp}
              title="Ler documento"
              text="PDF, foto ou XML: os campos vêm preenchidos"
              onSelect={() => setReading({})}
            />
            {linking && (
              <MenuOption
                icon={Link2}
                title="Vincular boletos"
                text="A nota já está aqui: os boletos só dividem o saldo dela"
                onSelect={() => setBoletos({})}
              />
            )}
            <MenuOption
              icon={PencilLine}
              title="Preencher manualmente"
              text="Para despesa sem documento"
              onSelect={onManual}
            />
            <MenuOption
              icon={WalletCards}
              title="Registrar despesa já paga"
              text="Débito automático ou boleto já pago"
              onSelect={onSettled}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {over && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-4 z-50 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary bg-card/90 text-lg font-semibold"
        >
          Solte o documento para ler
        </div>
      )}
      {reading && options && (
        <DocumentTitleDialog
          options={options}
          status={status}
          initialFile={reading.file}
          onClose={() => {
            setReading(null);
            if (linking) onChange();
          }}
          onDone={(message) => {
            setReading(null);
            onDone(message);
          }}
        />
      )}
      {boletos && options && (
        <BoletoLinkDialog
          unitId={session.activeUnitId!}
          options={options}
          initialFiles={boletos.files}
          onClose={() => {
            setBoletos(null);
            onChange();
          }}
          onChange={onChange}
        />
      )}
    </>
  );
}
function NewIncome({ ready, onManual, onSettled }: { ready: boolean; onManual: () => void; onSettled: () => void }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button disabled={!ready}>
          Nova receita
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-2rem)] motion-reduce:animate-none">
        <MenuOption
          icon={ReceiptText}
          title="Lançar conta a receber"
          text="Com vencimento e parcelas"
          onSelect={onManual}
        />
        <MenuOption
          icon={WalletCards}
          title="Registrar receita já recebida"
          text="O dinheiro já entrou na conta"
          onSelect={onSettled}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
function MenuOption({
  icon: Icon,
  title,
  text,
  onSelect,
}: {
  icon: typeof FileUp;
  title: string;
  text: string;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem className="min-h-12 items-start gap-3 py-2" onSelect={() => setTimeout(onSelect, 0)}>
      <Icon className="mt-0.5 size-4" aria-hidden="true" />
      <span>
        <span className="block font-medium">{title}</span>
        <span className="block text-xs text-muted-foreground">{text}</span>
      </span>
    </DropdownMenuItem>
  );
}
