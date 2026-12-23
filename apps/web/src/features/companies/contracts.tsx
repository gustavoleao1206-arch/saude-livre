"use client";
import { RecordControls } from "@/components/ds/record-controls";
import { Filter } from "@/features/finance/shared";
import Link from "next/link";
import { DeferredRecordControls } from "@/components/ds/record-controls";
import { useCallback, useState } from "react";
import { useFieldArray, useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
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
  Table,
  Field,
  Modal,
  Result,
  Notice,
  allPages,
  optionsFor,
  dateLabel,
  Stamp,
  brazilianMoneySchema,
  moneyInput,
  formatMoney,
} from "@/features/sales/shared";
import { withConflict, unitToday } from "@/features/finance/shared";
import { EDIT_BLOCKS_ACTIVATION, NEEDS_OTHER } from "./activation";
import { ContractWithholding } from "./contract-withholding";
const companyOptions = (items: C.ClientCompanyListItem[]) =>
  Object.fromEntries(items.map((c) => [c.id, c.corporateName]));
export function ContractsPage() {
  return (
    <CommercePage title="Contratos" permission="companies.read">
      <Contracts />
    </CommercePage>
  );
}
export function Contracts({ companyId }: { companyId?: string }) {
  const { companies, session, network } = useCommerce();
  const [company, setCompany] = useState(companyId ?? ""),
    [unitId, setUnit] = useState(""),
    [status, setStatus] = useState(""),
    [create, setCreate] = useState(false),
    [result, setResult] = useState("");
  const [editing, setEditing] = useState<C.CompanyContract>();
  const options = useLoad(useCallback(() => allPages((cursor) => companies.companies({ cursor })), [companies]));
  const list = useCursor(
    useCallback(
      (cursor) =>
        companies.contracts({
          companyId: company || undefined,
          unitId: unitId || undefined,
          status: (status as C.CompanyContractStatus) || undefined,
          cursor,
        }),
      [companies, company, unitId, status],
    ),
  );
  return (
    <>
      <Result focusKey={result}>{result}</Result>
      <Section title="Contratos da empresa">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">Preços e condições por unidade responsável.</p>
          {network("companies.manage") && <Button onClick={() => setCreate(true)}>Novo contrato</Button>}
        </div>
        <LoadState state={options} />
        <div className="grid gap-3 sm:grid-cols-3">
          {!companyId && (
            <Filter
              label="Empresa"
              emptyLabel="Todas / todos"
              value={company}
              onChange={setCompany}
              options={companyOptions(options.data ?? [])}
            />
          )}
          <Filter
            label="Unidade"
            emptyLabel="Todas / todos"
            value={unitId}
            onChange={setUnit}
            options={optionsFor(session.units)}
          />
          <Filter
            label="Situação do contrato"
            emptyLabel="Todas / todos"
            value={status}
            onChange={setStatus}
            options={C.COMPANY_CONTRACT_STATUS_LABELS}
          />
        </div>
        <Table
          caption="Contratos"
          labels={["Número", "Empresa", "Unidade", "Vigência", "Situação", "Vigente hoje", "Vendas", "Ações"]}
        >
          {list.items.map((c) => (
            <tr key={c.id}>
              <td>
                <Link className="underline" href={`/empresas/contratos/${c.id}`}>
                  Contrato nº {c.number}
                </Link>
              </td>
              <td>{c.company.corporateName}</td>
              <td>{c.unitName}</td>
              <td>
                {dateLabel(c.startsOn)} a {c.endsOn ? dateLabel(c.endsOn) : "sem fim definido"}
              </td>
              <td>{C.COMPANY_CONTRACT_STATUS_LABELS[c.status]}</td>
              <td>{c.inForce ? "Sim" : "Não"}</td>
              <td>{c.salesCount}</td>
              <td>
                <DeferredRecordControls label={`Contrato nº ${c.number}`} load={() => companies.contract(c.id)}>
                  {(record) =>
                    contractControls(
                      record,
                      network("companies.manage"),
                      () => setEditing(record),
                      async (reason) => {
                        await companies[record.salesCount === 0 ? "cancelContract" : "endContract"](record.id, {
                          version: record.version,
                          reason,
                        });
                        list.reload();
                        setResult("Situação do contrato atualizada.");
                      },
                    )
                  }
                </DeferredRecordControls>
              </td>
            </tr>
          ))}
        </Table>
        <ListState list={list} />
      </Section>
      {editing && (
        <Modal title="Editar contrato" onClose={() => setEditing(undefined)}>
          <ContractForm
            contract={editing}
            onConflict={() => {
              setEditing(undefined);
              list.reload();
            }}
            onDone={() => {
              setEditing(undefined);
              list.reload();
              setResult("Contrato atualizado.");
            }}
          />
        </Modal>
      )}
      {create && (
        <Modal title="Novo contrato" onClose={() => setCreate(false)}>
          <ContractForm
            companyId={companyId}
            onDone={() => {
              setCreate(false);
              list.reload();
              setResult("Contrato criado como rascunho.");
            }}
          />
        </Modal>
      )}
    </>
  );
}
export function ContractDetailPage({ id }: { id: string }) {
  return (
    <CommercePage title="Detalhe do contrato" permission="companies.read">
      <ContractDetail id={id} />
    </CommercePage>
  );
}
function ContractDetail({ id }: { id: string }) {
  const { companies, network } = useCommerce();
  const state = useLoad(useCallback(() => companies.contract(id), [companies, id]));
  const [action, setAction] = useState<"edit" | "activate" | "end" | "cancel" | null>(null),
    [result, setResult] = useState("");
  const c = state.data;
  const reload = () => {
    setAction(null);
    state.reload();
    setResult("O contrato mudou. Dados recarregados; confira e confirme novamente.");
  };
  return (
    <>
      <LoadState state={state} />
      <Result focusKey={result}>{result}</Result>
      {c && (
        <>
          <Section title={`Contrato nº ${c.number}`}>
            <p>
              {c.company.corporateName} · {c.unitName}
            </p>
            <p>
              {C.COMPANY_CONTRACT_STATUS_LABELS[c.status]} · {c.inForce ? "Vigente hoje" : "Fora de vigência hoje"} ·{" "}
              {c.salesCount} vendas
            </p>
            <p>
              Vigência: {dateLabel(c.startsOn)} a {c.endsOn ? dateLabel(c.endsOn) : "sem fim definido"}
            </p>
            <p>
              Prazo: {c.paymentTermDays} dias · {c.installments} parcelas · Multa: {c.lateFinePercent.replace(".", ",")}
              % · Juros: {c.lateInterestPercent.replace(".", ",")}% ao mês
            </p>
            <p className="whitespace-pre-wrap">{c.notes}</p>
            <Table caption="Preços do contrato" labels={["Item", "Tipo", "Preço fixo"]}>
              {c.prices.map((p) => (
                <tr key={`${p.itemKind}:${p.itemId}`}>
                  <td>{p.itemName}</td>
                  <td>{p.itemKind === "vaccine" ? "Vacina" : "Serviço"}</td>
                  <td>{formatMoney(p.price)}</td>
                </tr>
              ))}
            </Table>
            <dl className="space-y-2">
              {[
                ["Criado", c.created],
                ["Ativado", c.activated],
                ["Encerrado", c.ended],
                ["Cancelado", c.cancelled],
              ].map(([label, value]) => (
                <div key={String(label)}>
                  <dt className="font-medium">{String(label)}</dt>
                  <dd>
                    {value && typeof value !== "string" ? (
                      <>
                        <Stamp value={value} />
                        {"reason" in value && <p>{String(value.reason)}</p>}
                      </>
                    ) : (
                      "—"
                    )}
                  </dd>
                </div>
              ))}
            </dl>
            <RecordControls
              label={`Contrato nº ${c.number}`}
              variant="detail"
              {...contractControls(
                c,
                network("companies.manage"),
                () => setAction("edit"),
                async (reason) => {
                  await companies[c.salesCount === 0 ? "cancelContract" : "endContract"](id, {
                    version: c.version,
                    reason,
                  });
                  state.reload();
                  setResult("Situação do contrato atualizada.");
                },
              )}
            />
            {network("companies.manage") &&
              c.status === "draft" &&
              (c.activationNeedsOther ? (
                <Notice>{NEEDS_OTHER}</Notice>
              ) : (
                <Button onClick={() => setAction("activate")}>Ativar contrato</Button>
              ))}
          </Section>
          <ContractWithholding
            contract={c}
            onSaved={(text) => {
              state.reload();
              setResult(text);
            }}
          />
          {action && (
            <Modal
              title={
                {
                  edit: "Editar contrato",
                  activate: "Ativar contrato",
                  end: "Encerrar contrato",
                  cancel: "Cancelar contrato",
                }[action]
              }
              onClose={() => setAction(null)}
            >
              {action === "edit" ? (
                <ContractForm
                  contract={c}
                  onConflict={reload}
                  onDone={() => {
                    setAction(null);
                    state.reload();
                    setResult("Contrato atualizado.");
                  }}
                />
              ) : (
                <CommerceForm
                  schema={action === "activate" ? C.VersionedRequestSchema : C.CompanyContractReasonRequestSchema}
                  defaults={{ version: c.version, reason: "" }}
                  onSave={async (v) => {
                    if (action === "activate") await withConflict(companies.activateContract(id, v), reload);
                    else
                      await withConflict(
                        companies[action === "end" ? "endContract" : "cancelContract"](
                          id,
                          C.CompanyContractReasonRequestSchema.parse(v),
                        ),
                        reload,
                      );
                    setAction(null);
                    state.reload();
                    setResult("Situação do contrato atualizada.");
                  }}
                >
                  <p>
                    Contrato nº {c.number} · {c.company.corporateName} · {c.unitName}
                  </p>
                  <Notice>
                    {action === "end"
                      ? "As doses já vendidas continuam valendo. Nenhuma dose expira automaticamente ao encerrar o contrato."
                      : action === "cancel"
                        ? "Só é possível cancelar sem vendas aguardando aprovação, confirmadas ou canceladas."
                        : "Ativar exige ao menos um preço e uma empresa ativa. Os termos e preços deixam de ser editáveis."}
                  </Notice>
                  {action !== "activate" && <Field name="reason" label="Motivo" type="textarea" />}
                </CommerceForm>
              )}
            </Modal>
          )}
        </>
      )}
    </>
  );
}
const contractForm = z
  .object({
    companyId: z.string(),
    unitId: z.string(),
    startsOn: z.string(),
    endsOn: z
      .string()
      .nullable()
      .transform((v) => v || null),
    paymentTermDays: z.number(),
    installments: z.number(),
    lateFinePercent: brazilianMoneySchema(),
    lateInterestPercent: brazilianMoneySchema(),
    notes: z.string().nullable(),
    prices: z.array(z.object({ itemKind: C.SaleItemKindSchema, itemId: z.string(), price: brazilianMoneySchema() })),
  })
  .transform(contractInput(C.CompanyContractCreateRequestSchema));
