"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import type { RecordAction } from "@/components/ds/record-actions";
import { Chip, Drawer, Facts, Loading, Problem, shortDate } from "@/features/finance/workspace/ui";
import { useLoad } from "@/features/purchases/shared";
import { useOfficialLabel } from "../room/official-label";
import { PrintDocument } from "./documents";
import { ForecastDialog } from "./forecast-dialog";
import { OFFICIAL_HREF } from "./official";
import { ReactionDialog, RectifyDialog, ReverseDialog } from "./record-dialogs";
import { ageText, dayAndHour, Note, originText, RECORD_TONES, SEVERITY_TONES, useCenter } from "./shared";
import { RowMenu } from "./table";
import { useCenterUrl, zoneOf } from "./url";

const FIELDS: Record<C.VaccinationRecordChange["field"], string> = {
  lot: "Lote",
  product: "Produto",
  dose: "Dose",
  route: "Via",
  site: "Local",
  appliedAt: "Hora da aplicação",
};
type Dialog = "receipt" | "label" | "forecast" | "correct" | "reverse" | "react";

/** Um registro por inteiro. Ler, reimprimir e anotar reação não mexem no estoque nem no pacote. */
export function RecordDrawer({
  applicationId,
  onClose,
  onChanged,
}: {
  applicationId: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { api, session, can } = useCenter();
  const { go, update } = useCenterUrl();
  const official = useOfficialLabel();
  const state = useLoad(useCallback(() => api.record(applicationId), [api, applicationId]));
  const [dialog, setDialog] = useState<Dialog>();
  // O registro que nasceu da correção abre depois que a janela saiu, com o passo que ela deixou no histórico: o "voltar"
  // não traz de novo o que foi substituído.
  const [corrected, setCorrected] = useState<string>();
  useEffect(() => {
    if (corrected) update({ registro: corrected });
  }, [corrected, update]);
  const d = state.data;
  if (!d)
    return (
      <Drawer title="Registro da aplicação" description="Dados da dose aplicada" onClose={onClose}>
        {state.loading ? <Loading /> : <Problem state={state} />}
      </Drawer>
    );
  const a = d.application;
  const zone = zoneOf(session, a.unit.id);
  const today = C.localDateTimeOf(new Date(), zone).date;
  const valid = d.status === "valid";
  const own = a.applied.userId === session.user.id;
  const here = a.unit.id === session.activeUnitId;
  const reverseReason = !valid
    ? "Este registro não está mais valendo."
    : own
      ? "Quem registrou não corrige nem estorna o próprio registro. Peça a outra pessoa autorizada."
      : "Seu papel não permite corrigir ou estornar nesta unidade.";
  const actions: RecordAction[] = [
    {
      key: "card",
      label: "Ver carteira",
      onSelect: () => go("carteira", { pessoa: d.patient.personId, registro: null }),
    },
    ...(can("applications.write")
      ? [
          {
            key: "react",
            label: "Registrar reação",
            onSelect: () => setDialog("react"),
            disabledReason: d.permissions.react
              ? null
              : !valid
                ? "Registre a reação no registro que está valendo."
                : !here
                  ? `Troque para ${a.unit.name} para registrar a reação.`
                  : "Falta o seu registro profissional, ou o seu papel não permite registrar reação aqui.",
          },
          {
            key: "forecast",
            label: "Programar retorno",
            onSelect: () => setDialog("forecast"),
            disabledReason: d.permissions.forecast ? null : "Seu papel não permite definir retorno nesta unidade.",
          },
        ]
      : []),
    ...(can("applications.reverse")
      ? [
          {
            key: "correct",
            label: "Corrigir registro",
            onSelect: () => setDialog("correct"),
            disabledReason: d.permissions.correct ? null : reverseReason,
          },
          {
            key: "reverse",
            label: "Estornar aplicação",
            tone: "danger" as const,
            onSelect: () => setDialog("reverse"),
            disabledReason: d.permissions.reverse ? null : reverseReason,
          },
        ]
      : []),
  ];
  const changed = () => {
    setDialog(undefined);
    state.reload();
    onChanged();
  };
  return (
    <Drawer
      title={d.patient.name}
      description={
        <>
          <span className="block">
            {d.patient.birthDate ? `Nascimento ${shortDate(d.patient.birthDate)} · ` : ""}
            {ageText(d.patient.birthDate, today)} · cód. {d.patient.code}
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-2">
            <span className="font-medium text-foreground">
              {a.vaccine.name} · {C.APPLICATION_DOSE_LABELS[a.dose]}
            </span>
            <Chip tone={RECORD_TONES[d.status]}>{C.VACCINATION_RECORD_STATUS_LABELS[d.status]}</Chip>
          </span>
        </>
      }
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" disabled={!valid} onClick={() => setDialog("receipt")}>
            Emitir comprovante
          </Button>
          <Button variant="outline" disabled={!valid} onClick={() => setDialog("label")}>
            Imprimir etiqueta
          </Button>
          <RowMenu label={`${a.vaccine.name}, ${d.patient.name}`} actions={actions} />
        </>
      }
    >
      {d.currentId && d.currentId !== a.id && (
        <Note tone="warning">
          Este registro foi substituído por uma correção.{" "}
          <button
            type="button"
            className="font-semibold underline underline-offset-2"
            onClick={() => update({ registro: d.currentId })}
          >
            Ver o que está valendo
          </button>
        </Note>
      )}
      <Facts
        items={[
          ["Aplicada em", dayAndHour(a.applied.at, zone)],
          ["Gravada em", `${dayAndHour(d.recordedAt, zone)}${d.backdated ? " · registro posterior" : ""}`],
          ["Unidade", a.unit.name],
          [
            "Profissional",
            `${a.applied.name} · ${a.vaccinatorRegistry.council} ${a.vaccinatorRegistry.number}/${a.vaccinatorRegistry.uf}`,
          ],
          ["Lote", `${a.lot.number} · validade ${shortDate(a.lot.expiresOn)}`],
          ["Produto", `${a.product.tradeName} · ${a.product.manufacturer}`],
          ["Via e local", `${C.VACCINE_ROUTE_LABELS[a.route]} · ${C.APPLICATION_SITE_LABELS[a.site]}`],
          ["Origem", `${originText(a.origin)} · venda nº ${a.saleNumber}`],
          !!a.guardian && ["Responsável presente", a.guardian.name],
          a.alerts.includes("lot_outside_fefo") && ["Escolha do lote", "Fora da ordem de validade, com motivo"],
          a.alerts.includes("screening_risk") && ["Triagem", "Resposta que pede atenção, com justificativa"],
        ]}
      />
      <section
        aria-labelledby="envio"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm"
      >
        <div>
          <h3 id="envio" className="text-xs text-muted-foreground">
            Envio ao DataSUS
          </h3>
          <p className="font-medium">{a.officialRecord ? official(a.officialRecord) : "Fora da fila de envio"}</p>
        </div>
        <Button asChild size="sm" variant="outline" className="h-9">
          <Link href={OFFICIAL_HREF}>Abrir os envios</Link>
        </Button>
      </section>
      {a.reversed && (
        <Note tone="warning">
          <p className="font-semibold">{d.status === "corrected" ? "Substituída por correção" : "Estornada"}</p>
          <p>
            {a.reversed.name} · {dayAndHour(a.reversed.at, zone)}
          </p>
          <p className="whitespace-pre-wrap">Motivo: {a.reversed.reason}</p>
          {a.productDiscarded && <p>A dose não voltou ao saldo.</p>}
        </Note>
      )}
      {(d.backdateReason || d.notes || d.guidance) && (
        <section aria-label="Textos do atendimento" className="space-y-3 text-sm">
          {(
            [
              ["Por que o registro foi feito depois", d.backdateReason],
              ["Observações", d.notes],
              ["Orientações dadas", d.guidance],
            ] as const
          ).map(
            ([label, text]) =>
              text && (
                <div key={label}>
                  <h3 className="text-xs text-muted-foreground">{label}</h3>
                  <p className="break-words whitespace-pre-wrap">{text}</p>
                </div>
              ),
          )}
        </section>
      )}
      {!d.canReadText && (
        <p className="text-xs text-muted-foreground">
          Observações, orientações e motivos aparecem só para quem aplica ou corrige nesta unidade.
        </p>
      )}
      {d.corrections.length > 0 && (
        <section aria-labelledby="correcoes" className="space-y-2">
          <h3 id="correcoes" className="text-sm font-semibold">
            Correções
          </h3>
          <ol className="space-y-3">
            {d.corrections.map((c) => (
              <li key={c.toId} className="rounded-lg border p-3 text-sm">
                <p className="font-medium">
                  {c.by.name} · {dayAndHour(c.by.at, zone)}
                </p>
                {c.reason && <p className="whitespace-pre-wrap">{c.reason}</p>}
                <ul className="mt-1">
                  {c.changes.map((x) => (
                    <li key={x.field}>
                      {FIELDS[x.field]}: <del className="text-muted-foreground">{x.before}</del> →{" "}
                      <ins className="font-medium no-underline">{x.after}</ins>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        </section>
      )}
      <section aria-labelledby="reacoes" className="space-y-2">
        <h3 id="reacoes" className="text-sm font-semibold">
          Reações e intercorrências
        </h3>
        {d.reactions.length ? (
          <ul className="divide-y rounded-lg border text-sm">
            {d.reactions.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span className="flex flex-wrap items-center gap-2">
                  {dayAndHour(r.onsetAt, zone)}
                  <Chip tone={SEVERITY_TONES[r.severity]}>{C.REACTION_SEVERITY_LABELS[r.severity]}</Chip>
                  <Chip>{C.REACTION_STATUS_LABELS[r.status]}</Chip>
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-9"
                  onClick={() => go("reacoes", { situacao: "todas", reacao: r.id, registro: null })}
                >
                  Abrir caso
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">Nenhuma reação registrada para esta dose.</p>
        )}
      </section>
      {(dialog === "receipt" || dialog === "label") && (
        <PrintDocument applicationId={a.id} kind={dialog} onClose={() => setDialog(undefined)} />
      )}
      {dialog === "forecast" && (
        <ForecastDialog
          target={{ unitId: a.unit.id, person: d.patient, vaccine: a.vaccine, entitlementId: null }}
          onClose={() => setDialog(undefined)}
          onDone={() => setDialog(undefined)}
        />
      )}
      {dialog === "correct" && (
        <RectifyDialog
          detail={d}
          onClose={() => setDialog(undefined)}
          onDone={(fresh) => {
            setDialog(undefined);
            onChanged();
            setCorrected(fresh.application.id);
          }}
        />
      )}
      {dialog === "reverse" && <ReverseDialog detail={d} onClose={() => setDialog(undefined)} onDone={changed} />}
      {dialog === "react" && (
        <ReactionDialog
          application={{
            id: a.id,
            appliedAt: a.applied.at,
            unitId: a.unit.id,
            label: `${d.patient.name} · ${a.vaccine.name}, lote ${a.lot.number}`,
          }}
          onClose={() => setDialog(undefined)}
          onDone={changed}
        />
      )}
    </Drawer>
  );
}
