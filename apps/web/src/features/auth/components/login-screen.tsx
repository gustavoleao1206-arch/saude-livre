"use client";
import { useState } from "react";
import Link from "next/link";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  LoginRequestSchema,
  PASSWORD_HELP_MESSAGE,
  type LoginRequest,
  type LoginResponse,
  type PublicBrand,
} from "@sl/contracts";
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
import { loginWithChoice, selectLoginTenant } from "../data";
import { navigateAuthStatus } from "../navigation";
import { StepHeading, PasswordInput, Feedback, useFormFeedback } from "./form-parts";
export function LoginScreen({ brand = { tenant: null, demonstration: true } }: { brand?: PublicBrand }) {
  const [tenants, setTenants] = useState<NonNullable<LoginResponse["tenants"]> | null>(null);
  const [choosing, setChoosing] = useState(false);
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
      const result = await loginWithChoice(input);
      form.reset();
      if (feedback.mounted.current) {
        if (result.status === "tenant_selection_required") {
          if (!result.tenants?.length) throw new ProblemError(problemFromCode("auth.login_choice_expired"));
          setTenants(result.tenants);
        } else navigateAuthStatus(result.status, router);
      }
    } catch (error) {
      form.setValue("password", "");
      feedback.report(error);
    }
  });
  async function choose(id: string) {
    if (choosing) return;
    setChoosing(true);
    feedback.clear();
    try {
      const result = await selectLoginTenant(id);
      if (feedback.mounted.current) navigateAuthStatus(result.status, router);
    } catch (error) {
      if (error instanceof ProblemError && error.code === "auth.login_choice_expired") setTenants(null);
      feedback.report(error);
    } finally {
      setChoosing(false);
    }
  }
  return (
    <div className="space-y-6">
      {tenants ? (
        <div className="space-y-5">
          <StepHeading title="Escolha a rede">
            A escolha vale por 2 minutos. Selecione a rede para continuar.
          </StepHeading>
          <ul className="space-y-3" aria-label="Redes disponíveis" aria-busy={choosing}>
            {tenants.map((tenant) => (
              <li key={tenant.id}>
                <Button
                  variant="outline"
                  className="h-auto min-h-11 w-full whitespace-normal break-words text-left"
                  disabled={choosing}
                  onClick={() => void choose(tenant.id)}
                >
                  {tenant.name}
                </Button>
              </li>
            ))}
          </ul>
          <Feedback message={feedback.message} />
        </div>
      ) : (
        <>
          <StepHeading title="Entre na sua conta">Acesse sua conta para continuar o seu trabalho.</StepHeading>
          <form
            method="post"
            className="space-y-5"
            onSubmit={submit}
            noValidate
            aria-busy={form.formState.isSubmitting}
          >
            <FormField control={form.control} name="email" label="E-mail">
              {(field, a11y) => (
                <Input
                  {...field}
                  {...a11y}
                  type="email"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                />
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
          {brand.passwordResetByEmail ? (
            <Button asChild variant="link" className="w-full">
              <Link href="/esqueci-a-senha">Esqueci a senha</Link>
            </Button>
          ) : (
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
          )}
        </>
      )}
      {brand.demonstration && (
        <p className="text-center text-xs text-muted-foreground">Ambiente de demonstração · dados fictícios</p>
      )}
    </div>
  );
}
