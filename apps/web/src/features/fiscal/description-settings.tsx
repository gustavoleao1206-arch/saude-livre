"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ProblemError } from "@/lib/api/problem";
import { useFiscal, useLoad, LoadState, SupplyError, Modal } from "./shared";
import { Stamp } from "./config-controls";
export const descriptionModes = {
  full: "Completa",
  compact: "Compacta",
  split: "Continua nas informações complementares",
};
const example: C.FiscalDescriptionEntry[] = [true, false, false].map((applied, i) => ({
  kind: "vaccine",
  name: i === 2 ? "Vacina Exemplo B" : "Vacina Exemplo A",
  manufacturer: applied ? "Fabricante Exemplo" : null,
  lotNumber: applied ? "LOTE-EX-01" : null,
  expiresOn: applied ? "2027-06-30" : null,
  applied,
  appliedOn: applied ? "2026-12-15" : null,
  quantity: 1,
  unitPriceCents: 29000n,
  discountCents: i === 2 ? 2000n : 0n,
  totalCents: i === 2 ? 27000n : 29000n,
  packageName: null,
  patient: { name: "Paciente Fictício Exemplo", cpf: "00000000000", birthDate: "2000-01-01" },
}));
export function DescriptionSettings({
  id,
  onChanged,
  onDirty,
}: {
  id: string;
  onChanged: () => void;
  onDirty: (dirty: boolean) => void;
}) {
  const { api } = useFiscal();
  const state = useLoad(useCallback(() => api.descriptionConfig(id), [api, id]));
  const [notice, setNotice] = useState("");
  const [reset, setReset] = useState(0);
  return (
    <>
      <p role="status">{notice}</p>
      <LoadState state={state} />
      {state.data && (
        <DescriptionEditor
          key={`${id}:${state.data.version}:${reset}`}
          initial={state.data}
          onDirty={onDirty}
          onSave={async (input) => {
            try {
              await api.updateDescriptionConfig(id, input);
              setNotice("Descrição salva.");
              onDirty(false);
              setReset((v) => v + 1);
              state.reload();
              onChanged();
            } catch (e) {
              if (e instanceof ProblemError && e.code === "resource.version_conflict") {
                setNotice(
                  "A descrição foi alterada por outra pessoa. Recarregando os dados atuais; revise antes de salvar novamente.",
                );
                onDirty(false);
                setReset((v) => v + 1);
                state.reload();
              }
              throw e;
            }
          }}
        />
      )}
    </>
  );
}
function DescriptionEditor({
  initial,
  onSave,
  onDirty,
}: {
  initial: C.FiscalDescriptionConfig;
  onSave: (input: C.FiscalDescriptionConfigUpdate) => Promise<void>;
  onDirty: (dirty: boolean) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [confirmation, setConfirmation] = useState<C.FiscalDescriptionField | "restore" | null>(null);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const latch = useRef(false);
  const noteRef = useRef<HTMLTextAreaElement>(null),
    itemRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    onDirty(JSON.stringify(draft) !== JSON.stringify(initial));
  }, [draft, initial, onDirty]);
  const issues = C.validateFiscalTemplates(draft.noteTemplate, draft.itemTemplate);
  const hidden = C.fiscalTemplateHiddenFields(draft.noteTemplate, draft.itemTemplate, draft.fields);
  const preview = C.buildFiscalDescription({
    settings: { ...draft, serviceDescription: C.FISCAL_DEFAULT_SERVICE_DESCRIPTION },
    entries: example,
    expectedTotalCents: 85000n,
    maskPersonalData: true,
  });
  function toggle(field: C.FiscalDescriptionField, on: boolean) {
    setDraft((d) => ({ ...d, fields: on ? [...d.fields, field] : d.fields.filter((f) => f !== field) }));
  }
  function switches(sensitive: boolean) {
    return C.FISCAL_DESCRIPTION_FIELDS.filter(
      (f) => C.FISCAL_DESCRIPTION_SENSITIVE_FIELDS.includes(f) === sensitive,
    ).map((field) => (
      <label key={field} className="flex items-center justify-between gap-4 py-2">
        <span>{C.FISCAL_DESCRIPTION_FIELD_LABELS[field]}</span>
        <Switch
          checked={draft.fields.includes(field)}
          onCheckedChange={(on) => {
            if (on && sensitive) setConfirmation(field);
            else toggle(field, on);
          }}
        />
      </label>
    ));
  }
  return (
    <section className="space-y-5 min-w-0" aria-label="Descrição automática da nota fiscal">
      <h3 className="text-lg font-semibold">Descrição automática da nota fiscal</h3>
      {initial.isDefault ? <p>Padrão do sistema</p> : <Stamp updated={initial.updated} />}
      <SupplyError error={error} />
      <div className="grid min-w-0 gap-6 lg:grid-cols-2">
        <div className="space-y-5 min-w-0">
          <fieldset disabled={busy} className="space-y-3">
            <legend className="font-medium">Campos da nota</legend>
            {switches(false)}
          </fieldset>
          <fieldset disabled={busy} className="border-t pt-3">
            <legend className="font-medium">Dados do paciente (LGPD)</legend>
            {switches(true)}
          </fieldset>
          {(!draft.fields.includes("lot") || !draft.fields.includes("expiry")) && (
            <p role="status" className="rounded-lg border p-3">
              A nota sai sem a rastreabilidade do lote.
            </p>
          )}
          <label className="flex items-center justify-between gap-3">
            Agrupar vacinas iguais
            <Switch
              disabled={busy}
              checked={draft.groupItems}
              onCheckedChange={(groupItems) => setDraft((d) => ({ ...d, groupItems }))}
            />
          </label>
          <p className="text-sm text-muted-foreground">
            Mesmo produto, lote, validade e valor unitário viram uma linha.
          </p>
          {(["note", "item"] as const).map((kind) => {
            const key = kind === "note" ? "noteTemplate" : "itemTemplate";
            const ref = kind === "note" ? noteRef : itemRef;
            const variables = kind === "note" ? C.FISCAL_NOTE_VARIABLES : C.FISCAL_ITEM_VARIABLES;
            const errors = issues.filter((i) => i.template === kind);
            return (
              <div key={kind} className="space-y-2">
                <label htmlFor={`template-${kind}`} className="font-medium">
                  {kind === "note" ? "Modelo da nota" : "Modelo de cada vacina"}
                </label>
                <Textarea
                  ref={ref}
                  id={`template-${kind}`}
                  value={draft[key]}
                  disabled={busy}
                  rows={6}
                  aria-invalid={errors.length > 0}
                  aria-describedby={`errors-${kind} count-${kind}`}
                  onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
                />
                <p id={`count-${kind}`} className="text-sm">
                  {draft[key].length} de{" "}
                  {kind === "note" ? C.FISCAL_NOTE_TEMPLATE_MAX_LENGTH : C.FISCAL_ITEM_TEMPLATE_MAX_LENGTH} caracteres
                </p>
                <div id={`errors-${kind}`}>
                  {errors.map((e, i) => (
                    <p role="alert" className="text-danger" key={i}>
                      {e.message}
                    </p>
                  ))}
                </div>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(variables).map(([name, field]) => (
                    <Button
                      key={name}
                      disabled={busy}
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        const el = ref.current;
                        const start = el?.selectionStart ?? draft[key].length,
                          end = el?.selectionEnd ?? start;
                        const token = `{{${name}}}`;
                        setDraft((d) => ({ ...d, [key]: d[key].slice(0, start) + token + d[key].slice(end) }));
                        requestAnimationFrame(() => {
                          el?.focus();
                          el?.setSelectionRange(start + token.length, start + token.length);
                        });
                      }}
                    >
                      {`{{${name}}}`}
                      {field && !draft.fields.includes(field) ? " · desligado" : ""}
                    </Button>
                  ))}
                </div>
              </div>
            );
          })}
          {hidden.map((f) => (
            <p className="text-sm text-muted-foreground" key={f}>
              O trecho de {C.FISCAL_DESCRIPTION_FIELD_LABELS[f]} some da nota porque o campo está desligado.
            </p>
          ))}
        </div>
        <aside
          className="min-w-0 space-y-4 rounded-xl bg-muted/40 p-4 lg:sticky lg:top-4 lg:self-start"
          aria-label="Exemplo com dados fictícios"
        >
          <h4 className="font-semibold">Exemplo com dados fictícios</h4>
          {preview.ok ? (
            <>
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{preview.description}</p>
              {preview.additionalInfo && (
                <>
                  <h5 className="font-medium">Informações complementares</h5>
                  <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{preview.additionalInfo}</p>
                </>
              )}
              <p>
                {descriptionModes[preview.mode]} · {preview.description.length.toLocaleString("pt-BR")} de{" "}
                {C.FISCAL_DESCRIPTION_MAX_LENGTH.toLocaleString("pt-BR")} caracteres
              </p>
            </>
          ) : (
            preview.errors.map((e, i) => (
              <p key={i} role="alert">
                {e.message}
              </p>
            ))
          )}
        </aside>
      </div>
      <div className="flex flex-wrap gap-3">
        <Button
          disabled={busy || issues.length > 0}
          onClick={async () => {
            if (latch.current) return;
            latch.current = true;
            setBusy(true);
            setError(undefined);
            try {
              await onSave(draft);
            } catch (e) {
              setError(e);
            } finally {
              latch.current = false;
              setBusy(false);
            }
          }}
        >
          Salvar descrição
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => setConfirmation("restore")}>
          Restaurar o padrão
        </Button>
      </div>
      {confirmation && (
        <Modal
          title={confirmation === "restore" ? "Restaurar o padrão?" : "Ligar dados do paciente?"}
          description={
            confirmation === "restore"
              ? "Os modelos e os campos voltarão ao padrão do sistema. Só serão gravados quando você salvar a descrição."
              : "Os dados do paciente vão para a nota fiscal, que o tomador, a prefeitura e o contador recebem. Ligue só se houver necessidade fiscal. Na prévia o CPF aparece mascarado; na nota ele sai inteiro."
          }
          onClose={() => setConfirmation(null)}
        >
          <Button
            onClick={() => {
              if (confirmation === "restore")
                setDraft((d) => ({
                  ...d,
                  noteTemplate: C.FISCAL_DEFAULT_NOTE_TEMPLATE,
                  itemTemplate: C.FISCAL_DEFAULT_ITEM_TEMPLATE,
                  fields: [...C.FISCAL_DESCRIPTION_DEFAULT_FIELDS],
                  groupItems: true,
                }));
              else toggle(confirmation, true);
              setConfirmation(null);
            }}
          >
            {confirmation === "restore" ? "Restaurar" : "Ligar mesmo assim"}
          </Button>
          <Button variant="outline" onClick={() => setConfirmation(null)}>
            Cancelar
          </Button>
        </Modal>
      )}
    </section>
  );
}
