"use client";
import { RecordActions, type RecordAction } from "@/components/ds/record-actions";
import { DeleteDialog } from "@/components/ds/delete-dialog";
import { Filter, ResponsiveFinanceTable } from "@/features/finance/shared";
import Link from "next/link";
import { useCallback, useState, useMemo } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { TitleAttachments } from "./documents/attachments";
import { DocumentTitleFlow } from "./documents/flow";
import { DuplicateNotice, useDuplicateCheck } from "./boletos/duplicate";
import { ObligationSection, OpenBoletoDrafts, useObligationSection } from "./boletos/obligation";
import { useBoletoLinking } from "./boletos/rollout";
import { CounterpartyFields, ExpectedAccount, TitleForm, useFinanceOptions, type FinanceOptions } from "./title-form";
import { missingDue, PaymentOnlyForm, paymentOnly } from "./title-payment";
import { withholdingText } from "./withholdings";
import { Button } from "@/components/ui/button";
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
  Field,
  Modal,
  Result,
  Notice,
  optionsFor,
  dateLabel,
  dateTime,
  Stamp,
  brazilianMoneySchema,
  moneyInput,
  formatMoney,
  SupplyError,
} from "@/features/sales/shared";
import { SignedMoney, unitToday, withConflict } from "./shared";
import { incomeCategoriesWithoutSales, manualExpenseCategories } from "./category-options";
import { SettlementForm, BatchResult, TitleSettlements } from "./settlements";
import { FinanceSwitch } from "./workspace/frame";
import { useFinanceWorkspace } from "./workspace/rollout";
import { TitlesWorkspace } from "./workspace/titles";
import { CompetenceField, competenceLabel, LateTitleForm, lateTitleEditable } from "./title-competence";
export { CounterpartyFields, ExpectedAccount, TitleForm, useFinanceOptions, type FinanceOptions } from "./title-form";
export { DocumentTitleFlow } from "./documents/flow";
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
    <FinanceSwitch
      next={<TitlesWorkspace direction={direction} />}
      classic={
        <CommercePage title={C.FINANCE_TITLE_DIRECTION_LABELS[direction]} finance permission="finance.read">
          <Titles direction={direction} pendingReview={pendingReview} recurringId={recurringId} />
        </CommercePage>
      }
    />
  );
}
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
  const linking = useBoletoLinking(session.activeUnitId);
  const [closed, setClosed] = useState(0);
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
                  onClosed={() => setClosed((n) => n + 1)}
                  onDone={(message) => {
                    list.reload();
                    options.reload();
                    setResult(message);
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
        {linking && direction === "payable" && canAt(session.activeUnitId, "finance.write") && (
          <OpenBoletoDrafts
            unitId={session.activeUnitId!}
            options={options.data}
            refreshKey={closed}
            onChange={list.reload}
          />
        )}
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
  const compact = useFinanceWorkspace();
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
        ).map(([label, value]) =>
          // Na tela nova, só o que já aconteceu.
          compact && !value ? null : (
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
          ),
        )}
      </dl>
    </div>
  );
}
/** De volta à nota que virou esta conta (ADR-0054 §13): a de serviço é da rede, e a de produto, da unidade. */
export function NoteLink({ unitId, note }: { unitId: string; note: NonNullable<C.FinanceTitle["note"]> }) {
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
  const tasksOf = useTitleTasks();
  const [action, setAction] = useState<TitleTask | null>(null),
    [result, setResult] = useState(""),
    [batch, setBatch] = useState<C.SettlementBatch | null>(null),
    [files, setFiles] = useState(0);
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
            {other &&
              t.approvalNeedsOther &&
              t.amountChangedBy?.userId !== session.user.id &&
              t.status === "open" &&
              network("finance.approve") && (
                <Notice>Você lançou ou alterou outra parcela deste título. Outra pessoa deve aprovar.</Notice>
              )}
            <div className="flex flex-wrap gap-2">
              {tasksOf(t)
                .filter((task) => task !== "key")
                .map((task) => (
                  <Button
                    key={task}
                    variant={["late", "charges", "writeOff", "notReceived"].includes(task) ? "outline" : "default"}
                    onClick={() => setAction(task)}
                  >
                    {titleTaskLabel(task, t)}
                  </Button>
                ))}
            </div>
            {t.expectedAccount && (
              <Link className="inline-block underline" href={`/financeiro/contas/${t.expectedAccount.id}`}>
                Consultar extrato da conta prevista
              </Link>
            )}
          </Section>
          <TitleObligation
            title={t}
            options={options.data}
            onChange={() => {
              state.reload();
              // O boleto vinculado guarda o arquivo na conta: a lista de documentos recarrega.
              setFiles((n) => n + 1);
            }}
          />
          {t.direction === "payable" && (
            <TitleAttachments
              key={`${t.id}:${String(files)}`}
              title={t}
              options={options.data}
              onChange={state.reload}
            />
          )}
          <div id="baixas">
            <TitleSettlements title={t} onChange={done} />
          </div>
          {action && (
            <TitleTaskDialog
              title={t}
              task={action}
              options={options.data}
              onClose={() => setAction(null)}
              onDone={done}
              onBatch={setBatch}
              onConflict={reload}
            />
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
/** (ADR-0071) As parcelas e os boletos da compra, nas unidades com a chave ligada. */
export function TitleObligation(props: { title: C.FinanceTitle; options?: FinanceOptions; onChange: () => void }) {
  return useObligationSection(props.title) ? <ObligationSection {...props} /> : null;
}
export type TitleTask =
  "postReview" | "review" | "approve" | "notReceived" | "settle" | "key" | "writeOff" | "charges" | "late";
/** O que a pessoa pode fazer agora com a conta, na ordem em que o trabalho anda. A API confere tudo de novo. */
export function useTitleTasks() {
  const { canAt, network, session } = useCommerce();
  return useCallback(
    (t: C.FinanceTitle): TitleTask[] => {
      const me = session.user.id;
      const other = t.created?.userId !== me && t.reviewed?.userId !== me;
      const write = canAt(t.unitId, "finance.write");
      const approve = network("finance.approve");
      const payable = ["open", "approved", "partially_settled"].includes(t.status);
      const tasks: (readonly [TitleTask, boolean])[] = [
        [
          "postReview",
          canAt(t.unitId, "finance.approve") &&
            t.flags.includes("paid_upfront") &&
            !t.postReviewed &&
            t.created?.userId !== me,
        ],
        ["review", write && t.status === "to_review"],
        ["settle", write && !t.approvalRequired && payable],
        ["late", write && lateTitleEditable(t)],
        ["charges", approve && payable && !["refund", "sale_credit", "acquirer_debit"].includes(t.origin)],
        [
          "writeOff",
          approve &&
            ["manual", "stock_receipt", "legacy", "received_note"].includes(t.origin) &&
            t.status === "partially_settled" &&
            t.created?.userId !== me &&
            !t.settlements.some((l) => !l.reversed && l.recorded.userId === me),
        ],
        ["approve", approve && t.approvalRequired && !t.approvalNeedsOther && t.status === "open"],
        [
          "notReceived",
          approve && other && ["counter_pix", "counter_transfer"].includes(t.origin) && t.status === "open",
        ],
        ["key", write && t.origin === "refund" && !!t.paymentKeyMasked],
      ];
      return tasks.filter(([, allowed]) => allowed).map(([task]) => task);
    },
    [canAt, network, session.user.id],
  );
}
export const titleTaskLabel = (task: TitleTask, t: C.FinanceTitle) =>
  ({
    postReview: "Conferir",
    review: "Conferir título",
    settle: "Baixar título",
    late: t.documentNumber ? "Mudar a competência" : "Informar documento ou competência",
    charges: "Autorizar encargos/descontos",
    writeOff: "Abater saldo",
    approve: "Aprovar pagamento",
    notReceived: "Não recebido",
    key: "Conferir chave PIX",
  })[task];
/** O formulário de cada passo da conta: serve o detalhe e a lista nova. */
export function TitleTaskDialog({
  title: t,
  task,
  options,
  onClose,
  onDone,
  onBatch,
  onConflict,
  heading,
}: {
  title: C.FinanceTitle;
  task: TitleTask;
  heading?: string;
  options?: FinanceOptions;
  onClose: () => void;
  onDone: () => void;
  onBatch: (batch: C.SettlementBatch) => void;
  onConflict: () => void;
}) {
  const { finance } = useCommerce();
  // A nota de serviço não traz o vencimento, e sem ele a conta nunca apareceria como vencida.
  const needsDue = task === "review" && t.origin === "received_note" && !t.dueOn;
  // A nota que entrou pelo Estoque sem duplicatas também aceita a data aqui, mas pode esperar o boleto.
  const asksDue = task === "review" && missingDue(t);
  return (
    <Modal
      title={
        heading ??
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
        }[task]
      }
      onClose={onClose}
    >
      {task === "late" ? (
        <LateTitleForm
          title={t}
          onSave={async (changes) => {
            await withConflict(finance.updateTitle(t.id, { version: t.version, ...changes }), onConflict);
            onDone();
          }}
        />
      ) : task === "writeOff" ? (
        <CommerceForm
          schema={C.FinanceTitleWriteOffRequestSchema}
          defaults={{ version: t.version, reason: "" }}
          label="Confirmar abatimento"
          onSave={async (v) => {
            await withConflict(finance.writeOffTitle(t.id, v), onConflict);
            onDone();
          }}
        >
          <Notice>
            O saldo de {formatMoney(t.openAmount)} será encerrado sem movimentar dinheiro. As baixas deste título não
            poderão ser estornadas.
          </Notice>
          <Field name="reason" label="Motivo do abatimento" type="textarea" />
        </CommerceForm>
      ) : task === "charges" ? (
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
            await withConflict(finance.authorizeTitleCharges(t.id, v), onConflict);
            onDone();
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
      ) : task === "key" ? (
        <PaymentKey titleId={t.id} />
      ) : task === "settle" ? (
        options && (
          <SettlementForm
            titles={[t]}
            options={options}
            onDone={(b) => {
              onDone();
              onBatch(b);
            }}
          />
        )
      ) : (
        <CommerceForm
          schema={
            task === "notReceived"
              ? C.FinanceTitleCancelRequestSchema
              : C.FinanceVersionRequestSchema.extend({
                  categoryId: z.string().optional(),
                  dueOn: needsDue
                    ? z.string().min(1, "Informe o vencimento").pipe(C.IsoDateSchema)
                    : z.union([z.literal(""), C.IsoDateSchema]).optional(),
                })
          }
          defaults={{ version: t.version, reason: "", categoryId: t.category?.id ?? "", dueOn: "" }}
          onSave={async (v) => {
            let currentVersion = t.version;
            const filled = v as { categoryId?: string; dueOn?: string };
            const changes = {
              ...(filled.categoryId && filled.categoryId !== t.category?.id ? { categoryId: filled.categoryId } : {}),
              ...(asksDue && filled.dueOn ? { dueOn: filled.dueOn } : {}),
            };
            if (task === "review" && Object.keys(changes).length) {
              const updated = await withConflict(
                finance.updateTitle(t.id, { version: currentVersion, ...changes }),
                onConflict,
              );
              currentVersion = updated.version;
            }
            const op =
              task === "postReview"
                ? finance.postReviewTitle(t.id, { version: currentVersion })
                : task === "review"
                  ? finance.reviewTitle(t.id, { version: currentVersion })
                  : task === "approve"
                    ? finance.approveTitle(t.id, v)
                    : finance.markTitleNotReceived(t.id, C.FinanceTitleNotReceivedRequestSchema.parse(v));
            await withConflict(op, onConflict);
            onDone();
          }}
        >
          <TitleSummary title={t} />
          {task === "notReceived" && (
            <Notice>
              O título será cancelado; o pagamento será anulado e a venda voltará a ter saldo em aberto. A devolução
              ainda não paga, pendente ou enviada ao Financeiro, será cancelada junto com seu título a pagar e sua chave
              PIX será apagada. Se a devolução já tiver qualquer baixa, a marcação será recusada; registre a cobrança
              como conta a receber.
            </Notice>
          )}
          {task === "review" && !t.category && (
            <Field
              name="categoryId"
              label="Categoria"
              options={optionsFor(
                t.direction === "receivable"
                  ? (options?.categories ?? []).filter((c) => c.direction === "income" && c.status === "active")
                  : manualExpenseCategories(options?.categories ?? []),
              )}
              help="Escolha a categoria para conferir este título."
            />
          )}
          {asksDue && (
            <Field
              name="dueOn"
              label={needsDue ? "Vencimento" : "Vencimento (opcional)"}
              type="date"
              help={
                needsDue
                  ? "A nota não traz o vencimento. Confira no boleto ou no contrato."
                  : "Em branco, a conta espera o boleto."
              }
            />
          )}
          {task === "notReceived" && <Field name="reason" label="Motivo" type="textarea" />}
        </CommerceForm>
      )}
    </Modal>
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
export function TitleActions({
  title,
  detail,
  options,
  onDone,
  onConflict = onDone,
  variant = "list",
  onOpenChange,
  loadError = false,
  hideSettlementLink = false,
  extra = [],
  menuLabel,
}: {
  title: C.FinanceTitleListItem;
  detail?: C.FinanceTitle;
  options?: FinanceOptions;
  onDone: () => void;
  onConflict?: () => void;
  variant?: "list" | "detail";
  onOpenChange?: (open: boolean) => void;
  loadError?: boolean;
  /** A tela que já lista as baixas não repete o atalho. */
  hideSettlementLink?: boolean;
  /** Outros passos da conta no mesmo menu, antes de alterar e excluir. */
  extra?: RecordAction[];
  menuLabel?: string;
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
        text={menuLabel}
        items={
          current.origin === "intercompany"
            ? extra
            : [
                ...extra,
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
      {!hideSettlementLink && current.settledAmount !== "0.00" && (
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
export function SettledTitleForm({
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
  const duplicate = useDuplicateCheck();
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
        await duplicate.guard((acknowledgeDuplicate) =>
          finance[received ? "createReceivedTitle" : "createPaidTitle"]({ ...v, acknowledgeDuplicate }),
        );
        onDone();
      }}
    >
      <DuplicateNotice check={duplicate} />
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
          received ? incomeCategoriesWithoutSales(options.categories) : manualExpenseCategories(options.categories),
        )}
      />
      <Field name="documentNumber" label="Número do documento" />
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

export function PaymentCodeDetail({ code }: { code: string }) {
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
