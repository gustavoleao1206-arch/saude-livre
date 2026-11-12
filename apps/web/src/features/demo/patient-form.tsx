"use client";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { FormField } from "@/components/ds/form-field";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { maskPhone } from "@/lib/format";
import { ageAt, patientSchema, type PatientFormValues } from "./patient-schema";
export function PatientForm() {
  const form = useForm<PatientFormValues>({
    resolver: zodResolver(patientSchema),
    defaultValues: { name: "", birthDate: "", cpf: "", phone: "", email: "", guardian: "" },
    mode: "onBlur",
  });
  const birthDate = useWatch({ control: form.control, name: "birthDate" });
  const minor = ageAt(birthDate) < 18;
  return (
    <form
      method="post"
      noValidate
      autoComplete="off"
      className="space-y-5"
      onSubmit={form.handleSubmit(() => {
        toast.success("Cadastro demonstrativo validado. Nenhum dado foi salvo.");
        form.reset();
      })}
    >
      <p className="text-sm text-muted-foreground">
        Use somente informações fictícias. Este formulário não salva nem envia dados.
      </p>
      <div className="grid gap-5 sm:grid-cols-2">
        <FormField control={form.control} name="name" label="Nome completo">
          {(field, a11y) => <Input {...field} {...a11y} placeholder="Nome fictício" />}
        </FormField>
        <FormField control={form.control} name="birthDate" label="Data de nascimento" help="Dia, mês e ano.">
          {(field, a11y) => <Input {...field} {...a11y} type="date" />}
        </FormField>
        <FormField control={form.control} name="cpf" label="CPF" help="Informe os 11 dígitos do CPF fictício.">
          {(field, a11y) => (
            <Input
              {...field}
              {...a11y}
              type="text"
              inputMode="numeric"
              maxLength={14}
              placeholder="11 dígitos"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                const digits = event.target.value.replace(/\D/g, "").slice(0, 11);
                field.onChange(
                  digits
                    .replace(/^(\d{3})(\d)/, "$1.$2")
                    .replace(/^(\d{3})\.(\d{3})(\d)/, "$1.$2.$3")
                    .replace(/(\d{3})\.(\d{3})\.(\d{3})(\d)/, "$1.$2.$3-$4"),
                );
              }}
            />
          )}
        </FormField>
        <FormField control={form.control} name="phone" label="Telefone">
          {(field, a11y) => (
            <Input
              {...field}
              {...a11y}
              type="tel"
              placeholder="(82) 90000-0000"
              onChange={(event) => field.onChange(maskPhone(event.target.value))}
            />
          )}
        </FormField>
        <FormField control={form.control} name="email" label="E-mail">
          {(field, a11y) => <Input {...field} {...a11y} type="email" placeholder="nome@example.test" />}
        </FormField>
        {minor && (
          <FormField
            control={form.control}
            name="guardian"
            label="Responsável legal"
            help="Obrigatório para menores de 18 anos."
          >
            {(field, a11y) => <Input {...field} {...a11y} placeholder="Nome do responsável fictício" />}
          </FormField>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={form.formState.isSubmitting}>
          Validar cadastro demo
        </Button>
        <Button type="button" variant="outline" onClick={() => form.reset()}>
          Limpar formulário
        </Button>
      </div>
    </form>
  );
}