function ContractForm({
  contract,
  companyId,
  onDone,
  onConflict = () => {},
}: {
  contract?: C.CompanyContract;
  companyId?: string;
  onDone: () => void;
  onConflict?: () => void;
}) {
  const { companies, session, unitId, timezone } = useCommerce();
  const options = useLoad(
    useCallback(() => allPages((cursor) => companies.companies({ status: "active", cursor })), [companies]),
  );
  return (
    <>
      <LoadState state={options} />
      <CommerceForm
        schema={contractForm}
        defaults={{
          companyId: contract?.company.id ?? companyId ?? "",
          unitId: contract?.unitId ?? unitId,
          startsOn: contract?.startsOn ?? unitToday(timezone),
          endsOn: contract?.endsOn ?? "",
          paymentTermDays: contract?.paymentTermDays ?? 30,
          installments: contract?.installments ?? 1,
          lateFinePercent: moneyInput(contract?.lateFinePercent ?? "0.00"),
          lateInterestPercent: moneyInput(contract?.lateInterestPercent ?? "0.00"),
          notes: contract?.notes ?? "",
          prices: contract?.prices.map((p) => ({ ...p, price: moneyInput(p.price) })) ?? [],
        }}
        label="Salvar contrato"
        onSave={async (v) => {
          if (contract)
            await withConflict(companies.updateContract(contract.id, { ...v, version: contract.version }), onConflict);
          else await companies.createContract(v);
          onDone();
        }}
      >
        {contract && !contract.activationNeedsOther && <Notice>{EDIT_BLOCKS_ACTIVATION}</Notice>}
        <Field
          name="companyId"
          label="Empresa do contrato"
          options={{
            ...companyOptions(options.data ?? []),
            ...(contract ? { [contract.company.id]: contract.company.corporateName } : {}),
          }}
          disabled={!!contract || !!companyId}
        />
        <Field name="unitId" label="Unidade responsável" options={optionsFor(session.units)} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field name="startsOn" label="Início" type="date" />
          <Field name="endsOn" label="Fim (opcional)" type="date" />
          <Field name="paymentTermDays" label="Prazo em dias (0 a 180)" type="number" />
          <Field name="installments" label="Parcelas (1 a 12)" type="number" />
          <Field name="lateFinePercent" label="Multa (%)" />
          <Field name="lateInterestPercent" label="Juros ao mês (%)" />
        </div>
        <ContractPrices initial={contract?.prices ?? []} />
        <Field name="notes" label="Observações" type="textarea" />
      </CommerceForm>
    </>
  );
}
function ContractPrices({ initial }: { initial: C.CompanyContractPrice[] }) {
  const { catalog, sales, can } = useCommerce();
  const data = useLoad(
    useCallback(
      async () => ({
        vaccines: can("stock.read")
          ? await allPages((cursor) => catalog.listVaccines({ cursor, status: "active" }))
          : [],
        services:
          can("sales.read") || can("companies.manage")
            ? await allPages((cursor) => sales.services({ cursor, status: "active" }))
            : [],
      }),
      [catalog, sales, can],
    ),
  );
  const { control } = useFormContext();
  const { fields, append, remove } = useFieldArray({ control, name: "prices" });
  const values = useWatch({ control, name: "prices" }) as C.CompanyContractPriceInput[];
  return (
    <fieldset className="space-y-3">
      <legend className="mb-3 font-medium">Preços por item (a edição substitui a lista)</legend>
      <LoadState state={data} />
      {fields.map((f, i) => (
        <div key={f.id} className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2">
          <Field
            name={`prices.${i}.itemKind`}
            label={`Tipo do item ${i + 1}`}
            options={{ vaccine: "Vacina", service: "Serviço" }}
          />
          <Field
            name={`prices.${i}.itemId`}
            label={`Item ${i + 1}`}
            options={{
              ...Object.fromEntries(
                initial.filter((p) => p.itemKind === values[i]?.itemKind).map((p) => [p.itemId, p.itemName]),
              ),
              ...optionsFor(
                values[i]?.itemKind === "vaccine" ? (data.data?.vaccines ?? []) : (data.data?.services ?? []),
              ),
            }}
          />
          <Field name={`prices.${i}.price`} label={`Preço do item ${i + 1}`} type="money" />
          <Button type="button" variant="outline" onClick={() => remove(i)}>
            Remover item {i + 1}
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        onClick={() => append({ itemKind: "vaccine", itemId: "", price: "0,00" })}
      >
        Adicionar preço
      </Button>
    </fieldset>
  );
}

function contractControls(
  c: C.CompanyContract,
  manage: boolean,
  edit: () => void,
  remove: (reason: string) => Promise<void>,
) {
  return {
    edit: {
      onSelect: edit,
      disabledReason: !manage
        ? "Sem permissão para gerir contratos."
        : c.status !== "draft"
          ? "Somente o rascunho pode ser alterado."
          : null,
    },
    remove: {
      effect: "cancel" as const,
      recordName: "este contrato",
      reason: { kind: "text" as const },
      description:
        c.salesCount === 0
          ? "O contrato sem vendas será cancelado com o motivo e permanece no histórico."
          : "O contrato será encerrado com o motivo. As doses já vendidas continuam valendo. Nenhuma dose expira automaticamente ao encerrar o contrato.",
      disabledReason: !manage
        ? "Sem permissão para gerir contratos."
        : !["draft", "active"].includes(c.status)
          ? "Este contrato já foi encerrado ou cancelado."
          : c.salesCount > 0 && c.status !== "active"
            ? "Somente contratos ativos podem ser encerrados."
            : null,
      onConfirm: remove,
    },
  };
}
