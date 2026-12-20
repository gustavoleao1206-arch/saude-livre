"use client";
import { RecordActions } from "@/components/ds/record-actions";
import { DeleteDialog } from "@/components/ds/delete-dialog";
import { Filter, ResponsiveFinanceTable } from "@/features/finance/shared";
import Link from "next/link";
import { useCallback, useState, useMemo, useId, useRef, useEffect, type ComponentProps } from "react";
import { useFormContext, useWatch, useController, type FieldValues } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Input } from "@/components/ui/input";
import { DocumentReader, DocumentWarnings } from "./document-reader";
import { matchSupplier } from "./document-reading-data";
import { PaymentOnlyForm, paymentOnly } from "./title-payment";
import { withholdingDefaults, WithholdingFields, withholdingFieldsSchema, withholdingText } from "./withholdings";
import { Button } from "@/components/ui/button";
import { createSuppliersData } from "@/features/suppliers/data";
import { SupplierForm } from "@/features/suppliers/suppliers";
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
import { CompetenceField, competenceLabel, LateTitleForm, lateTitleEditable } from "./title-competence";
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
              {direction === "payable" && (
                <DocumentTitleFlow
                  key={session.activeUnitId}
                  options={options.data}
                  onDone={() => {
                    list.reload();
                    options.reload();
                  }}
                />
              )}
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
  const { network } = useCommerce();
  const withheld = C.moneyToCents(t.withholdingAmount) > 0n;
  return (
    <div className="space-y-4">
      <p className="font-medium">{t.description}</p>
      <dl className="grid gap-3 sm:grid-cols-2">
        {[
          ["Contraparte", t.counterparty.name],
          ["Documento", t.documentNumber ?? "—"],
          [withheld ? "Valor bruto" : "Valor", formatMoney(t.amount)],
          ...(withheld
            ? [
                ["Retenções previstas", formatMoney(t.withholdingAmount)],
                [
                  "Líquido do fornecedor",
                  formatMoney(C.centsToMoney(C.moneyToCents(t.amount) - C.moneyToCents(t.withholdingAmount))),
                ],
              ]
            : []),
          ["Vencimento", t.dueOn ? dateLabel(t.dueOn) : "Sem vencimento"],
          ["Competência", competenceLabel(t.competence)],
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
      {t.withholdings && (
        <p>
          {t.withholdings.source === "contract" ? "O contrato sugere reter na próxima baixa" : "Falta reter"}:{" "}
          {withholdingText(t.withholdings.items)}.
        </p>
      )}
      {t.origin === "tax_assessment" && network("fiscal.assessment.read") && (
        <Link className="inline-flex min-h-11 items-center underline" href="/fiscal/apuracao">
          Abrir a apuração de CBS e IBS
        </Link>
      )}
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
      {t.note && <NoteLink unitId={t.unitId} note={t.note} />}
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
/** De volta à nota que virou esta conta (ADR-0054 §13): a de serviço é da rede, e a de produto, da unidade. */
function NoteLink({ unitId, note }: { unitId: string; note: NonNullable<C.FinanceTitle["note"]> }) {
  const { canAt, network } = useCommerce();
  const service = note.kind === "service";
  if (!(service ? network("fiscal.read") : canAt(unitId, "fiscal.read"))) return null;
  return (
    <Link
      className="inline-flex min-h-11 items-center underline"
      href={`/fiscal/${service ? "emitidas-e-recebidas" : "entradas"}/${note.id}`}
    >
      Abrir a nota fiscal
    </Link>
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
      "postReview" | "review" | "approve" | "notReceived" | "settle" | "key" | "writeOff" | "charges" | "late" | null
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
  // A nota de serviço não traz o vencimento, e sem ele a conta nunca apareceria como vencida.
  const needsDue = action === "review" && t?.origin === "received_note" && !t.dueOn;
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
            {t.paymentCode && <PaymentCodeDetail code={t.paymentCode} />}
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
                  {lateTitleEditable(t) && (
                    <Button variant="outline" onClick={() => setAction("late")}>
                      {t.documentNumber ? "Mudar a competência" : "Informar documento ou competência"}
                    </Button>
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
                ["manual", "stock_receipt", "legacy", "received_note"].includes(t.origin) &&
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
                  late: t.documentNumber ? "Mudar a competência" : "Informar documento ou competência",
                }[action]
              }
              onClose={() => setAction(null)}
            >
              {action === "late" ? (
                <LateTitleForm
                  title={t}
                  onSave={async (changes) => {
                    await withConflict(finance.updateTitle(id, { version: t.version, ...changes }), reload);
                    done();
                  }}
                />
              ) : action === "writeOff" ? (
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
                      : C.FinanceVersionRequestSchema.extend({
                          categoryId: z.string().optional(),
                          dueOn: needsDue
                            ? z.string().min(1, "Informe o vencimento").pipe(C.IsoDateSchema)
                            : z.string().optional(),
                        })
                  }
                  defaults={{ version: t.version, reason: "", categoryId: t.category?.id ?? "", dueOn: "" }}
                  onSave={async (v) => {
                    let currentVersion = t.version;
                    const filled = v as { categoryId?: string; dueOn?: string };
                    const changes = {
                      ...(filled.categoryId && filled.categoryId !== t.category?.id
                        ? { categoryId: filled.categoryId }
                        : {}),
                      ...(needsDue && filled.dueOn ? { dueOn: filled.dueOn } : {}),
                    };
                    if (action === "review" && Object.keys(changes).length) {
                      const updated = await withConflict(
                        finance.updateTitle(id, { version: currentVersion, ...changes }),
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
                  {needsDue && (
                    <Field
                      name="dueOn"
                      label="Vencimento"
                      type="date"
                      help="A nota não traz o vencimento. Confira no boleto ou no contrato."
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
  const originReason = !C.FINANCE_TITLE_CANCELLABLE_ORIGINS.some((origin) => origin === current.origin)
    ? `Título gerado por ${C.FINANCE_TITLE_ORIGIN_LABELS[current.origin]}: altere na origem.`
    : null;
  const loading = !t
    ? loadError
      ? "Não foi possível carregar o título. Abra o menu novamente para tentar."
      : "Carregando dados do título."
    : null;
  const payment = paymentOnly(current);
  const editReason =
    (payment ? null : originReason) ??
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
  const conflict = () => {
    setAction(null);
    onConflict();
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
          {payment ? (
            <PaymentOnlyForm
              title={t}
              accounts={options.accounts}
              onSave={async (changes) => {
                await withConflict(finance.updateTitle(t.id, changes), conflict);
                done();
              }}
            />
          ) : (
            <TitleForm title={t} direction={t.direction} options={options} onDone={done} onConflict={conflict} />
          )}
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
    paymentCode: z
      .string()
      .nullable()
      .transform((v) => v?.trim() || null),
    documentNumber: z.string().nullable(),
    dueOn: z.string(),
    amount: brazilianMoneySchema(),
    installments: z.number(),
    competence: z.string().transform((v) => v || null),
    expectedAccountId: z
      .string()
      .nullable()
      .transform((v) => v || null),
    withholdings: withholdingFieldsSchema,
  })
  .transform((v) => ({ ...v, paymentCode: v.installments > 1 ? null : v.paymentCode }))
  .transform(contractInput(C.FinanceTitleCreateRequestSchema));
const editSchema = z
  .object({
    version: z.number(),
    description: z.string(),
    paymentCode: z
      .string()
      .nullable()
      .transform((v) => v?.trim() || null),
    documentNumber: z.string().nullable(),
    categoryId: z.string().transform((v) => v || undefined),
    dueOn: z.string().transform((v) => v || undefined),
    expectedAccountId: z
      .string()
      .nullable()
      .transform((v) => v || null),
    amount: brazilianMoneySchema(),
    competence: z.string().transform((v) => v || undefined),
    withholdings: withholdingFieldsSchema,
  })
  .transform(contractInput(C.FinanceTitleUpdateRequestSchema));
export function TitleForm({
  direction,
  options: initialOptions,
  title,
  draft: initialDraft,
  defaultUnitId,
  onDone,
  onConflict = () => {},
}: {
  direction: C.FinanceTitleDirection;
  options: FinanceOptions;
  title?: C.FinanceTitle;
  draft?: C.FinanceTitleDocumentDraft;
  defaultUnitId?: string;
  onDone: () => void;
  onConflict?: () => void;
}) {
  const { finance, session, unitId, timezone, canAt } = useCommerce();
  const [registeringSupplier, setRegisteringSupplier] = useState(false);
  const [values, setValues] = useState<FieldValues>();
  const [savedSupplier, setSavedSupplier] = useState<C.Supplier>();
  const step = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (values) {
      step.current
        ?.querySelector<HTMLInputElement>(registeringSupplier ? 'input[name="cnpj"]' : 'input[name="description"]')
        ?.focus();
    }
  }, [registeringSupplier, values]);
  const draft =
    savedSupplier && initialDraft?.supplier
      ? {
          ...initialDraft,
          supplier: { ...initialDraft.supplier, supplierId: savedSupplier.id },
          reading: {
            ...initialDraft.reading,
            warnings: initialDraft.reading.warnings.filter((warning) => warning !== "supplier_not_registered"),
          },
        }
      : initialDraft;
  const options = savedSupplier
    ? {
        ...initialOptions,
        suppliers: [...initialOptions.suppliers.filter((s) => s.id !== savedSupplier.id), savedSupplier],
      }
    : initialOptions;
  // A retenção se prevê antes da aprovação: quem aprova vê o bruto e o líquido (ADR-0057 §5).
  const canWithhold = direction === "payable" && (!title || ["to_review", "open"].includes(title.status));
  const filled = (field: C.FinanceDraftField) => !!draft?.filled.includes(field);
  const category = options.categories.find(
    (c) => c.id === draft?.categoryId && c.status === "active" && c.direction === "expense",
  );
  if (registeringSupplier) {
    return (
      <div ref={step} className="space-y-5">
        <h3 className="font-semibold">Cadastrar fornecedor</h3>
        <SupplierForm
          initialCnpj={draft?.supplier?.cnpj ?? ""}
          onSaved={(saved) => {
            if (!saved) return;
            setSavedSupplier(saved);
            setValues((current) => ({ ...current, counterparty: { kind: "supplier", supplierId: saved.id } }));
            setRegisteringSupplier(false);
          }}
          onReload={() => setRegisteringSupplier(false)}
        />
        <Button type="button" variant="outline" onClick={() => setRegisteringSupplier(false)}>
          Voltar ao lançamento
        </Button>
      </div>
    );
  }
  return (
    <div ref={step}>
      <CommerceForm
        schema={title ? editSchema : manualSchema}
        defaults={
          values ??
          (title
            ? {
                ...title,
                categoryId: title.category?.id ?? "",
                documentNumber: title.documentNumber ?? "",
                dueOn: draft?.dueOn ?? title.dueOn ?? "",
                paymentCode: C.formatDigitableLine(draft?.paymentCode ?? title.paymentCode ?? ""),
                amount: moneyInput(title.status === "to_review" ? (draft?.amount ?? title.amount) : title.amount),
                withholdings: withholdingDefaults(title.withholdings?.items),
                expectedAccountId: title.expectedAccount?.id ?? "",
              }
            : {
                direction,
                unitId: defaultUnitId ?? unitId,
                counterparty: draft?.supplier?.supplierId
                  ? { kind: "supplier", supplierId: draft.supplier.supplierId }
                  : { kind: "other", name: draft?.supplier?.name ?? "" },
                categoryId: category?.id ?? "",
                description: draft?.description ?? "",
                documentNumber: draft?.documentNumber ?? "",
                paymentCode: C.formatDigitableLine(draft?.paymentCode ?? ""),
                dueOn: draft ? (draft.dueOn ?? "") : unitToday(timezone),
                amount: draft?.amount ? moneyInput(draft.amount) : "0,00",
                installments: 1,
                competence: "",
                expectedAccountId: "",
                withholdings: withholdingDefaults(),
              })
        }
        label={title ? "Salvar título" : "Lançar títulos"}
        onSave={async (v) => {
          if (title) {
            const { amount, paymentCode, withholdings, ...editable } = C.FinanceTitleUpdateRequestSchema.parse(v);
            await withConflict(
              finance.updateTitle(title.id, {
                ...editable,
                ...(title.status === "to_review" ? { amount } : {}),
                ...(canWithhold ? { withholdings } : {}),
                ...(direction === "payable" ? { paymentCode } : {}),
              }),
              onConflict,
            );
          } else await finance.createTitle(C.FinanceTitleCreateRequestSchema.parse(v));
          onDone();
        }}
      >
        {savedSupplier && (
          <p role="status" className="text-sm text-success">
            Fornecedor cadastrado.
          </p>
        )}
        {draft && <DocumentWarnings draft={draft} />}
        {draft?.supplier && !title && !draft.supplier.supplierId && (
          <div className="space-y-2 break-words text-sm">
            <p>
              {draft.supplier.name}
              {draft.supplier.cnpj && ` · ${C.formatCnpj(draft.supplier.cnpj)}`}
            </p>
            {draft.supplier.cnpj &&
              C.CnpjSchema.safeParse(draft.supplier.cnpj).success &&
              session.networkPermissions.includes("suppliers.manage") && (
                <RegisterDocumentSupplier
                  onRegister={(current) => {
                    setValues(current);
                    setRegisteringSupplier(true);
                  }}
                />
              )}
          </div>
        )}
        {!title && (
          <>
            <p>{C.FINANCE_TITLE_DIRECTION_LABELS[direction]}</p>
            <Field
              name="unitId"
              label="Unidade do título"
              options={optionsFor(session.units.filter((u) => canAt(u.id, "finance.write")))}
            />
            <CounterpartyFields options={options} documentRead={filled("supplier")} />
          </>
        )}
        <ReadField name="description" label="Descrição" read={filled("description") && !title} />
        <ReadField name="documentNumber" label="Documento" read={filled("documentNumber") && !title} />
        <ReadField
          read={filled("categoryId") && !!category && !title}
          name="categoryId"
          label="Categoria"
          options={optionsFor(
            options.categories.filter(
              (c) => c.status === "active" && c.direction === (direction === "receivable" ? "income" : "expense"),
            ),
          )}
        />
        <ReadField name="dueOn" label="Vencimento" type="date" read={filled("dueOn")} />
        <CompetenceField
          help={
            title
              ? "O mês em que a conta entra no resultado."
              : "O mês em que a conta entra no resultado. Em branco, vale o mês de hoje."
          }
        />
        <ReadField
          read={filled("amount") && (!title || title.status === "to_review")}
          name="amount"
          label="Valor"
          type="money"
          readOnly={!!title && title.status !== "to_review"}
          help={
            title && title.status !== "to_review" ? "O valor só muda enquanto o título está a conferir." : undefined
          }
        />
        {direction === "payable" && (
          <PaymentCodeField
            editing={!!title}
            read={filled("paymentCode")}
            amountEditable={!title || title.status === "to_review"}
          />
        )}
        {canWithhold && (
          <WithholdingFields
            name="withholdings"
            open={!!title?.withholdings}
            help={`O que a empresa desconta do fornecedor e recolhe no nome dele. O valor da conta continua o bruto.${title ? "" : " Com parcelas, informe em cada conta depois de lançar."}`}
          />
        )}
        <ExpectedAccount options={options} />
        {!title && (
          <>
            <Field name="installments" label="Parcelas (1 a 60)" type="number" />
            <InstallmentsPreview />
          </>
        )}
      </CommerceForm>
    </div>
  );
}
function RegisterDocumentSupplier({ onRegister }: { onRegister: (values: FieldValues) => void }) {
  const { getValues } = useFormContext();
  return (
    <Button type="button" variant="outline" onClick={() => onRegister(getValues())}>
      Cadastrar este fornecedor
    </Button>
  );
}
export function CounterpartyFields({
  options,
  documentRead = false,
}: {
  options: FinanceOptions;
  documentRead?: boolean;
}) {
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
        <ReadField name="counterparty.name" label="Nome da contraparte" read={documentRead} />
      ) : (
        <ReadField
          read={documentRead}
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
          competence: z.string().transform((v) => v || null),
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
        competence: "",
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
      <CompetenceField
        help={`O mês em que a conta entra no resultado. Em branco, vale o mês do ${received ? "recebimento" : "pagamento"}.`}
      />
    </CommerceForm>
  );
}

/** O mesmo formulário atende a leitura nos pagamentos e no detalhe da despesa fixa. */
export function DocumentTitleFlow({
  options,
  onDone,
  label,
  unitId,
}: {
  options?: FinanceOptions;
  onDone: () => void;
  label?: string;
  unitId?: string;
}) {
  const { finance, canAt } = useCommerce();
  const [draft, setDraft] = useState<C.FinanceTitleDocumentDraft>();
  const [mode, setMode] = useState<"choice" | "new" | "edit">();
  const [title, setTitle] = useState<C.FinanceTitle>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>();
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  const close = () => {
    request.current++;
    setLoading(false);
    setMode(undefined);
    setDraft(undefined);
    setTitle(undefined);
    setError(undefined);
  };
  const match = draft?.recurringMatch;
  return (
    <>
      <DocumentReader
        label={label}
        unitId={unitId}
        disabled={!options}
        onManual={() => {
          setDraft(undefined);
          setMode("new");
        }}
        onRead={(value) => {
          if (!options) return;
          const matched = matchSupplier(value, options.suppliers);
          setDraft(matched);
          setTitle(undefined);
          setError(undefined);
          setMode(matched.recurringMatch?.title ? "choice" : "new");
        }}
      />
      {mode && options && (
        <Modal title={mode === "edit" ? "Atualizar conta do mês" : "Conferir lançamento"} onClose={close}>
          {match && (
            <div className="space-y-3">
              <p>Esta conta é da despesa fixa &quot;{match.description}&quot;.</p>
              {!match.title && <p>A conta deste mês ainda não foi gerada.</p>}
              {mode === "choice" && match.title && (
                <>
                  <Button
                    className="h-auto min-h-10 whitespace-normal text-left"
                    disabled={loading}
                    loading={loading}
                    onClick={async () => {
                      const token = ++request.current;
                      setLoading(true);
                      setError(undefined);
                      try {
                        const current = await finance.title(match.title!.id);
                        if (token !== request.current) return;
                        if (!canAt(current.unitId, "finance.write")) throw new Error("permission");
                        setTitle(current);
                        setMode("edit");
                      } catch (e) {
                        if (token === request.current) setError(e);
                      } finally {
                        if (token === request.current) setLoading(false);
                      }
                    }}
                  >
                    Atualizar a conta de{" "}
                    {new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }).format(
                      new Date(`${match.title.dueOn}T12:00:00Z`),
                    )}
                  </Button>
                  <SupplyError error={error} />
                </>
              )}
              {mode !== "new" && (
                <Button
                  variant="outline"
                  disabled={loading}
                  onClick={() => {
                    setTitle(undefined);
                    setMode("new");
                  }}
                >
                  Lançar como conta avulsa
                </Button>
              )}
            </div>
          )}
          {mode === "choice" && draft && <DocumentWarnings draft={draft} />}
          {mode !== "choice" && (
            <TitleForm
              key={mode}
              direction="payable"
              options={options}
              title={title}
              draft={draft}
              defaultUnitId={unitId}
              onDone={() => {
                close();
                onDone();
              }}
              onConflict={close}
            />
          )}
        </Modal>
      )}
    </>
  );
}

function ReadField({ read, ...props }: ComponentProps<typeof Field> & { read: boolean }) {
  return read ? <MarkedReadField {...props} /> : <Field {...props} />;
}
function MarkedReadField({ name, label, options, type = "text", readOnly, help }: ComponentProps<typeof Field>) {
  const { control } = useFormContext();
  const { field, fieldState } = useController({ control, name });
  const id = useId();
  const a11y = {
    id,
    "aria-invalid": !!fieldState.error,
    "aria-describedby": `${id}-help${fieldState.error ? ` ${id}-error` : ""}`,
  };
  return (
    <div className="min-w-0 space-y-2">
      <label htmlFor={id} className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
        {label}
        <small className="font-normal text-muted-foreground">lido do documento</small>
      </label>
      {options ? (
        <select
          {...field}
          {...a11y}
          value={String(field.value ?? "")}
          className="h-11 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
        >
          <option value="">Selecione</option>
          {Object.entries(options).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
      ) : (
        <Input
          {...field}
          {...a11y}
          value={String(field.value ?? "")}
          type={type === "money" ? "text" : type}
          inputMode={type === "money" ? "decimal" : undefined}
          readOnly={readOnly}
        />
      )}
      <p id={`${id}-help`} className="text-sm text-muted-foreground">
        {help ?? (type === "money" ? "Informe em reais, no formato 1.234,50." : "Confira o dado lido.")}
      </p>
      {fieldState.error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger">
          {fieldState.error.message}
        </p>
      )}
    </div>
  );
}

function PaymentCodeField({
  editing,
  read,
  amountEditable,
}: {
  editing: boolean;
  read: boolean;
  amountEditable: boolean;
}) {
  const { control, getValues, setValue, setError, clearErrors } = useFormContext();
  const { timezone } = useCommerce();
  const count = useWatch({ control, name: "installments" });
  const { field, fieldState } = useController({ control, name: "paymentCode" });
  const id = useId();
  const disabled = !editing && count > 1;
  useEffect(() => {
    if (disabled) clearErrors("paymentCode");
  }, [disabled, clearErrors]);
  return (
    <div className="min-w-0 space-y-2">
      <label htmlFor={id} className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
        Código de pagamento
        {read && <small className="font-normal text-muted-foreground">lido do documento</small>}
      </label>
      <Input
        {...field}
        id={id}
        value={disabled ? "" : String(field.value ?? "")}
        disabled={disabled}
        inputMode="numeric"
        aria-invalid={!!fieldState.error}
        aria-describedby={`${id}-help${fieldState.error ? ` ${id}-error` : ""}`}
        onChange={(event) => {
          const value = event.target.value;
          field.onChange(value);
          if (!value.trim()) {
            clearErrors("paymentCode");
            return;
          }
          const parsed = C.parsePaymentCode(value, unitToday(timezone));
          if (!parsed.ok) {
            const validation = C.PaymentCodeInputSchema.safeParse(value);
            if (!validation.success) setError("paymentCode", { message: validation.error.issues[0]?.message });
            return;
          }
          clearErrors("paymentCode");
          field.onChange(C.formatDigitableLine(parsed.digitableLine));
          const amount = getValues("amount");
          if (
            amountEditable &&
            parsed.amount &&
            (!amount ||
              (brazilianMoneySchema().safeParse(amount).success && Number(brazilianMoneySchema().parse(amount)) === 0))
          )
            setValue("amount", moneyInput(parsed.amount), { shouldDirty: true });
          if (parsed.dueOn && !getValues("dueOn")) setValue("dueOn", parsed.dueOn, { shouldDirty: true });
        }}
      />
      <p id={`${id}-help`} className="text-sm text-muted-foreground">
        {disabled
          ? "Com parcelas, lance o código de cada boleto na parcela dele."
          : "Opcional. Cole ou digite o código do boleto ou da conta."}
      </p>
      {fieldState.error && !disabled && (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger">
          {fieldState.error.message}
        </p>
      )}
    </div>
  );
}

function PaymentCodeDetail({ code }: { code: string }) {
  const [message, setMessage] = useState("");
  return (
    <div className="min-w-0 space-y-2">
      <h3 className="text-sm font-medium">Código de pagamento</h3>
      <p className="break-all font-mono text-sm">{C.formatDigitableLine(code)}</p>
      <Button
        variant="outline"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(code.replace(/\D/g, ""));
            setMessage("Código copiado.");
          } catch {
            setMessage("Não foi possível copiar. Selecione o código e copie manualmente.");
          }
        }}
      >
        Copiar código
      </Button>
      <p role="status">{message}</p>
    </div>
  );
}
