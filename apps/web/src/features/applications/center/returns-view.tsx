"use client";
import Link from "next/link";
import { useCallback, useMemo, useState } from "react";
import * as C from "@sl/contracts";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { RecordAction } from "@/components/ds/record-actions";
import {
  type Applied,
  AppliedFilters,
  Chip,
  Choice,
  Details,
  MoreFilters,
  Panel,
  SearchBox,
  shortDate,
  Toolbar,
} from "@/features/finance/workspace/ui";
import { useList } from "@/features/finance/workspace/use-list";
import { useDebounced, useLoad } from "@/features/purchases/shared";
import { CancelForecast, ForecastDialog, type ForecastTarget } from "./forecast-dialog";
import { FormDialog, TextField, useSaving } from "./form";
import { CenterFrame } from "./frame";
import { scheduleHref } from "./links";
import {
  APPOINTMENT_TEXT,
  dayAndHour,
  doseNumber,
  hour,
  Note,
  PersonLine,
  relativeDay,
  useCenter,
  useVaccineOptions,
} from "./shared";
import { CenterCell, CenterRow, CenterTable, CountTabs, ListState, RowMenu } from "./table";
import { oneOf, useCenterScope, useCenterUrl, useRemembered, validId, zoneOf } from "./url";

type Row = C.VaccinationReturn & { id: string };
const EMPTY: Record<C.VaccinationReturnView, string> = {
  overdue: "Nenhum retorno em atraso",
  next: "Nenhum retorno com data nos próximos dias",
  review: "Nenhuma data esperando validação",
  scheduled: "Nenhum retorno com horário marcado",
  all: "Nenhum retorno encontrado",
};

