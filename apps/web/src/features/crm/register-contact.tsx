"use client";
import { useEffect, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Modal, selectClass } from "@/features/purchases/shared";
import { ProblemError, problemFieldErrors, problemMessage } from "@/lib/api/problem";
import { useCrm } from "./shared";

export function RegisterContact({
  item,
  list,
  packagesOnly,
  onClose,
  onDone,
}: {
  item: C.CrmContactListItem;
  list: C.CrmList;
  packagesOnly?: boolean;
  onClose: () => void;
  onDone: (message: string, forbidden?: boolean) => void;
}) {
  const { api, unitId } = useCrm();
  const [channel, setChannel] = useState<C.ConsentChannel>(item.channels[0]!);
  const [outcome, setOutcome] = useState<C.CrmContactOutcome | "">("");
  const [groups, setGroups] = useState<C.VaccineCardGroup[]>(item.lines.map((line) => line.group));
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const live = useRef(true);
  const [error, setError] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current) return;
    setError("");
    setFields({});
    const parsed = C.CrmContactCreateRequestSchema.safeParse({
      unitId,
      personId: item.person.id,
      list,
      channel,
      ...(packagesOnly ? { origin: "package" } : {}),
      outcome,
      groups,
    });
    if (!parsed.success) {
      setFields(Object.fromEntries(parsed.error.issues.map((issue) => [issue.path[0], issue.message])));
      setError("Confira os campos indicados antes de registrar o contato.");
      return;
    }
    if (outcome === "opted_out" && !confirmed) {
      setError("Confirme a retirada da autorização para continuar.");
      return;
    }
    lock.current = true;
    setBusy(true);
    try {
      const contact = await api.registerContact(parsed.data);
      if (!live.current) return;
      onDone(
        contact.consentRevoked
          ? `Autorização retirada: ${C.CONSENT_PURPOSE_LABELS[C.CRM_LIST_PURPOSE[list]]}. A pessoa não volta para as listas desta finalidade.`
          : C.CRM_REACHED_OUTCOMES.includes(contact.outcome)
            ? `Contato registrado. Sai das listas por ${C.CRM_CONTACT_COOLDOWN_DAYS} dias.`
            : "Contato registrado. A pessoa continua na lista, com o último contato atualizado.",
      );
    } catch (cause) {
      if (!live.current) return;
      if (cause instanceof ProblemError && cause.code === "crm.not_in_list") {
        onDone(`${problemMessage(cause)} A lista foi recarregada.`);
        return;
      }
      if (cause instanceof ProblemError && cause.code === "access.forbidden") {
        onDone("Seu papel permite apenas consultar. O contato não foi registrado.", true);
        return;
      }
      setError(problemMessage(cause));
      setFields(
        Object.fromEntries(problemFieldErrors(cause).map((field) => [field.path.split(".")[0], field.message])),
      );
    } finally {
      lock.current = false;
      if (live.current) setBusy(false);
    }
  }
  return (
    <Modal
      title={`Registrar contato · ${item.person.name}`}
      description="A conversa não fica no sistema."
      onClose={() => {
        if (!lock.current) onClose();
      }}
    >
      <form method="post" onSubmit={save} className="min-w-0 space-y-5 break-words">
        {error && (
          <p
            ref={errorRef}
            tabIndex={-1}
            role="alert"
            className="rounded-lg border border-danger bg-danger-soft p-3 text-sm text-danger"
          >
            {error}
          </p>
        )}
        <fieldset disabled={busy} className="min-w-0 space-y-5">
          <label className="grid min-w-0 gap-2 text-sm font-medium">
            <span id="crm-channel-label">Canal</span>
            <select
              className={selectClass}
              value={channel}
              aria-labelledby="crm-channel-label"
              onChange={(event) => setChannel(C.ConsentChannelSchema.parse(event.target.value))}
              aria-invalid={!!fields.channel}
              aria-describedby={fields.channel ? "crm-channel-error" : undefined}
            >
              {item.channels.map((value) => (
                <option key={value} value={value}>
                  {C.CONSENT_CHANNEL_LABELS[value]}
                </option>
              ))}
            </select>
            {fields.channel && (
              <span id="crm-channel-error" className="text-danger">
                {fields.channel}
              </span>
            )}
          </label>
          <label className="grid min-w-0 gap-2 text-sm font-medium">
            <span id="crm-outcome-label">Resultado</span>
            <select
              className={selectClass}
              value={outcome}
              aria-labelledby="crm-outcome-label"
              onChange={(event) => {
                setOutcome(C.CrmContactOutcomeSchema.parse(event.target.value));
                setConfirmed(false);
              }}
              aria-invalid={!!fields.outcome}
              aria-describedby={fields.outcome ? "crm-outcome-error" : undefined}
            >
              <option value="" disabled>
                Selecione o resultado
              </option>
              {C.CRM_CONTACT_OUTCOMES.map((value) => (
                <option key={value} value={value}>
                  {C.CRM_CONTACT_OUTCOME_LABELS[value]}
                </option>
              ))}
            </select>
            {fields.outcome && (
              <span id="crm-outcome-error" className="text-danger">
                {fields.outcome}
              </span>
            )}
          </label>
          <fieldset className="space-y-2" aria-describedby={fields.groups ? "crm-groups-error" : undefined}>
            <legend className="text-sm font-medium">Vacinas de que se falou (ao menos uma)</legend>
            {item.lines.map(({ group }) => (
              <label key={group} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
                <Checkbox
                  checked={groups.includes(group)}
                  aria-invalid={!!fields.groups}
                  onCheckedChange={(checked) =>
                    setGroups((current) =>
                      checked === true ? [...current, group] : current.filter((value) => value !== group),
                    )
                  }
                />
                {C.VACCINE_CARD_GROUP_LABELS[group]}
              </label>
            ))}
            {fields.groups && (
              <p id="crm-groups-error" className="text-sm text-danger">
                {fields.groups}
              </p>
            )}
          </fieldset>
          {outcome === "opted_out" && (
            <div
              className="space-y-3 rounded-lg border bg-muted p-4 text-sm"
              role="region"
              aria-label="Confirmar retirada da autorização"
            >
              <p>Isso retira, agora, a autorização desta lista em todos os canais.</p>
              <p>
                Finalidade: <strong>{C.CONSENT_PURPOSE_LABELS[C.CRM_LIST_PURPOSE[list]]}</strong>.
              </p>
              <p>Ela não volta para as listas desta finalidade.</p>
              <label className="flex min-h-11 cursor-pointer items-center gap-3">
                <Checkbox checked={confirmed} onCheckedChange={(checked) => setConfirmed(checked === true)} />
                Confirmo a retirada da autorização
              </label>
            </div>
          )}
        </fieldset>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy || (outcome === "opted_out" && !confirmed)} aria-busy={busy}>
            {busy ? "Registrando…" : "Salvar contato"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
