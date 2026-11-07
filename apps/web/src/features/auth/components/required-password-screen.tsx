"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { RequiredPasswordChangeRequestSchema } from "@sl/contracts";
import { z } from "zod";
import { FormField } from "@/components/ds/form-field";
import { Button } from "@/components/ui/button";
import { useHydrated } from "@/hooks/use-hydrated";
import { changeRequiredPassword } from "../data";
import { navigateAuthStatus } from "../navigation";
import { StepHeading, PasswordInput, PasswordRules, Feedback, useFormFeedback } from "./form-parts";
const schema = RequiredPasswordChangeRequestSchema.extend({ confirmation: z.string() }).refine(
  (v) => v.newPassword === v.confirmation,
  { path: ["confirmation"], message: "As senhas não coincidem" },
);
export function RequiredPasswordScreen() {
  const router = useRouter();
  const hydrated = useHydrated();
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { newPassword: "", confirmation: "" },
  });
  const newPassword = useWatch({ control: form.control, name: "newPassword" });
  const feedback = useFormFeedback(form);
  const submit = form.handleSubmit(async ({ newPassword }) => {
    feedback.clear();
    try {
      const result = await changeRequiredPassword({ newPassword });
      form.reset();
      if (feedback.mounted.current) navigateAuthStatus(result.status, router);
    } catch (error) {
      feedback.report(error);
    }
  });
  return (
    <div className="space-y-6">
      <StepHeading title="Crie sua nova senha">
        Para concluir o primeiro acesso, substitua a senha provisória recebida do administrador.
      </StepHeading>
      <form method="post" onSubmit={submit} noValidate className="space-y-5">
        <FormField control={form.control} name="newPassword" label="Nova senha">
          {(field, a11y) => <PasswordInput {...field} {...a11y} autoComplete="new-password" />}
        </FormField>
        <PasswordRules password={newPassword} temporary />
        <FormField control={form.control} name="confirmation" label="Confirme a nova senha">
          {(field, a11y) => <PasswordInput {...field} {...a11y} autoComplete="new-password" />}
        </FormField>
        <Feedback message={feedback.message} />
        <Button type="submit" className="w-full" loading={form.formState.isSubmitting} disabled={!hydrated}>
          Salvar nova senha
        </Button>
      </form>
      <Button asChild variant="link">
        <Link href="/login">Voltar ao login</Link>
      </Button>
    </div>
  );
}
