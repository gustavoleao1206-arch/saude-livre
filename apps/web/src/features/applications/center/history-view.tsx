"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  type Applied,
  AppliedFilters,
  Chip,
  Choice,
  MoreFilters,
  Panel,
  SearchBox,
  shortDate,
  Toolbar,
} from "@/features/finance/workspace/ui";
import { useList } from "@/features/finance/workspace/use-list";
import { useDebounced } from "@/features/purchases/shared";
import { LotBox, RangeBox } from "./filters";
import { CenterFrame } from "./frame";
import { RecordDrawer } from "./record-drawer";
import { addDays, hour, originText, PersonLine, RECORD_TONES, useCenter, useVaccineOptions } from "./shared";
import { CenterCell, CenterRow, CenterTable, CountTabs, ListState } from "./table";
import { oneOf, useCenterScope, useCenterUrl, useRemembered, validDate, validId, zoneOf } from "./url";

type Row = C.VaccinationHistoryRow & { id: string };
const QUICK = [
  ["hoje", "Hoje"],
  ["7", "Últimos 7 dias"],
  ["30", "Últimos 30 dias"],
  ["tudo", "Todo o período"],
] as const;
type Quick = (typeof QUICK)[number][0];
const STATUSES = ["valid", "corrected", "reversed", "todas"] as const;