/** Os retornos: o que passou da data, o que vem, o que espera um profissional e o que já tem horário. */
export function ReturnsView() {
  const { api, session, can } = useCenter();
  const scope = useCenterScope();
  const { params, update, go } = useCenterUrl();
  const [typed, setTyped] = useRemembered("central-retornos");
  const search = useDebounced(typed.trim(), 350);
  const view = oneOf(C.VACCINATION_RETURN_VIEWS, params.get("ver")) ?? (search ? "all" : "overdue");
  const vaccineId = validId(params.get("vacina"));
  const [meta, setMeta] = useState<Pick<C.VaccinationReturnsPage, "today" | "counts">>();
  const loader = useCallback(
    async (cursor?: string) => {
      const page = await api.returns({ unitId: scope.unitId, view, search, vaccineId, cursor: cursor ?? null });
      if (!cursor) setMeta({ today: page.today, counts: page.counts });
      return { items: page.items.map((i): Row => ({ ...i, id: i.key })), nextCursor: page.nextCursor };
    },
    [api, scope.unitId, view, search, vaccineId],
  );
  const list = useList(loader);
  const seen = useMemo(() => list.items.map((i) => i.vaccine), [list.items]);
  const vaccines = useVaccineOptions(seen);
  const today = meta?.today ?? C.localDateTimeOf(new Date(), scope.timezone).date;
  const [forecasting, setForecasting] = useState<ForecastTarget>();
  const [cancelling, setCancelling] = useState<Row>();
  const canApply = can("applications.write");
  const clear = () => {
    setTyped("");
    update({ vacina: null, ver: null });
  };
  const applied: Applied[] = [
    ...(search ? [{ key: "busca", label: `Busca: ${search}`, onRemove: () => setTyped("") }] : []),
    ...(vaccineId
      ? [
          {
            key: "vacina",
            label: vaccines.find((v) => v.id === vaccineId)?.name ?? "Vacina escolhida",
            onRemove: () => update({ vacina: null }),
          },
        ]
      : []),
  ];
  return (
    <CenterFrame view="retornos" subtitle="retornos e datas previstas">
      <Panel>
        <div className="space-y-3 border-b p-3 sm:p-4">
          <Toolbar>
            <SearchBox
              label="Buscar nos retornos"
              placeholder="Nome ou código da pessoa"
              value={typed}
              onChange={setTyped}
            />
            <MoreFilters count={vaccineId ? 1 : 0}>
              <Choice
                label="Vacina"
                value={vaccineId ?? ""}
                options={[["", "Todas"], ...vaccines.map((v) => [v.id, v.name] as const)]}
                onChange={(v) => update({ vacina: v || null })}
              />
            </MoreFilters>
          </Toolbar>
          <CountTabs
            label="Retornos"
            value={view}
            options={C.VACCINATION_RETURN_VIEWS.map((v) => ({
              id: v,
              label: C.VACCINATION_RETURN_VIEW_LABELS[v],
              count: meta?.counts?.[v],
            }))}
            onChange={(v) => update({ ver: v })}
          />
          <AppliedFilters items={applied} onClear={clear} />
        </div>
        {list.items.length > 0 && (
          <CenterTable
            caption="Retornos"
            columns={[
              { label: "Data", kind: "when" },
              { label: "Paciente", kind: "main" },
              { label: "Vacina e dose", kind: "info" },
              { label: "Situação", kind: "info" },
              { label: "De onde vem a data", kind: "extra" },
              { label: "Ação", kind: "action" },
            ]}
          >
            {list.items.map((r) => {
              const zone = zoneOf(session, r.unit.id);
              const here = r.unit.id === session.activeUnitId;
              const define = () =>
                setForecasting({
                  unitId: r.unit.id,
                  person: r.patient,
                  vaccine: r.vaccine,
                  entitlementId: r.entitlementId,
                });
              const actions: RecordAction[] = [
                ...(canApply && here && r.entitlementId
                  ? [
                      {
                        key: "conferir",
                        label: "Conferir dose agora",
                        onSelect: () => go("sala", { periodo: "all", entitlementId: r.entitlementId, ver: null }),
                      },
                    ]
                  : []),
                ...(canApply && here && r.forecast?.status !== "review"
                  ? [{ key: "data", label: r.forecast ? "Rever a data" : "Definir a data", onSelect: define }]
                  : []),
                ...(canApply && here && r.forecast
                  ? [
                      {
                        key: "cancelar",
                        label: "Cancelar o retorno",
                        tone: "danger" as const,
                        onSelect: () => setCancelling(r),
                      },
                    ]
                  : []),
                ...(can("applications.read")
                  ? [
                      {
                        key: "card",
                        label: "Ver carteira",
                        onSelect: () => go("carteira", { pessoa: r.patient.personId }),
                      },
                    ]
                  : []),
              ];
              const schedule =
                here && can("appointments.manage") && !r.appointment
                  ? scheduleHref(r.patient.personId, r.entitlementId, r.day)
                  : null;
              const name = `${r.vaccine.name}, ${r.patient.name}`;
              return (
                <CenterRow
                  key={r.id}
                  name={r.patient.name}
                  when={
                    r.day ? (
                      <>
                        <span className={r.overdue ? "block font-semibold text-danger" : "block font-semibold"}>
                          {shortDate(r.day)}
                          {r.appointment ? ` ${hour(r.appointment.startsAt, zone)}` : ""}
                        </span>
                        <span className="block text-xs text-muted-foreground">{relativeDay(r.day, today)}</span>
                      </>
                    ) : (
                      <span className="font-semibold">Sem data</span>
                    )
                  }
                >
                  <CenterCell kind="main">
                    <span className="block font-semibold">{r.patient.name}</span>
                    <PersonLine person={r.patient} today={today} />
                    {scope.all && <span className="block text-xs font-medium">{r.unit.name}</span>}
                  </CenterCell>
                  <CenterCell kind="info">
                    <span className="block font-medium">{r.vaccine.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {doseNumber(r.number, r.count) ??
                        `${r.dose ? `${C.APPLICATION_DOSE_LABELS[r.dose]} · ` : ""}Ainda não contratada`}
                    </span>
                  </CenterCell>
                  <CenterCell kind="info">
                    <span className="flex flex-wrap gap-1">
                      {r.appointment ? (
                        <Chip tone="info">{APPOINTMENT_TEXT[r.appointment.status]}</Chip>
                      ) : r.forecast?.status === "review" ? (
                        <Chip tone="warning">Para revisão</Chip>
                      ) : r.overdue ? (
                        <Chip tone="danger">Atrasado</Chip>
                      ) : (
                        <Chip>Sem horário</Chip>
                      )}
                    </span>
                  </CenterCell>
                  <CenterCell kind="extra">
                    {r.dayBasis
                      ? C.VACCINATION_DAY_BASIS_LABELS[r.dayBasis]
                      : r.forecast
                        ? C.VACCINATION_FORECAST_BASIS_LABELS[r.forecast.basis]
                        : "O profissional define"}
                  </CenterCell>
                  <CenterCell kind="action">
                    {r.forecast?.status === "review" && canApply && here ? (
                      <Button size="sm" className="h-9 px-3" aria-label={`Validar data: ${name}`} onClick={define}>
                        Validar data
                      </Button>
                    ) : r.appointment && can("appointments.read") ? (
                      <Button asChild size="sm" variant="outline" className="h-9 px-3">
                        <Link
                          href={`/agendamentos/${r.appointment.id}`}
                          aria-label={`Abrir o agendamento: ${name}, ${dayAndHour(r.appointment.startsAt, zone)}`}
                        >
                          Abrir agendamento
                        </Link>
                      </Button>
                    ) : schedule ? (
                      <Button asChild size="sm" className="h-9 px-3">
                        <Link href={schedule} aria-label={`Agendar retorno: ${name}`}>
                          Agendar retorno
                        </Link>
                      </Button>
                    ) : null}
                    <RowMenu label={name} actions={actions} />
                  </CenterCell>
                </CenterRow>
              );
            })}
          </CenterTable>
        )}
        <ListState
          list={list}
          noun={["retorno", "retornos"]}
          total={meta?.counts?.[view]}
          empty={{
            title: applied.length ? "Nenhum retorno encontrado para estes filtros" : EMPTY[view],
            description:
              "O retorno aparece quando a dose contratada tem data prevista, ou quando um profissional define a data depois de aplicar.",
            action: (
              <div className="flex flex-wrap justify-center gap-2">
                {view !== "all" && <Button onClick={() => update({ ver: "all" })}>Ver todos os retornos</Button>}
                {applied.length > 0 && (
                  <Button variant="outline" onClick={clear}>
                    Limpar filtros
                  </Button>
                )}
              </div>
            ),
          }}
        />
      </Panel>
      {(can("applications.read") || canApply) && <Rules />}
      {forecasting && (
        <ForecastDialog
          target={forecasting}
          onClose={() => setForecasting(undefined)}
          onDone={() => {
            setForecasting(undefined);
            list.reload();
          }}
        />
      )}
      {cancelling?.forecast && (
        <CancelForecast
          forecast={cancelling.forecast}
          person={cancelling.patient.name}
          onClose={() => setCancelling(undefined)}
          onDone={() => {
            setCancelling(undefined);
            list.reload();
          }}
        />
      )}
    </CenterFrame>
  );
}

/** A versão das regras do calendário: sem a aprovação do responsável técnico, a data calculada só entra para revisão. */
function Rules() {
  const { api } = useCenter();
  const state = useLoad(useCallback(() => api.scheduleRules(), [api]));
  const [deciding, setDeciding] = useState<"approved" | "revoked">();
  const r = state.data;
  if (!r) return null;
  return (
    <Details title="Regras do calendário" aside={r.approved ? "Aprovadas" : "Esperando aprovação"}>
      <div className="space-y-3 text-sm">
        <p>
          Versão em uso: <span className="font-medium">{r.version}</span>.
        </p>
        <Note tone={r.approved ? "info" : "warning"}>
          {r.approved
            ? "As datas calculadas por estas regras podem ser validadas por quem aplica."
            : "Enquanto o responsável técnico não aprovar, as datas calculadas por estas regras entram só para revisão."}
        </Note>
        {r.decision && (
          <p className="text-xs text-muted-foreground">
            {r.decision.kind === "approved" ? "Aprovadas" : "Aprovação retirada"} por {r.decision.name},{" "}
            {r.decision.registry.council} {r.decision.registry.number}/{r.decision.registry.uf}, em{" "}
            {shortDate(r.decision.at)}
            {r.decision.note ? ` · ${r.decision.note}` : ""}
          </p>
        )}
        {r.canDecide && (
          <Button variant="outline" onClick={() => setDeciding(r.approved ? "revoked" : "approved")}>
            {r.approved ? "Retirar a aprovação" : "Aprovar estas regras"}
          </Button>
        )}
      </div>
      {deciding && (
        <Decide
          version={r.version}
          decision={deciding}
          onClose={() => setDeciding(undefined)}
          onDone={() => {
            setDeciding(undefined);
            state.reload();
          }}
        />
      )}
    </Details>
  );
}
function Decide({
  version,
  decision,
  onClose,
  onDone,
}: {
  version: string;
  decision: "approved" | "revoked";
  onClose: () => void;
  onDone: () => void;
}) {
  const { api } = useCenter();
  const saving = useSaving();
  const [note, setNote] = useState("");
  const approving = decision === "approved";
  return (
    <FormDialog
      title={approving ? "Aprovar as regras do calendário" : "Retirar a aprovação"}
      description={`Versão ${version}. O seu nome e o seu registro profissional ficam gravados.`}
      submit={approving ? "Aprovar" : "Retirar a aprovação"}
      tone={approving ? undefined : "danger"}
      saving={saving}
      onClose={onClose}
      onSubmit={() => {
        if (!approving && note.trim().length < 3) {
          saving.fail("Escreva o motivo.", { note: "Escreva ao menos 3 caracteres." });
          return;
        }
        const input = { version, decision, note: note.trim() || null };
        void saving.run(
          input,
          () => api.decideScheduleRules(input),
          () => {
            toast.success(approving ? "Regras aprovadas." : "Aprovação retirada.");
            onDone();
          },
        );
      }}
    >
      <Note tone="warning">
        {approving
          ? "Aprovar é uma decisão clínica do responsável técnico. As datas continuam sendo validadas uma a uma por quem aplica."
          : "As datas já validadas continuam valendo. As próximas entram só para revisão."}
      </Note>
      <TextField
        id="note"
        label={approving ? "Observação (opcional)" : "Motivo"}
        max={300}
        value={note}
        error={saving.fields.note}
        onChange={setNote}
      />
    </FormDialog>
  );
}
