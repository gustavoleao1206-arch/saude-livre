"use client";
import { useCallback, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorNotice, Field, LoadState, selectClass, useApplications, useLoad } from "./shared";
import { problemFieldErrors } from "@/lib/api/problem";
export function ProfessionalRegistry({ userId }: { userId: string }) {
  const { api } = useApplications();
  const result = useLoad(useCallback(() => api.professionalRegistry(userId), [api, userId]));
  return (
    <section className="surface space-y-4 p-5">
      <h2 className="font-semibold">Registro profissional</h2>
      <p className="text-sm text-muted-foreground">
        O registro profissional é exigido para aplicar vacinas. Informe o conselho, o número e a UF.
      </p>
      <LoadState loading={result.loading} error={result.error} retry={result.refresh} />
      {!result.loading && !result.error && result.data && (
        <RegistryForm key={`${userId}:${JSON.stringify(result.data)}`} userId={userId} initial={result.data.registry} />
      )}
    </section>
  );
}
function RegistryForm({ userId, initial }: { userId: string; initial: C.ProfessionalRegistry | null }) {
  const { api } = useApplications();
  const [value, setValue] = useState<C.ProfessionalRegistry>(initial ?? { council: "COREN", number: "", uf: "" });
  const [exists, setExists] = useState(!!initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const latch = useRef(false);
  async function save(remove: boolean) {
    if (latch.current) return;
    setErrors({});
    setError(undefined);
    setMessage("");
    const parsed = C.ProfessionalRegistryUpdateRequestSchema.safeParse({ registry: remove ? null : value });
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [i.path.at(-1), i.message])));
      setError("Revise os campos do registro profissional.");
      return;
    }
    latch.current = true;
    setBusy(true);
    try {
      const response = await api.setProfessionalRegistry(userId, parsed.data);
      setExists(!!response.registry);
      setValue(response.registry ?? { council: "COREN", number: "", uf: "" });
      setMessage(remove ? "Registro profissional removido." : "Registro profissional salvo.");
    } catch (e) {
      setErrors(Object.fromEntries(problemFieldErrors(e).map((f) => [f.path.split(".").at(-1), f.message])));
      setError(e);
    } finally {
      latch.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      method="post"
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save(false);
      }}
    >
      <ErrorNotice error={error} />
      <fieldset disabled={busy} className="grid gap-4 sm:grid-cols-3">
        <Field id="registry-council" label="Conselho" error={errors.council}>
          <select
            id="registry-council"
            className={selectClass}
            value={value.council}
            onChange={(e) => setValue((v) => ({ ...v, council: e.target.value as C.ProfessionalCouncil }))}
          >
            {["COREN", "CRM", "CRF"].map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </Field>
        <Field id="registry-number" label="Número do registro" error={errors.number}>
          <Input
            id="registry-number"
            aria-invalid={!!errors.number}
            aria-describedby={errors.number ? "registry-number-error" : undefined}
            maxLength={20}
            value={value.number}
            onChange={(e) => setValue((v) => ({ ...v, number: e.target.value }))}
          />
        </Field>
        <Field id="registry-uf" label="UF do registro" error={errors.uf}>
          <Input
            id="registry-uf"
            aria-invalid={!!errors.uf}
            aria-describedby={errors.uf ? "registry-uf-error" : undefined}
            maxLength={2}
            value={value.uf}
            onChange={(e) => setValue((v) => ({ ...v, uf: e.target.value.toUpperCase() }))}
          />
        </Field>
      </fieldset>
      <p role="status" className="text-sm text-success">
        {message}
      </p>
      <div className="flex flex-wrap gap-3">
        <Button type="submit" loading={busy}>
          Salvar registro
        </Button>
        <Button type="button" variant="outline" disabled={busy || !exists} onClick={() => void save(true)}>
          Remover registro
        </Button>
      </div>
    </form>
  );
}
