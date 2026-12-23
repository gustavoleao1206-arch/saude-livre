"use client";
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { ErrorNotice, Modal, useApplications } from "@/features/applications/shared";
import { RiaContextFields, useRiaContext } from "@/features/applications/ria-context";
import { cn } from "cn";
import type { OfficialRecordsData } from "./data";
import type { Decision } from "./view";

/** Um envio por vez: o segundo clique não faz nada, e o erro fica na janela com o que foi digitado. */
function useSubmit(run: () => Promise<void>) {
  const latch = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  return {
    busy,
    error,
    submit: async (event: FormEvent) => {
      event.preventDefault();
      if (latch.current) return;
      latch.current = true;
      setBusy(true);
      setError(undefined);
      try {
        await run();
      } catch (cause) {
        setError(cause);
      } finally {
        latch.current = false;
        setBusy(false);
      }
    },
  };
}
function Reason({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const id = useId();
  return (
    <div className="space-y-1.5 text-sm">
      <label htmlFor={id} className="block font-medium">
        {label}
      </label>
      <Textarea
        id={id}
        required
        minLength={10}
        maxLength={300}
        value={value}
        aria-describedby={`${id}-help`}
        onChange={(e) => onChange(e.target.value)}
      />
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        De 10 a 300 letras. Fica no histórico, com o seu nome.
      </p>
    </div>
  );
}
function Confirm({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex items-start gap-3 text-sm">
      <Checkbox className="mt-0.5 size-5" checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <span>{children}</span>
    </label>
  );
}
function Radio({
  name,
  value,
  current,
  onChange,
  title,
  help,
}: {
  name: string;
  value: string;
  current: string;
  onChange: (value: string) => void;
  title: string;
  help?: string;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm has-focus-visible:ring-2 has-focus-visible:ring-ring",
        current === value && "border-primary bg-secondary/50",
      )}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={current === value}
        onChange={() => onChange(value)}
        className="mt-0.5 size-4 accent-primary outline-none"
      />
      <span>
        <span className="font-medium">{title}</span>
        {help && <span className="block text-muted-foreground">{help}</span>}
      </span>
    </label>
  );
}
function Buttons({
  busy,
  ready,
  label,
  onClose,
}: {
  busy: boolean;
  ready: boolean;
  label: string;
  onClose: () => void;
}) {
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
        Cancelar
      </Button>
      <Button type="submit" loading={busy} disabled={!ready || busy}>
        {label}
      </Button>
    </div>
  );
}

type Texts = { title: string; description: string; reason: string; confirm: string; submit: string };
const TEXTS: Record<Exclude<Decision, "exclusion">, Texts> = {
  keep: {
    title: "Manter como está na RNDS",
    description: "A RNDS recusou a mudança. O registro continua lá como foi aceito, e a pendência sai da lista.",
    reason: "Por que manter?",
    confirm: "Confirmo que o registro na RNDS deve ficar como está.",
    submit: "Manter como está",
  },
  external: {
    title: "Já foi registrada por outra via",
    description: "Esta dose sai da fila e nunca será enviada por aqui. A aplicação, o estoque e a venda não mudam.",
    reason: "Onde você confirmou o registro?",
    confirm: "Confirmo que a dose já está registrada no SI-PNI ou na RNDS por outro sistema.",
    submit: "Marcar como registrada",
  },
  release: {
    title: "Liberar para envio",
    description: "A dose é anterior ao início do envio por aqui. Liberada, ela entra na fila e será enviada à RNDS.",
    reason: "Como você conferiu que ela ainda não foi registrada?",
    confirm: "Confirmo que nenhum outro sistema registrou esta dose.",
    submit: "Liberar para envio",
  },
  replace: {
    title: "Retificar o registro oficial",
    description:
      "A RNDS recebe uma nova versão desta dose, no lugar da que ela tem. A versão anterior fica guardada aqui.",
    reason: "Por que retificar?",
    confirm: "Conferi os dados. A RNDS aceita só uma retificação por registro.",
    submit: "Enviar a retificação",
  },
};

/** A dose estornada e aplicada de novo, com o registro anterior ainda na RNDS: a pergunta é qual dos dois vale. */
const PREVIOUS: Partial<Record<Decision, Texts>> = {
  external: {
    title: "Vale o registro anterior",
    description:
      "Este registro sai da fila e nunca será enviado. Na RNDS fica o anterior, com o lote, a data e a dose que ele levou.",
    reason: "Por que vale o anterior?",
    confirm: "Confirmo que o registro anterior é o que deve valer na RNDS.",
    submit: "Manter só o anterior",
  },
  release: {
    title: "Enviar mesmo com o anterior na RNDS",
    description:
      "A RNDS pode ficar com dois registros desta dose. O caminho normal é decidir antes a exclusão do anterior.",
    reason: "Por que enviar mesmo assim?",
    confirm: "Confirmo que o registro anterior é de outra dose ou não vale mais na RNDS.",
    submit: "Enviar mesmo assim",
  },
};

