"use client";
import Link from "next/link";
import { useCallback, useMemo, useState } from "react";
import * as C from "@sl/contracts";
import { Search } from "lucide-react";
import { EmptyState } from "@/components/ds/empty-state";
import { Button } from "@/components/ui/button";
import type { RecordAction } from "@/components/ds/record-actions";
import {
  Chip,
  Details,
  Loading,
  Panel,
  Problem,
  SearchBox,
  shortDate,
  type Tone,
} from "@/features/finance/workspace/ui";
import { createPatientsData } from "@/features/patients/data";
import { SupplyError, useDebounced, useLoad } from "@/features/purchases/shared";
import { AdultVaccinationCard } from "../adult-vaccination-card";
import { ExternalDoseForm } from "../external-doses";
import { PrintVaccinationCard, VaccinationCard } from "../vaccination-card";
import { VaccinationStatus } from "../vaccination-status";
import { ForecastDialog, type ForecastTarget } from "./forecast-dialog";
import { CenterFrame } from "./frame";
import { scheduleHref } from "./links";
import { RecordDrawer } from "./record-drawer";
import { ageText, dayAndHour, doseNumber, Note, originText, PersonLine, useCenter } from "./shared";
import { RowMenu } from "./table";
import { useCenterScope, useCenterUrl, useRemembered, validId, viewHref, zoneOf } from "./url";
import "../print.css";

