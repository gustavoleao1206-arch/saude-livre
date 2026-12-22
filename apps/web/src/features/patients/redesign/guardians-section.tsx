"use client";
import { useState, type Ref } from "react";
import * as C from "@sl/contracts";
import { DeleteDialog } from "@/components/ds/delete-dialog";
import { Button } from "@/components/ui/button";
import { errorLabel, usePatients } from "../shared";
import {
  contactHint,
  legalCheck,
  legalNow,
  linkIssues,
  rolesLabel,
  type DependentAge,
  type DraftLink,
} from "./link-rules";

const MAX = C.PATIENT_GUARDIANS_MAX;

/**
 * (ADR-0065) Uma linha por pessoa, com os papéis juntos. O vínculo novo aparece como "pendente de salvar" e vai no
 * mesmo envio da ficha; o já gravado muda ou se encerra na hora, sem mexer no que está digitado.
 */
export function GuardiansSection({
  patient,
  links,
  drafts,
  problems,
  age,
  error,
  onLink,
  onEdit,
  onEditDraft,
  onRemoveDraft,
  onEnded,
  buttonRef,
}: {
  patient?: C.Patient;
  links: readonly C.GuardianLink[];
  drafts: readonly DraftLink[];
  /** O que o servidor recusou em cada vínculo pendente. */
  problems: Readonly<Record<string, string[]>>;
  age: DependentAge;
  error?: string;
  onLink: () => void;
  onEdit: (link: C.GuardianLink) => void;
  onEditDraft: (draft: DraftLink) => void;
  onRemoveDraft: (draft: DraftLink) => void;
  onEnded: (link: C.GuardianLink) => void;
  buttonRef: Ref<HTMLButtonElement>;
}) {
  const api = usePatients();
  const [ending, setEnding] = useState<C.GuardianLink>();
  const count = links.length + drafts.length;
  return (
    <section id="responsaveis" aria-labelledby="responsaveis-titulo" className="surface min-w-0 p-4 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="responsaveis-titulo" className="text-base font-semibold">
          Responsáveis
        </h2>
        <Button
          ref={buttonRef}
          type="button"
          variant="outline"
          className="min-h-11"
          disabled={count >= MAX}
          aria-describedby="responsaveis-ajuda"
          onClick={onLink}
        >
          Vincular responsável
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-3 rounded-lg bg-danger-soft p-3 text-sm text-danger">
          {error}
        </p>
      )}
      <p id="responsaveis-ajuda" className={count >= MAX ? "mt-2 text-sm text-muted-foreground" : "sr-only"}>
        {count >= MAX
          ? `São ${MAX} vínculos no máximo. Desvincule um para incluir outro.`
          : "Busque uma pessoa já cadastrada ou cadastre na hora, sem sair desta ficha."}
      </p>
      {count === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">
          {age === "minor"
            ? "Menor de idade precisa de um responsável legal."
            : age === "unknown"
              ? "Obrigatório para menor de idade. Adulto pode ter um representante ou um contato financeiro."
              : "Opcional para adulto: um curador ou um contato financeiro."}
        </p>
      ) : (
        <ul className="mt-3 divide-y">
          {links.map((link) => (
            <Row
              key={link.id}
              name={link.guardian.displayName}
              detail={[
                C.GUARDIAN_RELATIONSHIP_LABELS[link.relationship],
                rolesLabel(link),
                contactHint({ phones: link.guardian.phones, email: null }) ?? "Sem telefone",
              ]}
              notes={savedNotes(link, age)}
              actions={
                <>
                  <Action label={`Editar vínculo de ${link.guardian.displayName}`} onClick={() => onEdit(link)}>
                    Editar vínculo
                  </Action>
                  <Action label={`Desvincular ${link.guardian.displayName}`} onClick={() => setEnding(link)}>
                    Desvincular
                  </Action>
                </>
              }
            />
          ))}
          {drafts.map((draft) => (
            <Row
              key={draft.key}
              name={draft.person.name}
              pending
              detail={[
                C.GUARDIAN_RELATIONSHIP_LABELS[draft.input.relationship],
                rolesLabel(draft.input),
                contactHint(draft.person) ?? "Contato no cadastro da pessoa",
              ]}
              notes={[...(problems[draft.key] ?? []), ...draftNotes(draft, age)]}
              actions={
                <>
                  <Action label={`Editar vínculo de ${draft.person.name}`} onClick={() => onEditDraft(draft)}>
                    Editar vínculo
                  </Action>
                  <Action label={`Desvincular ${draft.person.name}`} onClick={() => onRemoveDraft(draft)}>
                    Desvincular
                  </Action>
                </>
              }
            />
          ))}
        </ul>
      )}
      {ending && patient && (
        <DeleteDialog
          effect="cancel"
          recordName={ending.guardian.displayName}
          title={`Desvincular ${ending.guardian.displayName}?`}
          description={`A relação com ${patient.displayName} termina hoje. O cadastro da pessoa, os vínculos com outros pacientes e os documentos anteriores continuam como estão.`}
          reason={{ kind: "text" }}
          errorMessage={errorLabel}
          onClose={() => setEnding(undefined)}
          onConfirm={async (reason) => onEnded(await api.endGuardian(patient.id, ending.id, { reason }))}
        />
      )}
    </section>
  );
}
/** O vínculo gravado nunca muda sozinho: se deixou de valer, a linha diz por quê. */
export function savedNotes(link: C.GuardianLink, age: DependentAge): string[] {
  if (link.guardian.status !== "active")
    return ["O cadastro desta pessoa está inativo. O vínculo não vale até reativar."];
  if (!link.isLegal || age === "unknown" || legalNow(link, age)) return [];
  const legal = legalCheck(link.relationship, age);
  return legal.state === "conflict" ? [`Representação legal sem efeito hoje. ${legal.message}`] : [];
}
/** Um vínculo pendente é reavaliado quando o nascimento do paciente muda. */
export const draftNotes = (draft: DraftLink, age: DependentAge) =>
  linkIssues(draft.input, age, !!draft.person.birthDate || !!draft.input.newGuardian?.birthDate);

function Action({ label, onClick, children }: { label: string; onClick: () => void; children: string }) {
  return (
    <Button type="button" variant="link" className="h-auto min-h-11 px-1" aria-label={label} onClick={onClick}>
      {children}
    </Button>
  );
}
function Row({
  name,
  detail,
  notes,
  pending = false,
  actions,
}: {
  name: string;
  detail: string[];
  notes: string[];
  pending?: boolean;
  actions: React.ReactNode;
}) {
  return (
    <li className="py-2 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <div className="min-w-0 flex-1 basis-64">
          <p className="break-words font-medium">
            {name}
            {pending && <span className="ml-2 text-sm font-normal text-warning">Vínculo pendente de salvar</span>}
          </p>
          <p className="break-words text-sm text-muted-foreground">{detail.join(" · ")}</p>
        </div>
        <div className="flex flex-wrap gap-x-3">{actions}</div>
      </div>
      {notes.length > 0 && (
        <ul className="mb-2 space-y-1 rounded-lg bg-warning-soft p-3 text-sm text-warning">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
    </li>
  );
}
