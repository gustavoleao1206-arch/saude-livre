"use client";
import { useCallback, useState } from "react";
import { useFormContext } from "react-hook-form";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Filter, Section, SupplyBadge, useLoad, useStock } from "../shared";
import { number, ResourceState } from "@/features/purchases/quotes/common";

export function MinimumSuggestions({ editable = false }: { editable?: boolean }) {
  const { stock, unitId } = useStock();
  const form = useFormContext();
  const [level, setLevel] = useState("95");
  const [cycle, setCycle] = useState(String(C.STOCK_PLANNING_RULES.defaultCycleDays));
  const [lead, setLead] = useState("");
  const [override, setOverride] = useState(false);
  const [notice, setNotice] = useState("");
  const query = C.StockMinimumSuggestionQuerySchema.safeParse({
    unitId,
    serviceLevel: level,
    cycleDays: cycle,
    leadTimeDays: lead || undefined,
    leadTimeOverride: String(override),
  });
  const state = useLoad(
    useCallback(() => {
      const q = C.StockMinimumSuggestionQuerySchema.safeParse({
        unitId,
        serviceLevel: level,
        cycleDays: cycle,
        leadTimeDays: lead || undefined,
        leadTimeOverride: String(override),
      });
      return q.success ? stock.minimumSuggestions(q.data) : Promise.resolve(null);
    }, [stock, unitId, level, cycle, lead, override]),
  );
  function apply(items: C.StockMinimumSuggestion[]) {
    if (!editable || !form || !state.data?.canApply) return;
    const rows = form.getValues("minimums") as { vaccineId: string }[];
    for (const item of items) {
      const i = rows.findIndex((r) => r.vaccineId === item.vaccineId);
      if (i < 0 || item.state !== "ok" || !item.suggested) continue;
      form.setValue(`minimums.${i}.minDoses`, item.suggested.minimum, { shouldDirty: true });
      form.setValue(`minimums.${i}.idealDoses`, item.suggested.ideal, { shouldDirty: true });
      form.setValue(`minimums.${i}.maxDoses`, item.suggested.maximum, { shouldDirty: true });
    }
    setNotice("Sugestão copiada para o formulário. Revise os números e clique em Salvar.");
  }
  return (
    <Section title="Sugestão do sistema">
      <div className="grid gap-3 sm:grid-cols-3">
        <Filter
          label="Nível de serviço"
          value={level}
          onChange={setLevel}
          options={Object.fromEntries(C.SERVICE_LEVELS.map((l) => [l, `${l}% (z = ${number(C.SERVICE_LEVEL_Z[l])})`]))}
        />
        <Filter label="Ciclo de compra (dias)" value={cycle} onChange={setCycle} type="number" />
        <Filter label="Prazo de entrega informado (dias, opcional)" value={lead} onChange={setLead} type="number" />
      </div>
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} />
        Usar este prazo para todas as vacinas
      </label>
      {!query.success && <p role="alert">{query.error.issues.map((i) => i.message).join(". ")}</p>}
      <ResourceState state={state} />
      <p>A capacidade da geladeira não está cadastrada: o máximo não considera o espaço físico.</p>
      <p>Usar a sugestão só copia os números para o formulário; revise e clique em Salvar para gravar.</p>
      <p role="status">{notice}</p>
      {state.data && !state.loading && !state.error && (
        <>
          {editable && state.data.canApply && (
            <Button
              className="h-auto min-h-11 max-w-full whitespace-normal"
              type="button"
              variant="outline"
              disabled={!state.data.items.some((i) => i.state === "ok" && i.suggested)}
              onClick={() => apply(state.data!.items)}
            >
              Usar todas as sugestões
            </Button>
          )}
          {!state.data.items.length && <p>Nenhuma vacina disponível para calcular a sugestão.</p>}
          {state.data.items.map((item) => (
            <article key={item.vaccineId} className="space-y-3 rounded-lg border p-4">
              <h3 className="font-semibold">{item.vaccineName}</h3>
              <SupplyBadge>{C.STOCK_MINIMUM_SUGGESTION_STATE_LABELS[item.state]}</SupplyBadge>
              <div className="grid gap-3 sm:grid-cols-2">
                <p>
                  Cadastrado: mínimo {number(item.current.minimum)} · ideal {number(item.current.ideal)} · máximo{" "}
                  {number(item.current.maximum)}
                </p>
                <p>
                  {item.suggested
                    ? `Sugerido: mínimo ${number(item.suggested.minimum)} · ideal ${number(item.suggested.ideal)} · máximo ${number(item.suggested.maximum)}`
                    : item.state === "lead_time_unknown"
                      ? "Informe o prazo de entrega acima para calcular."
                      : item.state === "insufficient_history"
                        ? `São necessários ao menos ${C.STOCK_PLANNING_RULES.minHistoryDays} dias de histórico e ${C.STOCK_PLANNING_RULES.minOutflowDays} dias com saída.`
                        : "Sem saída no período para calcular."}
                </p>
              </div>
              {item.warnings.map((w) => (
                <p key={w}>{C.STOCK_MINIMUM_WARNING_LABELS[w]}</p>
              ))}
              <details>
                <summary className="cursor-pointer text-link" aria-label={`Ver a conta de ${item.vaccineName}`}>
                  Ver a conta<span className="sr-only"> de {item.vaccineName}</span>
                </summary>
                <MinimumCalculation item={item} z={state.data!.z} cycle={state.data!.cycleDays} />
              </details>
              {editable && state.data!.canApply && item.state === "ok" && item.suggested && (
                <Button
                  className="h-auto min-h-11 max-w-full whitespace-normal"
                  type="button"
                  variant="outline"
                  aria-label={`Usar a sugestão de ${item.vaccineName}`}
                  onClick={() => apply([item])}
                >
                  Usar a sugestão<span className="sr-only"> de {item.vaccineName}</span>
                </Button>
              )}
            </article>
          ))}
        </>
      )}
    </Section>
  );
}
function MinimumCalculation({ item, z, cycle }: { item: C.StockMinimumSuggestion; z: number; cycle: number }) {
  const i = item.inputs,
    s = item.suggested;
  return (
    <div className="mt-3 space-y-2 text-sm">
      <p>
        Histórico: {number(i.historyDays)} dias · dias com saída: {number(i.outflowDays)} · total: {number(i.outflow)}{" "}
        doses.
      </p>
      <p>
        μ: {number(i.dailyMean)} por dia · σ: {number(i.dailyStdDev)} por dia.
      </p>
      <p>
        Prazo usado (L): {number(i.leadTimeUsed)}
        {i.leadTimeUsed !== null && " dias"} · origem:{" "}
        {i.leadTimeSource === "history"
          ? "Histórico"
          : i.leadTimeSource === "informed"
            ? "Informado na tela"
            : "Desconhecida"}
        .
      </p>
      {i.leadTime && (
        <p>
          ≈ {number(i.leadTime.days)} dias ({number(i.leadTime.samples)} pedidos),{" "}
          {C.LEAD_TIME_BASE_LABELS[i.leadTime.basis]}.
        </p>
      )}
      <p>
        Desvio do prazo (σL): {number(i.leadTimeStdDev)} dias · validade na chegada: {number(i.shelfLifeDays)}
        {i.shelfLifeDays !== null && " dias"} · agendadas no ciclo: {number(i.scheduledNextCycle)}.
      </p>
      <p>
        Segurança = z × √(L × σ² + μ² × σL²); mínimo = μ × L + segurança; ideal = segurança + μ × ciclo; máximo = mínimo
        + μ × ciclo, limitado pela validade.
      </p>
      {i.shelfLifeDays !== null && (
        <p>
          Limite pela validade: μ × máx(0, validade na chegada − {C.STOCK_PLANNING_RULES.shelfLifeMarginDays}) ={" "}
          {number(i.dailyMean)} × máx(0, {number(i.shelfLifeDays)} − {C.STOCK_PLANNING_RULES.shelfLifeMarginDays}). A
          API arredonda e aplica o limite ao máximo.
        </p>
      )}
      {s && i.leadTimeUsed !== null && (
        <>
          <p>
            Segurança = {number(z)} × √({number(i.leadTimeUsed)} × {number(i.dailyStdDev)}² + {number(i.dailyMean)}² ×{" "}
            {number(i.leadTimeStdDev)}²) → {number(s.safety)} doses.
          </p>
          <p>
            Mínimo = {number(i.dailyMean)} × {number(i.leadTimeUsed)} + segurança → {number(s.minimum)}.
          </p>
          <p>
            Ideal = segurança + {number(i.dailyMean)} × {number(cycle)} → {number(s.ideal)}.
          </p>
          <p>
            Máximo = mínimo + {number(i.dailyMean)} × {number(cycle)} → {number(s.maximum)}
            {s.cappedByShelfLife ? " (limitado pela validade)" : ""}.
          </p>
        </>
      )}
    </div>
  );
}
