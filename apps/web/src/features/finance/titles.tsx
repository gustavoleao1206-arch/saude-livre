"use client";
import { RecordActions } from "@/components/ds/record-actions";
import { DeleteDialog } from "@/components/ds/delete-dialog";
import { Filter, ResponsiveFinanceTable } from "@/features/finance/shared";
import Link from "next/link";
import { useCallback, useState, useMemo } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { createSuppliersData } from "@/features/suppliers/data";
import { CommerceForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import {
  CommercePage,
  useCommerce,
  useCursor,
  useLoad,
  ListState,
  LoadState,
  Section,
  Table,
  Field,
  Modal,
  Result,
  Notice,
  allPages,
  optionsFor,
  dateLabel,
  dateTime,
  Stamp,
  brazilianMoneySchema,
  moneyInput,
  formatMoney,
  SupplyError,
} from "@/features/sales/shared";
import { installmentPreview } from "./calculations";
import { SignedMoney, unitToday, withConflict } from "./shared";
import { SettlementForm, BatchResult, TitleSettlements } from "./settlements";
export function TitlesPage({
  direction,
  pendingReview = false,
  recurringId,
}: {
  direction: C.FinanceTitleDirection;
  pendingReview?: boolean;
  recurringId?: string;
}) {
  return (
    <CommercePage title={C.FINANCE_TITLE_DIRECTION_LABELS[direction]} finance permission="finance.read">
      <Titles direction={direction} pendingReview={pendingReview} recurringId={recurringId} />
    </CommercePage>
  );
}
export function useFinanceOptions() {
  const { finance, companies, session, can } = useCommerce();
  return useLoad(
    useCallback(async () => {
      const [accounts, categories, acquirers, companyRows, suppliers] = await Promise.all([
        finance.accounts({}),
        finance.categories({}),
        finance.acquirers(),
        can("companies.read") ? allPages((cursor) => companies.companies({ cursor })) : [],
        can("suppliers.read") ? allPages((cursor) => createSuppliersData(session).list({ cursor })) : [],
      ]);
      return {
        accounts: accounts.items,
        categories: categories.items,
        acquirers: acquirers.items,
        companies: companyRows,
        suppliers,
      };
    }, [finance, companies, session, can]),
  );
}
export type FinanceOptions = NonNullable<ReturnType<typeof useFinanceOptions>["data"]>;
function Titles({
  direction,
  pendingReview,
  recurringId,
}: {
  direction: C.FinanceTitleDirection;
  pendingReview: boolean;
  recurringId?: string;
}) {
  const { finance, session, canAt } = useCommerce();
  const options = useFinanceOptions();
  const [query, setQuery] = useState<C.FinanceTitleListQuery>(pendingReview || recurringId ? {} : { openOnly: "true" }),
    [reviewPending, setReviewPending] = useState(pendingReview),
    [partyKind, setPartyKind] = useState(""),
    [party, setParty] = useState(""),
    [selected, setSelected] = useState<string[]>([]),
    [action, setAction] = useState<"new" | "settle" | "received" | null>(null),
    [batch, setBatch] = useState<C.SettlementBatch | null>(null),
    [result, setResult] = useState("");
  const list = useCursor(
    useCallback(
      (cursor) =>
        finance.titles({
          ...query,
          direction,
          ...(party ? { [partyKind + "Id"]: party } : {}),
          postReviewPending: reviewPending ? "true" : undefined,
          recurringPayableId: recurringId,
          cursor,
        }),
      [finance, query, direction, party, partyKind, reviewPending, recurringId],
    ),
  );
  const change = (key: keyof C.FinanceTitleListQuery, value: string | boolean) => {
    setSelected([]);
    setQuery((q) => ({ ...q, [key]: typeof value === "boolean" ? (value ? "true" : undefined) : value || undefined }));
  };
  const selection = useMemo(() => list.items.filter((t) => selected.includes(t.id)), [list.items, selected]);
  return (
    <>
      <Result focusKey={result}>{result}</Result>
      <LoadState state={options} />
      <Section title={direction === "receivable" ? "Recebimentos previstos" : "Pagamentos previstos"}>
        <div className="flex flex-wrap gap-2">
          {canAt(session.activeUnitId, "finance.write") && (
            <>
              <Button onClick={() => setAction("new")}>Lançamento manual</Button>
              <Button variant="outline" onClick={() => setAction("received")}>
                {direction === "receivable" ? "Receita recebida" : "Despesa já paga"}
              </Button>
              <Button variant="outline" disabled={!selection.length} onClick={() => setAction("settle")}>
                Baixar selecionados ({selection.length})
              </Button>
            </>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Filter
            label="Situação do título"
            emptyLabel="Todas / todos"
            value={query.status ?? ""}
            onChange={(v) => change("status", v)}
            options={C.FINANCE_TITLE_STATUS_LABELS}
          />
          <Filter
            label="Origem"
            emptyLabel="Todas / todos"
            value={query.origin ?? ""}
            onChange={(v) => change("origin", v)}
            options={C.FINANCE_TITLE_ORIGIN_LABELS}
          />
          <Filter
            label="Unidade"
            emptyLabel="Todas / todos"
            value={query.unitId ?? ""}
            onChange={(v) => change("unitId", v)}
            options={optionsFor(session.units.filter((u) => canAt(u.id, "finance.read")))}
          />
          <Filter
            label="Vencimento de"
            type="date"
            value={query.dueFrom ?? ""}
            onChange={(v) => change("dueFrom", v)}
          />
          <Filter label="Vencimento até" type="date" value={query.dueTo ?? ""} onChange={(v) => change("dueTo", v)} />
          <Filter
            label="Tipo de contraparte"
            emptyLabel="Todas / todos"
            value={partyKind}
            onChange={(v) => {
              setPartyKind(v);
              setParty("");
              setSelected([]);
            }}
            options={{ company: "Empresa", supplier: "Fornecedor", acquirer: "Adquirente" }}
          />
          <Filter
            label="Contraparte"
            emptyLabel="Todas / todos"
            value={party}
            onChange={(v) => {
              setParty(v);
              setSelected([]);
            }}
            options={
              !partyKind
                ? {}
                : partyKind === "acquirer"
                  ? optionsFor(options.data?.acquirers ?? [])
                  : Object.fromEntries(
                      (partyKind === "supplier"
                        ? (options.data?.suppliers ?? [])
                        : (options.data?.companies ?? [])
                      ).map((p) => [p.id, p.corporateName]),
                    )
            }
          />
        </div>
        {recurringId && (
          <Link
            className="inline-flex min-h-6 items-center underline"
            href={`/financeiro/despesas-fixas/${recurringId}`}
          >
            Consultar modelo da despesa fixa
          </Link>
        )}
        <div className="flex flex-wrap gap-5">
          {direction === "payable" && (
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                checked={reviewPending}
                onChange={(e) => {
                  setReviewPending(e.target.checked);
                  setSelected([]);
                  if (e.target.checked) setQuery((q) => ({ ...q, openOnly: undefined }));
                }}
              />
              Conferência pendente
            </label>
          )}
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={!!query.openOnly} onChange={(e) => change("openOnly", e.target.checked)} />
            Só em aberto
          </label>
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={!!query.overdue} onChange={(e) => change("overdue", e.target.checked)} />
            Vencidos no dia da unidade
          </label>
        </div>
        <ResponsiveFinanceTable
          caption="Títulos financeiros"
          labels={[
            "Selecionar",
            "Vencimento",
            "Descrição",
            "Contraparte",
            "Origem",
            "Valor",
            "Baixado",
            "Saldo",
            "Situação / marcas",
            "Ações",
          ]}
        >
          {list.items.map((t) => (
            <tr key={t.id}>
              <td>
                {canAt(t.unitId, "finance.write") &&
                  !t.approvalRequired &&
                  ["open", "approved", "partially_settled"].includes(t.status) && (
                    <input
                      type="checkbox"
                      aria-label={`Selecionar ${t.description}`}
                      checked={selected.includes(t.id)}
                      onChange={(e) =>
                        setSelected((old) => (e.target.checked ? [...old, t.id] : old.filter((id) => id !== t.id)))
                      }
                    />
                  )}
              </td>
              <td>
                {t.dueOn ? dateLabel(t.dueOn) : "Sem vencimento"}
                {t.overdue && <p className="text-danger">Vencido</p>}
              </td>
              <td>
                <Link href={`/financeiro/titulos/${t.id}`} className="underline">
                  {t.description}
                </Link>
                {t.origin === "acquirer_debit" && (
                  <p>
                    Débito a compensar: <SignedMoney value={`-${t.amount}`} />
                  </p>
                )}
                {t.saleNumber && <p>Venda nº {t.saleNumber}</p>}
              </td>
              <td>{t.counterparty.name}</td>
              <td>{C.FINANCE_TITLE_ORIGIN_LABELS[t.origin]}</td>
              <td>{t.origin === "acquirer_debit" ? <SignedMoney value={`-${t.amount}`} /> : formatMoney(t.amount)}</td>
              <td>{formatMoney(t.settledAmount)}</td>
              <td>{formatMoney(t.openAmount)}</td>
              <td>
                {C.FINANCE_TITLE_STATUS_LABELS[t.status]}
                <Flags flags={t.flags} />
                <TitleFrontOne title={t} />
              </td>
              <td>
                <TitleListActions key={t.version} title={t} options={options.data} onDone={list.reload} />
              </td>
            </tr>
          ))}
        </ResponsiveFinanceTable>
        <ListState list={list} />
      </Section>
      {action && options.data && (
        <Modal
          title={
            action === "new"
              ? "Lançamento manual"
              : action === "received"
                ? direction === "receivable"
                  ? "Receita recebida"
                  : "Despesa já paga"
                : "Baixar títulos"
          }
          onClose={() => setAction(null)}
        >
          {action === "received" ? (
            <SettledTitleForm
              direction={direction}
              options={options.data}
              onDone={() => {
                setAction(null);
                setQuery({});
                list.reload();
                setResult("Título e baixa registrados.");
              }}
            />
          ) : action === "new" ? (
            <TitleForm
              direction={direction}
              options={options.data}
              onDone={() => {
                setAction(null);
                list.reload();
                setResult("Títulos lançados. Contas a pagar aguardam aprovação de outra pessoa.");
              }}
            />
          ) : (
            <SettlementForm
              titles={selection}
              options={options.data}
              onDone={(b) => {
                setAction(null);
                setBatch(b);
                setSelected([]);
                list.reload();
                setResult("Baixa registrada.");
              }}
            />
          )}
        </Modal>
      )}
      {batch && (
        <BatchResult
          batch={batch}
          onChange={(b) => {
            setBatch(b);
            list.reload();
          }}
        />
      )}
    </>
  );
}
export function Flags({ flags }: { flags: C.FinanceTitleFlag[] }) {
  return flags.length ? (
    <ul className="mt-2 space-y-1 text-xs">
      {flags.map((f) => (
        <li key={f}>{C.FINANCE_TITLE_FLAG_LABELS[f]}</li>
      ))}
    </ul>
  ) : null;
}
export function TitleSummary({ title: t }: { title: C.FinanceTitle }) {
  return (
    <div className="space-y-4">
      <p className="font-medium">{t.description}</p>
      <dl className="grid gap-3 sm:grid-cols-2">
        {[
          ["Contraparte", t.counterparty.name],
          ["Documento", t.documentNumber ?? "—"],
          ["Valor", formatMoney(t.amount)],
          ["Vencimento", t.dueOn ? dateLabel(t.dueOn) : "Sem vencimento"],
          ["Categoria", t.category?.name ?? "Não informada"],
          ["Unidade", t.unitName],
          ["Origem", C.FINANCE_TITLE_ORIGIN_LABELS[t.origin]],
          ["Conta prevista", t.expectedAccount?.name ?? "Não definida"],
          ["Baixado", formatMoney(t.settledAmount)],
          ["Saldo", formatMoney(t.openAmount)],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="break-words">{value}</dd>
          </div>
        ))}
      </dl>
      {t.origin === "intercompany" && (
        <p>
          {C.FINANCE_COUNTERPARTY_KIND_LABELS.legal_entity} ·{" "}
          <Link className="inline-flex min-h-11 items-center underline" href="/financeiro/acerto-entre-cnpjs">
            Ver o acerto
          </Link>
        </p>
      )}
      {t.origin === "acquirer_debit" && (
        <p>
          Débito a compensar: <SignedMoney value={`-${t.amount}`} />
        </p>
      )}
      {t.saleNumber && <p>Venda nº {t.saleNumber}</p>}
      {t.netAmount && (
        <p>
          Líquido do cartão: {formatMoney(t.netAmount)} · Taxa: {formatMoney(t.feeAmount ?? "0.00")}
        </p>
      )}
      <Flags flags={t.flags} />
      <TitleFrontOne title={t} />
      <dl className="space-y-2">
        {(
          [
            ["Lançado", t.created],
            ["Conferido", t.reviewed],
            ["Aprovado", t.approved],
            ["Cancelado", t.cancelled],
            ["Saldo abatido", t.writtenOff],
            ["Encargos/descontos autorizados", t.chargesAuthorization],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <dt className="font-medium">{label}</dt>
            <dd>
              {value ? (
                <>
                  <Stamp value={value} />
                  {"amount" in value && <p>{formatMoney(value.amount)}</p>}
                  {"reason" in value && <p>{value.reason}</p>}
                </>
              ) : (
                "—"
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
export function TitleDetailPage({ id }: { id: string }) {
  return (
    <CommercePage title="Detalhe do título" finance permission="finance.read">
      <TitleDetail id={id} />
    </CommercePage>
  );
}
function TitleDetail({ id }: { id: string }) {
  const { finance, canAt, network, session } = useCommerce();
  const state = useLoad(useCallback(() => finance.title(id), [finance, id]));
  const options = useFinanceOptions();
  const [action, setAction] = useState<
      "postReview" | "review" | "approve" | "notReceived" | "settle" | "key" | "writeOff" | "charges" | null
    >(null),
    [result, setResult] = useState(""),
    [batch, setBatch] = useState<C.SettlementBatch | null>(null);
  const t = state.data;
  const reload = () => {
    setAction(null);
    state.reload();
    setResult("O título mudou. Dados recarregados; confira e confirme novamente.");
  };
  const done = () => {
    setAction(null);
    state.reload();
    setResult("Operação concluída. Título atualizado.");
  };
  const other = !!t && t.created?.userId !== session.user.id && t.reviewed?.userId !== session.user.id;
  return (
    <>
      <LoadState state={state} />
      <Result focusKey={result}>{result}</Result>
      {t && (
        <>
          <Section title={C.FINANCE_TITLE_STATUS_LABELS[t.status]}>
            <TitleActions title={t} options={options.data} onDone={done} onConflict={reload} variant="detail" />
            <TitleSummary title={t} />
            {t.origin === "refund" && (
              <>
                <p>Chave PIX: {t.paymentKeyMasked ?? "Não disponível"}</p>
                {canAt(t.unitId, "finance.write") && t.paymentKeyMasked && (
                  <Button variant="outline" onClick={() => setAction("key")}>
                    Conferir chave PIX
                  </Button>
                )}
                <Notice>A devolução paga não pode ser estornada. Confira a chave e o titular antes de pagar.</Notice>
              </>
            )}
            {!other && network("finance.approve") && (
              <Notice>Você lançou, conferiu ou recebeu este registro. A aprovação cabe a outra pessoa.</Notice>
            )}
            {t.amountChangedBy?.userId === session.user.id &&
              t.approvalRequired &&
              t.status === "open" &&
              network("finance.approve") && (
                <Notice>Você alterou o valor deste título. Outra pessoa deve aprovar.</Notice>
              )}
            <div className="flex flex-wrap gap-2">
              {canAt(t.unitId, "finance.approve") &&
                t.flags.includes("paid_upfront") &&
                !t.postReviewed &&
                t.created?.userId !== session.user.id && (
                  <Button onClick={() => setAction("postReview")}>Conferir</Button>
                )}
              {canAt(t.unitId, "finance.write") && (
                <>
                  {t.status === "to_review" && <Button onClick={() => setAction("review")}>Conferir título</Button>}
                  {!t.approvalRequired && ["open", "approved", "partially_settled"].includes(t.status) && (
                    <Button onClick={() => setAction("settle")}>Baixar título</Button>
                  )}
                </>
              )}
              {network("finance.approve") &&
                ["open", "approved", "partially_settled"].includes(t.status) &&
                !["refund", "sale_credit", "acquirer_debit"].includes(t.origin) && (
                  <Button variant="outline" onClick={() => setAction("charges")}>
                    Autorizar encargos/descontos
                  </Button>
                )}
              {network("finance.approve") &&
                ["manual", "stock_receipt", "legacy"].includes(t.origin) &&
                t.status === "partially_settled" &&
                t.created?.userId !== session.user.id &&
                !t.settlements.some((l) => !l.reversed && l.recorded.userId === session.user.id) && (
                  <Button variant="outline" onClick={() => setAction("writeOff")}>
                    Abater saldo
                  </Button>
                )}
              {network("finance.approve") && (
                <>
                  {other &&
                    t.amountChangedBy?.userId !== session.user.id &&
                    t.approvalRequired &&
                    t.status === "open" && <Button onClick={() => setAction("approve")}>Aprovar pagamento</Button>}
                  {other && ["counter_pix", "counter_transfer"].includes(t.origin) && t.status === "open" && (
                    <Button variant="outline" onClick={() => setAction("notReceived")}>
                      Não recebido
                    </Button>
                  )}
                </>
              )}
            </div>
            {t.expectedAccount && (
              <Link className="inline-block underline" href={`/financeiro/contas/${t.expectedAccount.id}`}>
                Consultar extrato da conta prevista
              </Link>
            )}
          </Section>
          <div id="baixas">
            <TitleSettlements title={t} onChange={done} />
          </div>
          {action && (
            <Modal
              title={
                {
                  postReview: "Conferir despesa já paga",
                  review: "Conferir título",
                  approve: "Aprovar pagamento",
                  notReceived: "Pagamento não recebido",
                  settle: "Baixar título",
                  key: "Chave PIX da devolução",
                  writeOff: "Abater saldo",
                  charges: "Autorizar encargos/descontos",
                }[action]
              }
              onClose={() => setAction(null)}
            >
              {action === "writeOff" ? (
                <CommerceForm
                  schema={C.FinanceTitleWriteOffRequestSchema}
                  defaults={{ version: t.version, reason: "" }}
                  label="Confirmar abatimento"
                  onSave={async (v) => {
                    await withConflict(finance.writeOffTitle(id, v), reload);
                    done();
                  }}
                >
                  <Notice>
                    O saldo de {formatMoney(t.openAmount)} será encerrado sem movimentar dinheiro. As baixas deste
                    título não poderão ser estornadas.
                  </Notice>
                  <Field name="reason" label="Motivo do abatimento" type="textarea" />
                </CommerceForm>
              ) : action === "charges" ? (
                <CommerceForm
                  schema={z
                    .object({ version: z.number(), amount: brazilianMoneySchema(), reason: z.string() })
                    .transform(contractInput(C.FinanceTitleChargesAuthorizationRequestSchema))}
                  defaults={{
                    version: t.version,
                    amount: moneyInput(t.chargesAuthorization?.amount ?? "0.00"),
                    reason: "",
                  }}
                  label="Confirmar autorização"
                  onSave={async (v) => {
                    await withConflict(finance.authorizeTitleCharges(id, v), reload);
                    done();
                  }}
                >
                  <Notice>
                    {t.direction === "payable"
                      ? "O máximo autorizado cobre juros e multa."
                      : "O máximo autorizado cobre desconto e retenções; até 5 % do principal é livre."}{" "}
                    Quem autoriza não registra a baixa acima do livre.
                  </Notice>
                  <Field name="amount" label="Valor máximo autorizado" type="money" />
                  <Field name="reason" label="Motivo da autorização" type="textarea" />
                </CommerceForm>
              ) : action === "key" ? (
                <PaymentKey titleId={id} />
              ) : action === "settle" ? (
                options.data && (
                  <SettlementForm
                    titles={[t]}
                    options={options.data}
                    onDone={(b) => {
                      setBatch(b);
                      done();
                    }}
                  />
                )
              ) : (
                <CommerceForm
                  schema={
                    action === "notReceived"
                      ? C.FinanceTitleCancelRequestSchema
                      : C.FinanceVersionRequestSchema.extend({ categoryId: z.string().optional() })
                  }
                  defaults={{ version: t.version, reason: "", categoryId: t.category?.id ?? "" }}
                  onSave={async (v) => {
                    let currentVersion = t.version;
                    if (
                      action === "review" &&
                      "categoryId" in v &&
                      typeof v.categoryId === "string" &&
                      v.categoryId &&
                      v.categoryId !== t.category?.id
                    ) {
                      const updated = await withConflict(
                        finance.updateTitle(id, { version: currentVersion, categoryId: v.categoryId }),
                        reload,
                      );
                      currentVersion = updated.version;
                    }
                    const op =
                      action === "postReview"
                        ? finance.postReviewTitle(id, { version: currentVersion })
                        : action === "review"
                          ? finance.reviewTitle(id, { version: currentVersion })
                          : action === "approve"
                            ? finance.approveTitle(id, v)
                            : finance.markTitleNotReceived(id, C.FinanceTitleNotReceivedRequestSchema.parse(v));
                    await withConflict(op, reload);
                    done();
                  }}
                >
                  <TitleSummary title={t} />
                  {action === "notReceived" && (
                    <Notice>
                      O título será cancelado; o pagamento será anulado e a venda voltará a ter saldo em aberto. A
                      devolução ainda não paga, pendente ou enviada ao Financeiro, será cancelada junto com seu título a
                      pagar e sua chave PIX será apagada. Se a devolução já tiver qualquer baixa, a marcação será
                      recusada; registre a cobrança como conta a receber.
                    </Notice>
                  )}
                  {action === "review" && !t.category && (
                    <Field
                      name="categoryId"
                      label="Categoria"
                      options={optionsFor(
                        (options.data?.categories ?? []).filter(
                          (c) =>
                            c.direction === (t.direction === "receivable" ? "income" : "expense") &&
                            c.status === "active",
                        ),
                      )}
                      help="Escolha a categoria para conferir este título."
                    />
                  )}
                  {action === "notReceived" && <Field name="reason" label="Motivo" type="textarea" />}
                </CommerceForm>
              )}
            </Modal>
          )}
        </>
      )}
      {batch && (
        <BatchResult
          batch={batch}
          onChange={(b) => {
            setBatch(b);
            state.reload();
          }}
        />
      )}
    </>
  );
}
function TitleListActions({
  title,
  options,
  onDone,
}: {
  title: C.FinanceTitleListItem;
  options?: FinanceOptions;
  onDone: () => void;
}) {
  const { finance } = useCommerce();
  const [opened, setOpened] = useState(false);
  const id = title.id;
  const detail = useLoad(
    useCallback(() => (opened ? finance.title(id) : Promise.resolve(null)), [finance, id, opened]),
  );
  return (
    <>
      <TitleActions
        title={title}
        detail={detail.data ?? undefined}
        options={options}
        onOpenChange={(open) => {
          if (open) {
            setOpened(true);
            if (detail.error) detail.reload();
          }
        }}
        onDone={() => {
          detail.reload();
          onDone();
        }}
        loadError={!!detail.error}
      />
      {detail.error && <LoadState state={detail} />}
    </>
  );
}
function TitleActions({
  title,
  detail,
  options,
  onDone,
  onConflict = onDone,
  variant = "list",
  onOpenChange,
  loadError = false,
}: {
  title: C.FinanceTitleListItem;
  detail?: C.FinanceTitle;
  options?: FinanceOptions;
  onDone: () => void;
  onConflict?: () => void;
  variant?: "list" | "detail";
  onOpenChange?: (open: boolean) => void;
  loadError?: boolean;
}) {
  const { finance, canAt, network, session } = useCommerce();
  const [action, setAction] = useState<"edit" | "delete" | null>(null);
  const t = detail ?? ("settlements" in title ? (title as C.FinanceTitle) : undefined);
  const current = t ?? title;
  const originReason = !["manual", "legacy"].includes(current.origin)
    ? `Título gerado por ${C.FINANCE_TITLE_ORIGIN_LABELS[current.origin]}: altere na origem.`
    : null;
  const loading = !t
    ? loadError
      ? "Não foi possível carregar o título. Abra o menu novamente para tentar."
      : "Carregando dados do título."
    : null;
  const editReason =
    originReason ??
    (!canAt(current.unitId, "finance.write")
      ? "Sem permissão para alterar títulos nesta unidade."
      : current.status === "cancelled"
        ? "Título cancelado: não pode ser alterado."
        : current.settledAmount !== "0.00"
          ? "Título com baixa: não pode ser alterado."
          : (loading ?? (!options ? "Carregando opções do título." : null)));
  const deleteReason =
    current.settledAmount !== "0.00"
      ? "Título com baixa: estorne a baixa em Baixas."
      : (originReason ??
        (!network("finance.approve")
          ? "Sem permissão de rede para cancelar títulos."
          : !["open", "approved", "to_review"].includes(current.status)
            ? "A situação do título não permite cancelamento."
            : (loading ??
              (t?.created?.userId === session.user.id
                ? "Quem criou o título não cancela: peça a outra pessoa."
                : null))));
  const done = () => {
    setAction(null);
    onDone();
  };
  const settlement = t?.settlements.find((line) => !line.reversed);
  return (
    <>
      <RecordActions
        variant={variant}
        onOpenChange={onOpenChange}
        label={current.description}
        items={
          current.origin === "intercompany"
            ? []
            : [
                { key: "edit", label: "Alterar", disabledReason: editReason, onSelect: () => setAction("edit") },
                {
                  key: "delete",
                  label: "Excluir",
                  tone: "danger",
                  disabledReason: deleteReason,
                  onSelect: () => setAction("delete"),
                },
              ]
        }
      />
      {current.settledAmount !== "0.00" && (
        <Link
          className="inline-flex min-h-11 items-center underline"
          href={settlement ? `/financeiro/baixas/${settlement.batchId}` : `/financeiro/titulos/${current.id}#baixas`}
        >
          Ver baixa
        </Link>
      )}
      {action === "edit" && t && options && (
        <Modal title="Alterar título" onClose={() => setAction(null)}>
          <TitleForm
            title={t}
            direction={t.direction}
            options={options}
            onDone={done}
            onConflict={() => {
              setAction(null);
              onConflict();
            }}
          />
        </Modal>
      )}
      {action === "delete" && t && (
        <DeleteDialog
          effect="cancel"
          recordName="este título"
          description="O título será cancelado com o motivo e continua no histórico. Nenhuma baixa será lançada."
          reason={{ kind: "text" }}
          onClose={() => setAction(null)}
          onConfirm={async (reason) => {
            await finance.cancelTitle(t.id, { version: t.version, reason });
            onDone();
          }}
        />
      )}
    </>
  );
}

function PaymentKey({ titleId }: { titleId: string }) {
  const { finance } = useCommerce();
  const [key, setKey] = useState<C.FinanceTitlePaymentKey | null>(null),
    [error, setError] = useState<unknown>(),
    [busy, setBusy] = useState(false);
  return (
    <div className="space-y-4">
      <Notice>
        A leitura da chave fica registrada. Confira o titular antes de pagar. Ao esconder ou fechar, a chave sai da
        tela.
      </Notice>
      <SupplyError error={error} />
      {key ? (
        <>
          <p className="break-all">{key.pixKey}</p>
          <p>Titular: {key.holderName}</p>
          <Button onClick={() => setKey(null)}>Esconder chave</Button>
        </>
      ) : (
        <Button
          loading={busy}
          onClick={async () => {
            setBusy(true);
            setError(undefined);
            try {
              setKey(await finance.revealPaymentKey(titleId));
            } catch (e) {
              setError(e);
            } finally {
              setBusy(false);
            }
          }}
        >
          Mostrar chave
        </Button>
      )}
    </div>
  );
}
const manualSchema = z
  .object({
    direction: C.FinanceTitleDirectionSchema,
    unitId: z.string(),
    counterparty: C.FinanceManualCounterpartySchema,
    categoryId: z.string(),
    description: z.string(),
    documentNumber: z.string().nullable(),
    dueOn: z.string(),
    amount: brazilianMoneySchema(),
    installments: z.number(),
    expectedAccountId: z
      .string()
      .nullable()
      .transform((v) => v || null),
  })
  .transform(contractInput(C.FinanceTitleCreateRequestSchema));
const editSchema = z
  .object({
    version: z.number(),
    description: z.string(),
    documentNumber: z.string().nullable(),
    categoryId: z.string().transform((v) => v || undefined),
    dueOn: z.string().transform((v) => v || undefined),
    expectedAccountId: z
      .string()
      .nullable()
      .transform((v) => v || null),
    amount: brazilianMoneySchema(),
  })
  .transform(contractInput(C.FinanceTitleUpdateRequestSchema));
function TitleForm({
  direction,
  options,
  title,
  onDone,
  onConflict = () => {},
}: {
  direction: C.FinanceTitleDirection;
  options: FinanceOptions;
  title?: C.FinanceTitle;
  onDone: () => void;
  onConflict?: () => void;
}) {
  const { finance, session, unitId, timezone, canAt } = useCommerce();
  return (
    <CommerceForm
      schema={title ? editSchema : manualSchema}
      defaults={
        title
          ? {
              ...title,
              categoryId: title.category?.id ?? "",
              documentNumber: title.documentNumber ?? "",
              dueOn: title.dueOn ?? "",
              amount: moneyInput(title.amount),
              expectedAccountId: title.expectedAccount?.id ?? "",
            }
          : {
              direction,
              unitId,
              counterparty: { kind: "other", name: "", companyId: "", supplierId: "" },
              categoryId: "",
              description: "",
              documentNumber: "",
              dueOn: unitToday(timezone),
              amount: "0,00",
              installments: 1,
              expectedAccountId: "",
            }
      }
      label={title ? "Salvar título" : "Lançar títulos"}
      onSave={async (v) => {
        if (title)
          await withConflict(finance.updateTitle(title.id, C.FinanceTitleUpdateRequestSchema.parse(v)), onConflict);
        else await finance.createTitle(C.FinanceTitleCreateRequestSchema.parse(v));
        onDone();
      }}
    >
      {!title && (
        <>
          <p>{C.FINANCE_TITLE_DIRECTION_LABELS[direction]}</p>
          <Field
            name="unitId"
            label="Unidade do título"
            options={optionsFor(session.units.filter((u) => canAt(u.id, "finance.write")))}
          />
          <CounterpartyFields options={options} />
        </>
      )}
      <Field name="description" label="Descrição" />
      <Field name="documentNumber" label="Documento" />
      <Field
        name="categoryId"
        label="Categoria"
        options={optionsFor(
          options.categories.filter(
            (c) => c.status === "active" && c.direction === (direction === "receivable" ? "income" : "expense"),
          ),
        )}
      />
      <Field name="dueOn" label="Vencimento" type="date" />
      <Field
        name="amount"
        label="Valor"
        type="money"
        readOnly={!!title && title.status !== "to_review"}
        help={title && title.status !== "to_review" ? "O valor só muda enquanto o título está a conferir." : undefined}
      />
      <ExpectedAccount options={options} />
      {!title && (
        <>
          <Field name="installments" label="Parcelas (1 a 60)" type="number" />
          <InstallmentsPreview />
        </>
      )}
    </CommerceForm>
  );
}
export function CounterpartyFields({ options }: { options: FinanceOptions }) {
  const { control } = useFormContext();
  const kind = useWatch({ control, name: "counterparty.kind" });
  return (
    <>
      <Field
        name="counterparty.kind"
        label="Tipo de contraparte"
        options={{ company: "Empresa", supplier: "Fornecedor", other: "Outra (texto)" }}
      />
      {kind === "other" ? (
        <Field name="counterparty.name" label="Nome da contraparte" />
      ) : (
        <Field
          name={`counterparty.${kind}Id`}
          label={kind === "company" ? "Empresa" : "Fornecedor"}
          options={Object.fromEntries(
            (kind === "company" ? options.companies : options.suppliers)
              .filter((c) => c.status === "active")
              .map((c) => [c.id, c.corporateName]),
          )}
        />
      )}
    </>
  );
}
export function ExpectedAccount({
  options,
  name = "expectedAccountId",
  label = "Conta prevista (opcional)",
}: {
  options: FinanceOptions;
  name?: string;
  label?: string;
}) {
  const { control } = useFormContext();
  const id = useWatch({ control, name: "unitId" });
  const { session } = useCommerce();
  const entity = session.units.find((u) => u.id === id)?.legalEntityId;
  return (
    <Field
      name={name}
      label={label}
      options={optionsFor(
        options.accounts.filter(
          (a) =>
            a.status === "active" &&
            ["bank", "safe"].includes(a.kind) &&
            a.legalEntityId === entity &&
            (!a.unitId || a.unitId === id),
        ),
      )}
    />
  );
}
function InstallmentsPreview() {
  const { control } = useFormContext();
  const amount = useWatch({ control, name: "amount" }),
    count = useWatch({ control, name: "installments" }),
    date = useWatch({ control, name: "dueOn" });
  const parsed = brazilianMoneySchema().safeParse(amount);
  if (
    !parsed.success ||
    !C.IsoDateSchema.safeParse(date).success ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 60
  )
    return null;
  const rows = installmentPreview(parsed.data, count, date);
  return (
    <Table caption="Prévia das parcelas: centavos restantes na primeira" labels={["Parcela", "Vencimento", "Valor"]}>
      {rows.map((r) => (
        <tr key={r.installment}>
          <td>{r.installment}</td>
          <td>{dateLabel(r.dueOn)}</td>
          <td>{formatMoney(r.amount)}</td>
        </tr>
      ))}
    </Table>
  );
}

export function TitleFrontOne({ title: t }: { title: C.FinanceTitleListItem }) {
  const { session, timezone: activeTimezone } = useCommerce();
  const timezone = session.units.find((u) => u.id === t.unitId)?.timezone ?? activeTimezone;
  return (
    <div className="space-y-2 text-sm">
      {t.flags.includes("paid_upfront") &&
        (t.postReviewed ? (
          <p>
            Conferido por {t.postReviewed.name} em {dateTime(t.postReviewed.at, timezone)}
          </p>
        ) : (
          <p className="font-medium">Conferência posterior pendente</p>
        ))}
      {t.recurringPayableId && (
        <Link
          className="inline-flex min-h-6 items-center underline"
          href={`/financeiro/despesas-fixas/${t.recurringPayableId}`}
        >
          Despesa fixa
        </Link>
      )}
    </div>
  );
}
export function incomeCategoriesWithoutSales(categories: C.FinanceCategory[]) {
  const blocked = new Set(
    categories.filter((c) => C.SALE_INCOME_CATEGORY_KEYS.some((k) => k === c.systemKey)).map((c) => c.id),
  );
  let changed = true;
  while (changed) {
    changed = false;
    for (const c of categories)
      if (c.parentId && blocked.has(c.parentId) && !blocked.has(c.id)) {
        blocked.add(c.id);
        changed = true;
      }
  }
  return categories.filter((c) => c.status === "active" && c.direction === "income" && !blocked.has(c.id));
}
function SettledTitleForm({
  direction,
  options,
  onDone,
}: {
  direction: C.FinanceTitleDirection;
  options: FinanceOptions;
  onDone: () => void;
}) {
  const { finance, session, unitId, canAt } = useCommerce();
  const received = direction === "receivable";
  return (
    <CommerceForm
      schema={z
        .object({
          unitId: z.string(),
          counterparty: C.FinanceManualCounterpartySchema,
          categoryId: z.string(),
          documentNumber: z.string(),
          description: z.string(),
          amount: brazilianMoneySchema(),
          accountId: z.string(),
          settledOn: z.string(),
        })
        .transform(contractInput(C.FinanceTitleSettledCreateRequestSchema))
        .refine(
          (v) => v.settledOn <= unitToday(session.units.find((u) => u.id === v.unitId)?.timezone ?? "America/Maceio"),
          { path: ["settledOn"], message: "A data não pode ser futura." },
        )}
      defaults={{
        unitId,
        counterparty: { kind: "other", name: "" },
        categoryId: "",
        documentNumber: "",
        description: "",
        amount: "",
        accountId: "",
        settledOn: unitToday(session.units.find((u) => u.id === unitId)?.timezone ?? "America/Maceio"),
      }}
      label={received ? "Registrar receita recebida" : "Registrar despesa já paga"}
      onSave={async (v) => {
        await finance[received ? "createReceivedTitle" : "createPaidTitle"](v);
        onDone();
      }}
    >
      <Notice>
        {received
          ? "Lança o título e a baixa juntos, para o dinheiro que já entrou."
          : "Para débito automático ou boleto já pago. Outra pessoa confere depois."}
      </Notice>
      <Field
        name="unitId"
        label="Unidade do título"
        options={optionsFor(session.units.filter((u) => canAt(u.id, "finance.write")))}
      />
      <CounterpartyFields options={options} />
      <Field
        name="categoryId"
        label="Categoria"
        options={optionsFor(
          received
            ? incomeCategoriesWithoutSales(options.categories)
            : options.categories.filter((c) => c.direction === "expense" && c.status === "active"),
        )}
      />
      <Field name="documentNumber" label="Documento" />
      <Field name="description" label="Descrição" />
      <Field name="amount" label="Valor" type="money" />
      <ExpectedAccount
        options={options}
        name="accountId"
        label={received ? "Conta que recebeu" : "Conta de onde saiu"}
      />
      <Field
        name="settledOn"
        label={received ? "Data do recebimento" : "Data do pagamento"}
        type="date"
        help="Até hoje, no dia da unidade escolhida."
      />
    </CommerceForm>
  );
}