/** As doses aplicadas: por pessoa, lote, unidade e período, com as corrigidas e as estornadas. */
export function HistoryView() {
  const { api, session } = useCenter();
  const scope = useCenterScope();
  const { params, update } = useCenterUrl();
  const [typed, setTyped] = useRemembered("central-historico");
  const search = useDebounced(typed.trim(), 350);
  const today = C.localDateTimeOf(new Date(), scope.timezone).date;
  const customFrom = validDate(params.get("de"));
  const customTo = validDate(params.get("ate"));
  const range = params.get("periodo") === "range" && !!customFrom && !!customTo && customFrom <= customTo;
  const quick: Quick | null = range
    ? null
    : (oneOf(
        QUICK.map(([id]) => id),
        params.get("periodo"),
      ) ?? (search ? "tudo" : "7"));
  const from = range
    ? customFrom
    : quick === "hoje"
      ? today
      : quick === "7"
        ? addDays(today, -6)
        : quick === "30"
          ? addDays(today, -29)
          : null;
  const to = range ? customTo : quick === "tudo" ? null : today;
  const statusParam = oneOf(STATUSES, params.get("situacao")) ?? "valid";
  const status = statusParam === "todas" ? null : statusParam;
  const vaccineId = validId(params.get("vacina"));
  const lot = params.get("lote") ?? "";
  const personId = validId(params.get("pessoa"));
  const opened = validId(params.get("registro"));

  const [total, setTotal] = useState<number | null>(null);
  const loader = useCallback(
    async (cursor?: string) => {
      const page = await api.history({
        unitId: scope.unitId,
        from,
        to,
        status,
        search,
        personId,
        vaccineId,
        lot,
        cursor: cursor ?? null,
      });
      if (!cursor) setTotal(page.total);
      return { items: page.items.map((i): Row => ({ ...i, id: i.applicationId })), nextCursor: page.nextCursor };
    },
    [api, scope.unitId, from, to, status, search, personId, vaccineId, lot],
  );
  const list = useList(loader);
  const vaccines = useVaccineOptions(NONE);
  const person = personId ? list.items[0]?.patient.name : undefined;
  const clear = () => {
    setTyped("");
    update({ periodo: null, de: null, ate: null, situacao: null, vacina: null, lote: null, pessoa: null });
  };
  const applied: Applied[] = [
    ...(search ? [{ key: "busca", label: `Busca: ${search}`, onRemove: () => setTyped("") }] : []),
    ...(personId
      ? [{ key: "pessoa", label: person ? `Só ${person}` : "Só uma pessoa", onRemove: () => update({ pessoa: null }) }]
      : []),
    ...(range
      ? [
          {
            key: "periodo",
            label: `De ${shortDate(customFrom!)} a ${shortDate(customTo!)}`,
            onRemove: () => update({ periodo: null, de: null, ate: null }),
          },
        ]
      : []),
    ...(vaccineId
      ? [
          {
            key: "vacina",
            label: vaccines.find((v) => v.id === vaccineId)?.name ?? "Vacina escolhida",
            onRemove: () => update({ vacina: null }),
          },
        ]
      : []),
    ...(lot ? [{ key: "lote", label: `Lote ${lot}`, onRemove: () => update({ lote: null }) }] : []),
  ];
  return (
    <CenterFrame view="historico" subtitle="doses aplicadas">
      <Panel>
        <div className="space-y-3 border-b p-3 sm:p-4">
          <Toolbar>
            <SearchBox
              label="Buscar no histórico"
              placeholder="Nome, código ou nº da venda"
              value={typed}
              onChange={setTyped}
            />
            <MoreFilters count={[vaccineId, lot, range, statusParam !== "valid"].filter(Boolean).length}>
              <Choice
                label="Situação"
                value={statusParam}
                options={STATUSES.map(
                  (v) => [v, v === "todas" ? "Todas" : C.VACCINATION_RECORD_STATUS_LABELS[v]] as const,
                )}
                onChange={(v) => update({ situacao: v === "valid" ? null : v })}
              />
              <Choice
                label="Vacina"
                value={vaccineId ?? ""}
                options={[["", "Todas"], ...vaccines.map((v) => [v.id, v.name] as const)]}
                onChange={(v) => update({ vacina: v || null })}
              />
              <LotBox label="Lote" value={lot} onChange={(v) => update({ lote: v || null })} />
              <RangeBox from={customFrom} to={customTo} onChange={update} />
            </MoreFilters>
          </Toolbar>
          <CountTabs
            label="Período"
            value={quick}
            options={QUICK.map(([id, label]) => ({ id, label }))}
            onChange={(v) => update({ periodo: v, de: null, ate: null })}
          />
          <AppliedFilters items={applied} onClear={clear} />
        </div>
        {list.items.length > 0 && (
          <CenterTable
            caption="Doses aplicadas"
            columns={[
              { label: "Aplicada em", kind: "when" },
              { label: "Paciente", kind: "main" },
              { label: "Vacina e dose", kind: "info" },
              { label: "Lote", kind: "info" },
              { label: "Profissional e envio", kind: "extra" },
              { label: "Ação", kind: "action" },
            ]}
          >
            {list.items.map((r) => {
              const zone = zoneOf(session, r.unit.id);
              const day = C.localDateTimeOf(new Date(r.appliedAt), zone).date;
              return (
                <CenterRow
                  key={r.id}
                  open={opened === r.id}
                  name={r.patient.name}
                  when={
                    <>
                      <span className="block font-semibold">{day === today ? "Hoje" : shortDate(day)}</span>
                      <span className="block text-xs text-muted-foreground">{hour(r.appliedAt, zone)}</span>
                    </>
                  }
                >
                  <CenterCell kind="main">
                    <span className="block font-semibold">{r.patient.name}</span>
                    <PersonLine person={r.patient} today={today} />
                    {scope.all && <span className="block text-xs font-medium">{r.unit.name}</span>}
                  </CenterCell>
                  <CenterCell kind="info">
                    <span className="block font-medium">{r.vaccineName}</span>
                    <span className="block text-xs text-muted-foreground">
                      {C.APPLICATION_DOSE_LABELS[r.dose]} · {originText(r.origin)}
                    </span>
                    {(r.status !== "valid" || r.correction || r.reactions > 0) && (
                      <span className="mt-1 flex flex-wrap gap-1">
                        {r.status !== "valid" && (
                          <Chip tone={RECORD_TONES[r.status]}>{C.VACCINATION_RECORD_STATUS_LABELS[r.status]}</Chip>
                        )}
                        {r.correction && <Chip tone="info">Corrigida</Chip>}
                        {r.reactions > 0 && (
                          <Chip tone="warning">
                            {r.reactions === 1 ? "1 reação" : `${r.reactions.toLocaleString("pt-BR")} reações`}
                          </Chip>
                        )}
                      </span>
                    )}
                  </CenterCell>
                  <CenterCell kind="info" label="Lote">
                    <span className="font-medium">{r.lotNumber}</span>
                    <span className="block text-xs text-muted-foreground">{r.manufacturer}</span>
                  </CenterCell>
                  <CenterCell kind="extra">
                    <span className="block">{r.vaccinatorName}</span>
                    <span className="block text-xs text-muted-foreground">
                      DataSUS: {r.official ? C.officialRecordLabel(r.official) : "fora da fila"}
                    </span>
                  </CenterCell>
                  <CenterCell kind="action">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-9 px-3"
                      aria-label={`Ver registro: ${r.vaccineName}, ${r.patient.name}`}
                      onClick={() => update({ registro: r.id })}
                    >
                      Ver registro
                    </Button>
                  </CenterCell>
                </CenterRow>
              );
            })}
          </CenterTable>
        )}
        <ListState
          list={list}
          noun={["dose aplicada", "doses aplicadas"]}
          total={total}
          empty={{
            title: "Nenhuma aplicação encontrada para estes filtros",
            description: search
              ? "Confira a escrita do nome, ou procure pelo código da pessoa."
              : "Escolha outro período ou limpe os filtros.",
            action: (
              <div className="flex flex-wrap justify-center gap-2">
                {quick !== "tudo" && (
                  <Button onClick={() => update({ periodo: "tudo", de: null, ate: null })}>Ver todo o período</Button>
                )}
                <Button variant="outline" onClick={clear}>
                  Limpar filtros
                </Button>
              </div>
            ),
          }}
        />
      </Panel>
      {opened && (
        <RecordDrawer
          key={opened}
          applicationId={opened}
          onClose={() => update({ registro: null })}
          onChanged={list.reload}
        />
      )}
    </CenterFrame>
  );
}
const NONE: readonly { id: string; name: string }[] = [];
