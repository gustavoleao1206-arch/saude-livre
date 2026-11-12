"use client";
import { useCallback, useId, useState } from "react";
import { useForm, useWatch, type FieldPath } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as C from "@sl/contracts";
import { FormField } from "@/components/ds/form-field";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { problemFieldErrors } from "@/lib/api/problem";
import { PatientDialog, PatientError, selectClass, usePatients } from "@/features/patients/shared";
import { consentDateTime, TermText } from "@/features/patients/consent-fields";
import { LoadState, useLoad } from "../components/shared";
function DraftForm({ onDone }: { onDone: () => void }) {
  const api = usePatients();
  const form = useForm<C.ConsentTermDraftRequest>({
    resolver: zodResolver(C.ConsentTermDraftRequestSchema),
    defaultValues: { purpose: "vaccination_reminders", body: "" },
  });
  const counterId = useId();
  const body = useWatch({ control: form.control, name: "body" });
  const [error, setError] = useState<unknown>();
  return (
    <form
      method="post"
      noValidate
      className="space-y-4"
      onSubmit={form.handleSubmit(async (v) => {
        setError(undefined);
        try {
          await api.draftConsentTerm(v);
          onDone();
        } catch (e) {
          setError(e);
          problemFieldErrors(e).forEach((f) =>
            form.setError(f.path as FieldPath<C.ConsentTermDraftRequest>, { message: f.message }),
          );
        }
      })}
    >
      <p className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm text-warning">
        Os textos precisam da revisão da assessoria jurídica antes da publicação
      </p>
      <FormField control={form.control} name="purpose" label="Finalidade">
        {(f, a) => (
          <select {...f} {...a} className={selectClass}>
            {C.CONSENT_PURPOSES.map((p) => (
              <option key={p} value={p}>
                {C.CONSENT_PURPOSE_LABELS[p]}
              </option>
            ))}
          </select>
        )}
      </FormField>
      <FormField
        control={form.control}
        name="body"
        label="Texto do termo *"
        help={`De 20 a ${C.CONSENT_TERM_BODY_MAX.toLocaleString("pt-BR")} caracteres.`}
      >
        {(f, a) => (
          <Textarea
            {...f}
            {...a}
            aria-describedby={[a["aria-describedby"], counterId].filter(Boolean).join(" ")}
            rows={9}
            maxLength={C.CONSENT_TERM_BODY_MAX}
          />
        )}
      </FormField>
      <p id={counterId} className="text-right text-xs text-muted-foreground">
        {body.length.toLocaleString("pt-BR")}/{C.CONSENT_TERM_BODY_MAX.toLocaleString("pt-BR")} caracteres
      </p>
      <PatientError error={error} />
      <Button type="submit" loading={form.formState.isSubmitting}>
        Salvar rascunho
      </Button>
    </form>
  );
}
function PublishTerm({ term, onDone, onClose }: { term: C.ConsentTerm; onDone: () => void; onClose: () => void }) {
  const api = usePatients();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>();
  return (
    <PatientDialog
      title="Publicar termo?"
      description="Publicar não pode ser desfeito. A versão anterior fica guardada. Confira o texto revisado e a prévia dos CNPJs que serão gravados."
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <TermText term={term} />
      {!term.controllers.length && (
        <p className="text-sm text-warning">
          Não é possível publicar sem CNPJ controlador ativo. Cadastre ou ative um CNPJ e atualize a prévia.
        </p>
      )}
      <PatientError error={error} />
      <Button variant="outline" disabled={busy} onClick={onClose}>
        Cancelar
      </Button>
      <Button
        loading={busy}
        disabled={!term.controllers.length}
        onClick={async () => {
          setBusy(true);
          setError(undefined);
          try {
            await api.publishConsentTerm(term.id);
            onDone();
          } catch (e) {
            setError(e);
          } finally {
            setBusy(false);
          }
        }}
      >
        Confirmar publicação
      </Button>
    </PatientDialog>
  );
}
export function ConsentTerms() {
  const api = usePatients();
  const result = useLoad(useCallback(() => api.consentTerms(), [api]));
  const [drafting, setDrafting] = useState(false),
    [publishing, setPublishing] = useState<C.ConsentTerm>();
  const [message, setMessage] = useState("");
  return (
    <section className="surface min-w-0 space-y-5 p-4 sm:p-6" aria-label="Termos de consentimento">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Termos de consentimento</h2>
        <Button onClick={() => setDrafting(true)}>Nova versão</Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Cada finalidade tem suas próprias versões. Textos publicados são imutáveis e nomeiam os CNPJs controladores da
        rede.
      </p>
      <p role="status">{message}</p>
      <LoadState loading={result.loading} error={result.error} retry={result.refresh} />
      {!result.loading &&
        !result.error &&
        result.data &&
        C.CONSENT_PURPOSES.map((purpose) => (
          <section className="space-y-3" aria-label={C.CONSENT_PURPOSE_LABELS[purpose]} key={purpose}>
            <h3 className="font-semibold">{C.CONSENT_PURPOSE_LABELS[purpose]}</h3>
            {!result.data!.items.some((t) => t.purpose === purpose) && (
              <p className="text-sm">Nenhuma versão cadastrada.</p>
            )}
            {result
              .data!.items.filter((t) => t.purpose === purpose)
              .sort((a, b) => b.version - a.version)
              .map((term) => (
                <article
                  key={term.id}
                  className="min-w-0 space-y-3 rounded-xl border p-4"
                  aria-label={`${C.CONSENT_PURPOSE_LABELS[purpose]}, versão ${term.version}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h4 className="font-medium">
                      Versão {term.version} · {C.CONSENT_TERM_STATUS_LABELS[term.status]}
                    </h4>
                    {term.status === "draft" && (
                      <Button variant="outline" onClick={() => setPublishing(term)}>
                        Publicar
                      </Button>
                    )}
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {term.publishedAt
                      ? `Publicado em ${consentDateTime(term.publishedAt)} · Por ${term.publishedBy?.name ?? "Não informado"}`
                      : "Ainda não publicado"}
                  </p>
                  <p className="text-sm font-medium">CNPJs controladores{term.status === "draft" ? " (prévia)" : ""}</p>
                  <ul className="space-y-1 break-words text-sm">
                    {term.controllers.map((c) => (
                      <li key={c.cnpj}>
                        {c.corporateName} · {C.formatCnpj(c.cnpj)}
                      </li>
                    ))}
                  </ul>
                  {term.controllersOutdated && (
                    <p className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm text-warning">
                      Há CNPJ ativo que não está nesta versão. Publique uma nova versão
                    </p>
                  )}
                  <details className="text-sm">
                    <summary className="min-h-11 cursor-pointer py-3 font-medium focus-visible:outline-2 focus-visible:outline-ring">
                      Ver texto da versão {term.version}
                    </summary>
                    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{term.body}</p>
                  </details>
                </article>
              ))}
          </section>
        ))}
      {drafting && (
        <PatientDialog
          title="Nova versão do termo"
          description="Salve o texto como rascunho antes de publicar."
          onClose={() => setDrafting(false)}
        >
          <DraftForm
            onDone={() => {
              setDrafting(false);
              setMessage("Rascunho criado.");
              result.refresh();
            }}
          />
        </PatientDialog>
      )}
      {publishing && (
        <PublishTerm
          term={publishing}
          onClose={() => setPublishing(undefined)}
          onDone={() => {
            setPublishing(undefined);
            setMessage("Termo publicado. A versão anterior permanece no histórico.");
            result.refresh();
          }}
        />
      )}
    </section>
  );
}
