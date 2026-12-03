"use client";

import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { ResetPasswordRequestSchema } from "@sl/contracts";
import { z } from "zod";
import { FormField } from "@/components/ds/form-field";
import { Button } from "@/components/ui/button";
import { useHydrated } from "@/hooks/use-hydrated";
import { ProblemError } from "@/lib/api/problem";
import { formatCountdown } from "@/lib/format";
import { resetPassword } from "../data";
import { Feedback, PasswordInput, PasswordRules, StepHeading, useFormFeedback } from "./form-parts";

const schema = ResetPasswordRequestSchema.omit({ token: true })
  .extend({ confirmation: z.string() })
  .refine((value) => value.newPassword === value.confirmation, {
    path: ["confirmation"],
    message: "As senhas não coincidem",
  });

export function ResetPasswordScreen() {
  const token = useRef<string | null>(null);
  const initialized = useRef(false);
  const [stage, setStage] = useState<"loading" | "missing" | "form" | "invalid" | "success">("loading");
  const [attempt, setAttempt] = useState(0);
  const hydrated = useHydrated();
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { newPassword: "", confirmation: "" },
    shouldFocusError: false,
  });
  const newPassword = useWatch({ control: form.control, name: "newPassword" });
  const feedback = useFormFeedback(form);

  useLayoutEffect(() => {
    // Uma leitura por montagem, inclusive com a repetição de efeitos do Strict Mode.
    if (initialized.current) return;
    initialized.current = true;
    const fragment = window.location.hash;
    window.history.replaceState(null, "", window.location.pathname);
    const tokens = new URLSearchParams(fragment.slice(1)).getAll("token");
    const parsed = ResetPasswordRequestSchema.shape.token.safeParse(tokens.length === 1 ? tokens[0] : undefined);
    token.current = parsed.success ? parsed.data : null;
    // Sincroniza o fragmento externo antes de exibir o formulário, sem serializar o token.
    setStage(parsed.success ? "form" : "missing");
  }, []);

  function clearPasswords() {
    form.setValue("newPassword", "");
    form.setValue("confirmation", "");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    await form.handleSubmit(
      async ({ newPassword }) => {
        if (!token.current || feedback.remaining > 0) return;
        feedback.clear();
        try {
          await resetPassword(token.current, newPassword);
          if (!feedback.mounted.current) return;
          form.reset();
          token.current = null;
          setStage("success");
        } catch (error) {
          if (!feedback.mounted.current) return;
          clearPasswords();
          feedback.report(error);
          if (error instanceof ProblemError && error.code === "auth.password_reset_invalid") {
            token.current = null;
            setStage("invalid");
          }
          setAttempt((value) => value + 1);
        }
      },
      () => {
        clearPasswords();
        feedback.clear();
        setAttempt((value) => value + 1);
      },
    )(event);
  }

  const title =
    stage === "success"
      ? "Senha alterada"
      : stage === "missing" || stage === "invalid"
        ? "Não foi possível redefinir a senha"
        : "Crie sua nova senha";

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <StepHeading key={`${stage}-${attempt}`} title={title}>
          {stage === "form" && "Escolha uma senha nova para acessar sua conta."}
        </StepHeading>
        <div aria-live="polite" aria-atomic="true" className="text-sm leading-relaxed">
          {stage === "loading" && <p>Verificando o link…</p>}
          {stage === "missing" && <p>Link inválido ou incompleto.</p>}
          {stage === "success" && <p>Senha alterada. Entre com a senha nova.</p>}
        </div>
        <Feedback message={feedback.message} />
      </div>
      {stage === "form" && (
        <form method="post" onSubmit={submit} noValidate className="space-y-5" aria-busy={form.formState.isSubmitting}>
          <FormField control={form.control} name="newPassword" label="Nova senha">
            {(field, a11y) => <PasswordInput {...field} {...a11y} autoComplete="new-password" />}
          </FormField>
          <PasswordRules password={newPassword} />
          <FormField control={form.control} name="confirmation" label="Confirme a nova senha">
            {(field, a11y) => <PasswordInput {...field} {...a11y} autoComplete="new-password" />}
          </FormField>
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
            Salvar nova senha
          </Button>
        </form>
      )}
      {(stage === "missing" || stage === "invalid") && (
        <Button asChild variant="link" className="w-full">
          <Link href="/esqueci-a-senha">Pedir outro link</Link>
        </Button>
      )}
      {stage === "success" && (
        <Button asChild className="w-full">
          <Link href="/login">Ir para o login</Link>
        </Button>
      )}
    </div>
  );
}
