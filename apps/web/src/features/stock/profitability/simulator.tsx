"use client";
import { useId, useState } from "react";
import * as C from "@sl/contracts";
import { Input } from "@/components/ui/input";
import { Filter, Modal, Table, SupplyBadge } from "../shared";
import { parseBrazilianMoney } from "@/features/purchases/money";
import { PriceLink, Value, pctFields, cnpjLabel, percent } from "./common";

type Props = { row: C.StockProfitabilityRow; data: C.StockProfitability; legalEntityId?: string; onClose: () => void };
export function PriceSimulator({ row, data, legalEntityId, onClose }: Props) {
  const [entityId, setEntityId] = useState(legalEntityId ?? "");
  return (
    <Modal title={`Simular preço · ${row.vaccineName}`} description="Simulação: não altera o preço" onClose={onClose}>
      <Filter
        label="CNPJ dos parâmetros"
        value={entityId}
        onChange={setEntityId}
        options={{
          "": "Escolha o CNPJ ou digite os parâmetros",
          ...Object.fromEntries(
            data.settings.map((s) => [s.legalEntityId, `${s.legalEntityName} · ${cnpjLabel(s.cnpj)}`]),
          ),
        }}
      />
      <SimulationInputs
        key={entityId}
        row={row}
        data={data}
        entity={data.settings.find((s) => s.legalEntityId === entityId)}
      />
      <PriceLink />
    </Modal>
  );
}
function SimulationInputs({
  row,
  data,
  entity,
}: {
  row: C.StockProfitabilityRow;
  data: C.StockProfitability;
  entity?: C.StockMarginSettings;
}) {
  const prefix = useId();
  const [costSource, setCostSource] = useState(
    row.averageCost === null ? (row.lastCost === null ? "typed" : "last") : "average",
  );
  const [typedCost, setTypedCost] = useState("");
  const [values, setValues] = useState(() =>
    Object.fromEntries(pctFields.map(([k]) => [k, entity?.settings?.[k]?.replace(".", ",") ?? ""])),
  );
  const [edited, setEdited] = useState<string[]>([]);
  const [price, setPrice] = useState(row.price?.replace(".", ",") ?? "");
  const [priceEdited, setPriceEdited] = useState(false);
  const [discount, setDiscount] = useState("0");
  const acquirers = Object.fromEntries(data.cardFeeRules.map((r) => [r.acquirerId, r.acquirerName]));
  const [acquirer, setAcquirer] = useState(Object.keys(acquirers)[0] ?? "");
  const [installments, setInstallments] = useState("2");
  const rules = data.cardFeeRules.filter((r) => r.acquirerId === acquirer);
  // O parcelado tem dois modos (C.CARD_MODES): pela clínica (faixas de 2 a 12 parcelas) e pelo emissor (uma taxa só,
  // a clínica recebe à vista). O crédito à vista é sempre 1 parcela.
  const installmentModes = (["installment_merchant", "installment_issuer"] as const).filter((m) =>
    rules.some((r) => r.mode === m),
  );
  const [installmentModeChoice, setInstallmentMode] = useState<string>("installment_merchant");
  const installmentMode = installmentModes.find((m) => m === installmentModeChoice) ?? installmentModes[0];
  const installmentOptions = [
    ...new Set(
      rules
        .filter((r) => r.mode === "installment_merchant")
        .flatMap((r) =>
          Array.from(
            { length: Math.max(0, r.installmentsTo - Math.max(2, r.installmentsFrom) + 1) },
            (_, i) => Math.max(2, r.installmentsFrom) + i,
          ),
        ),
    ),
  ].sort((a, b) => a - b);
  const effectiveInstallments = installmentOptions.includes(Number(installments))
    ? installments
    : String(installmentOptions[0] ?? "");
  const fee = (mode: C.CardMode, count: number) =>
    rules.find((r) => r.mode === mode && count >= r.installmentsFrom && count <= r.installmentsTo)?.feePct ?? null;
  const cardFeePct = {
    debit: fee("debit", 1),
    credit: fee("credit", 1),
    installment:
      installmentMode === "installment_issuer"
        ? fee("installment_issuer", 1)
        : installmentMode === "installment_merchant" && effectiveInstallments
          ? fee("installment_merchant", Number(effectiveInstallments))
          : null,
  };
  const costText =
    costSource === "average"
      ? (row.averageCost?.replace(".", ",") ?? "")
      : costSource === "last"
        ? (row.lastCost?.replace(".", ",") ?? "")
        : typedCost;
  const errors: Record<string, string> = {};
  let cost = "";
  let currentPrice: string | null = null;
  try {
    cost = parseBrazilianMoney(costText, 4);
  } catch {
    errors.cost = "Informe o custo em reais, com até 4 casas decimais.";
  }
  if (price) {
    try {
      currentPrice = parseBrazilianMoney(price);
    } catch {
      errors.price = "Informe o preço em reais, com até 2 casas decimais.";
    }
  }
  const parsedPct: Record<string, string> = {};
  for (const [key] of pctFields) {
    const parsed = C.PercentSchema.safeParse(values[key]?.replace(",", "."));
    if (!parsed.success) errors[key] = "Informe um percentual de 0 a 100, com até 2 casas decimais.";
    else parsedPct[key] = parsed.data;
  }
  const parsedDiscount = C.PercentSchema.safeParse(discount.replace(",", "."));
  if (!parsedDiscount.success) errors.discount = "Informe um desconto de 0 a 100 %.";
  if (
    !errors.minimumMarginPct &&
    !errors.targetMarginPct &&
    Number(parsedPct.minimumMarginPct) > Number(parsedPct.targetMarginPct)
  )
    errors.minimumMarginPct = "A margem mínima não pode passar da meta.";
  const result = Object.keys(errors).length
    ? null
    : C.simulatePrice({
        costPerDose: cost,
        taxPct: parsedPct.taxPct!,
        commissionPct: parsedPct.commissionPct!,
        otherPct: parsedPct.otherVariablePct!,
        targetMarginPct: parsedPct.targetMarginPct!,
        minimumMarginPct: parsedPct.minimumMarginPct!,
        cardFeePct,
        currentPrice,
        discountPct: parsedDiscount.success ? parsedDiscount.data : "0",
      });
  function input(
    key: string,
    label: string,
    value: string,
    onChange: (v: string) => void,
    origin: string,
    readOnly = false,
  ) {
    return (
      <div className="min-w-0 space-y-1" key={key}>
        <label htmlFor={`${prefix}-${key}`} className="text-sm font-medium">
          {label}
        </label>
        <Input
          id={`${prefix}-${key}`}
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          readOnly={readOnly}
          aria-invalid={!!errors[key]}
          aria-describedby={`${prefix}-${key}-help`}
        />
        <div id={`${prefix}-${key}-help`} className="text-xs text-muted-foreground">
          <p>{origin}</p>
          {errors[key] && <p className="text-danger">{errors[key]}</p>}
        </div>
      </div>
    );
  }
  return (
    <div className="min-w-0 space-y-5">
      <p className="text-xs text-muted-foreground">
        Valores digitados são estimativas da simulação. Valores ausentes precisam ser informados; não assumimos zero.
      </p>
      <Filter
        label="Origem do custo por dose"
        value={costSource}
        onChange={setCostSource}
        options={{
          ...(row.averageCost !== null ? { average: "Custo médio do estoque usável" } : {}),
          ...(row.lastCost !== null ? { last: "Último custo" } : {}),
          typed: "Digitar custo",
        }}
      />
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        {input(
          "cost",
          "Custo por dose (R$)",
          costText,
          setTypedCost,
          costSource === "typed"
            ? "Digitado · estimativa"
            : costSource === "average"
              ? "Da API: custo médio do estoque usável"
              : "Da API: último custo",
          costSource !== "typed",
        )}
        {pctFields.map(([key, label]) =>
          input(
            key,
            label,
            values[key] ?? "",
            (v) => {
              setValues((old) => ({ ...old, [key]: v }));
              setEdited((old) => [...new Set([...old, key])]);
            },
            edited.includes(key)
              ? "Digitado · estimativa"
              : entity?.settings?.[key] != null
                ? "Do cadastro do CNPJ"
                : "Não cadastrado: informe para simular",
          ),
        )}
        {input(
          "price",
          "Preço atual (R$)",
          price,
          (v) => {
            setPrice(v);
            setPriceEdited(true);
          },
          priceEdited
            ? "Digitado · estimativa"
            : data.consolidated
              ? "Da API: menor preço vigente no consolidado"
              : "Da API: preço vigente (vazio quando não cadastrado)",
        )}
        {input("discount", "Desconto a simular (%)", discount, setDiscount, "Digitado · simulação sobre o preço atual")}
      </div>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <Filter
          label="Adquirente"
          value={acquirer}
          onChange={setAcquirer}
          options={Object.keys(acquirers).length ? acquirers : { "": "Sem regras de cartão cadastradas" }}
        />
        <Filter
          label="Crédito parcelado"
          value={installmentMode ?? ""}
          onChange={setInstallmentMode}
          options={
            installmentModes.length
              ? Object.fromEntries(installmentModes.map((m) => [m, C.CARD_MODE_LABELS[m]]))
              : { "": "Sem regra de parcelado cadastrada" }
          }
        />
        {installmentMode === "installment_merchant" && (
          <Filter
            label="Parcelas do crédito"
            value={effectiveInstallments}
            onChange={setInstallments}
            options={
              installmentOptions.length
                ? Object.fromEntries(installmentOptions.map((n) => [n, `${n} parcelas`]))
                : { "": "Sem faixa cadastrada" }
            }
          />
        )}
      </div>
      <div className="space-y-2 text-sm">
        {(["debit", "credit", "installment"] as const).map((form) => (
          <p key={form}>
            {C.PRICE_FORM_LABELS[form]}:{" "}
            {cardFeePct[form] === null
              ? "Sem regra de taxa cadastrada para esta forma; preço indisponível."
              : `${percent(Number(cardFeePct[form]))} · das regras de cartão da API`}
          </p>
        ))}
      </div>
      {!result ? (
        <p role="status" className="text-sm">
          Preencha os campos válidos para calcular a simulação.
        </p>
      ) : (
        <div role="region" aria-label="Resultado da simulação" className="space-y-4">
          {(result.impossible ||
            C.PRICE_FORMS.some((f) => (f === "cash" || cardFeePct[f] !== null) && result.recommended[f] === null)) && (
            <p role="alert" className="rounded-lg border border-danger/40 bg-danger-soft p-3 text-danger">
              Tributos, taxas, comissões e margem somam 100 % ou mais: não há preço que cubra. Confira as formas sem
              preço recomendado.
            </p>
          )}
          <p>
            Preço mínimo (margem zero, PIX ou dinheiro): <Value value={result.minimumPrice} />
          </p>
          <Table
            caption="Preços simulados por forma de pagamento"
            labels={["Forma", "Preço recomendado", "Margem no preço atual"]}
          >
            {C.PRICE_FORMS.map((form) => (
              <tr key={form}>
                <td>{C.PRICE_FORM_LABELS[form]}</td>
                <td>
                  <Value
                    value={result.recommended[form]}
                    reason={
                      form !== "cash" && cardFeePct[form] === null
                        ? "Sem regra de taxa cadastrada"
                        : "Percentuais não permitem preço recomendado"
                    }
                  />
                </td>
                <td>
                  <Value
                    value={result.currentMargin[form]}
                    kind="percent"
                    reason="Sem preço atual ou sem regra de taxa"
                  />
                </td>
              </tr>
            ))}
          </Table>
          <dl className="space-y-2 text-sm">
            <div>
              <dt>Maior desconto que mantém a margem mínima (PIX ou dinheiro)</dt>
              <dd>
                <Value value={result.maxDiscountPct} kind="percent" reason="Sem preço atual positivo" />
              </dd>
            </div>
            <div>
              <dt>Preço com desconto</dt>
              <dd>
                <Value value={result.discountedPrice} reason="Sem preço atual positivo" />
              </dd>
            </div>
            <div>
              <dt>Margem com desconto (PIX ou dinheiro)</dt>
              <dd>
                <Value value={result.discountedMargin} kind="percent" reason="Sem preço positivo após desconto" />
              </dd>
            </div>
          </dl>
          {result.discountedMargin !== null && result.discountedMargin < Number(parsedPct.minimumMarginPct) && (
            <SupplyBadge warning>Desconto deixa a margem abaixo da mínima</SupplyBadge>
          )}
        </div>
      )}
    </div>
  );
}
