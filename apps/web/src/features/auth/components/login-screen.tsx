"use client";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { LoginRequestSchema, PASSWORD_HELP_MESSAGE, type LoginRequest } from "@sl/contracts";
import { FormField } from "@/components/ds/form-field";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
} from "@/components/ui/dialog";
import { useHydrated } from "@/hooks/use-hydrated";
import { formatCountdown } from "@/lib/format";
import { login } from "../data";
import { navigateAuthStatus } from "../navigation";
import { StepHeading, PasswordInput, Feedback, useFormFeedback } from "./form-parts";
export function LoginScreen() {
  const router = useRouter();
  // Até hidratar, o envio seria o nativo do navegador (sem a tela): botão desabilitado.
  const hydrated = useHydrated();
  const form = useForm<LoginRequest>({
    resolver: zodResolver(LoginRequestSchema),
    defaultValues: { email: "", password: "" },
  });
  const feedback = useFormFeedback(form);
  const submit = form.handleSubmit(async (input) => {
    feedback.clear();
    try {
      const result = await login(input);
      form.reset();
      if (feedback.mounted.current) navigateAuthStatus(result.status, router);
    } catch (error) {
      form.setValue("password", "");
      feedback.report(error);
    }
  });
  return (
    <div className="space-y-6">
      <StepHeading title="Entre na sua conta">Acesse o Saúde Livre para continuar o seu trabalho.</StepHeading>
      <form method="post" className="space-y-5" onSubmit={submit} noValidate aria-busy={form.formState.isSubmitting}>
        <FormField control={form.control} name="email" label="E-mail">
          {(field, a11y) => (
            <Input {...field} {...a11y} type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} />
          )}
        </FormField>
        <FormField control={form.control} name="password" label="Senha">
          {(field, a11y) => <PasswordInput {...field} {...a11y} autoComplete="current-password" />}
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
          Entrar
        </Button>
      </form>
      <Dialog>
        <DialogTrigger asChild>
          <Button variant="link" className="w-full">
            Esqueci a senha
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Ajuda com a senha</DialogTitle>
            <DialogDescription>{PASSWORD_HELP_MESSAGE}</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
      {process.env.NODE_ENV !== "production" && (
        <p className="text-center text-xs text-muted-foreground">Ambiente de demonstração · dados fictícios</p>
      )}
    </div>
  );
}
