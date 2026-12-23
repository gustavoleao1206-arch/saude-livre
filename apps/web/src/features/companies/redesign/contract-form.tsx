"use client";
import { useCallback, useEffect, useId, useRef } from "react";
import { useController, useFormContext, useWatch } from "react-hook-form";
import { Plus, Trash2 } from "lucide-react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { unitToday, withConflict } from "@/features/finance/shared";
import { Details } from "@/features/finance/workspace/ui";
import { SupplyForm } from "@/features/sales/form-errors";
import {
  allPages,
  Field,
  LoadState,
  Modal,
  Notice,
  optionsFor,
  selectClass,
  useCommerce,
  useLoad,
} from "@/features/sales/shared";
import { EDIT_BLOCKS_ACTIVATION } from "../activation";
import { fromMoney, ItemPicker, MoneyBox, useContractItems, type ContractItem } from "./items";

/** Criar ou editar o rascunho à mão, com as mesmas condições que a importação preenche. */
export function ContractDialog({
  contractId,
  companyId,
  onClose,
  onDone,
}: {
  contractId?: string;
  companyId?: string;
  onClose: () => void;
  onDone: (saved: C.CompanyContract) => void;
}) {
  const { companies } = useCommerce();
  const items = useContractItems();
  const options = useLoad(
    useCallback(() => allPages((cursor) => companies.companies({ status: "active", cursor, limit: 100 })), [companies]),
  );
  const people = useLoad(useCallback(() => companies.responsibles(), [companies]));
  const contract = useLoad(
    useCallback(async () => (contractId ? companies.contract(contractId) : null), [companies, contractId]),
  );
  const ready = items.data && options.data && people.data && contract.data !== undefined;
  const failed = [contract, options, items, people].find((s) => s.error);
  return (
    <Modal
      wide
      title={contractId ? "Editar rascunho do contrato" : "Novo contrato"}
      description="O contrato fica como rascunho até outra pessoa ativar."
      onClose={onClose}
    >
      {ready ? (
        <ContractForm
          key={contract.data?.version ?? "novo"}
          contract={contract.data}
          companyId={companyId}
          companyOptions={options.data!}
          people={people.data!.items}
          items={items.data!}
          onConflict={contract.reload}
          onDone={onDone}
        />
      ) : (
        <LoadState state={failed ?? { loading: true, reload: () => {} }} />
      )}
    </Modal>
  );
}

const nil = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : (v ?? null));
/** Vírgula no lugar do ponto; o que não for número segue como está, para o contrato de dados recusar com a mensagem dele. */
const percent = (v: unknown) =>
  String(v ?? "")
    .trim()
    .replace(",", ".") || "0";
interface Values {
  companyId: string;
  terms: Record<string, unknown>;
  [key: string]: unknown;
}
function toRequest(value: unknown) {
  const v = value as Values;
  const { terms } = v;
  return {
    ...v,
    endsOn: terms.indefinite ? null : nil(v.endsOn),
    lateFinePercent: percent(v.lateFinePercent),
    lateInterestPercent: percent(v.lateInterestPercent),
    terms: {
      ...Object.fromEntries(Object.entries(terms).map(([k, t]) => [k, nil(t)])),
      indefinite: !!terms.indefinite,
    },
  };
}
const TEXT_TERMS = [
  "externalNumber",
  "object",
  "signedOn",
  "representativeName",
  "representativeRole",
  "receivingUnitId",
  "paymentMethod",
  "paymentTermEvent",
  "discountNotes",
  "adjustmentIndex",
  "nextAdjustmentOn",
  "renewal",
  "terminationNotes",
  "beneficiaries",
  "eligibility",
] as const satisfies readonly (keyof C.ContractTerms)[];

