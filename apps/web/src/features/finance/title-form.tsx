"use client";
import { useCallback, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useController, useFormContext, useWatch, type FieldValues } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { createSuppliersData } from "@/features/suppliers/data";
import { SupplierForm } from "@/features/suppliers/suppliers";
import { CommerceForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import {
  useCommerce,
  useLoad,
  Table,
  Field,
  allPages,
  optionsFor,
  dateLabel,
  brazilianMoneySchema,
  moneyInput,
  formatMoney,
} from "@/features/sales/shared";
import { installmentPreview } from "./calculations";
import { unitToday, withConflict } from "./shared";
import { manualExpenseCategories } from "./category-options";
import { withholdingDefaults, WithholdingFields, withholdingFieldsSchema } from "./withholdings";
import { CompetenceField } from "./title-competence";
import { DocumentWarnings } from "./document-reader";
import { ParcelFields, parcelDefaults, parcelFieldsSchema } from "./documents/parcels";
import { DuplicateNotice, useDuplicateCheck } from "./boletos/duplicate";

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
    issuedOn: z.string().transform((v) => v || null),
    parcels: parcelFieldsSchema,
    competence: z.string().transform((v) => v || null),
    expectedAccountId: z
      .string()
      .nullable()
      .transform((v) => v || null),
    withholdings: withholdingFieldsSchema,
  })
  // As parcelas do documento mandam: a quantidade, o primeiro vencimento e o total saem delas.
  .transform(({ parcels, ...v }) => {
    if (parcels.length < 2) return { ...v, paymentCode: v.installments > 1 ? null : v.paymentCode };
    return {
      ...v,
      parcels,
      installments: parcels.length,
      dueOn: parcels[0]!.dueOn,
      amount: C.centsToMoney(parcels.reduce((total, p) => total + C.moneyToCents(p.amount), 0n)),
      paymentCode: null,
    };
  })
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
  kept,
  onValues,
  onDone,
  onConflict = () => {},
  onUseExisting,
}: {
  direction: C.FinanceTitleDirection;
  options: FinanceOptions;
  title?: C.FinanceTitle;
  draft?: C.FinanceTitleDocumentDraft;
  defaultUnitId?: string;
  /** O que a pessoa já tinha corrigido antes de ler o documento de novo: vale mais que a leitura. */
  kept?: FieldValues;
  /** Os campos mudados pela pessoa, a cada mudança. */
  onValues?: (changed: FieldValues) => void;
  onDone: (titles: readonly C.FinanceTitleListItem[]) => void;
  onConflict?: () => void;
  /** A compra já tem conta: leva o documento para ela em vez de lançar outra. */
  onUseExisting?: (titleId: string) => void;
}) {
  const { finance, session, unitId, timezone, canAt } = useCommerce();
  const [registeringSupplier, setRegisteringSupplier] = useState(false);
  const [values, setValues] = useState<FieldValues>();
  const [savedSupplier, setSavedSupplier] = useState<C.Supplier>();
  const duplicate = useDuplicateCheck();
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
  const mark = (field: C.FinanceDraftField): ReadMark =>
    !draft
      ? undefined
      : draft.uncertain.includes(field)
        ? "uncertain"
        : draft.filled.includes(field)
          ? "read"
          : "missing";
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
        defaults={{
          ...(values ??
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
                  issuedOn: draft?.issuedOn ?? "",
                  parcels: parcelDefaults(draft?.parcels ?? []),
                  competence: "",
                  expectedAccountId: "",
                  withholdings: withholdingDefaults(),
                })),
          ...(values ? {} : kept),
        }}
        label={title ? "Salvar título" : "Lançar títulos"}
        onSave={async (v) => {
          if (title) {
            const { amount, paymentCode, withholdings, ...editable } = C.FinanceTitleUpdateRequestSchema.parse(v);
            const updated = await withConflict(
              finance.updateTitle(title.id, {
                ...editable,
                ...(title.status === "to_review" ? { amount } : {}),
                ...(canWithhold ? { withholdings } : {}),
                ...(direction === "payable" ? { paymentCode } : {}),
              }),
              onConflict,
            );
            onDone([updated]);
          } else {
            const created = await duplicate.guard((acknowledgeDuplicate) =>
              finance.createTitle({ ...C.FinanceTitleCreateRequestSchema.parse(v), acknowledgeDuplicate }),
            );
            onDone(created.items);
          }
        }}
      >
        {onValues && <ChangedValues onValues={onValues} />}
        <DuplicateNotice check={duplicate} onUse={onUseExisting} />
        {savedSupplier && (
          <p role="status" className="text-sm text-success">
            Fornecedor cadastrado.
          </p>
        )}
        {draft && <DocumentWarnings draft={draft} unitShown={!title} />}
        {draft?.supplier && !title && !draft.supplier.supplierId && (
          <UnknownSupplier
            draft={draft}
            onRegister={
              draft.supplier.cnpj &&
              C.CnpjSchema.safeParse(draft.supplier.cnpj).success &&
              session.networkPermissions.includes("suppliers.manage")
                ? (current) => {
                    setValues(current);
                    setRegisteringSupplier(true);
                  }
                : undefined
            }
            active={(id) => options.suppliers.some((s) => s.id === id && s.status === "active")}
          />
        )}
        {!title && (
          <>
            <p>{C.FINANCE_TITLE_DIRECTION_LABELS[direction]}</p>
            <Field
              name="unitId"
              label="Unidade do título"
              options={optionsFor(session.units.filter((u) => canAt(u.id, "finance.write")))}
            />
            {draft && <PayerUnit draft={draft} canUse={(id) => canAt(id, "finance.write")} />}
            <CounterpartyFields options={options} documentRead={filled("supplier")} />
          </>
        )}
        <ReadField name="description" label="Descrição" mark={title ? undefined : mark("description")} />
        <Pair>
          <ReadField
            name="documentNumber"
            label="Número do documento"
            mark={title ? undefined : mark("documentNumber")}
          />
          {!title && direction === "payable" && (
            <ReadField name="issuedOn" label="Emissão (opcional)" type="date" mark={mark("issuedOn")} />
          )}
        </Pair>
        <ReadField
          mark={filled("categoryId") && !!category && !title ? "read" : undefined}
          name="categoryId"
          label="Categoria"
          options={optionsFor(
            direction === "receivable"
              ? options.categories.filter((c) => c.status === "active" && c.direction === "income")
              : manualExpenseCategories(options.categories),
          )}
        />
        <SingleAmount>
          <Pair>
            <ReadField
              name="dueOn"
              label="Vencimento"
              type="date"
              mark={mark("dueOn")}
              printed={draft?.conflicts.find((c) => c.field === "dueOn")?.printed}
            />
            <ReadField
              mark={!title || title.status === "to_review" ? mark("amount") : undefined}
              printed={draft?.conflicts.find((c) => c.field === "amount")?.printed}
              name="amount"
              label="Valor"
              type="money"
              readOnly={!!title && title.status !== "to_review"}
              help={
                title && title.status !== "to_review" ? "O valor só muda enquanto o título está a conferir." : undefined
              }
            />
          </Pair>
          {direction === "payable" && (
            <PaymentCodeField
              editing={!!title}
              mark={mark("paymentCode")}
              amountEditable={!title || title.status === "to_review"}
            />
          )}
        </SingleAmount>
        {!title && <ParcelFields documentTotal={draft?.documentTotal ?? null} />}
        <CompetenceField
          help={
            title
              ? "O mês em que a conta entra no resultado."
              : direction === "payable"
                ? "O mês em que a conta entra no resultado. Em branco, vale o mês da emissão ou, sem ela, o de hoje."
                : "O mês em que a conta entra no resultado. Em branco, vale o mês de hoje."
          }
        />
        {canWithhold && (
          <WithholdingFields
            name="withholdings"
            open={!!title?.withholdings}
            help={`O que a empresa desconta do fornecedor e recolhe no nome dele. O valor da conta continua o bruto.${title ? "" : " Com parcelas, informe em cada conta depois de lançar."}`}
          />
        )}
        <ExpectedAccount options={options} />
        {!title && (
          <SingleAmount>
            <Field name="installments" label="Parcelas (1 a 60)" type="number" />
            <InstallmentsPreview />
          </SingleAmount>
        )}
      </CommerceForm>
    </div>
  );
}
/** Dois campos curtos na mesma linha; um embaixo do outro no celular. */
function Pair({ children }: { children: ReactNode }) {
  return <div className="grid min-w-0 items-start gap-x-4 gap-y-5 sm:grid-cols-2">{children}</div>;
}
/** Os campos de uma conta só: com as parcelas do documento na tela, cada uma tem os seus. */
function SingleAmount({ children }: { children: ReactNode }) {
  const parcels: unknown = useWatch({ control: useFormContext().control, name: "parcels" });
  return Array.isArray(parcels) && parcels.length > 1 ? null : children;
}
const touched = (dirty: unknown): boolean =>
  dirty === true || (typeof dirty === "object" && dirty !== null && Object.values(dirty).some(touched));
