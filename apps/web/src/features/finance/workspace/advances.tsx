"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import { useWatch, useFormContext } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  brazilianMoneySchema,
  Field,
  Modal,
  moneyInput,
  Notice,
  useCommerce,
  useDebounced,
  useLoad,
} from "@/features/sales/shared";
import { CommerceForm } from "@/features/sales/form-errors";
import { AdvanceMonthFilter, unitToday, validAdvanceMonth } from "../shared";
import { FinanceFrame, FinanceGate } from "./frame";
import {
  AppliedFilters,
  Balance,
  Cell,
  Chip,
  Choice,
  DataTable,
  Details,
  Drawer,
  ListFooter,
  Loading,
  Metrics,
  Money,
  Panel,
  plural,
  Problem,
  Row,
  SearchBox,
  shortDate,
  Toolbar,
} from "./ui";
import { oneOf, useFinanceScope, useFinanceUrl, useRemembered } from "./url";
import { useList } from "./use-list";

/** A pessoa sem nome à vista (o Financeiro não lê vendas) aparece pela venda. */
const nameOf = (c: C.CustomerAdvanceCustomer) => c.customer.name ?? `Cliente da venda nº ${c.sale.number}`;
const minus = (value: string) => (C.moneyToCents(value) === 0n ? value : `-${value}`);
const PARAM = { expired: "vencido", receivable: "a-receber" } as const;

