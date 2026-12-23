"use client";
import { useCallback, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorNotice, Field, LoadState, selectClass, useApplications, useLoad } from "./shared";
import { NoAccess } from "@/features/admin/components/shared";
import { useSession } from "@/lib/session/session-provider";
import { problemFieldErrors } from "@/lib/api/problem";
export function ProfessionalRegistry({ userId }: { userId: string }) {
  const session = useSession();
  return session.permissions.includes("admin.users.manage") ? (
    <Registry key={`${userId}:${session.activeUnitId}`} userId={userId} />
  ) : (
    <NoAccess />
  );
}
function Registry({ userId }: { userId: string }) {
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
function RegistryForm({ userId, initial }: { userId: string; initial: C.ProfessionalRegistryDetail | null }) {
  const { api } = useApplications();
  // (ADR-0066) Quem vem do Envio ao DATASUS chega com o campo que falta em foco.
  const wanted = useSearchParams().get("abrir") === "cns" && !initial?.cnsHint;
  const [value, setValue] = useState<C.ProfessionalRegistry>(initial ?? { council: "COREN", number: "", uf: "" });
  const [cns, setCns] = useState("");
  const [cnsMode, setCnsMode] = useState<"unchanged" | "replace" | "remove">("unchanged");
  const [cnsHint, setCnsHint] = useState(initial?.cnsHint ?? null);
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
    if (!remove && cnsMode === "replace" && !C.CnsSchema.safeParse(cns).success) {
      setErrors({ cns: "Informe um CNS válido com 15 dígitos." });
      setError("Revise o CNS do vacinador.");
      return;
    }
    const parsed = C.ProfessionalRegistryUpdateRequestSchema.safeParse({
      registry: remove
        ? null
        : {
            council: value.council,
            number: value.number,
            uf: value.uf,
            ...(cnsMode === "replace" ? { cns } : cnsMode === "remove" ? { cns: null } : {}),
          },
    });
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [i.path.at(-1), i.message])));
      setError("Revise os campos do registro profissional.");
      return;
    }
    latch.current = true;
    setBusy(true);
    try {
      const response = await api.setProfessionalRegistry(userId, parsed.data);
      setCns("");
      setCnsMode("unchanged");
      setCnsHint(response.registry?.cnsHint ?? null);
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
      autoComplete="off"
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
      <fieldset disabled={busy} className="min-w-0 space-y-3" aria-describedby="registry-cns-help">
        <legend className="text-sm font-medium">CNS do vacinador (opcional)</legend>
        <p id="registry-cns-help" className="text-sm text-muted-foreground">
          A RNDS identifica o vacinador pelo CNS, que precisa estar lotado no CNES da unidade.
        </p>
        {cnsMode === "unchanged" && cnsHint ? (
          <div className="flex flex-wrap items-center gap-3">
            <span>{cnsHint}</span>
            <Button type="button" variant="outline" onClick={() => setCnsMode("replace")}>
              Trocar
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setCns("");
                setCnsMode("remove");
              }}
            >
              Remover
            </Button>
          </div>
        ) : cnsMode === "remove" ? (
          <p role="status">O CNS será removido ao salvar o registro.</p>
        ) : (
          <Field id="registry-cns" label="CNS do vacinador (opcional)" error={errors.cns}>
            <Input
              id="registry-cns"
              autoFocus={wanted}
              inputMode="numeric"
              autoComplete="off"
              maxLength={18}
              placeholder="000 0000 0000 0000"
              value={cns}
              aria-invalid={!!errors.cns}
              aria-describedby={`registry-cns-help${errors.cns ? " registry-cns-error" : ""}`}
              onChange={(e) => {
                setCns(C.formatCns(e.target.value));
                setCnsMode("replace");
              }}
            />
          </Field>
        )}
        {cnsMode !== "unchanged" && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setCns("");
              setCnsMode("unchanged");
              setErrors((e) => ({ ...e, cns: "" }));
            }}
          >
            Manter CNS anterior
          </Button>
        )}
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
