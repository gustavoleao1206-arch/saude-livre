"use client";
// Partes da tela de preços usadas pela tela anterior e pela nova (ADR-0062): os formulários de serviço, a tabela de
// alçadas, a escolha do pacote e a vigência. As duas telas gravam pelas mesmas rotas e com as mesmas regras.
import { useCallback, useState } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { usePackages } from "@/features/packages/shared";
import { SupplyForm, CommerceForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import {
  useCommerce,
  useLoad,
  LoadState,
  Section,
  Field,
  Notice,
  Result,
  brazilianMoneySchema,
  moneyInput,
  allPages,
} from "./shared";

export const futureDate = z.string().transform((v, ctx) => {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) {
    ctx.addIssue({ code: "custom", message: "Selecione uma data e hora válidas." });
    return z.NEVER;
  }
  return d.toISOString();
});

/** Cadastro ou edição do serviço vendável. */
export function ServiceForm({ service, onDone }: { service: C.SaleService | "new"; onDone: () => void }) {
  const { sales } = useCommerce();
  return (
    <SupplyForm
      schema={C.SaleServiceCreateRequestSchema}
      defaults={
        service === "new" ? { name: "", description: null } : { name: service.name, description: service.description }
      }
      label="Salvar serviço"
      onSave={async (v) => {
        if (service === "new") await sales.createService(v);
        else await sales.updateService(service.id, { ...v, version: service.version });
        onDone();
      }}
    >
      <Field name="name" label="Nome do serviço" />
      <Field name="description" label="Descrição" type="textarea" />
    </SupplyForm>
  );
}

/** Desativa ou reativa o serviço, com a trava de versão. */
export function ServiceStatusForm({ service, onDone }: { service: C.SaleService; onDone: () => void }) {
  const { sales } = useCommerce();
  return (
    <CommerceForm
      schema={C.SaleVersionRequestSchema}
      defaults={{ version: service.version }}
      onSave={async (v) => {
        await sales[service.status === "active" ? "deactivateService" : "reactivateService"](service.id, v);
        onDone();
      }}
    >
      <p>{service.name}</p>
    </CommerceForm>
  );
}

export function PackagePriceItem() {
  const api = usePackages();
  const state = useLoad(
    useCallback(() => allPages((cursor) => api.list({ status: "active", cursor, limit: 100 })), [api]),
  );
  return (
    <>
      <LoadState state={state} />
      <Field name="itemId" label="Item" options={Object.fromEntries((state.data ?? []).map((p) => [p.id, p.name]))} />
    </>
  );
}

/** A tabela de alçadas de desconto. `compact`: os campos em grade, sem a moldura da seção (tela nova). */
export function DiscountLimits({ compact = false }: { compact?: boolean }) {
  const { sales } = useCommerce();
  const state = useLoad(useCallback(() => sales.discountLimits(), [sales]));
  const [result, setResult] = useState("");
  const schema = z
    .object({ limits: z.array(z.object({ roleId: z.string(), maxPercent: brazilianMoneySchema() })) })
    .transform(contractInput(C.SaleDiscountLimitsUpdateRequestSchema));
  const fields = (data: C.SaleDiscountLimitList) =>
    data.items.map((r, i) => (
      <Field
        key={r.roleId}
        name={`limits.${i}.maxPercent`}
        label={`${r.roleName} · ${r.scope === "network" ? "rede" : "unidade"} (%)`}
        type="money"
        help="Percentual de 0 a 100, com até duas casas decimais."
      />
    ));
  const body = (
    <>
      <LoadState state={state} />
      <Result>{result}</Result>
      <Notice>
        Salvar substitui a tabela inteira. Papéis sem limite configurado têm alçada de 0%. Vale o maior limite entre os
        papéis da pessoa na unidade e na rede.
      </Notice>
      {state.data && (
        <CommerceForm
          key={JSON.stringify(state.data)}
          schema={schema}
          defaults={{
            limits: state.data.items.map((r) => ({ roleId: r.roleId, maxPercent: moneyInput(r.maxPercent ?? "0.00") })),
          }}
          label="Salvar tabela de alçadas"
          onSave={async (v) => {
            await sales.updateDiscountLimits(v);
            state.reload();
            setResult("Tabela de alçadas substituída.");
          }}
        >
          {compact ? (
            <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">{fields(state.data)}</div>
          ) : (
            fields(state.data)
          )}
        </CommerceForm>
      )}
    </>
  );
  if (!compact) return <Section title="Alçadas de desconto">{body}</Section>;
  return (
    <section aria-labelledby="alcadas-titulo" className="min-w-0 space-y-4">
      <h2 id="alcadas-titulo" className="text-lg font-semibold">
        Alçadas de desconto
      </h2>
      {body}
    </section>
  );
}