export function AdvancesWorkspace() {
  return (
    <FinanceGate title="Adiantamento de clientes">
      <Advances />
    </FinanceGate>
  );
}
function Advances() {
  const { finance } = useCommerce();
  const scope = useFinanceScope();
  const { params, update } = useFinanceUrl();
  const month = unitToday(scope.timezone).slice(0, 7);
  const [search, setSearch] = useRemembered("advances");
  const settled = useDebounced(search);
  const [opened, setOpened] = useState<C.CustomerAdvanceCustomer | null>(null);
  const param = oneOf(["vencido", "a-receber"] as const, params.get("situacao"));
  const situation: C.CustomerAdvanceSituation =
    param === "vencido" ? "expired" : param === "a-receber" ? "receivable" : "advance";
  const { unitId } = scope;
  const summary = useLoad(
    useCallback(() => finance.customerAdvances({ unitId: unitId ?? undefined, month }), [finance, unitId, month]),
  );
  const list = useList(
    useCallback(
      async (cursor?: string) => {
        const page = await finance.advanceCustomers({ unitId, situation, search: settled.trim(), cursor });
        return { ...page, items: page.items.map((c) => ({ ...c, id: `${c.customer.kind}:${c.customer.id}` })) };
      },
      [finance, unitId, situation, settled],
    ),
  );
  const choose = (value: C.CustomerAdvanceSituation) =>
    update({ situacao: value === "advance" || value === situation ? null : PARAM[value] });
  const s = summary.data;
  const wait = <span className="text-muted-foreground">…</span>;
  const receivable = situation === "receivable";
  return (
    <FinanceFrame
      title="Adiantamento de clientes"
      scoped
      description="Pago antes da vacina: vira receita no dia em que a dose é aplicada"
    >
      <Problem state={summary} />
      <Metrics
        label="Resumo dos adiantamentos"
        items={[
          {
            key: "advance",
            label: "Crédito dos clientes hoje",
            value: s ? <Money value={s.total.closing} /> : wait,
            hint: "ainda não virou dose",
            tone: "info",
            active: situation === "advance",
            onSelect: () => choose("advance"),
          },
          {
            key: "expired",
            label: "Com pacote vencido",
            value: s ? <Money value={s.expired.amount} /> : wait,
            hint: s ? `${plural(s.expired.sales, "venda", "vendas")} para combinar o destino` : "\u00a0",
            tone: s?.expired.sales ? "warning" : "neutral",
            active: situation === "expired",
            onSelect: () => choose("expired"),
          },
          {
            key: "receivable",
            label: "A receber de doses aplicadas",
            value: s ? <Money value={s.total.receivable} /> : wait,
            hint: "já é receita, falta pagar",
            active: receivable,
            onSelect: () => choose("receivable"),
          },
        ]}
      />
      <div className="space-y-2">
        <Toolbar>
          <SearchBox
            label="Buscar cliente"
            placeholder="Cliente, empresa ou número da venda"
            value={search}
            onChange={setSearch}
          />
          <Choice
            label="Situação"
            value={situation}
            options={C.CUSTOMER_ADVANCE_SITUATIONS.map((v) => [v, C.CUSTOMER_ADVANCE_SITUATION_LABELS[v]] as const)}
            onChange={(v) => update({ situacao: v === "advance" ? null : PARAM[v] })}
          />
        </Toolbar>
        <AppliedFilters
          items={
            situation === "advance"
              ? []
              : [
                  {
                    key: "situacao",
                    label: C.CUSTOMER_ADVANCE_SITUATION_LABELS[situation],
                    onRemove: () => update({ situacao: null }),
                  },
                ]
          }
          onClear={() => {
            setSearch("");
            update({ situacao: null });
          }}
        />
      </div>
      <Panel>
        {list.items.length > 0 && (
          <DataTable
            caption="Clientes com adiantamento"
            columns={[
              { label: "Cliente", kind: "main" },
              { label: "Doses por aplicar", kind: "aux" },
              { label: "Recebido", kind: "money" },
              { label: "Já usado", kind: "money" },
              { label: receivable ? "Falta receber" : "Crédito disponível", kind: "money" },
              { label: "Ação", kind: "action" },
            ]}
          >
            {list.items.map((c) => (
              <Row key={c.id} data-open={opened?.customer.id === c.customer.id}>
                <Cell kind="main">
                  <button
                    type="button"
                    onClick={() => setOpened(c)}
                    className="text-left font-semibold break-words underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {nameOf(c)}
                    <span className="sr-only">: abrir o extrato</span>
                  </button>
                  <span className="block text-xs break-words text-muted-foreground">
                    {[
                      c.sales > 1
                        ? `${c.sales} vendas, desde a nº ${c.sale.number}`
                        : c.customer.name && `Venda nº ${c.sale.number}`,
                      c.customer.kind === "company" && "Empresa",
                      scope.all && c.units.map((u) => u.name).join(", "),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </Cell>
                <Cell kind="aux" label="Doses por aplicar:">
                  {c.openDoses || "Nenhuma"}
                  {c.usableUntil && (
                    <span className="ml-1 text-xs text-muted-foreground">até {shortDate(c.usableUntil)}</span>
                  )}
                  {c.expired && (
                    <span className="ml-2">
                      <Chip tone="warning">Pacote vencido</Chip>
                    </span>
                  )}
                </Cell>
                <Cell kind="money" label="Recebido">
                  <Money value={c.received} />
                  {c.returned !== "0.00" && (
                    <span className="block text-xs text-muted-foreground">
                      devolvido <Money value={c.returned} />
                    </span>
                  )}
                </Cell>
                <Cell kind="money" label="Já usado">
                  <Money value={c.recognized} />
                </Cell>
                <Cell kind="money" lead className="font-semibold">
                  <Money value={c.balance} />
                </Cell>
                <Cell kind="action">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-9 px-3"
                    aria-label={`Extrato: ${nameOf(c)}`}
                    onClick={() => setOpened(c)}
                  >
                    Extrato
                  </Button>
                </Cell>
              </Row>
            ))}
          </DataTable>
        )}
        <ListFooter
          list={list}
          noun={["cliente", "clientes"]}
          filtered={situation !== "advance" || !!settled.trim()}
          onClear={() => {
            setSearch("");
            update({ situacao: null });
          }}
          empty={{
            title: "Nenhum crédito de cliente",
            description: "Tudo o que foi pago até hoje já virou dose aplicada.",
          }}
        />
      </Panel>
      <MonthMovement unitId={unitId} current={month} />
      {opened && (
        <CustomerDrawer
          customer={opened}
          unitId={unitId}
          onClose={() => setOpened(null)}
          onChange={() => {
            list.reload();
            summary.reload();
          }}
        />
      )}
    </FinanceFrame>
  );
}

/** O fechamento do mês, para a contabilidade: do saldo do começo ao do fim, por unidade. */
function MonthMovement({ unitId, current }: { unitId: string | null; current: string }) {
  const { finance } = useCommerce();
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(current);
  const valid = validAdvanceMonth(month, current);
  const state = useLoad(
    useCallback(
      () => (open && valid ? finance.customerAdvances({ unitId: unitId ?? undefined, month }) : Promise.resolve(null)),
      [finance, unitId, month, open, valid],
    ),
  );
  const m = state.data;
  return (
    <details className="rounded-xl border bg-card" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="min-h-11 cursor-pointer rounded-xl px-4 py-3 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring">
        Movimento do mês, para o fechamento
      </summary>
      <div className="space-y-4 border-t p-4">
        <div className="max-w-56">
          <AdvanceMonthFilter value={month} current={current} onChange={setMonth} />
        </div>
        <Problem state={state} />
        {open && !m && valid && !state.error && <Loading rows={2} />}
        {m && (
          <>
            <Balance
              rows={[
                ["Crédito no início do mês", m.total.opening],
                ["Recebido dos clientes", m.total.received],
                ["Devolvido ou a devolver", minus(m.total.returned).replace("--", "")],
                ["Virou receita (doses e serviços)", minus(m.total.recognized).replace("--", "")],
                ["Doses aplicadas ainda não pagas", m.total.receivableChange],
                [`Crédito em ${shortDate(m.until)}`, m.total.closing, "total"],
              ]}
            />
            {m.units.length > 1 && (
              <ul className="divide-y rounded-lg border text-sm">
                {m.units.map((u) => (
                  <li key={u.unit.id} className="flex items-baseline justify-between gap-4 px-3 py-2">
                    <span>{u.unit.name}</span>
                    <Money value={u.closing} className="font-medium" />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </details>
  );
}

function CustomerDrawer({
  customer: c,
  unitId,
  onClose,
  onChange,
}: {
  customer: C.CustomerAdvanceCustomer;
  unitId: string | null;
  onClose: () => void;
  onChange: () => void;
}) {
  const { finance, canAt } = useCommerce();
  const [offset, setOffset] = useState(false);
  const { kind, id } = c.customer;
  const company = kind === "company";
  const state = useLoad(
    useCallback(() => finance.advanceStatement({ kind, id }, unitId ? { unitId } : {}), [finance, kind, id, unitId]),
  );
  /** Só a empresa tem crédito e fatura como contas: o encontro das duas não mexe no caixa. */
  const titles = useLoad(
    useCallback(async () => {
      if (!company) return null;
      const search = (direction: C.FinanceTitleDirection, origin: C.FinanceTitleOrigin) =>
        finance.searchTitles({ direction, origin, companyId: id, unitId, openOnly: true, limit: 100 });
      const [credits, invoices] = await Promise.all([
        search("payable", "sale_credit"),
        search("receivable", "sale_invoice"),
      ]);
      return { credits: credits.items, invoices: invoices.items };
    }, [finance, company, id, unitId]),
  );
  const s = state.data;
  const usable = titles.data && titles.data.credits.length > 0 && titles.data.invoices.length > 0;
  const write = c.units.some((u) => canAt(u.id, "finance.write"));
  return (
    <Drawer title={nameOf(c)} description="Extrato do crédito" onClose={onClose}>
      <Problem state={state} />
      {!s && !state.error && <Loading rows={3} />}
      {s && (
        <>
          <Balance
            rows={[
              ["Recebido", s.received],
              ["Devolvido", minus(s.returned)],
              ["Usado em doses e serviços", minus(s.recognized)],
              ...(s.receivable === "0.00" ? [] : [["Falta receber de outra venda", s.receivable] as const]),
              ["Crédito disponível", s.available, "total"],
            ]}
          />
          {company ? (
            <div className="space-y-2 rounded-xl border bg-card p-4 text-sm">
              <Problem state={titles} />
              {usable && write ? (
                <>
                  <p>
                    Esta empresa tem crédito de venda cancelada e fatura em aberto. Dá para abater uma da outra, sem
                    nova entrada no caixa.
                  </p>
                  <Button onClick={() => setOffset(true)}>Usar crédito em uma fatura</Button>
                </>
              ) : titles.data ? (
                <p className="text-muted-foreground">
                  {titles.data.credits.length
                    ? "Há crédito a devolver, mas nenhuma fatura em aberto para abater."
                    : "O crédito é usado sozinho quando as doses compradas são aplicadas."}
                </p>
              ) : null}
            </div>
          ) : (
            <p className="rounded-lg bg-info-soft px-3 py-2 text-sm">
              O crédito é usado sozinho no dia em que cada dose é aplicada. Nada precisa ser lançado de novo no caixa.
            </p>
          )}
          {s.upcoming.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">Próximos usos</h3>
              <ul className="divide-y rounded-xl border bg-card">
                {s.upcoming.map((u, i) => (
                  <li key={i} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
                    <span>
                      <span className="block font-medium">Dose da venda nº {u.sale.number}</span>
                      <span className="block text-xs text-muted-foreground">
                        crédito da venda: <Money value={u.balanceBefore} /> antes, <Money value={u.balanceAfter} />{" "}
                        depois
                      </span>
                    </span>
                    <Money value={u.amount} className="font-semibold" />
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Extrato</h3>
            <ul className="divide-y rounded-xl border bg-card">
              {[...s.entries].reverse().map((e) => (
                <li key={e.id} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
                  <span className="min-w-0">
                    <span className="block font-medium">{C.CUSTOMER_ADVANCE_EVENT_LABELS[e.event]}</span>
                    <span className="block text-xs text-muted-foreground">
                      {shortDate(e.occurredOn)} ·{" "}
                      {canAt(e.unit.id, "sales.read") ? (
                        <Link className="text-link underline" href={`/vendas/${e.sale.id}`}>
                          venda nº {e.sale.number}
                        </Link>
                      ) : (
                        `venda nº ${e.sale.number}`
                      )}{" "}
                      · {e.unit.name}
                    </span>
                  </span>
                  <span className="text-right">
                    <Money value={e.amount} signed className="block font-semibold" />
                    <span className="block text-xs text-muted-foreground">
                      saldo <Money value={e.balanceAfter} />
                    </span>
                  </span>
                </li>
              ))}
              {!s.entries.length && (
                <li className="px-3 py-2.5 text-sm text-muted-foreground">Nenhum lançamento nesta unidade.</li>
              )}
            </ul>
          </section>
        </>
      )}
      {offset && titles.data && (
        <Modal
          title="Usar crédito em uma fatura"
          description="As duas contas baixam juntas, pelo mesmo valor. Nenhum dinheiro entra ou sai."
          onClose={() => setOffset(false)}
        >
          <OffsetForm
            credits={titles.data.credits}
            invoices={titles.data.invoices}
            onDone={() => {
              setOffset(false);
              state.reload();
              titles.reload();
              onChange();
              toast.success("Crédito usado na fatura.");
            }}
          />
        </Modal>
      )}
      {!company && s && c.expired && (
        <Details title="Pacote vencido: o que fazer" open>
          <p className="text-sm">
            O crédito não vira receita sozinho. Combine com o cliente um prazo novo ou o cancelamento com devolução, na
            tela da venda.
          </p>
        </Details>
      )}
    </Drawer>
  );
}

const smaller = (a: string, b: string) => (C.moneyToCents(a) < C.moneyToCents(b) ? a : b);
function OffsetForm({
  credits,
  invoices,
  onDone,
}: {
  credits: readonly C.FinanceTitleListItem[];
  invoices: readonly C.FinanceTitleListItem[];
  onDone: () => void;
}) {
  const { finance } = useCommerce();
  const option = (t: C.FinanceTitleListItem) =>
    `${t.description}${t.dueOn ? ` · ${shortDate(t.dueOn)}` : ""} · ${C.centsToMoney(C.moneyToCents(t.openAmount)).replace(".", ",")}`;
  const find = (list: readonly C.FinanceTitleListItem[], id: string) => list.find((t) => t.id === id);
  return (
    <CommerceForm
      schema={z
        .object({ creditTitleId: z.string(), invoiceTitleId: z.string(), amount: brazilianMoneySchema() })
        .superRefine((v, ctx) => {
          const credit = find(credits, v.creditTitleId);
          const invoice = find(invoices, v.invoiceTitleId);
          if (!credit || !invoice) return;
          const amount = C.moneyToCents(v.amount);
          const message =
            amount > C.moneyToCents(credit.openAmount)
              ? "Maior que o crédito disponível."
              : amount > C.moneyToCents(invoice.openAmount)
                ? "Maior que o saldo da fatura."
                : null;
          if (message) ctx.addIssue({ code: "custom", path: ["amount"], message });
        })
        .pipe(C.CustomerCreditOffsetRequestSchema)}
      defaults={{
        creditTitleId: credits[0]!.id,
        invoiceTitleId: invoices[0]!.id,
        amount: moneyInput(smaller(credits[0]!.openAmount, invoices[0]!.openAmount)),
      }}
      label="Usar o crédito"
      onSave={async (v) => {
        await finance.offsetCredit(v);
        onDone();
      }}
    >
      <Field name="creditTitleId" label="Crédito" options={Object.fromEntries(credits.map((t) => [t.id, option(t)]))} />
      <Field
        name="invoiceTitleId"
        label="Fatura"
        options={Object.fromEntries(invoices.map((t) => [t.id, option(t)]))}
      />
      <Field name="amount" label="Valor a usar" type="money" />
      <OffsetPreview credits={credits} invoices={invoices} />
      <Notice>Se precisar desfazer, o estorno devolve as duas contas ao que eram.</Notice>
    </CommerceForm>
  );
}
function OffsetPreview({
  credits,
  invoices,
}: {
  credits: readonly C.FinanceTitleListItem[];
  invoices: readonly C.FinanceTitleListItem[];
}) {
  const { control } = useFormContext();
  const [creditId, invoiceId, typed] = useWatch({
    control,
    name: ["creditTitleId", "invoiceTitleId", "amount"],
  }) as string[];
  const credit = credits.find((t) => t.id === creditId);
  const invoice = invoices.find((t) => t.id === invoiceId);
  const amount = brazilianMoneySchema().safeParse(typed);
  if (!credit || !invoice || !amount.success) return null;
  const left = (open: string) => C.moneyToCents(open) - C.moneyToCents(amount.data);
  if (left(credit.openAmount) < 0n || left(invoice.openAmount) < 0n) return null;
  return (
    <div className="grid gap-3 sm:grid-cols-2" aria-live="polite">
      {(
        [
          ["Crédito", credit],
          ["Fatura", invoice],
        ] as const
      ).map(([label, t]) => (
        <Balance
          key={label}
          rows={[
            [`${label} antes`, t.openAmount],
            ["Usado agora", `-${amount.data}`],
            [`${label} depois`, C.centsToMoney(left(t.openAmount)), "total"],
          ]}
        />
      ))}
    </div>
  );
}