/** Guarda o que a pessoa mudou, para uma nova leitura não apagar. */
function ChangedValues({ onValues }: { onValues: (changed: FieldValues) => void }) {
  const { control, formState } = useFormContext();
  const values = useWatch({ control });
  const dirty = formState.dirtyFields;
  useEffect(() => {
    onValues(
      Object.fromEntries(
        Object.entries(values).filter(([key]) => key !== "confirmation" && touched(dirty[key])),
      ) as FieldValues,
    );
  }, [values, dirty, onValues]);
  return null;
}
function UnknownSupplier({
  draft,
  onRegister,
  active,
}: {
  draft: C.FinanceTitleDocumentDraft;
  onRegister?: (values: FieldValues) => void;
  active: (supplierId: string) => boolean;
}) {
  const { getValues, setValue } = useFormContext();
  const supplier = draft.supplier!;
  const similar = draft.supplierSuggestions.filter((s) => active(s.id));
  return (
    <div className="space-y-2 break-words text-sm">
      <p>
        {[
          supplier.name,
          supplier.cnpj && `CNPJ ${C.formatCnpj(supplier.cnpj)}`,
          supplier.cpfMasked && `CPF ${supplier.cpfMasked}`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {similar.length > 0 && (
        <div role="group" aria-label="Fornecedores parecidos no cadastro" className="space-y-2">
          <p>Parecidos no cadastro. Confira o CNPJ antes de usar:</p>
          {similar.map((s) => (
            <Button
              key={s.id}
              type="button"
              variant="outline"
              className="h-auto min-h-11 whitespace-normal text-left"
              onClick={() => setValue("counterparty", { kind: "supplier", supplierId: s.id }, { shouldDirty: true })}
            >
              Usar {s.name} · {C.formatCnpj(s.cnpj)}
            </Button>
          ))}
        </div>
      )}
      {onRegister && (
        <Button type="button" variant="outline" onClick={() => onRegister(getValues())}>
          Cadastrar este fornecedor
        </Button>
      )}
    </div>
  );
}
/** O documento está no CNPJ de outra unidade: a pessoa decide, e nada muda sozinho. */
function PayerUnit({ draft, canUse }: { draft: C.FinanceTitleDocumentDraft; canUse: (unitId: string) => boolean }) {
  const { control, setValue } = useFormContext();
  const current: unknown = useWatch({ control, name: "unitId" });
  const payer = draft.payer;
  if (payer?.owner !== "other_unit" || current === payer.unitId) return null;
  return (
    <div className="space-y-2 rounded-lg bg-warning-soft p-3 text-sm">
      <p>
        O documento está no CNPJ de <strong>{payer.unitName ?? "outra unidade da rede"}</strong>. Confira a unidade
        desta conta.
      </p>
      {payer.unitId && canUse(payer.unitId) && (
        <Button
          type="button"
          variant="outline"
          className="h-auto min-h-11 max-w-full whitespace-normal text-left"
          onClick={() => setValue("unitId", payer.unitId, { shouldDirty: true })}
        >
          Mudar a conta para {payer.unitName}
        </Button>
      )}
    </div>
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
        <ReadField name="counterparty.name" label="Nome da contraparte" mark={documentRead ? "read" : undefined} />
      ) : (
        <ReadField
          mark={documentRead ? "read" : undefined}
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

/** Como o campo veio do documento: lido, lido com dúvida ou não encontrado. */
export type ReadMark = "read" | "uncertain" | "missing" | undefined;
const MARK_TEXT = {
  read: "lido do documento",
  uncertain: "lido com dúvida: confira",
  missing: "não encontrado no documento",
} as const;
function MarkText({ mark }: { mark: ReadMark }) {
  return mark ? (
    <small className={mark === "uncertain" ? "font-medium text-warning" : "font-normal text-muted-foreground"}>
      {MARK_TEXT[mark]}
    </small>
  ) : null;
}
function ReadField({ mark, printed, ...props }: ComponentProps<typeof Field> & { mark: ReadMark; printed?: string }) {
  if (!mark) return <Field {...props} />;
  return (
    <div className="min-w-0 space-y-2">
      <MarkedReadField mark={mark} {...props} />
      {printed && (
        <p className="text-sm">
          No documento está impresso{" "}
          <strong>{props.type === "money" ? formatMoney(printed) : dateLabel(printed)}</strong>; vale o do código de
          pagamento.
        </p>
      )}
    </div>
  );
}
function MarkedReadField({
  mark,
  name,
  label,
  options,
  type = "text",
  readOnly,
  help,
}: ComponentProps<typeof Field> & { mark: ReadMark }) {
  const { control } = useFormContext();
  const { field, fieldState } = useController({ control, name });
  const id = useId();
  // A marca ao lado do nome já diz para conferir: a ajuda fica só quando acrescenta algo.
  const text = help ?? (type === "money" ? "Informe em reais, no formato 1.234,50." : undefined);
  const a11y = {
    id,
    "aria-invalid": !!fieldState.error,
    "aria-describedby":
      [text && `${id}-help`, fieldState.error && `${id}-error`].filter(Boolean).join(" ") || undefined,
  };
  return (
    <div className="min-w-0 space-y-2">
      <label htmlFor={id} className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
        {label}
        <MarkText mark={mark} />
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
      {text && (
        <p id={`${id}-help`} className="text-sm text-muted-foreground">
          {text}
        </p>
      )}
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
  mark,
  amountEditable,
}: {
  editing: boolean;
  mark: ReadMark;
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
        <MarkText mark={mark} />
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
