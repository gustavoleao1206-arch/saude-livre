"use client";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { problemMessage } from "@/lib/api/problem";
import {
  StockPage,
  Section,
  useStock,
  useLoad,
  useCursor,
  Filter,
  Modal,
  dateTime,
  timeLabel,
  SupplyBadge,
  Result,
} from "../shared";
import { day, integer, ManagementState, More, periodLabel } from "./common";
export function RoutinesPage() {
  return (
    <StockPage title="Rotinas automáticas">
      <Routines />
    </StockPage>
  );
}
function Counts({ counts }: { counts: C.StockRoutineCounts | null }) {
  return counts ? (
    <dl className="grid gap-2 text-sm sm:grid-cols-2">
      {C.STOCK_ROUTINE_COUNT_KEYS.filter((key) => counts[key] !== undefined).map((key) => (
        <div key={key} className="flex justify-between gap-3">
          <dt>{C.STOCK_ROUTINE_COUNT_LABELS[key]}</dt>
          <dd className="font-semibold tabular-nums">{integer(counts[key]!)}</dd>
        </div>
      ))}
    </dl>
  ) : (
    <p>Contagens: —</p>
  );
}
export function RunDetails({ run, timezone }: { run: C.StockRoutineRun; timezone: string }) {
  return (
    <div className="space-y-3 text-sm">
      <p>
        <SupplyBadge warning={run.status === "failed"}>{C.STOCK_ROUTINE_RUN_STATUS_LABELS[run.status]}</SupplyBadge> ·
        Tentativa {integer(run.attempt)}
      </p>
      <p>
        Período: {periodLabel(run.periodKey)} · {day(run.periodFrom)} a {day(run.periodTo)}
      </p>
      <p>
        Início: {dateTime(run.startedAt, timezone)} · Fim: {run.finishedAt ? dateTime(run.finishedAt, timezone) : "—"}
      </p>
      <p>{run.requestedBy ? `Reprocessado por ${run.requestedBy}` : "Automática"}</p>
      {run.status === "failed" && (
        <div className="space-y-1 text-danger">
          <p>Falhou (código {run.errorCode ?? "—"})</p>
          {run.nextAttemptAt ? (
            <p>Nova tentativa automática às {timeLabel(run.nextAttemptAt, timezone)}</p>
          ) : (
            run.attempt >= 3 && <p>Use Reprocessar</p>
          )}
        </div>
      )}
      <Counts counts={run.totals} />
      {!!run.units?.length && (
        <details className="rounded-lg border p-3">
          <summary className="cursor-pointer font-medium focus-visible:outline-2 focus-visible:outline-ring">
            Contagens por unidade
          </summary>
          <div className="mt-3 space-y-4">
            {run.units.map((unit) => (
              <section key={unit.unitId}>
                <h4 className="mb-2 font-semibold">{unit.unitName}</h4>
                <Counts counts={unit.counts} />
              </section>
            ))}
          </div>
        </details>
      )}
      {run.reportId && (
        <Link className="inline-block underline" href={`/estoque/relatorios-programados/${run.reportId}`}>
          Abrir relatório
        </Link>
      )}
    </div>
  );
}
function Routines() {
  const { stock } = useStock();
  const state = useLoad(useCallback(() => stock.routines(), [stock]));
  const [routine, setRoutine] = useState("");
  const runs = useCursor(
    useCallback(
      (cursor?: string) =>
        stock.routineRuns({ routine: routine ? C.StockRoutineSchema.parse(routine) : undefined, cursor, limit: 20 }),
      [stock, routine],
    ),
  );
  const [selected, setSelected] = useState<C.StockRoutineState | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const latch = useRef(false);
  async function reprocess() {
    if (!selected || latch.current) return;
    latch.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const run = await stock.runRoutine(selected.routine);
      setMessage(
        `${selected.label}: ${run.status === "failed" ? `Falhou (código ${run.errorCode ?? "—"})` : C.STOCK_ROUTINE_RUN_STATUS_LABELS[run.status]}.`,
      );
      setSelected(null);
      state.reload();
      runs.reload();
    } catch (err) {
      setError(problemMessage(err));
      state.reload();
      runs.reload();
    } finally {
      latch.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <ManagementState {...state} />
      <Result focusKey={message}>{message}</Result>
      {state.data && (
        <>
          <p>
            As rotinas rodam sozinhas a cada 15 minutos: as diárias a partir das 6h, a semanal na segunda-feira e as
            mensais no dia 1 (horário de {state.data.timezone}). Elas contam e guardam; não movimentam estoque, não
            compram e não enviam nada.
          </p>
          {!state.data.canManage && <p>Só o gestor da rede reprocessa as rotinas.</p>}
          {C.STOCK_ROUTINE_CADENCES.map((cadence) => (
            <Section key={cadence} title={{ daily: "Diárias", weekly: "Semanal", monthly: "Mensais" }[cadence]}>
              <div className="grid gap-4 xl:grid-cols-2">
                {state
                  .data!.items.filter((item) => item.cadence === cadence)
                  .map((item) => (
                    <article
                      key={item.routine}
                      aria-label={item.label}
                      className="min-w-0 space-y-4 rounded-xl border p-4 break-words"
                    >
                      <h3 className="font-semibold">{item.label}</h3>
                      <p className="text-sm text-muted-foreground">{item.description}</p>
                      <p>Período atual: {periodLabel(item.currentPeriodKey)}</p>
                      {!item.due && <p>Ainda não é hora: roda a partir das 6h</p>}
                      <p className="text-sm">
                        Última conclusão:{" "}
                        {item.lastSuccessAt ? dateTime(item.lastSuccessAt, state.data!.timezone) : "—"}
                      </p>
                      {item.lastRun ? (
                        <RunDetails run={item.lastRun} timezone={state.data!.timezone} />
                      ) : (
                        <p>Nenhuma execução ainda.</p>
                      )}
                      {state.data!.canManage && item.canReprocess && (
                        <Button
                          variant="outline"
                          onClick={() => {
                            setSelected(item);
                            setError("");
                          }}
                          aria-label={`Reprocessar ${item.label}`}
                        >
                          Reprocessar
                        </Button>
                      )}
                    </article>
                  ))}
              </div>
            </Section>
          ))}
        </>
      )}
      <Section title="Execuções">
        <Filter
          label="Rotina"
          value={routine}
          onChange={setRoutine}
          options={{
            "": "Todas as rotinas",
            ...Object.fromEntries(C.STOCK_ROUTINES.map((key) => [key, C.STOCK_ROUTINE_CATALOG[key].label])),
          }}
        />
        <ManagementState loading={runs.busy} error={runs.error} reload={runs.reload} />
        {!runs.busy && !runs.error && !runs.items.length && <p>Nenhuma execução com estes filtros.</p>}
        {state.data && (
          <ul className="space-y-4">
            {runs.items.map((run) => (
              <li key={run.id} className="space-y-3 rounded-xl border p-4">
                <h3 className="font-semibold">{C.STOCK_ROUTINE_CATALOG[run.routine].label}</h3>
                <RunDetails run={run} timezone={state.data!.timezone} />
              </li>
            ))}
          </ul>
        )}
        <More list={runs} />
      </Section>
      {selected && (
        <Modal
          title={`Reprocessar ${selected.label}`}
          description={`Roda agora o período ${periodLabel(selected.currentPeriodKey)}. Não movimenta estoque, não compra e não envia nada.`}
          onClose={() => {
            if (!busy) setSelected(null);
          }}
        >
          <p role="alert">{error}</p>
          <div className="flex flex-wrap gap-3">
            <Button loading={busy} onClick={() => void reprocess()}>
              Confirmar reprocessamento
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => setSelected(null)}>
              Cancelar
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
