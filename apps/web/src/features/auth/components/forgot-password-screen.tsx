"use client";

import { useState } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  ForgotPasswordRequestSchema,
  PASSWORD_HELP_MESSAGE,
  PASSWORD_RESET_TOKEN_MINUTES,
  type ForgotPasswordRequest,
} from "@sl/contracts";
import { FormField } from "@/components/ds/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useHydrated } from "@/hooks/use-hydrated";
import { ProblemError } from "@/lib/api/problem";
import { formatCountdown } from "@/lib/format";
import { requestPasswordReset } from "../data";
import { Feedback, StepHeading, useFormFeedback } from "./form-parts";

export function ForgotPasswordScreen() {
  const [stage, setStage] = useState<"form" | "sent" | "unavailable">("form");
  const hydrated = useHydrated();
  const form = useForm<ForgotPasswordRequest>({
    resolver: zodResolver(ForgotPasswordRequestSchema),
    defaultValues: { email: "" },
  });
  const feedback = useFormFeedback(form);
  const submit = form.handleSubmit(async ({ email }) => {
    if (feedback.remaining > 0) return;
    feedback.clear();
    try {
      await requestPasswordReset(email);
      if (!feedback.mounted.current) return;
      form.reset();
      setStage("sent");
    } catch (error) {
      if (!feedback.mounted.current) return;
      if (error instanceof ProblemError && error.code === "auth.password_reset_unavailable") {
        form.reset();
        setStage("unavailable");
      } else feedback.report(error);
    }
  });

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <StepHeading key={stage} title="Esqueceu a senha?">
          {stage === "form" && "Informe seu e-mail para receber um link e criar uma senha nova."}
        </StepHeading>
        <div aria-live="polite" aria-atomic="true" className="text-sm leading-relaxed">
          {stage === "sent" && (
            <p>
              Se houver uma conta com esse e-mail, enviamos um link para criar uma senha nova. Ele vale{" "}
              {PASSWORD_RESET_TOKEN_MINUTES} minutos. Confira também a caixa de spam.
            </p>
          )}
          {stage === "unavailable" && <p>{PASSWORD_HELP_MESSAGE}</p>}
        </div>
      </div>
      {stage === "form" && (
        <form method="post" onSubmit={submit} noValidate className="space-y-5" aria-busy={form.formState.isSubmitting}>
          <FormField control={form.control} name="email" label="E-mail">
            {(field, a11y) => (
              <Input {...field} {...a11y} type="email" autoComplete="email" autoCapitalize="none" spellCheck={false} />
            )}
          </FormField>
          <Feedback message={feedback.message} />
          {feedback.remaining > 0 && (
            <p role="timer" className="text-sm">
              Tente novamente em {formatCountdown(feedback.remaining)}.
            </p>
          )}
          <Button
            type="submit"
            className="w-full"
            loading={form.formState.isSubmitting}
            disabled={!hydrated || feedback.remaining > 0}
          >
            Enviar link
          </Button>
        </form>
      )}
      <Button asChild variant="link" className="w-full">
        <Link href="/login">Voltar ao login</Link>
      </Button>
    </div>
  );
}
