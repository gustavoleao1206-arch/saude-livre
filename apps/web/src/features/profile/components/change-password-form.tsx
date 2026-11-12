"use client";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { ChangePasswordRequestSchema } from "@sl/contracts";
import { z } from "zod";
import { FormField } from "@/components/ds/form-field";
import { Button } from "@/components/ui/button";
import { PasswordInput, PasswordRules, Feedback, useFormFeedback } from "@/features/auth/components/form-parts";
import { useHydrated } from "@/hooks/use-hydrated";
import { changePassword } from "../data";
const schema = ChangePasswordRequestSchema.safeExtend({ confirmation: z.string() }).refine(
  (v) => v.newPassword === v.confirmation,
  { path: ["confirmation"], message: "As senhas não coincidem" },
);
export function ChangePasswordForm({ onChanged }: { onChanged: () => Promise<void> }) {
  const hydrated = useHydrated();
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { currentPassword: "", newPassword: "", confirmation: "" },
  });
  const newPassword = useWatch({ control: form.control, name: "newPassword" });
  const feedback = useFormFeedback(form);
  const [notice, setNotice] = useState("");
  const submit = form.handleSubmit(async ({ currentPassword, newPassword }) => {
    feedback.clear();
    setNotice("");
    try {
      await changePassword({ currentPassword, newPassword });
      form.reset();
      if (feedback.mounted.current) {
        setNotice("Senha alterada. As outras sessões foram encerradas e os dispositivos confiáveis, removidos.");
        await onChanged();
      }
    } catch (error) {
      feedback.report(error);
    }
  });
  return (
    <form method="post" onSubmit={submit} noValidate className="max-w-lg space-y-5">
      <p className="text-sm text-muted-foreground">
        A troca encerra as outras sessões e remove todos os dispositivos confiáveis.
      </p>
      {(
        [
          ["currentPassword", "Senha atual"],
          ["newPassword", "Nova senha"],
          ["confirmation", "Confirme a nova senha"],
        ] as const
      ).map(([name, label]) => (
        <FormField key={name} control={form.control} name={name} label={label}>
          {(field, a11y) => (
            <PasswordInput
              {...field}
              {...a11y}
              autoComplete={name === "currentPassword" ? "current-password" : "new-password"}
            />
          )}
        </FormField>
      ))}
      <PasswordRules password={newPassword} />
      <Feedback message={feedback.message} />
      <p role="status" className="text-sm text-success">
        {notice}
      </p>
      <Button type="submit" loading={form.formState.isSubmitting} disabled={!hydrated}>
        Alterar senha
      </Button>
    </form>
  );
}
