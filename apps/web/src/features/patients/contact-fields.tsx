"use client";

import { useEffect, useId, useImperativeHandle, useState, type Ref } from "react";
import { useController, useFormContext } from "react-hook-form";
import * as C from "@sl/contracts";
import { FormField } from "@/components/ds/form-field";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

const phoneMask = (value: string) =>
  value.startsWith("+")
    ? value
    : C.onlyDigits(value)
        .slice(0, 11)
        .replace(/^(\d{2})(\d{4,5})(\d{4})$/, "($1) $2-$3");

type ContactValues = { telephone: string; whatsapp: string };
export type ContactFieldsHandle = { getValues: () => ContactValues };
type ContactView = ContactValues & { telephoneIndex: number; whatsappIndex: number };

export function displayPhones(phones: C.PhoneInput[]): ContactView {
  // Dois WhatsApps existentes conservam a ordem e as duas flags até a primeira edição.
  const whatsappIndex =
    phones.length === 2 && phones.every((phone) => phone.whatsapp) ? 1 : phones.findIndex((phone) => phone.whatsapp);
  const telephoneIndex =
    phones.length === 1 && whatsappIndex === 0 ? 0 : phones.findIndex((_, index) => index !== whatsappIndex);
  return {
    telephone: phoneMask(phones[telephoneIndex]?.number ?? ""),
    whatsapp: phoneMask(phones[whatsappIndex]?.number ?? ""),
    telephoneIndex,
    whatsappIndex,
  };
}

export function serializePhones({ telephone, whatsapp }: ContactValues) {
  const same =
    !!telephone && !!whatsapp && C.onlyDigits(C.formatPhone(telephone)) === C.onlyDigits(C.formatPhone(whatsapp));
  const phones: C.PhoneInput[] = same
    ? [{ number: whatsapp, whatsapp: true }]
    : [
        ...(telephone ? [{ number: telephone, whatsapp: false }] : []),
        ...(whatsapp ? [{ number: whatsapp, whatsapp: true }] : []),
      ];
  return {
    phones,
    telephoneIndex: telephone ? 0 : -1,
    whatsappIndex: whatsapp ? (same || !telephone ? 0 : 1) : -1,
  };
}

export function ContactFields({
  prefix = "",
  isMinor,
  legend = "Contatos",
  help,
  copy = false,
  ref,
}: {
  prefix?: string;
  isMinor: boolean;
  /** (ADR-0065) De quem é o contato, na ficha nova. */
  legend?: string;
  help?: string;
  /** (ADR-0065) Oferece "Usar este telefone no WhatsApp". */
  copy?: boolean;
  ref?: Ref<ContactFieldsHandle>;
}) {
  const form = useFormContext();
  const name = prefix + "phones";
  const { field } = useController({ control: form.control, name, defaultValue: [] });
  const phones = field.value as C.PhoneInput[];
  const source = JSON.stringify(phones);
  // A projeção não escreve no formulário. O rascunho mantém os campos independentes,
  // mesmo quando a lista enviada tem um único número compartilhado pelos dois.
  const [draft, setDraft] = useState<(ContactView & { source: string }) | null>(null);
  const view = draft?.source === source ? draft : displayPhones(phones);
  // A consulta precisa comparar os campos visíveis, inclusive um telefone vazio com só WhatsApp digitado.
  useImperativeHandle(ref, () => ({ getValues: () => ({ telephone: view.telephone, whatsapp: view.whatsapp }) }), [
    view,
  ]);
  const id = useId();

  useEffect(() => {
    if (phones.some((phone) => !phone.number.trim())) {
      form.setValue(
        name,
        phones.filter((phone) => phone.number.trim()),
        { shouldDirty: true },
      );
    }
  }, [phones, form, name]);

  function change(key: keyof ContactValues, value: string) {
    const values = { telephone: view.telephone, whatsapp: view.whatsapp, [key]: phoneMask(value) };
    const next = serializePhones(values);
    setDraft({
      ...values,
      telephoneIndex: next.telephoneIndex,
      whatsappIndex: next.whatsappIndex,
      source: JSON.stringify(next.phones),
    });
    form.setValue(name, next.phones, { shouldDirty: true, shouldValidate: form.formState.isSubmitted });
  }

  return (
    <fieldset className="min-w-0 space-y-3" aria-describedby={`${id}-contacts-help`}>
      <legend className="font-semibold">{legend}</legend>
      <p id={`${id}-contacts-help`} className="text-sm text-muted-foreground">
        {help ??
          (isMinor ? "O menor utiliza os telefones dos responsáveis." : "Informe ao menos o telefone ou o WhatsApp.")}
      </p>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        {(["telephone", "whatsapp"] as const).map((key) => {
          const index = view[key === "telephone" ? "telephoneIndex" : "whatsappIndex"];
          const error = index >= 0 ? form.getFieldState(`${name}.${index}.number`, form.formState).error : undefined;
          const inputId = `${id}-${key}`;
          return (
            <Field key={key} className="min-w-0" data-invalid={!!error}>
              <FieldLabel htmlFor={inputId}>{key === "telephone" ? "Telefone" : "WhatsApp"}</FieldLabel>
              <Input
                id={inputId}
                ref={key === "telephone" ? field.ref : undefined}
                type="tel"
                value={view[key]}
                onChange={(event) => change(key, event.target.value)}
                onBlur={field.onBlur}
                aria-invalid={!!error}
                aria-describedby={`${inputId}-help${error ? ` ${inputId}-error` : ""}`}
              />
              <FieldDescription id={`${inputId}-help`}>Com DDD, ou internacional com +</FieldDescription>
              {error && <FieldError id={`${inputId}-error`}>{error.message}</FieldError>}
              {copy && key === "telephone" && view.telephone && view.telephone !== view.whatsapp && (
                <Button
                  type="button"
                  variant="link"
                  className="h-auto min-h-11 justify-start whitespace-normal px-0 text-left sm:min-h-8"
                  onClick={() => change("whatsapp", view.telephone)}
                >
                  Usar este telefone no WhatsApp
                </Button>
              )}
            </Field>
          );
        })}
      </div>
      <FormField control={form.control} name={prefix + "email"} label="E-mail">
        {(email, a11y) => <Input {...email} {...a11y} type="email" value={String(email.value ?? "")} />}
      </FormField>
    </fieldset>
  );
}
