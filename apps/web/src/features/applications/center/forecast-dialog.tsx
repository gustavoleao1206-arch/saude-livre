"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Loading, Problem, shortDate } from "@/features/finance/workspace/ui";
import { Modal, useLoad } from "@/features/purchases/shared";
import { ProblemError } from "@/lib/api/problem";
import { FormDialog, InputField, RadioCards, SelectField, TextField, useSaving } from "./form";
import { Note, useCenter } from "./shared";
import { scheduleHref } from "./links";

export interface ForecastTarget {
  unitId: string;
  person: C.VaccinationPerson;
  vaccine: { id: string; name: string };
  /** Nulo: a próxima dose ainda não foi contratada. */
  entitlementId: string | null;
}

/**
 * O aprazamento: o sistema mostra as datas que calculou e de onde elas saíram; quem define é o profissional. Sem regra
 * aprovada, a data fica para revisão. Gravar não marca horário nem reserva dose.
 */
export function ForecastDialog({
  target: t,
  onClose,
  onDone,
}: {
  target: ForecastTarget;
  onClose: () => void;
  onDone: () => void;
}) {
  const { api, can } = useCenter();
  const { unitId, vaccine, entitlementId } = t;
  const personId = t.person.personId;
  const state = useLoad(
    useCallback(
      () => api.suggestForecast({ unitId, personId, vaccineId: vaccine.id, entitlementId }),
      [api, unitId, personId, vaccine.id, entitlementId],
    ),
  );
  const [saved, setSaved] = useState<C.VaccinationForecast>();
  const title = `Retorno de ${vaccine.name}`;
  if (saved)
    return (
      <Modal
        title={saved.status === "confirmed" ? "Retorno definido" : "Retorno enviado para revisão"}
        description={`${t.person.name} · ${vaccine.name}${saved.dueOn ? ` · ${shortDate(saved.dueOn)}` : ""}`}
        onClose={onDone}
      >
        <div className="space-y-4">
          <Note>
            {saved.status === "confirmed"
              ? "A data já aparece em Aprazamentos. O horário ainda não foi marcado."
              : "A data só vale depois que um profissional com registro validar, em Aprazamentos › Para revisão."}
          </Note>
          <div className="flex flex-wrap gap-3">
            {can("appointments.manage") && saved.entitlementId && (
              <Button asChild>
                <Link href={scheduleHref(personId, saved.entitlementId, saved.dueOn)}>Agendar retorno</Link>
              </Button>
            )}
            <Button variant="outline" onClick={onDone}>
              Concluir
            </Button>
          </div>
        </div>
      </Modal>
    );
  if (!state.data)
    return (
      <Modal title={title} description={t.person.name} onClose={onClose}>
        {state.loading ? <Loading /> : <Problem state={state} />}
      </Modal>
    );
  return (
    <Form
      target={t}
      title={title}
      suggestion={state.data}
      onClose={onClose}
      onCancelled={onDone}
      onDone={setSaved}
      onReload={state.reload}
    />
  );
}

const optionId = (o: C.VaccinationForecastSuggestion["options"][number]) => [o.basis, o.dueOn, o.dose ?? ""].join(":");
/** Validar é decidir sobre a data que está esperando, e não sobre a primeira que o sistema calculou. */
function firstChoice({ current, options }: C.VaccinationForecastSuggestion) {
  const start = current?.dueOn
    ? options.find((o) => o.dueOn === current.dueOn && o.basis === current.basis)
    : options[0];
  return start ? optionId(start) : "manual";
}

