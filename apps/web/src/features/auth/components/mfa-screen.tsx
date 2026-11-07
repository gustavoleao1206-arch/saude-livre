"use client";
import { useRef, useState, type BaseSyntheticEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { MfaVerifyRequestSchema } from "@sl/contracts";
import { z } from "zod";
import { FormField } from "@/components/ds/form-field";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useHydrated } from "@/hooks/use-hydrated";
import { verifyMfa } from "../data";
import { navigateAuthStatus } from "../navigation";
import { StepHeading, RememberDevice, Feedback, useFormFeedback } from "./form-parts";
export function MfaScreen() {
  const router = useRouter();
  const hydrated = useHydrated();
  const [recovery, setRecovery] = useState(false);
  const busy = useRef(false);
  // O default true é explícito; a transformação do contrato ocorre no resolver.
  const schema = MfaVerifyRequestSchema.safeExtend({ rememberDevice: z.boolean() });
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { code: "", rememberDevice: true },
  });
  const rememberDevice = useWatch({ control: form.control, name: "rememberDevice" });
  const feedback = useFormFeedback(form);
  async function submit(event?: BaseSyntheticEvent) {
    event?.preventDefault();
    if (busy.current) return;
    busy.current = true;
    try {
      await form.handleSubmit(async (input) => {
        feedback.clear();
        try {
          const result = await verifyMfa(input);
          form.reset();
          if (feedback.mounted.current) navigateAuthStatus(result.status, router);
        } catch (error) {
          feedback.report(error, (path) => (recovery && path === "code" ? "recoveryCode" : path));
        }
      })(event);
    } finally {
      busy.current = false;
    }
  }
  return (
    <div className="space-y-6">
      <StepHeading title="Verifique sua identidade">
        {recovery
          ? "Informe um código de recuperação ainda não utilizado."
          : "Abra seu aplicativo autenticador e informe o código de 6 dígitos."}
      </StepHeading>
      <form method="post" onSubmit={submit} noValidate className="space-y-5">
        <FormField
          control={form.control}
          name={recovery ? "recoveryCode" : "code"}
          label={recovery ? "Código de recuperação" : "Código do autenticador"}
          help={
            recovery
              ? "Formato: XXXXX-XXXXX. Cada código só pode ser usado uma vez."
              : "O código é enviado automaticamente ao completar 6 dígitos."
          }
        >
          {(field, a11y) => (
            <Input
              {...field}
              {...a11y}
              value={String(field.value ?? "")}
              autoComplete="one-time-code"
              inputMode={recovery ? "text" : "numeric"}
              maxLength={recovery ? 32 : 12}
              spellCheck={false}
              className="font-mono text-lg tracking-widest"
              onChange={(event) => {
                const value = recovery ? event.target.value : event.target.value.replace(/\s/g, "");
                field.onChange(value);
                if (!recovery && /^\d{6}$/.test(value) && !busy.current) void submit();
              }}
            />
          )}
        </FormField>
        <RememberDevice checked={rememberDevice ?? true} onChange={(value) => form.setValue("rememberDevice", value)} />
        <Feedback message={feedback.message} />
        <Button type="submit" className="w-full" loading={form.formState.isSubmitting} disabled={!hydrated}>
          Verificar código
        </Button>
        <Button
          type="button"
          variant="outline"
          className="w-full"
          disabled={form.formState.isSubmitting}
          onClick={() => {
            const rememberDevice = form.getValues("rememberDevice");
            const next = !recovery;
            setRecovery(next);
            form.reset(next ? { recoveryCode: "", rememberDevice } : { code: "", rememberDevice });
            feedback.clear();
            requestAnimationFrame(() => form.setFocus(next ? "recoveryCode" : "code"));
          }}
        >
          {recovery ? "Usar aplicativo autenticador" : "Usar código de recuperação"}
        </Button>
      </form>
      <Button asChild variant="link">
        <Link href="/login">Voltar ao login</Link>
      </Button>
    </div>
  );
}