/** As decisões que só uma pessoa toma: com permissão, motivo e confirmação. */
export function DecisionDialog({
  decision,
  detail,
  data,
  onClose,
  onDone,
}: {
  decision: Decision;
  detail: C.OfficialRecordDetail;
  data: OfficialRecordsData;
  onClose: () => void;
  onDone: (detail: C.OfficialRecordDetail) => void;
}) {
  const id = detail.item.applicationId;
  return decision === "exclusion" ? (
    <ExclusionDialog onClose={onClose} onSave={async (input) => onDone(await data.decide(id, input))} />
  ) : (
    <ReasonDialog
      decision={decision}
      detail={detail}
      onClose={onClose}
      onSave={async (reason, ria) => {
        const base = { reason, confirm: true as const };
        onDone(
          await data.decide(
            id,
            decision === "replace" ? { decision, ...base, ...(ria && { ria }) } : { decision, ...base },
          ),
        );
      }}
    />
  );
}
function ReasonDialog({
  decision,
  detail,
  onClose,
  onSave,
}: {
  decision: Exclude<Decision, "exclusion">;
  detail: C.OfficialRecordDetail;
  onClose: () => void;
  onSave: (reason: string, ria?: C.RiaClinicalContext) => Promise<void>;
}) {
  const text = (detail.item.state === "previous_record" && PREVIOUS[decision]) || TEXTS[decision];
  const [reason, setReason] = useState("");
  const [sure, setSure] = useState(false);
  const [editing, setEditing] = useState(false);
  const context = useRiaContext(detail.needsLeprosyContact);
  const ria = editing ? context.value : undefined;
  const { busy, error, submit } = useSubmit(() => onSave(reason.trim(), ria));
  const replacing = decision === "replace";
  // A dose estornada esperava a exclusão; a que continua valendo esperava a retificação.
  const lastChance = decision === "keep" && !detail.events.some((e) => e.kind === "reversed");
  const something = !replacing || detail.changes.length > 0 || !!ria;
  const ready = reason.trim().length >= 10 && sure && something && (!editing || !!ria);
  return (
    <Modal title={text.title} description={text.description} onClose={() => !busy && onClose()}>
      <form method="post" className="space-y-4" onSubmit={(e) => void submit(e)}>
        {replacing && (
          <div className="space-y-3 rounded-lg border bg-muted/40 px-4 py-3 text-sm">
            {detail.changes.length > 0 ? (
              <>
                <p className="font-medium">O que muda no registro oficial</p>
                <ul className="list-disc space-y-0.5 pl-5">
                  {detail.changes.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p>
                Os cadastros estão iguais aos do registro aceito. Corrija o cadastro errado primeiro, ou informe abaixo
                o atendimento certo.
              </p>
            )}
            <label className="flex items-center gap-3">
              <Checkbox className="size-5" checked={editing} onCheckedChange={(v) => setEditing(v === true)} />
              Corrigir também o grupo de atendimento ou a condição maternal
            </label>
            {editing && <RiaContextFields {...context.fields} />}
          </div>
        )}
        {lastChance && (
          <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
            Depois disso, esta dose não pode mais ser retificada por aqui.
          </p>
        )}
        <Reason label={text.reason} value={reason} onChange={setReason} />
        <Confirm checked={sure} onChange={setSure}>
          {text.confirm}
        </Confirm>
        <ErrorNotice error={error} />
        <Buttons busy={busy} ready={ready} label={text.submit} onClose={onClose} />
      </form>
    </Modal>
  );
}
function ExclusionDialog({
  onClose,
  onSave,
}: {
  onClose: () => void;
  onSave: (input: C.OfficialRecordDecisionRequest) => Promise<void>;
}) {
  const [choice, setChoice] = useState("");
  const [cause, setCause] = useState("");
  const [reason, setReason] = useState("");
  const [sure, setSure] = useState(false);
  const excluding = choice === "exclude";
  // A confirmação vale para o que estava escolhido: mudou a escolha, confirma de novo.
  const pick = (set: (value: string) => void) => (value: string) => {
    set(value);
    setSure(false);
  };
  const parsed = C.OfficialRecordDecisionRequestSchema.safeParse({
    decision: choice,
    reason,
    confirm: sure,
    ...(excluding ? { cause } : {}),
  });
  const { busy, error, submit } = useSubmit(async () => {
    if (parsed.success) await onSave(parsed.data);
  });
  return (
    <Modal
      title="A aplicação foi estornada. E o registro na RNDS?"
      description="O estorno aqui não apaga nada na RNDS. Escolha o que fazer com o registro oficial."
      onClose={() => !busy && onClose()}
    >
      <form method="post" className="space-y-4" onSubmit={(e) => void submit(e)}>
        <fieldset className="space-y-2">
          <legend className="sr-only">O que fazer com o registro oficial</legend>
          <Radio
            name="escolha"
            value="keep"
            current={choice}
            onChange={pick(setChoice)}
            title="Manter na RNDS"
            help="A pessoa recebeu a dose. O estorno foi só para acertar o CRM."
          />
          <Radio
            name="escolha"
            value="exclude"
            current={choice}
            onChange={pick(setChoice)}
            title="Excluir da RNDS"
            help="O DATASUS só admite a exclusão nas duas situações abaixo."
          />
        </fieldset>
        {excluding && (
          <fieldset className="space-y-2 border-l-2 pl-4">
            <legend className="mb-2 text-sm font-medium">Por que excluir?</legend>
            {C.OFFICIAL_RECORD_EXCLUSION_CAUSES.map((c) => (
              <Radio
                key={c}
                name="causa"
                value={c}
                current={cause}
                onChange={pick(setCause)}
                title={C.OFFICIAL_RECORD_EXCLUSION_CAUSE_LABELS[c]}
              />
            ))}
          </fieldset>
        )}
        <Reason label="Explique a decisão" value={reason} onChange={setReason} />
        <Confirm checked={sure} onChange={setSure}>
          {excluding
            ? "Confirmo a exclusão. A dose deixa de aparecer na carteira de vacinação da pessoa."
            : "Confirmo que o registro na RNDS está certo e deve continuar."}
        </Confirm>
        <ErrorNotice error={error} />
        <Buttons
          busy={busy}
          ready={parsed.success}
          label={excluding ? "Excluir da RNDS" : "Confirmar"}
          onClose={onClose}
        />
      </form>
    </Modal>
  );
}

/** Várias doses anteriores ao início do envio, já registradas pelo sistema antigo. */
export function ExternalBatchDialog({
  count,
  onClose,
  onSave,
}: {
  count: number;
  onClose: () => void;
  onSave: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [sure, setSure] = useState(false);
  const { busy, error, submit } = useSubmit(() => onSave(reason.trim()));
  return (
    <Modal
      title={count === 1 ? "Marcar 1 dose como já registrada" : `Marcar ${count} doses como já registradas`}
      description={TEXTS.external.description
        .replace("Esta dose sai", "Elas saem")
        .replace("será enviada", "serão enviadas")}
      onClose={() => !busy && onClose()}
    >
      <form method="post" className="space-y-4" onSubmit={(e) => void submit(e)}>
        <Reason label={TEXTS.external.reason} value={reason} onChange={setReason} />
        <Confirm checked={sure} onChange={setSure}>
          Confirmo que todas já estão registradas no SI-PNI ou na RNDS por outro sistema.
        </Confirm>
        <ErrorNotice error={error} />
        <Buttons
          busy={busy}
          ready={reason.trim().length >= 10 && sure}
          label="Marcar como registradas"
          onClose={onClose}
        />
      </form>
    </Modal>
  );
}

/** O que só quem aplicou sabe: o grupo de atendimento, a condição maternal e, na BCG, o contato com hanseníase. */
export function ContextDialog({
  detail,
  onClose,
  onDone,
}: {
  detail: C.OfficialRecordDetail;
  onClose: () => void;
  onDone: () => void;
}) {
  const { api } = useApplications();
  const context = useRiaContext(detail.needsLeprosyContact);
  const [reason, setReason] = useState("");
  const { busy, error, submit } = useSubmit(async () => {
    if (!context.value) return;
    await api.completeRiaContext(detail.item.applicationId, {
      unitId: detail.item.unit.id,
      reason: reason.trim(),
      ria: context.value,
    });
    onDone();
  });
  return (
    <Modal
      title="Completar o atendimento"
      description="Confira com o registro original. A informação fica ligada a esta aplicação e o envio continua sozinho."
      onClose={() => !busy && onClose()}
    >
      <form method="post" className="space-y-4" onSubmit={(e) => void submit(e)}>
        <RiaContextFields {...context.fields} />
        <Reason label="Por que faltou?" value={reason} onChange={setReason} />
        <ErrorNotice error={error} />
        <Buttons busy={busy} ready={!!context.value && reason.trim().length >= 10} label="Salvar" onClose={onClose} />
      </form>
    </Modal>
  );
}