function Form({
  target: t,
  title,
  suggestion: s,
  onClose,
  onCancelled,
  onDone,
  onReload,
}: {
  target: ForecastTarget;
  title: string;
  suggestion: C.VaccinationForecastSuggestion;
  onClose: () => void;
  onCancelled: () => void;
  onDone: (forecast: C.VaccinationForecast) => void;
  onReload: () => void;
}) {
  const { api } = useCenter();
  const saving = useSaving();
  const current = s.current;
  // Outra pessoa pode mudar o retorno enquanto esta preenche: o que foi mexido aqui fica, e o resto acompanha o que chegou.
  const [chosen, setChoice] = useState<string>();
  const [typedDay, setDueOn] = useState<string>();
  const [typedDose, setDose] = useState<C.ApplicationDose | "">();
  const [typedNote, setNote] = useState<string>();
  const choice =
    chosen === "manual" || s.options.some((o) => optionId(o) === chosen) ? (chosen as string) : firstChoice(s);
  const picked = s.options.find((o) => optionId(o) === choice);
  const dueOn = typedDay ?? current?.dueOn ?? "";
  const dose = typedDose ?? current?.dose ?? "";
  const note = typedNote ?? current?.note ?? "";
  const [touched, setTouched] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const mayConfirm = s.canConfirm && (picked ? picked.canConfirm : true);
  const [decision, setDecision] = useState<"confirm" | "review">(mayConfirm ? "confirm" : "review");
  const confirm = decision === "confirm" && mayConfirm;
  const day = picked ? picked.dueOn : dueOn || null;
  if (cancelling && current)
    return (
      <CancelForecast
        forecast={current}
        person={t.person.name}
        onClose={() => setCancelling(false)}
        onDone={onCancelled}
      />
    );
  return (
    <FormDialog
      title={title}
      description={`${t.person.name} · ${t.entitlementId ? "dose já contratada" : "dose ainda não contratada"}`}
      submit={confirm ? "Validar a data" : "Deixar para revisão"}
      saving={saving}
      touched={touched}
      onTouch={() => setTouched(true)}
      onClose={onClose}
      onSubmit={() => {
        if (confirm && !day) {
          saving.fail("Informe a data do retorno.", { dueOn: "Informe a data do retorno." });
          return;
        }
        const input: C.VaccinationForecastCreateRequest = {
          unitId: t.unitId,
          personId: t.person.personId,
          vaccineId: t.vaccine.id,
          entitlementId: t.entitlementId,
          dose: picked ? picked.dose : dose || null,
          dueOn: day,
          basis: picked?.basis ?? "manual",
          note: note.trim() || null,
          confirm,
          replacesId: current?.id ?? null,
        };
        void saving.run(
          input,
          async (key) => {
            try {
              return await api.saveForecast(input, key);
            } catch (e) {
              if (e instanceof ProblemError && e.code === "forecast.changed") {
                toast.warning(
                  "Outra pessoa mudou este retorno. O que você preencheu continua aqui: confira e grave de novo.",
                );
                onReload();
              }
              throw e;
            }
          },
          onDone,
        );
      }}
    >
      {current && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm">
          <p>
            <span className="font-medium">
              {current.status === "confirmed" ? "Já definido" : "Esperando validação"}:{" "}
              {current.dueOn ? shortDate(current.dueOn) : "sem data"}
            </span>
            <span className="block text-xs text-muted-foreground">
              {C.VACCINATION_FORECAST_BASIS_LABELS[current.basis]} · {current.created.name}
            </span>
          </p>
          <Button type="button" size="sm" variant="outline" className="h-9" onClick={() => setCancelling(true)}>
            Cancelar este retorno
          </Button>
        </div>
      )}
      {s.reviewReasons.length > 0 && (
        <Note tone="warning">
          <ul className="space-y-1">
            {s.reviewReasons.map((r) => (
              <li key={r}>{C.VACCINATION_REVIEW_REASON_LABELS[r]}</li>
            ))}
          </ul>
        </Note>
      )}
      <RadioCards
        name="fundamento"
        legend="Data do retorno"
        value={choice}
        onChange={setChoice}
        options={[
          ...s.options.map((o) => ({
            id: optionId(o),
            label: `${shortDate(o.dueOn)} · ${C.VACCINATION_FORECAST_BASIS_LABELS[o.basis]}`,
            hint: (
              <>
                {o.explanation}
                {!o.canConfirm && " Só entra para revisão: a regra ainda não foi aprovada pelo responsável técnico."}
              </>
            ),
          })),
          { id: "manual", label: "Definir outra data", hint: "Pela sua avaliação e pelo cartão da pessoa" },
        ]}
      />
      {!picked && (
        <div className="grid gap-4 sm:grid-cols-2">
          <InputField
            id="dueOn"
            label="Data"
            type="date"
            value={dueOn}
            error={saving.fields.dueOn}
            onChange={(v) => {
              setChoice("manual");
              setDueOn(v);
            }}
          />
          <SelectField
            id="forecast-dose"
            label="Dose do esquema"
            empty="Não informar"
            value={dose}
            options={Object.entries(C.APPLICATION_DOSE_LABELS)}
            error={saving.fields.dose}
            onChange={(v) => {
              setChoice("manual");
              setDose(v as C.ApplicationDose | "");
            }}
          />
        </div>
      )}
      <TextField
        id="forecast-note"
        label="Observação (opcional)"
        max={500}
        value={note}
        error={saving.fields.note}
        onChange={setNote}
      />
      <RadioCards
        name="decisao"
        legend="O que fazer com a data"
        value={confirm ? "confirm" : "review"}
        onChange={setDecision}
        options={[
          {
            id: "confirm",
            label: "Validar agora",
            hint: mayConfirm
              ? "O seu nome e o seu registro profissional ficam no retorno"
              : !s.canConfirm
                ? "Falta o seu registro profissional. Peça à administração para cadastrar em Usuários"
                : "Esta regra ainda não foi aprovada pelo responsável técnico",
            disabled: !mayConfirm,
          },
          { id: "review", label: "Deixar para revisão", hint: "Outro profissional valida depois, em Aprazamentos" },
        ]}
      />
      <p className="text-xs text-muted-foreground">Gravar a data não marca horário e não reserva dose.</p>
    </FormDialog>
  );
}

export function CancelForecast({
  forecast,
  person,
  onClose,
  onDone,
}: {
  forecast: Pick<C.VaccinationForecast, "id" | "dueOn">;
  person: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { api } = useCenter();
  const saving = useSaving();
  const [reason, setReason] = useState("");
  return (
    <FormDialog
      title="Cancelar o retorno"
      description={`${person}${forecast.dueOn ? ` · ${shortDate(forecast.dueOn)}` : ""}. A dose contratada continua valendo.`}
      submit="Cancelar o retorno"
      tone="danger"
      saving={saving}
      onClose={onClose}
      onSubmit={() => {
        if (reason.trim().length < 3) {
          saving.fail("Escreva o motivo.", { reason: "Escreva ao menos 3 caracteres." });
          return;
        }
        const input = { reason };
        void saving.run(
          { id: forecast.id, ...input },
          (key) => api.cancelForecast(forecast.id, input, key),
          () => {
            toast.success("Retorno cancelado.");
            onDone();
          },
        );
      }}
    >
      <TextField
        id="reason"
        label="Motivo"
        max={300}
        value={reason}
        error={saving.fields.reason}
        onChange={setReason}
      />
    </FormDialog>
  );
}