function ContractForm({
  contract: c,
  companyId,
  companyOptions,
  people,
  items,
  onConflict,
  onDone,
}: {
  contract?: C.CompanyContract | null;
  companyId?: string;
  companyOptions: C.ClientCompanyListItem[];
  people: C.ContractResponsibleList["items"];
  items: ContractItem[];
  onConflict: () => void;
  onDone: (saved: C.CompanyContract) => void;
}) {
  const { companies, session, unitId, timezone, canAt } = useCommerce();
  const terms = c?.terms ?? C.DEFAULT_CONTRACT_TERMS;
  const units = session.units.filter((u) => canAt(u.id, "companies.manage"));
  const defaults = {
    ...(c && { version: c.version }),
    companyId: c?.company.id ?? companyId ?? "",
    unitId: c?.unitId ?? unitId,
    unitIds: c?.units.map((u) => u.id) ?? [unitId],
    startsOn: c?.startsOn ?? unitToday(timezone),
    endsOn: c?.endsOn ?? "",
    paymentTermDays: c?.paymentTermDays ?? 30,
    installments: c?.installments ?? 1,
    lateFinePercent: fromMoney(c?.lateFinePercent ?? "0.00"),
    lateInterestPercent: fromMoney(c?.lateInterestPercent ?? "0.00"),
    notes: c?.notes ?? "",
    terms: {
      ...Object.fromEntries(TEXT_TERMS.map((k) => [k, terms[k] ?? ""])),
      kind: terms.kind,
      payer: terms.payer,
      indefinite: terms.indefinite,
      adjustmentMonths: terms.adjustmentMonths,
      renewalNoticeDays: terms.renewalNoticeDays,
      renewalNeedsPriceTable: terms.renewalNeedsPriceTable,
      terminationNoticeDays: terms.terminationNoticeDays,
      responsibleUserId: terms.responsible?.userId ?? session.user.id,
    },
    priceItems: (c?.priceTables[0]?.items ?? []).map(lineOf),
  };
  return (
    <SupplyForm
      schema={z.preprocess(toRequest, c ? C.CompanyContractUpdateRequestSchema : C.CompanyContractCreateRequestSchema)}
      defaults={defaults}
      label={c ? "Salvar rascunho" : "Criar rascunho"}
      preventUnchanged={!!c}
      savedMessage=""
      onSave={async (v) => {
        onDone(
          c
            ? await withConflict(companies.updateContract(c.id, v as C.CompanyContractUpdateRequest), onConflict)
            : await companies.createContract(v as C.CompanyContractCreateRequest),
        );
      }}
    >
      {c && !c.activationNeedsOther && <Notice>{EDIT_BLOCKS_ACTIVATION}</Notice>}
      <Block title="Empresa e unidades">
        <div className="sm:col-span-2">
          <Field
            name="companyId"
            label="Empresa"
            options={{
              ...Object.fromEntries(companyOptions.map((o) => [o.id, `${o.corporateName} · ${C.formatCnpj(o.cnpj)}`])),
              ...(c && { [c.company.id]: c.company.corporateName }),
            }}
            disabled={!!c || !!companyId}
          />
        </div>
        <Field name="terms.kind" label="Tipo" options={C.CONTRACT_KIND_LABELS} />
        <Field name="terms.externalNumber" label="Número escrito no contrato" />
        <Field name="unitId" label="Unidade responsável" options={optionsFor(units)} />
        {units.length > 1 && <ServedUnits units={units} />}
      </Block>
      <Block title="Vigência">
        <Field name="startsOn" label="Início" type="date" />
        <EndsOn />
        <Field name="terms.signedOn" label="Assinatura" type="date" />
        <Field
          name="terms.responsibleUserId"
          label="Quem recebe os avisos"
          options={Object.fromEntries(people.map((p) => [p.userId, p.name]))}
        />
      </Block>
      <Block title="Pagamento">
        <Field name="terms.payer" label="Quem paga" options={C.CONTRACT_PAYER_LABELS} />
        <Field name="terms.receivingUnitId" label="Quem recebe (se centralizado)" options={optionsFor(units)} />
        <Field name="terms.paymentMethod" label="Forma de pagamento" options={C.CONTRACT_PAYMENT_METHOD_LABELS} />
        <Field name="installments" label="Parcelas (1 a 12)" type="number" />
        <Field name="paymentTermDays" label="Prazo em dias (0 a 180)" type="number" />
        <Field name="terms.paymentTermEvent" label="O prazo conta a partir de" options={C.CONTRACT_TERM_EVENT_LABELS} />
        <Field name="lateFinePercent" label="Multa por atraso (%)" />
        <Field name="lateInterestPercent" label="Juros ao mês (%)" />
      </Block>
      <section aria-labelledby="precos" className="space-y-3 border-t pt-4">
        <h3 id="precos" className="text-sm font-semibold">
          Preços
        </h3>
        <PriceLines items={items} />
      </section>
      <Details title="Renovação e reajuste">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field name="terms.renewal" label="Renovação" options={C.CONTRACT_RENEWAL_LABELS} />
          <Field name="terms.renewalNoticeDays" label="Prazo para renovar (dias antes do fim)" type="number" />
          <div className="sm:col-span-2">
            <CheckField name="terms.renewalNeedsPriceTable" label="Para renovar, é preciso uma tabela de preços nova" />
          </div>
          <Field name="terms.adjustmentIndex" label="Índice de reajuste" />
          <Field name="terms.adjustmentMonths" label="Reajuste a cada (meses)" type="number" />
          <Field name="terms.nextAdjustmentOn" label="Próximo reajuste" type="date" />
        </div>
      </Details>
      <Details title="Beneficiários, rescisão e observações">
        <div className="grid gap-4">
          <Field name="terms.beneficiaries" label="Quem pode usar" type="textarea" />
          <Field name="terms.eligibility" label="O que a pessoa precisa apresentar" type="textarea" />
          <Field name="terms.discountNotes" label="Descontos previstos" type="textarea" />
          <Field name="terms.object" label="Objeto" type="textarea" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field name="terms.representativeName" label="Representante da empresa" />
            <Field name="terms.representativeRole" label="Cargo do representante" />
            <Field name="terms.terminationNoticeDays" label="Aviso prévio para rescindir (dias)" type="number" />
          </div>
          <Field name="terms.terminationNotes" label="Rescisão" type="textarea" />
          <Field name="notes" label="Observações" type="textarea" />
        </div>
      </Details>
    </SupplyForm>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-3 border-t pt-4 first-of-type:border-0 first-of-type:pt-0">
      <h3 id={id} className="text-sm font-semibold">
        {title}
      </h3>
      <div className="grid gap-4 sm:grid-cols-2">{children}</div>
    </section>
  );
}
function CheckField({ name, label }: { name: string; label: string }) {
  const { register } = useFormContext();
  return (
    <label className="flex min-h-6 items-center gap-2.5 text-sm">
      <input type="checkbox" className="size-4 accent-primary" {...register(name)} />
      {label}
    </label>
  );
}
function EndsOn() {
  const indefinite = useWatch({ name: "terms.indefinite" }) as boolean;
  return (
    <div className="space-y-2">
      <Field name="endsOn" label="Fim" type="date" disabled={indefinite} />
      <CheckField name="terms.indefinite" label="Prazo indeterminado, escrito no contrato" />
    </div>
  );
}
/** As unidades atendidas; a responsável sempre atende. */
function ServedUnits({ units }: { units: readonly { id: string; name: string }[] }) {
  const { field } = useController({ name: "unitIds" });
  const main = useWatch({ name: "unitId" }) as string;
  const value = field.value as string[];
  // Trocar a responsável leva a marca junto, quando era só ela: a anterior não fica atendida sem a pessoa escolher.
  const previous = useRef(main);
  const { onChange } = field;
  useEffect(() => {
    if (previous.current !== main && main && value.every((id) => id === previous.current)) onChange([main]);
    previous.current = main;
  }, [main, value, onChange]);
  return (
    <fieldset className="sm:col-span-2">
      <legend className="mb-2 text-sm font-medium">Unidades atendidas</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {units.map((u) => (
          <label key={u.id} className="flex min-h-6 items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={u.id === main || value.includes(u.id)}
              disabled={u.id === main}
              onChange={(e) => field.onChange(e.target.checked ? [...value, u.id] : value.filter((id) => id !== u.id))}
            />
            {u.name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

type Line = Omit<C.ContractPriceItem, "itemName" | "unitName">;
/** Só o que o pedido aceita: os nomes são da tela. */
const lineOf = (i: C.ContractPriceItem): Line => ({
  itemKind: i.itemKind,
  itemId: i.itemId,
  unitId: i.unitId,
  quantity: i.quantity,
  price: i.price,
  listPrice: i.listPrice,
  discountPercent: i.discountPercent,
  paymentMethod: i.paymentMethod,
  description: i.description,
});
type LineErrors = Partial<Record<keyof Line, { message?: string }>>;
/** Dose avulsa, serviço e pacote em linhas: o preço do pacote é o total dele, nunca o da dose. */
function PriceLines({ items }: { items: readonly ContractItem[] }) {
  const { session } = useCommerce();
  const { field, fieldState, formState } = useController({ name: "priceItems" });
  const served = useWatch({ name: "unitIds" }) as string[];
  const main = useWatch({ name: "unitId" }) as string;
  const units = session.units.filter((u) => u.id === main || served.includes(u.id));
  const lines = field.value as Line[];
  const errors = (Array.isArray(formState.errors.priceItems) ? formState.errors.priceItems : []) as LineErrors[];
  const set = (index: number, change: Partial<Line>) =>
    field.onChange(lines.map((l, i) => (i === index ? { ...l, ...change } : l)));
  const base = useId();
  return (
    <div className="space-y-3">
      {fieldState.error?.message && (
        <p role="alert" className="text-sm text-danger">
          {fieldState.error.message}
        </p>
      )}
      {lines.length === 0 && (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          Inclua ao menos um preço antes de ativar o contrato.
        </p>
      )}
      <ul className="space-y-2">
        {lines.map((line, i) => {
          const item = items.find((o) => o.itemKind === line.itemKind && o.itemId === line.itemId);
          const error = Object.values(errors[i] ?? {}).find((e) => e?.message)?.message;
          return (
            <li
              key={i}
              className="grid items-start gap-2 rounded-lg border p-3 sm:grid-cols-[minmax(0,1fr)_10rem_auto] lg:grid-cols-[minmax(0,1fr)_12rem_10rem_auto]"
            >
              <div className="min-w-0 space-y-1">
                <ItemPicker
                  label={`Item ${i + 1}`}
                  items={items}
                  value={item ?? (line.itemId ? { ...line, name: "Item fora do cadastro ativo" } : null)}
                  invalid={!!error}
                  describedBy={error ? `${base}-${i}` : undefined}
                  onChange={(o) => set(i, { itemKind: o.itemKind, itemId: o.itemId, quantity: o.doses })}
                />
                {line.itemId && (
                  <p className="text-xs text-muted-foreground">
                    {line.itemKind === "package"
                      ? `Pacote de ${line.quantity} doses, preço do pacote inteiro`
                      : line.itemKind === "service"
                        ? "Preço por serviço"
                        : "Preço por dose avulsa"}
                  </p>
                )}
              </div>
              {(units.length > 1 || (line.unitId && !units.some((u) => u.id === line.unitId))) && (
                <select
                  aria-label={`Unidade do item ${i + 1}`}
                  className={`${selectClass} h-10 bg-card`}
                  value={line.unitId ?? ""}
                  onChange={(e) => set(i, { unitId: e.target.value || null })}
                >
                  <option value="">Todas as unidades</option>
                  {line.unitId && !units.some((u) => u.id === line.unitId) && (
                    <option value={line.unitId}>Unidade que o contrato não atende</option>
                  )}
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>
                      Só {u.name}
                    </option>
                  ))}
                </select>
              )}
              <MoneyBox
                label={`Preço do item ${i + 1}`}
                value={line.price || null}
                invalid={!!errors[i]?.price}
                onChange={(price) => set(i, { price: price ?? "" })}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-10"
                aria-label={`Remover ${item?.name ?? `item ${i + 1}`}`}
                onClick={() => field.onChange(lines.filter((_, n) => n !== i))}
              >
                <Trash2 aria-hidden="true" />
              </Button>
              {error && (
                <p id={`${base}-${i}`} role="alert" className="text-sm text-danger sm:col-span-full">
                  {error}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <Button
        type="button"
        variant="outline"
        onClick={() =>
          field.onChange([
            ...lines,
            {
              itemKind: "vaccine",
              itemId: "",
              unitId: null,
              quantity: 1,
              price: "",
              listPrice: null,
              discountPercent: null,
              paymentMethod: null,
              description: null,
            } satisfies Line,
          ])
        }
      >
        <Plus aria-hidden="true" />
        Adicionar preço
      </Button>
    </div>
  );
}
