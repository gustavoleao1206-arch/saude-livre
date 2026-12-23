"use client";
import { useCallback, useId } from "react";
import { Handshake } from "lucide-react";
import * as C from "@sl/contracts";
import { useCompaniesRedesign } from "@/features/companies/redesign/rollout";
import { dateLabel, formatMoney, LoadState, selectClass, useCommerce, useLoad } from "./shared";
import type { Cart } from "./quick-sale-model";

/**
 * (ADR-0067) Os convênios que valem hoje na unidade. Só com as telas novas ligadas, ou quando a venda aberta já tem um:
 * sem isso, nada muda no balcão.
 */
export function useAgreements(cart: Cart) {
  const { sales, unitId, can } = useCommerce();
  const enabled = useCompaniesRedesign();
  const wanted = (enabled || !!cart.agreement) && cart.customerKind === "person" && can("sales.write");
  return useLoad(
    useCallback(async () => (wanted ? (await sales.agreements({ unitId })).items : []), [sales, unitId, wanted]),
  );
}

export function AgreementPicker({
  agreements,
  state,
  cart,
  choose,
}: {
  agreements: C.SaleAgreement[];
  state: ReturnType<typeof useAgreements>;
  cart: Cart;
  choose: (next: { contractId: string; confirmed: boolean } | null) => void;
}) {
  const id = useId();
  const chosen = cart.agreement;
  const agreement = agreements.find((a) => a.contractId === chosen?.contractId);
  if (!agreements.length && !chosen) return state.error ? <LoadState state={state} /> : null;
  return (
    <div className="min-w-0 space-y-2 border-t pt-3">
      <label htmlFor={id} className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Handshake className="size-4 text-primary" aria-hidden />
        Convênio
      </label>
      <select
        id={id}
        className={selectClass}
        value={chosen?.contractId ?? ""}
        onChange={(e) => choose(e.target.value ? { contractId: e.target.value, confirmed: false } : null)}
      >
        <option value="">Sem convênio</option>
        {agreements.map((a) => (
          <option key={a.contractId} value={a.contractId}>
            {a.companyName} · contrato nº {a.contractNumber}
          </option>
        ))}
        {chosen && !agreement && <option value={chosen.contractId}>Convênio desta venda</option>}
      </select>
      <LoadState state={state} />
      {chosen && !agreement && !state.loading && !state.error && (
        <p role="alert" className="text-sm text-danger">
          Este convênio não vale mais hoje nesta unidade. Escolha outro ou siga sem convênio.
        </p>
      )}
      {agreement && (
        <div className="space-y-2 rounded-lg bg-primary/5 p-3 text-sm">
          <p className="text-xs text-muted-foreground">
            A pessoa paga no caixa pelo preço do convênio, sem outro desconto.
            {agreement.endsOn && ` Vale até ${dateLabel(agreement.endsOn)}.`}
          </p>
          {agreement.beneficiaries && (
            <p className="break-words">
              <span className="text-muted-foreground">
                {agreement.eligibility === agreement.beneficiaries
                  ? "Quem tem direito e o que apresentar · "
                  : "Quem tem direito · "}
              </span>
              {agreement.beneficiaries}
            </p>
          )}
          {agreement.eligibility && agreement.eligibility !== agreement.beneficiaries && (
            <p className="break-words">
              <span className="text-muted-foreground">O que apresentar · </span>
              {agreement.eligibility}
            </p>
          )}
          <label className="flex items-start gap-2 font-medium">
            <input
              type="checkbox"
              className="mt-0.5 size-5 shrink-0"
              checked={chosen!.confirmed}
              onChange={(e) => choose({ contractId: agreement.contractId, confirmed: e.target.checked })}
            />
            Conferi que a pessoa tem direito a este convênio
          </label>
        </div>
      )}
    </div>
  );
}

/** De onde veio o preço de um item já gravado na venda. */
export function PriceSource({ item }: { item: C.SaleItem }) {
  const source = item.priceSource;
  if (!source) return null;
  return (
    <p className="text-xs text-muted-foreground">
      Preço do contrato nº {source.contractNumber} · {source.companyName}
      {source.regularPrice && source.regularPrice !== item.listPrice && (
        <> · tabela da clínica {formatMoney(source.regularPrice)}</>
      )}
    </p>
  );
}
