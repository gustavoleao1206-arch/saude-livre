"use client";
import { RecordActions } from "@/components/ds/record-actions";
import { DeleteDialog } from "@/components/ds/delete-dialog";
import Link from "next/link";
import { useCallback, useState } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { CommerceForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import {
  CommercePage,
  useCommerce,
  useLoad,
  useCursor,
  LoadState,
  ListState,
  Section,
  Field,
  Modal,
  Notice,
  Result,
  Stamp,
  optionsFor,
  dateLabel,
  formatMoney,
  moneyInput,
  brazilianMoneySchema,
} from "@/features/sales/shared";
import { manualExpenseCategories } from "./category-options";
import { Filter, unitToday, withConflict, ResponsiveFinanceTable } from "./shared";
import {
  useFinanceOptions,
  DocumentTitleFlow,
  CounterpartyFields,
  ExpectedAccount,
  type FinanceOptions,
} from "./titles";

export function RecurringPage({ initialStatus = "" }: { initialStatus?: string }) {
  return (
    <CommercePage title="Despesas fixas" finance permission="finance.read">
      <RecurringList initialStatus={initialStatus} />
    </CommercePage>
  );
}
function RecurringList({ initialStatus }: { initialStatus: string }) {
  const { finance, session, canAt } = useCommerce();
  const [status, setStatus] = useState(
    C.FinanceRecurringStatusSchema.safeParse(initialStatus).success ? initialStatus : "",
  );
  const [unit, setUnit] = useState("");
  const [creating, setCreating] = useState(false);
  const [result, setResult] = useState("");
  const options = useFinanceOptions();
  const list = useCursor(
    useCallback(
      (cursor) =>
        finance.recurringPayables({
          unitId: unit || undefined,
          status: status ? C.FinanceRecurringStatusSchema.parse(status) : undefined,
          cursor,
        }),
      [finance, unit, status],
    ),
  );
  return (
    <>
      <Result focusKey={result}>{result}</Result>
      <LoadState state={options} />
      <Section title="Modelos mensais">
        <Notice>
          Uma aprovação libera a geração mensal, {C.FINANCE_RECURRING_LEAD_DAYS} dias antes de cada vencimento.
        </Notice>
        {canAt(session.activeUnitId, "finance.write") && (
          <Button onClick={() => setCreating(true)}>Nova despesa fixa</Button>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Filter
            label="Situação da despesa fixa"
            value={status}
            onChange={setStatus}
            emptyLabel="Todas"
            options={C.FINANCE_RECURRING_STATUS_LABELS}
          />
          <Filter
            label="Unidade"
            value={unit}
            onChange={setUnit}
            emptyLabel="Todas"
            options={optionsFor(session.units.filter((u) => canAt(u.id, "finance.read")))}
          />
        </div>
        <ResponsiveFinanceTable
          caption="Despesas fixas mensais"
          labels={[
            "Unidade",
            "Contraparte",
            "Categoria",
            "Descrição",
            "Valor",
            "Dia do vencimento",
            "Próximo vencimento",
            "Títulos gerados",
            "Situação",
            "Ações",
          ]}
        >
          {list.items.map((r) => (
            <tr key={r.id}>
              <td>{r.unitName}</td>
              <td>{r.counterparty.name}</td>
              <td>{r.category.name}</td>
              <td>
                <Link
                  className="inline-flex min-h-6 items-center underline"
                  href={`/financeiro/despesas-fixas/${r.id}`}
                >
                  {r.description}
                </Link>
              </td>
              <td>{formatMoney(r.amount)}</td>
              <td>{Number(r.firstDueOn.slice(8))}</td>
              <td>{r.nextDueOn ? dateLabel(r.nextDueOn) : "—"}</td>
              <td>{r.generatedCount}</td>
              <td>{C.FINANCE_RECURRING_STATUS_LABELS[r.status]}</td>
              <td>
                <RecurringActions model={r} options={options.data} onDone={list.reload} />
              </td>
            </tr>
          ))}
        </ResponsiveFinanceTable>
        <ListState list={list} />
      </Section>
      {creating && options.data && (
        <Modal title="Nova despesa fixa" onClose={() => setCreating(false)}>
          <RecurringForm
            options={options.data}
            onDone={() => {
              setCreating(false);
              list.reload();
              setResult("Despesa fixa criada em rascunho. Abra o modelo para enviar para aprovação.");
            }}
          />
        </Modal>
      )}
    </>
  );
}
export function RecurringDetailPage({ id }: { id: string }) {
  return (
    <CommercePage title="Detalhe da despesa fixa" finance permission="finance.read">
      <RecurringDetail id={id} />
    </CommercePage>
  );
}
type Action = "submit" | "approve" | "reject";
const actionLabels: Record<Action, string> = {
  submit: "Enviar para aprovação",
  approve: "Aprovar despesa fixa",
  reject: "Recusar despesa fixa",
};
function RecurringDetail({ id }: { id: string }) {
  const { finance, session, canAt } = useCommerce();
  const state = useLoad(useCallback(() => finance.recurringPayable(id), [finance, id]));
  const options = useFinanceOptions();
  const [action, setAction] = useState<Action | null>(null),
    [result, setResult] = useState("");
  const r = state.data;
  const done = () => {
    setAction(null);
    state.reload();
    setResult("Despesa fixa atualizada.");
  };
  const conflict = () => {
    setAction(null);
    state.reload();
    setResult("O modelo mudou. Confira os dados atualizados antes de confirmar novamente.");
  };
  const reasonRequired = action === "reject";
  return (
    <>
      <LoadState state={state} />
      <Result focusKey={result}>{result}</Result>
      {r && (
        <Section title={r.description}>
          <RecurringActions variant="detail" model={r} options={options.data} onDone={done} onConflict={conflict} />
          {canAt(r.unitId, "finance.write") && (
            <DocumentTitleFlow
              key={r.unitId}
              unitId={r.unitId}
              label="Ler a conta do mês"
              options={options.data}
              onDone={done}
            />
          )}
          <p>{C.FINANCE_RECURRING_STATUS_LABELS[r.status]}</p>
          <dl className="grid gap-3 sm:grid-cols-2">
            {[
              ["Unidade", r.unitName],
              ["Contraparte", r.counterparty.name],
              ["Categoria", r.category.name],
              ["Valor", formatMoney(r.amount)],
              ["Documento", r.documentNumber ?? "—"],
              ["Primeiro vencimento", dateLabel(r.firstDueOn)],
              ["Último vencimento", r.lastDueOn ? dateLabel(r.lastDueOn) : "Sem fim definido"],
              ["Próximo vencimento", r.nextDueOn ? dateLabel(r.nextDueOn) : "—"],
              ["Conta prevista", r.expectedAccount?.name ?? "Não definida"],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-sm text-muted-foreground">{label}</dt>
                <dd className="break-words">{value}</dd>
              </div>
            ))}
          </dl>
          <Link className="inline-flex min-h-6 items-center underline" href={`/financeiro/pagar?recurringId=${r.id}`}>
            Títulos gerados ({r.generatedCount})
          </Link>
          <h3 className="font-medium">Linha do tempo</h3>
          <ol className="space-y-3">
            {(
              [
                ["Criado", r.created],
                ["Alterado", r.updated],
                ["Aprovado", r.approved],
                ["Recusado", r.rejected],
                ["Encerrado", r.ended],
                ["Cancelado", r.cancelled],
              ] as const
            )
              .filter((entry) => entry[1])
              .sort((a, b) => a[1]!.at.localeCompare(b[1]!.at))
              .map(([label, stamp]) => (
                <li key={label} className="break-words">
                  <strong>{label}</strong>: <Stamp value={stamp!} unitId={r.unitId} />
                  {stamp && "reason" in stamp && <p>Motivo: {stamp.reason}</p>}
                </li>
              ))}
          </ol>
          <div className="flex flex-wrap gap-2">
            {canAt(r.unitId, "finance.write") && r.status === "draft" && (
              <Button onClick={() => setAction("submit")}>Enviar para aprovação</Button>
            )}
            {canAt(r.unitId, "finance.approve") &&
              r.status === "pending_approval" &&
              r.created.userId !== session.user.id &&
              r.updated?.userId !== session.user.id && (
                <>
                  <Button onClick={() => setAction("approve")}>Aprovar</Button>
                  <Button variant="outline" onClick={() => setAction("reject")}>
                    Recusar
                  </Button>
                </>
              )}
          </div>
          {action && (
            <Modal title={actionLabels[action]} onClose={() => setAction(null)}>
              <CommerceForm
                schema={reasonRequired ? C.FinanceRecurringReasonRequestSchema : C.FinanceVersionRequestSchema}
                defaults={{ version: r.version, reason: "" }}
                label="Confirmar ação"
                onSave={async (v) => {
                  const operation =
                    action === "submit"
                      ? finance.submitRecurringPayable(id, v)
                      : action === "approve"
                        ? finance.approveRecurringPayable(id, v)
                        : finance.rejectRecurringPayable(id, C.FinanceRecurringReasonRequestSchema.parse(v));
                  await withConflict(operation, conflict);
                  done();
                }}
              >
                <p>
                  {r.description} · {formatMoney(r.amount)}
                </p>
                <Notice>
                  {action === "approve"
                    ? `Os títulos dos próximos ${C.FINANCE_RECURRING_LEAD_DAYS} dias são gerados agora e os seguintes, todo dia, ${C.FINANCE_RECURRING_LEAD_DAYS} dias antes do vencimento.`
                    : action === "reject"
                      ? "O modelo volta para rascunho. O motivo fica na linha do tempo."
                      : "Outra pessoa deve aprovar o modelo antes de gerar títulos."}
                </Notice>
                {reasonRequired && <Field name="reason" label="Motivo" type="textarea" />}
              </CommerceForm>
            </Modal>
          )}
        </Section>
      )}
    </>
  );
}
function RecurringActions({
  model: r,
  options,
  onDone,
  onConflict = onDone,
  variant = "list",
}: {
  model: C.FinanceRecurringPayable;
  options?: FinanceOptions;
  onDone: () => void;
  onConflict?: () => void;
  variant?: "list" | "detail";
}) {
  const { finance, canAt } = useCommerce();
  const [action, setAction] = useState<"edit" | "delete" | null>(null);
  const blocked = !canAt(r.unitId, "finance.write")
    ? "Sem permissão para alterar despesas fixas nesta unidade."
    : !["draft", "pending_approval", "active"].includes(r.status)
      ? "Despesa fixa encerrada ou cancelada: não pode ser alterada nem excluída."
      : null;
  const done = () => {
    setAction(null);
    onDone();
  };
  return (
    <>
      <RecordActions
        variant={variant}
        label={r.description}
        items={[
          {
            key: "edit",
            label: "Alterar",
            disabledReason: blocked ?? (!options ? "Carregando opções do modelo." : null),
            onSelect: () => setAction("edit"),
          },
          {
            key: "delete",
            label: "Excluir",
            tone: "danger",
            disabledReason: blocked,
            onSelect: () => setAction("delete"),
          },
        ]}
      />
      {action === "edit" && options && (
        <Modal title="Alterar despesa fixa" onClose={() => setAction(null)}>
          <RecurringForm
            model={r}
            options={options}
            onDone={done}
            onConflict={() => {
              setAction(null);
              onConflict();
            }}
          />
        </Modal>
      )}
      {action === "delete" && (
        <DeleteDialog
          effect={r.status === "draft" ? "delete" : "cancel"}
          recordName="esta despesa fixa"
          description={
            r.status === "active"
              ? "Ela deixa de gerar títulos a partir do próximo mês; os já gerados continuam."
              : r.status === "draft"
                ? "Esta ação não pode ser desfeita. O rascunho será cancelado e não gerará títulos."
                : "O modelo será cancelado e não gerará títulos. Ele continua no histórico."
          }
          reason={{ kind: "text" }}
          onClose={() => setAction(null)}
          onConfirm={async (reason) => {
            await finance[r.status === "active" ? "endRecurringPayable" : "cancelRecurringPayable"](r.id, {
              version: r.version,
              reason,
            });
            onDone();
          }}
        />
      )}
    </>
  );
}

function RecurringForm({
  model,
  options,
  onDone,
  onConflict = () => {},
}: {
  model?: C.FinanceRecurringPayable;
  options: FinanceOptions;
  onDone: () => void;
  onConflict?: () => void;
}) {
  const { finance, session, unitId, timezone, canAt } = useCommerce();
  const schema = z
    .object({
      unitId: z.string(),
      counterparty: C.FinanceManualCounterpartySchema,
      categoryId: z.string(),
      description: z.string(),
      documentNumber: z.string(),
      amount: brazilianMoneySchema(),
      firstDueOn: z.string(),
      lastDueOn: z.string().transform((v) => v || null),
      expectedAccountId: z.string().transform((v) => v || null),
    })
    .transform(contractInput(C.FinanceRecurringCreateRequestSchema));
  const party = model?.counterparty;
  return (
    <CommerceForm
      schema={schema}
      defaults={{
        unitId: model?.unitId ?? unitId,
        counterparty: party
          ? party.kind === "company"
            ? { kind: "company", companyId: party.id! }
            : party.kind === "supplier"
              ? { kind: "supplier", supplierId: party.id! }
              : { kind: "other", name: party.name }
          : { kind: "other", name: "" },
        categoryId: model?.category.id ?? "",
        description: model?.description ?? "",
        documentNumber: model?.documentNumber ?? "",
        amount: model ? moneyInput(model.amount) : "",
        firstDueOn: model?.firstDueOn ?? unitToday(timezone),
        lastDueOn: model?.lastDueOn ?? "",
        expectedAccountId: model?.expectedAccount?.id ?? "",
      }}
      label={model ? "Salvar modelo" : "Criar rascunho"}
      onSave={async (v) => {
        if (model)
          await withConflict(
            finance.updateRecurringPayable(
              model.id,
              C.FinanceRecurringUpdateRequestSchema.parse({ ...v, version: model.version }),
            ),
            onConflict,
          );
        else await finance.createRecurringPayable(v);
        onDone();
      }}
    >
      {model?.status === "active" && (
        <Notice>A alteração volta o modelo para a aprovação. Os títulos já gerados não mudam.</Notice>
      )}
      <Field
        name="unitId"
        label="Unidade"
        disabled={!!model}
        options={optionsFor(session.units.filter((u) => canAt(u.id, "finance.write")))}
      />
      <CounterpartyFields options={options} />
      <Field
        name="categoryId"
        label="Categoria de despesa"
        options={optionsFor(manualExpenseCategories(options.categories))}
      />
      <Field name="description" label="Descrição" />
      <Field name="documentNumber" label="Número do documento" />
      <Field name="amount" label="Valor" type="money" />
      <Field name="firstDueOn" label="Primeiro vencimento" type="date" />
      <Field name="lastDueOn" label="Último vencimento (opcional)" type="date" />
      <ExpectedAccount options={options} />
    </CommerceForm>
  );
}