/** A carteira: o que está confirmado, o que veio de outro local, o previsto e o contratado, sem misturar. */
export function CardView() {
  const { params, update } = useCenterUrl();
  const personId = validId(params.get("pessoa"));
  return (
    <CenterFrame
      view="carteira"
      subtitle="doses confirmadas, previstas e contratadas"
      action={
        personId ? (
          <Button variant="outline" className="bg-card" onClick={() => update({ pessoa: null, registro: null })}>
            <Search aria-hidden="true" />
            Procurar outra pessoa
          </Button>
        ) : undefined
      }
    >
      {personId ? <Person key={personId} personId={personId} /> : <Find onPick={(id) => update({ pessoa: id })} />}
    </CenterFrame>
  );
}
function Find({ onPick }: { onPick: (personId: string) => void }) {
  const { api, can } = useCenter();
  const scope = useCenterScope();
  const [typed, setTyped] = useRemembered("central-carteira");
  const search = useDebounced(typed.trim(), 350);
  const long = search.length >= 3;
  const { unitId } = scope;
  const state = useLoad(
    useCallback(async () => (long ? api.people({ unitId, search }) : null), [api, unitId, search, long]),
  );
  const today = C.localDateTimeOf(new Date(), scope.timezone).date;
  return (
    <Panel>
      <div className="border-b p-3 sm:p-4">
        <SearchBox
          label="Procurar pessoa"
          placeholder={can("patients.read") ? "Nome, código ou CPF completo" : "Nome ou código da pessoa"}
          value={typed}
          onChange={setTyped}
        />
      </div>
      {!long && (
        <p className="p-4 text-sm text-muted-foreground sm:p-6">
          Digite ao menos 3 letras do nome. A carteira junta as doses aplicadas na rede, as de outro local, os retornos
          e as doses contratadas. Abrir uma carteira fica registrado na auditoria.
        </p>
      )}
      {long && state.loading && (
        <div className="p-4">
          <Loading />
        </div>
      )}
      {long && !state.loading && !!state.error && (
        <div className="p-4">
          <SupplyError error={state.error} reload={state.reload} />
        </div>
      )}
      {long && !state.loading && state.data && (
        <>
          {state.data.items.length === 0 ? (
            <div role="status" className="p-4 sm:p-6">
              <EmptyState
                title="Ninguém encontrado"
                description="Confira a escrita do nome. A busca olha as pessoas atendidas nas unidades que você pode ver."
                action={
                  <Button variant="outline" onClick={() => setTyped("")}>
                    Limpar busca
                  </Button>
                }
              />
            </div>
          ) : (
            <ul className="divide-y" aria-label="Pessoas encontradas">
              {state.data.items.map((p) => (
                <li key={p.personId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <span className="min-w-0 text-sm">
                    <span className="block font-semibold break-words">{p.name}</span>
                    <PersonLine person={p} today={today} />
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-9"
                    aria-label={`Abrir carteira de ${p.name}, código ${p.code}`}
                    onClick={() => onPick(p.personId)}
                  >
                    Abrir carteira
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {state.data.more && (
            <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">
              Há mais pessoas com este nome. Escreva mais uma parte do nome ou o código.
            </p>
          )}
        </>
      )}
    </Panel>
  );
}

function Person({ personId }: { personId: string }) {
  const { api, session, can } = useCenter();
  const scope = useCenterScope();
  const { params, update, go } = useCenterUrl();
  const reads = can("patients.read");
  const patients = useMemo(() => createPatientsData(session), [session]);
  const state = useLoad(
    useCallback(async () => {
      const [view, card, patient] = await Promise.all([
        api.person(personId),
        api.card(personId),
        // A capa do cartão leva dados do cadastro: só para quem lê pacientes. As listas não dependem dela.
        reads ? patients.get(personId).catch(() => null) : null,
      ]);
      return { view, card, patient };
    }, [api, patients, personId, reads]),
  );
  const [forecasting, setForecasting] = useState<ForecastTarget>();
  const [adding, setAdding] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [showing, setShowing] = useState(false);
  const [chosen, setModel] = useState<C.VaccinationCardModel>();
  const opened = validId(params.get("registro"));
  const today = C.localDateTimeOf(new Date(), scope.timezone).date;
  if (!state.data)
    return (
      <Panel>
        {state.loading ? (
          <div className="p-4">
            <Loading />
          </div>
        ) : (
          <div className="p-4">
            <Problem state={state} />
          </div>
        )}
      </Panel>
    );
  const { view, card, patient } = state.data;
  const p = view.patient;
  const canWrite = can("applications.write");
  const valid = card.applications.filter((a) => !a.reversed);
  const external = card.externalDoses.filter((d) => !d.voided);
  const waiting = view.forecasts.filter((f) => f.status === "review" || f.status === "confirmed");
  const model = chosen ?? C.defaultVaccinationCardModel(p.birthDate, today);
  const Card = model === "adult" ? AdultVaccinationCard : VaccinationCard;
  return (
    <div className="space-y-4">
      <Panel>
        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold break-words">{p.name}</h2>
            <p className="text-sm text-muted-foreground">
              {p.birthDate ? `Nascimento ${shortDate(p.birthDate)} · ` : ""}
              {ageText(p.birthDate, today)} · cód. {p.code}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {patient && (
              <Button variant="outline" onClick={() => setPrinting(true)}>
                Imprimir cartão
              </Button>
            )}
            {canWrite && can("stock.read") && (
              <Button variant="outline" onClick={() => setAdding(true)}>
                Registrar dose de outro local
              </Button>
            )}
            {reads && (
              <Button asChild variant="outline">
                <Link href={`/pacientes/${p.personId}`}>Abrir cadastro</Link>
              </Button>
            )}
          </div>
        </div>
      </Panel>
      <div className="grid items-start gap-4 @4xl:grid-cols-2">
        <Panel title="Confirmadas na rede" aside={<Count n={valid.length} />}>
          <Lines
            empty="Nenhuma dose aplicada na rede."
            items={valid.map((a) => ({
              key: a.id,
              title: `${a.vaccine.name} · ${C.APPLICATION_DOSE_LABELS[a.dose]}`,
              detail: `${dayAndHour(a.applied.at, zoneOf(session, a.unit.id))} · ${a.unit.name} · lote ${a.lot.number}`,
              action: (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-9"
                  aria-label={`Ver registro: ${a.vaccine.name}, ${C.APPLICATION_DOSE_LABELS[a.dose]}`}
                  onClick={() => update({ registro: a.id })}
                >
                  Ver registro
                </Button>
              ),
            }))}
          />
        </Panel>
        <Panel title="De outro local" aside={<Count n={external.length} />}>
          <Lines
            empty="Nenhuma dose de outro local registrada."
            items={external.map((d) => ({
              key: d.id,
              title: `${d.vaccine.name} · ${C.APPLICATION_DOSE_LABELS[d.dose]}`,
              detail: `${shortDate(d.appliedOn)} · ${d.placeName || C.EXTERNAL_DOSE_PLACE_LABELS[d.place]}${d.lotNumber ? ` · lote ${d.lotNumber}` : ""}`,
            }))}
          />
        </Panel>
        <Panel title="Contratadas e ainda não aplicadas" aside={<Count n={view.contracted.length} />}>
          <Lines
            empty="Nenhuma dose contratada em aberto nas unidades que você pode ver."
            items={view.contracted.map((d) => {
              const here = d.unit.id === session.activeUnitId;
              const actions: RecordAction[] =
                canWrite && here
                  ? [
                      {
                        key: "conferir",
                        label: "Conferir dose agora",
                        onSelect: () => go("sala", { periodo: "all", entitlementId: d.entitlementId, pessoa: null }),
                      },
                      {
                        key: "data",
                        label: "Definir a data do retorno",
                        onSelect: () =>
                          setForecasting({
                            unitId: d.unit.id,
                            person: p,
                            vaccine: d.vaccine,
                            entitlementId: d.entitlementId,
                          }),
                      },
                    ]
                  : [];
              return {
                key: d.entitlementId,
                title: `${d.vaccine.name} · ${doseNumber(d.number, d.count)}`,
                detail: `${originText(d.origin)} · ${d.unit.name} · ${
                  d.appointment
                    ? `horário em ${dayAndHour(d.appointment.startsAt, zoneOf(session, d.unit.id))}`
                    : d.day
                      ? `prevista para ${shortDate(d.day)}`
                      : "sem data"
                }`,
                action: (
                  <span className="flex gap-2">
                    {here && !d.appointment && can("appointments.manage") && (
                      <Button asChild size="sm" variant="outline" className="h-9">
                        <Link
                          href={scheduleHref(p.personId, d.entitlementId, d.day)}
                          aria-label={`Agendar: ${d.vaccine.name}, ${doseNumber(d.number, d.count)}`}
                        >
                          Agendar
                        </Link>
                      </Button>
                    )}
                    <RowMenu label={`${d.vaccine.name}, ${doseNumber(d.number, d.count)}`} actions={actions} />
                  </span>
                ),
              };
            })}
          />
        </Panel>
        <Panel title="Retornos previstos" aside={<Count n={waiting.length} />}>
          <Lines
            empty="Nenhum retorno previsto."
            items={waiting.map((f) => ({
              key: f.id,
              title: `${f.vaccine.name}${f.dose ? ` · ${C.APPLICATION_DOSE_LABELS[f.dose]}` : ""}`,
              detail: `${f.dueOn ? shortDate(f.dueOn) : "Sem data"} · ${C.VACCINATION_FORECAST_BASIS_LABELS[f.basis]}${f.entitlementId ? "" : " · ainda não contratada"}`,
              chip: [C.VACCINATION_FORECAST_STATUS_LABELS[f.status], f.status === "review" ? "warning" : "success"],
            }))}
          />
        </Panel>
      </div>
      <VaccinationStatus status={card.status} />
      {patient ? (
        <Details title="Cartão de vacinas" aside="No modelo impresso" open={showing} onToggle={setShowing}>
          {showing && (
            <div className="space-y-4">
              <div role="group" aria-label="Modelo do cartão" className="flex flex-wrap gap-2">
                {C.VACCINATION_CARD_MODELS.map((m) => (
                  <Button
                    key={m}
                    variant={m === model ? "default" : "outline"}
                    aria-pressed={m === model}
                    onClick={() => setModel(m)}
                  >
                    {C.VACCINATION_CARD_MODEL_LABELS[m]}
                  </Button>
                ))}
              </div>
              <Card
                patient={patient}
                items={card.applications}
                externalDoses={card.externalDoses}
                timezone={scope.timezone}
              />
            </div>
          )}
        </Details>
      ) : (
        <Note>O cartão no modelo impresso leva dados do cadastro e aparece para quem pode ler pacientes.</Note>
      )}
      <Timeline
        view={view}
        onRecord={(id) => update({ registro: id })}
        onReaction={(id) => go("reacoes", { situacao: "todas", reacao: id, pessoa: null })}
      />
      <p className="text-xs text-muted-foreground">
        <Link className="text-link underline" href={viewHref("historico", { pessoa: p.personId, periodo: "tudo" })}>
          Ver todas as aplicações desta pessoa no Histórico
        </Link>
      </p>
      {opened && (
        <RecordDrawer
          key={opened}
          applicationId={opened}
          onClose={() => update({ registro: null })}
          onChanged={state.reload}
        />
      )}
      {forecasting && (
        <ForecastDialog
          target={forecasting}
          onClose={() => setForecasting(undefined)}
          onDone={() => {
            setForecasting(undefined);
            state.reload();
          }}
        />
      )}
      {adding && (
        <ExternalDoseForm
          patientId={p.personId}
          birthDate={p.birthDate}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            state.reload();
          }}
        />
      )}
      {printing && patient && (
        <PrintVaccinationCard
          model={model}
          patient={patient}
          items={card.applications}
          externalDoses={card.externalDoses}
          timezone={scope.timezone}
          onClose={() => setPrinting(false)}
        />
      )}
    </div>
  );
}
const Count = ({ n }: { n: number }) => (
  <span className="rounded bg-muted px-2 text-sm font-semibold tabular-nums">{n.toLocaleString("pt-BR")}</span>
);
function Lines({
  items,
  empty,
}: {
  items: { key: string; title: string; detail: string; chip?: [string, Tone]; action?: React.ReactNode }[];
  empty: string;
}) {
  if (!items.length) return <p className="px-4 py-3 text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="divide-y">
      {items.map((i) => (
        <li key={i.key} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5 text-sm">
          <span className="min-w-0 flex-1 basis-56">
            <span className="block font-medium break-words">{i.title}</span>
            <span className="block text-xs text-muted-foreground">{i.detail}</span>
          </span>
          {i.chip && <Chip tone={i.chip[1]}>{i.chip[0]}</Chip>}
          {i.action}
        </li>
      ))}
    </ul>
  );
}

const KIND_TONES: Partial<Record<C.VaccinationTimelineKind, Tone>> = {
  applied: "success",
  reaction: "warning",
  reversed: "danger",
  no_show: "danger",
  forecast: "info",
  scheduled: "info",
};
function Timeline({
  view,
  onRecord,
  onReaction,
}: {
  view: C.VaccinationPersonView;
  onRecord: (id: string) => void;
  onReaction: (id: string) => void;
}) {
  const { timezone } = useCenterScope();
  const { can } = useCenter();
  const [all, setAll] = useState(false);
  const shown = all ? view.timeline : view.timeline.slice(0, 12);
  return (
    <Panel title="Linha do tempo" aside={<Count n={view.timeline.length} />}>
      {shown.length ? (
        <ol className="divide-y">
          {shown.map((e) => {
            const open =
              e.reactionId && can("applications.read")
                ? () => onReaction(e.reactionId!)
                : e.applicationId && can("applications.read")
                  ? () => onRecord(e.applicationId!)
                  : null;
            return (
              <li
                key={e.key}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5 text-sm"
              >
                <span className="w-32 shrink-0 text-xs text-muted-foreground tabular-nums">
                  {e.dayOnly ? shortDate(e.at) : dayAndHour(e.at, timezone)}
                </span>
                <span className="min-w-0 flex-1 basis-56">
                  <span className="flex flex-wrap items-center gap-2">
                    <Chip tone={KIND_TONES[e.kind] ?? "neutral"}>{C.VACCINATION_TIMELINE_LABELS[e.kind]}</Chip>
                    <span className="font-medium">{e.title}</span>
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {[e.detail, e.unitName].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {open && (
                  <Button size="sm" variant="outline" className="h-9" aria-label={`Abrir: ${e.title}`} onClick={open}>
                    Abrir
                  </Button>
                )}
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="px-4 py-3 text-sm text-muted-foreground">Nada registrado ainda para esta pessoa.</p>
      )}
      {!all && view.timeline.length > shown.length && (
        <div className="border-t p-3 text-center">
          <Button variant="outline" size="sm" onClick={() => setAll(true)}>
            Mostrar tudo ({view.timeline.length.toLocaleString("pt-BR")})
          </Button>
        </div>
      )}
    </Panel>
  );
}
