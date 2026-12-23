"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { toast } from "sonner";
import { Loading, Problem, shortDate } from "@/features/finance/workspace/ui";
import { Modal, useLoad } from "@/features/purchases/shared";
import {
  FormDialog,
  fromLocalInput,
  InputField,
  RadioCards,
  SelectField,
  TextField,
  toLocalInput,
  useSaving,
} from "./form";
import { dayAndHour, Note, useCenter } from "./shared";
import { zoneOf } from "./url";

const about = (d: C.VaccinationRecordDetail) => `${d.patient.name} · ${d.application.vaccine.name}`;

/**
 * Corrigir: a dose foi aplicada, e o registro ficou errado. O original continua guardado como substituído, e nasce o certo.
 * Nenhuma dose volta ao estoque: se o lote mudou, sai do certo e volta ao que tinha saído por engano.
 */
export function RectifyDialog({
  detail: d,
  onClose,
  onDone,
}: {
  detail: C.VaccinationRecordDetail;
  onClose: () => void;
  onDone: (detail: C.VaccinationRecordDetail) => void;
}) {
  const { api } = useCenter();
  const id = d.application.id;
  const state = useLoad(useCallback(() => api.rectificationOptions(id), [api, id]));
  if (!state.data)
    return (
      <Modal title="Corrigir registro" description={about(d)} onClose={onClose}>
        {state.loading ? <Loading /> : <Problem state={state} />}
      </Modal>
    );
  return <RectifyForm detail={d} options={state.data} onClose={onClose} onDone={onDone} />;
}
function RectifyForm({
  detail: d,
  options: o,
  onClose,
  onDone,
}: {
  detail: C.VaccinationRecordDetail;
  options: C.RectificationOptions;
  onClose: () => void;
  onDone: (detail: C.VaccinationRecordDetail) => void;
}) {
  const { api, session } = useCenter();
  const a = d.application;
  const zone = zoneOf(session, a.unit.id);
  const saving = useSaving();
  const original = toLocalInput(a.applied.at, zone);
  const [lotId, setLot] = useState(o.current.lotId);
  const [dose, setDose] = useState<C.ApplicationDose>(a.dose);
  const [site, setSite] = useState<C.ApplicationSite>(a.site);
  const [at, setAt] = useState(original);
  const [reason, setReason] = useState("");
  const lots = [
    { id: o.current.lotId, text: `${o.current.lotNumber} · validade ${shortDate(o.current.expiresOn)} (registrado)` },
    ...o.lots
      .filter((l) => l.lotId !== o.current.lotId)
      .map((l) => ({ id: l.lotId, text: `${l.lotNumber} · validade ${shortDate(l.expiresOn)}` })),
  ];
  const changes = [
    lotId !== o.current.lotId && ["Lote", o.current.lotNumber, o.lots.find((l) => l.lotId === lotId)?.lotNumber ?? ""],
    dose !== a.dose && ["Dose", C.APPLICATION_DOSE_LABELS[a.dose], C.APPLICATION_DOSE_LABELS[dose]],
    site !== a.site && ["Local", C.APPLICATION_SITE_LABELS[a.site], C.APPLICATION_SITE_LABELS[site]],
    at !== original && [
      "Hora da aplicação",
      dayAndHour(a.applied.at, zone),
      at ? dayAndHour(fromLocalInput(at, zone) ?? a.applied.at, zone) : "",
    ],
  ].filter((c): c is string[] => !!c);
  // A RNDS guarda o dia, sem a hora: corrigir só a hora não muda o registro oficial nem gasta a retificação dele.
  const sameRecord =
    changes.length > 0 &&
    changes.every(([label]) => label === "Hora da aplicação") &&
    at.slice(0, 10) === original.slice(0, 10);
  const replaces = o.officialEffect === "replace" && !sameRecord;
  return (
    <FormDialog
      title="Corrigir registro"
      description={`${about(d)}. A dose foi aplicada, mas algum dado foi registrado errado.`}
      submit={replaces ? "Gravar e retificar na RNDS" : "Gravar a correção"}
      saving={saving}
      disabled={!changes.length}
      onClose={onClose}
      onSubmit={() => {
        // Sem mexer na hora, vale o instante exato do registro, com os segundos.
        const appliedAt = at === original ? a.applied.at : fromLocalInput(at, zone);
        const fields: Record<string, string> = {};
        if (!appliedAt) fields.appliedAt = "Informe o dia e a hora.";
        if (reason.trim().length < 10) fields.reason = "Explique o que estava errado (mínimo de 10 caracteres).";
        if (Object.keys(fields).length || !appliedAt) {
          saving.fail("Falta conferir o que está indicado abaixo.", fields);
          return;
        }
        const input: C.ApplicationRectificationRequest = { lotId, dose, site, appliedAt, reason };
        void saving.run(
          { id: a.id, ...input },
          (key) => api.rectify(a.id, input, key),
          (fresh) => {
            toast.success(
              replaces
                ? "Correção gravada. A retificação segue para a RNDS, e o registro original continua guardado."
                : "Correção gravada. O registro original continua guardado.",
            );
            onDone(fresh);
          },
        );
      }}
    >
      <Note>Pessoa, vacina ou profissional errados não são correção: use “Estornar aplicação” e registre de novo.</Note>
      {o.officialEffect && (
        <Note tone={["replace", "first_send"].includes(o.officialEffect) ? "info" : "warning"}>
          <strong className="font-semibold">Envio ao DATASUS.</strong>{" "}
          {o.officialEffect === "replace" && sameRecord
            ? "A RNDS guarda só o dia da aplicação. Mudar a hora no mesmo dia não altera o registro de lá, e nada será enviado."
            : C.RECTIFICATION_OFFICIAL_EFFECT_MESSAGES[o.officialEffect]}
        </Note>
      )}
      <SelectField
        id="rect-lot"
        label="Lote aplicado"
        value={lotId}
        options={lots.map((l) => [l.id, l.text])}
        error={saving.fields.lotId}
        onChange={setLot}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          id="rect-dose"
          label="Dose do esquema"
          value={dose}
          options={Object.entries(C.APPLICATION_DOSE_LABELS)}
          error={saving.fields.dose}
          onChange={(v) => setDose(v as C.ApplicationDose)}
        />
        <SelectField
          id="rect-site"
          label="Local da aplicação"
          value={site}
          options={Object.entries(C.APPLICATION_SITE_LABELS)}
          error={saving.fields.site}
          onChange={(v) => setSite(v as C.ApplicationSite)}
        />
      </div>
      <InputField
        id="appliedAt"
        label="Dia e hora em que a dose foi aplicada"
        type="datetime-local"
        value={at}
        min={toLocalInput(o.earliest, zone)}
        max={toLocalInput(new Date(), zone)}
        error={saving.fields.appliedAt}
        onChange={setAt}
      />
      <TextField
        id="reason"
        label="O que estava errado"
        max={300}
        value={reason}
        error={saving.fields.reason}
        hint="Fica no histórico com o seu nome, o antes e o depois."
        onChange={setReason}
      />
      <section aria-label="O que muda" className="rounded-lg border p-3 text-sm">
        {changes.length ? (
          <ul className="space-y-1">
            {changes.map(([label, before, after]) => (
              <li key={label}>
                <span className="font-medium">{label}:</span> <del className="text-muted-foreground">{before}</del> →{" "}
                <ins className="font-medium no-underline">{after}</ins>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">Nada mudou ainda.</p>
        )}
      </section>
    </FormDialog>
  );
}

const OUTCOME_HINTS: Record<(typeof C.REVERSAL_DOSE_OUTCOMES)[number], string> = {
  returned: "Volta ao saldo do lote. Só escolha se a dose nunca saiu da conservação",
  discarded: "Não volta ao saldo: a perda fica registrada no lote",
  quarantine: "Não volta ao saldo: fica bloqueada até a avaliação no Estoque",
};
/** Estornar: a aplicação não aconteceu, ou foi na pessoa errada. A dose usada nunca volta sozinha ao saldo. */
export function ReverseDialog({
  detail: d,
  onClose,
  onDone,
}: {
  detail: C.VaccinationRecordDetail;
  onClose: () => void;
  onDone: () => void;
}) {
  const { api } = useCenter();
  const saving = useSaving();
  const [reason, setReason] = useState("");
  const [outcome, setOutcome] = useState<(typeof C.REVERSAL_DOSE_OUTCOMES)[number] | "">("");
  const [lossReason, setLossReason] = useState<C.StockLossReason | "">("");
  return (
    <FormDialog
      title="Estornar aplicação"
      description={`${about(d)}. O registro continua no histórico como estornado, e a pessoa recupera a dose contratada.`}
      submit="Confirmar estorno"
      tone="danger"
      saving={saving}
      onClose={onClose}
      onSubmit={() => {
        const fields: Record<string, string> = {};
        if (!outcome) fields.doseOutcome = "Diga o que houve com a dose.";
        if (outcome === "discarded" && !lossReason) fields.lossReason = "Selecione o motivo do descarte.";
        if (reason.trim().length < 3) fields.reason = "Escreva o motivo (mínimo de 3 caracteres).";
        if (Object.keys(fields).length || !outcome) {
          saving.fail("Falta conferir o que está indicado abaixo.", fields);
          return;
        }
        const input: C.ApplicationReversalRequest = {
          reason,
          doseOutcome: outcome,
          ...(outcome === "discarded" && lossReason ? { lossReason } : {}),
        };
        void saving.run(
          { id: d.application.id, ...input },
          (key) => api.reverse(d.application.id, input, key),
          () => {
            toast.success("Aplicação estornada.");
            onDone();
          },
        );
      }}
    >
      <Note tone="warning">Se a dose foi aplicada nesta pessoa e só um dado está errado, use “Corrigir registro”.</Note>
      <RadioCards
        name="doseOutcome"
        legend="O que houve com a dose"
        value={outcome}
        error={saving.fields.doseOutcome}
        options={C.REVERSAL_DOSE_OUTCOMES.map((v) => ({
          id: v,
          label: C.REVERSAL_DOSE_OUTCOME_LABELS[v],
          hint: OUTCOME_HINTS[v],
        }))}
        onChange={setOutcome}
      />
      {outcome === "discarded" && (
        <SelectField
          id="lossReason"
          label="Motivo do descarte"
          empty="Selecione"
          value={lossReason}
          options={C.STOCK_LOSS_REASONS.map((r) => [r, C.STOCK_LOSS_REASON_LABELS[r]])}
          error={saving.fields.lossReason}
          onChange={(v) => setLossReason(v as C.StockLossReason | "")}
        />
      )}
      <TextField
        id="reason"
        label="Motivo do estorno"
        max={300}
        value={reason}
        error={saving.fields.reason}
        onChange={setReason}
      />
    </FormDialog>
  );
}

// ---------------------------------------------------------------- reações

type EntryKind = C.ReactionEntryRequest["kind"];
const ENTRY_TITLES: Record<EntryKind, { title: string; submit: string }> = {
  follow_up: { title: "Registrar acompanhamento", submit: "Gravar acompanhamento" },
  correction: { title: "Corrigir anotação", submit: "Gravar correção" },
  closing: { title: "Encerrar caso", submit: "Encerrar caso" },
  reopening: { title: "Reabrir caso", submit: "Reabrir caso" },
};
/** Uma reação nova, ou mais uma anotação num caso. O que já foi escrito não muda. */
export function ReactionDialog({
  application,
  reaction,
  kind,
  onClose,
  onError,
  onDone,
}: {
  application: { id: string; appliedAt: string; unitId: string; label: string };
  reaction?: C.ReactionDetail;
  kind?: EntryKind;
  onClose: () => void;
  /** Para quem mostra o caso reagir a uma recusa (outra pessoa anotou antes). */
  onError?: (error: unknown) => void;
  onDone: (detail: C.ReactionDetail) => void;
}) {
  const { api, session } = useCenter();
  const zone = zoneOf(session, application.unitId);
  const saving = useSaving();
  const last = reaction?.entries[0];
  const today = C.localDateTimeOf(new Date(), zone).date;
  const [onset, setOnset] = useState(last ? toLocalInput(last.onsetAt, zone) : "");
  const [severity, setSeverity] = useState<C.ReactionSeverity | "">(last?.severity ?? "");
  const [followUpOn, setFollowUp] = useState(kind === "closing" ? "" : (last?.followUpOn ?? ""));
  const [notification, setNotification] = useState<C.ReactionNotification | "">(last?.notification ?? "");
  const [notifiedOn, setNotifiedOn] = useState(last?.notifiedOn ?? "");
  const [protocol, setProtocol] = useState(last?.notificationProtocol ?? "");
  const [description, setDescription] = useState("");
  const [conduct, setConduct] = useState("");
  // Outra pessoa anotou enquanto esta escrevia: o relato fica, e o que não foi mexido acompanha a anotação nova.
  const [opened] = useState(last?.seq);
  const [base, setBase] = useState(last);
  const newer = last && last.seq !== opened ? last : undefined;
  if (last && base && last.seq !== base.seq) {
    setBase(last);
    if (onset === toLocalInput(base.onsetAt, zone)) setOnset(toLocalInput(last.onsetAt, zone));
    if (severity === base.severity) setSeverity(last.severity);
    if (kind !== "closing" && followUpOn === (base.followUpOn ?? "")) setFollowUp(last.followUpOn ?? "");
    if (notification === base.notification) setNotification(last.notification);
    if (notifiedOn === (base.notifiedOn ?? "")) setNotifiedOn(last.notifiedOn ?? "");
    if (protocol === (base.notificationProtocol ?? "")) setProtocol(last.notificationProtocol ?? "");
  }
  const texts = kind ? ENTRY_TITLES[kind] : { title: "Registrar reação", submit: "Registrar reação" };
  return (
    <FormDialog
      title={texts.title}
      description={`${application.label}. Só quem aplica ou corrige nesta unidade lê o relato.`}
      submit={texts.submit}
      saving={saving}
      onClose={onClose}
      onSubmit={() => {
        // O campo não tem segundos: o valor que não mudou, ou o minuto da aplicação, vale com a hora exata já gravada.
        const exact = [last?.onsetAt, application.appliedAt].find((v) => v && onset === toLocalInput(v, zone));
        const onsetAt = exact ?? fromLocalInput(onset, zone);
        const fields: Record<string, string> = {};
        if (!onsetAt) fields.onsetAt = "Informe quando a reação começou.";
        else if (new Date(onsetAt) > new Date()) fields.onsetAt = "O começo não pode ser no futuro.";
        else if (new Date(onsetAt) < new Date(application.appliedAt))
          fields.onsetAt = `O começo não pode ser antes da aplicação (${dayAndHour(application.appliedAt, zone)}).`;
        if (!severity) fields.severity = "Selecione a gravidade.";
        if (!notification) fields.notification = "Diga se já foi notificada.";
        if (notification === "notified" && !notifiedOn) fields.notifiedOn = "Informe o dia da notificação.";
        if (description.trim().length < 3) fields.description = "Escreva o relato (mínimo de 3 caracteres).";
        if (Object.keys(fields).length || !onsetAt || !severity || !notification) {
          saving.fail("Falta conferir o que está indicado abaixo.", fields);
          return;
        }
        const state = {
          onsetAt,
          severity,
          followUpOn: kind === "closing" ? null : followUpOn || null,
          notification,
          notifiedOn: notification === "notified" ? notifiedOn : null,
          notificationProtocol: notification === "notified" ? protocol.trim() || null : null,
          description,
          conduct: conduct.trim() || null,
        };
        const done = (detail: C.ReactionDetail) => {
          toast.success(reaction ? "Anotação gravada." : "Reação registrada.");
          onDone(detail);
        };
        if (reaction && kind && last) {
          const input: C.ReactionEntryRequest = { kind, lastSeq: last.seq, ...state };
          void saving.run(
            { id: reaction.id, ...input },
            async (key) => {
              try {
                return await api.addReactionEntry(reaction.id, input, key);
              } catch (error) {
                onError?.(error);
                throw error;
              }
            },
            done,
          );
        } else {
          const input: C.ReactionCreateRequest = { applicationId: application.id, ...state };
          void saving.run(input, (key) => api.createReaction(input, key), done);
        }
      }}
    >
      {newer && (
        <Note tone="warning">
          <span className="block font-medium">
            {newer.recorded.name} anotou neste caso em {dayAndHour(newer.recorded.at, zone)}. O que você escreveu
            continua aqui: leia e confira antes de gravar.
          </span>
          <span className="mt-1 block">
            {C.REACTION_ENTRY_KIND_LABELS[newer.kind]} · {C.REACTION_SEVERITY_LABELS[newer.severity]}
          </span>
          {newer.description && <span className="mt-1 block break-words whitespace-pre-wrap">{newer.description}</span>}
          {newer.conduct && (
            <span className="mt-1 block break-words whitespace-pre-wrap">Conduta: {newer.conduct}</span>
          )}
        </Note>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <InputField
          id="onsetAt"
          label="Quando começou"
          type="datetime-local"
          value={onset}
          min={toLocalInput(application.appliedAt, zone)}
          max={toLocalInput(new Date(), zone)}
          error={saving.fields.onsetAt}
          onChange={setOnset}
        />
        <SelectField
          id="severity"
          label="Gravidade"
          empty="Selecione"
          value={severity}
          options={C.REACTION_SEVERITIES.map((v) => [v, C.REACTION_SEVERITY_LABELS[v]])}
          error={saving.fields.severity}
          onChange={(v) => setSeverity(v as C.ReactionSeverity | "")}
        />
      </div>
      <TextField
        id="description"
        label={kind === "closing" ? "Como o caso terminou" : reaction ? "O que mudou" : "O que a pessoa relatou"}
        max={4000}
        value={description}
        error={saving.fields.description}
        onChange={setDescription}
      />
      <TextField
        id="conduct"
        label="Conduta e orientação (opcional)"
        max={4000}
        value={conduct}
        error={saving.fields.conduct}
        onChange={setConduct}
      />
      <RadioCards
        name="notification"
        legend="Notificação no e-SUS Notifica"
        value={notification}
        error={saving.fields.notification}
        options={C.REACTION_NOTIFICATIONS.map((v) => ({
          id: v,
          label: C.REACTION_NOTIFICATION_LABELS[v],
          hint: v === "pending" ? "O sistema não envia: a notificação é feita no site do e-SUS Notifica" : undefined,
        }))}
        onChange={setNotification}
      />
      {notification === "notified" && (
        <div className="grid gap-4 sm:grid-cols-2">
          <InputField
            id="notifiedOn"
            label="Dia da notificação"
            type="date"
            value={notifiedOn}
            max={today}
            error={saving.fields.notifiedOn}
            onChange={setNotifiedOn}
          />
          <InputField
            id="notificationProtocol"
            label="Protocolo (opcional)"
            value={protocol}
            maxLength={60}
            error={saving.fields.notificationProtocol}
            onChange={setProtocol}
          />
        </div>
      )}
      {kind !== "closing" && (
        <InputField
          id="followUpOn"
          label="Próximo contato (opcional)"
          type="date"
          value={followUpOn}
          min={today}
          error={saving.fields.followUpOn}
          hint="Aparece em Reações no dia marcado."
          onChange={setFollowUp}
        />
      )}
    </FormDialog>
  );
}
