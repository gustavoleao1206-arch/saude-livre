"use client";
import { useCallback } from "react";
import { LoadState, Section, formatMoney, useLoad } from "@/features/sales/shared";
import { usePackageWorkspace } from "./rollout";
import { priceDifference } from "./catalog-model";
import { PackageTable } from "./statement";
import { usePackages } from "./shared";
export function CommercialSummary({ id, unitId }: { id: string; unitId: string }) {
  const api = usePackages();
  const workspace = usePackageWorkspace();
  const state = useLoad(useCallback(() => api.pricing(id, unitId), [api, id, unitId]));
  const p = state.data;
  const money = (v: string | null) => (v === null ? "Preço não cadastrado" : formatMoney(v));
  return (
    <Section title="Resumo comercial na unidade ativa">
      <LoadState state={state} />
      {p && (
        <>
          <PackageTable
            caption="Preços avulsos da composição atual"
            labels={["Vacina", "Doses", "Preço avulso", "Subtotal"]}
            rows={p.items.map((i) => ({
              key: String(i.position),
              cells: [
                i.vaccineName,
                i.doses,
                money(i.unitPrice),
                i.subtotal === null ? "Indisponível" : money(i.subtotal),
              ],
            }))}
          />
          {p.items
            .filter((i) => i.unitPrice === null)
            .map((i) => (
              <p key={i.position}>Falta o preço avulso de {i.vaccineName}.</p>
            ))}
          <p>Soma dos avulsos: {p.listTotal === null ? "Indisponível: faltam preços avulsos." : money(p.listTotal)}</p>
          <p>Preço do pacote: {money(p.packagePrice)}</p>
          {workspace ? (
            <p>
              {priceDifference(p.listTotal, p.packagePrice) ??
                "Para calcular a diferença, cadastre os preços que faltam."}
            </p>
          ) : (
            <p>
              Desconto:{" "}
              {p.discount === null || p.discountPercent === null
                ? "Indisponível: cadastre os preços que faltam."
                : `${money(p.discount)} (${new Intl.NumberFormat("pt-BR").format(Number(p.discountPercent))}%)`}
            </p>
          )}
        </>
      )}
    </Section>
  );
}
