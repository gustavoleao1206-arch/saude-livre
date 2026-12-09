"use client";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FormProvider, useForm, type FieldValues } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/ds/error-state";
import { useSession } from "@/lib/session/session-provider";
import { ProblemError, problemFieldErrors, problemMessage } from "@/lib/api/problem";
import { createPurchaseQuotesData } from "../quotes-data";

export const number = (v: number | null) =>
  v === null ? "Não informado" : new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(v);
export function useQuotes() {
  const session = useSession();
  return useMemo(() => createPurchaseQuotesData(session), [session]);
}
export function ResourceState({ state }: { state: { loading: boolean; error?: unknown; reload: () => void } }) {
  if (state.error instanceof ProblemError && state.error.code === "access.forbidden")
    return <p role="alert">Você não tem permissão para acessar esta área.</p>;
  if (state.error) return <ErrorState title={problemMessage(state.error)} onRetry={state.reload} />;
  return state.loading ? (
    <div role="status" aria-label="Carregando dados" className="space-y-3">
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-32 w-full" />
    </div>
  ) : null;
}
export function QuoteForm<S extends z.ZodType>({
  schema,
  defaults,
  onSave,
  children,
  label = "Confirmar",
  disabled = false,
}: {
  schema: S;
  defaults: FieldValues;
  onSave: (data: z.output<S>) => Promise<unknown>;
  children: ReactNode;
  label?: string;
  disabled?: boolean;
}) {
  const form = useForm({ defaultValues: defaults });
  const [errors, setErrors] = useState<string[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  const latch = useRef(false);
  useEffect(() => {
    if (errors.length) ref.current?.focus();
  }, [errors]);
  async function submit(values: FieldValues) {
    if (disabled || latch.current) return;
    latch.current = true;
    form.clearErrors();
    setErrors([]);
    try {
      const result = schema.safeParse(values);
      if (!result.success) {
        for (const issue of result.error.issues)
          form.setError(issue.path.join(".") || "root", { message: issue.message });
        setErrors(result.error.issues.map((i) => i.message));
        return;
      }
      await onSave(result.data);
    } catch (e) {
      const issues = problemFieldErrors(e);
      for (const issue of issues) form.setError(issue.path || "root", { message: issue.message });
      setErrors([problemMessage(e), ...issues.map((i) => i.message)]);
    } finally {
      latch.current = false;
    }
  }
  return (
    <FormProvider {...form}>
      <form
        method="post"
        noValidate
        onSubmit={(event) => {
          void form.handleSubmit(submit)(event);
        }}
        className="min-w-0 space-y-5"
      >
        {errors.length > 0 && (
          <div ref={ref} role="alert" tabIndex={-1} className="rounded-lg border border-danger p-4 text-danger">
            <p>Confira os dados antes de confirmar.</p>
            <ul>
              {errors.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          </div>
        )}
        <fieldset disabled={form.formState.isSubmitting || disabled} className="min-w-0 space-y-4">
          {children}
        </fieldset>
        <Button
          className="h-auto min-h-11 max-w-full whitespace-normal"
          type="submit"
          disabled={disabled}
          loading={form.formState.isSubmitting}
        >
          {label}
        </Button>
      </form>
    </FormProvider>
  );
}
export function ScrollTable({
  caption,
  headings,
  children,
}: {
  caption: string;
  headings: string[];
  children: ReactNode;
}) {
  return (
    <div
      role="region"
      aria-label={caption}
      tabIndex={0}
      className="relative min-w-0 overflow-x-auto rounded-lg border focus-visible:outline-2 focus-visible:outline-ring"
    >
      <table className="w-full text-left text-sm [&_td]:p-3 [&_th]:p-3">
        <caption className="p-3 text-left font-medium">{caption}</caption>
        <thead className="bg-muted">
          <tr>
            {headings.map((h) => (
              <th scope="col" key={h}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        {children}
      </table>
    </div>
  );
}
