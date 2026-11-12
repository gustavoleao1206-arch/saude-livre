"use client";
import { useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { PatientDialog, selectClass } from "./shared";

export const consentDateTime = (value: string) =>
  new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
export function TermText({ term }: { term: C.ConsentTerm }) {
  return (
    <div className="min-w-0 space-y-4 break-words text-sm">
      <p className="font-semibold">
        {C.CONSENT_PURPOSE_LABELS[term.purpose]} · Versão {term.version}
      </p>
      <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{term.body}</p>
      <h3 className="font-semibold">CNPJs controladores</h3>
      <ul className="space-y-2">
        {term.controllers.map((c) => (
          <li key={c.cnpj}>
            {c.corporateName} · {C.formatCnpj(c.cnpj)}
          </li>
        ))}
      </ul>
      {!term.controllers.length && <p>Nenhum CNPJ controlador informado.</p>}
      {term.controllersOutdated && (
        <p className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-warning">
          Há CNPJ ativo que não está nesta versão. Publique uma nova versão
        </p>
      )}
    </div>
  );
}
export function ChannelChoices({
  channels,
  onChange,
  disabled,
  options = C.CONSENT_CHANNELS,
}: {
  channels: C.ConsentChannel[];
  onChange: (channels: C.ConsentChannel[]) => void;
  disabled?: (channel: C.ConsentChannel) => boolean;
  options?: readonly C.ConsentChannel[];
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">Canais autorizados</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map((channel) => (
          <label key={channel} className="flex min-h-11 items-center gap-3 rounded-lg border px-3 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-primary focus-visible:outline-2 focus-visible:outline-ring"
              checked={channels.includes(channel)}
              disabled={disabled?.(channel)}
              onChange={(e) =>
                onChange(e.target.checked ? [...channels, channel] : channels.filter((c) => c !== channel))
              }
            />
            {C.CONSENT_CHANNEL_LABELS[channel]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
export function TermSelect({
  terms,
  unitCnpj,
  value,
  onChange,
  id,
  ...a11y
}: {
  terms: C.ConsentTerm[];
  unitCnpj: string | undefined;
  value: string | null | undefined;
  onChange: (value: string | undefined) => void;
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}) {
  const [reading, setReading] = useState(false);
  const term = terms.find((t) => t.id === value);
  return (
    <div className="space-y-2">
      <select
        id={id}
        {...a11y}
        className={selectClass}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value || undefined)}
      >
        <option value="">Selecione o termo</option>
        {terms.map((t) => (
          <option key={t.id} value={t.id}>
            Versão {t.version}
            {t.publishedAt ? ` · ${consentDateTime(t.publishedAt)}` : ""}
            {!termNamesUnit(t, unitCnpj) ? " · não nomeia o CNPJ desta unidade" : ""}
            {t.controllersOutdated ? " · Há CNPJ ativo ausente; confira os controladores" : ""}
          </option>
        ))}
      </select>
      {!terms.length && (
        <p className="text-sm text-muted-foreground">
          Nenhum termo publicado para esta finalidade. Solicite a publicação à administração.
        </p>
      )}
      {term && !termNamesUnit(term, unitCnpj) && (
        <p className="text-sm text-warning">
          Esta versão não nomeia o CNPJ desta unidade. Solicite a publicação de uma nova versão à administração.
        </p>
      )}
      {term?.controllersOutdated && (
        <p className="text-sm text-warning">
          Esta versão não nomeia todos os CNPJs ativos. Confira se o CNPJ desta unidade está no texto; se estiver
          ausente, publique uma nova versão em Configurações.
        </p>
      )}
      <Button type="button" variant="outline" disabled={!term} onClick={() => setReading(true)}>
        Ver texto
      </Button>
      {reading && term && (
        <PatientDialog
          title="Texto do termo"
          description="Texto para leitura em voz alta ou impressão pelo navegador."
          onClose={() => setReading(false)}
        >
          <TermText term={term} />
        </PatientDialog>
      )}
    </div>
  );
}
export const termNamesUnit = (term: C.ConsentTerm, unitCnpj: string | undefined) =>
  term.controllers.some((controller) => controller.cnpj === unitCnpj);
export const publishedTerms = (terms: C.ConsentTerm[], purpose: C.ConsentPurpose, unitCnpj: string | undefined) =>
  terms
    .filter((t) => t.purpose === purpose && t.status === "published")
    .sort((a, b) => Number(termNamesUnit(b, unitCnpj)) - Number(termNamesUnit(a, unitCnpj)) || b.version - a.version);
