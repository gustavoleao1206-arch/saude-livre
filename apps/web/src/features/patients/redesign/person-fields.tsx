"use client";
import { useId, type ReactNode, type RefObject } from "react";
import { useFormContext, useWatch, type UseFormReturn } from "react-hook-form";
import { ChevronDown } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { CepLookupField, type useCepLookup } from "@/features/addresses/cep-lookup";
import { useSession } from "@/lib/session/session-provider";
import type { ContactFieldsHandle } from "../contact-fields";
import { CpfLookupSection } from "../cpf-lookup";
import { TextField } from "../fields";
import { unitToday } from "../shared";
import type { DependentAge } from "./link-rules";

/** Os campos com o foco não ficam atrás do cabeçalho nem da barra de ações (WCAG 2.4.11). */
export const FIELD_AREA =
  "[&_[data-slot=input]]:h-11 [&_input]:scroll-mt-28 [&_input]:scroll-mb-32 [&_select]:scroll-mt-28 [&_select]:scroll-mb-32 [&_textarea]:scroll-mt-28 [&_textarea]:scroll-mb-32";

export const ageOf = (birthDate: string | null | undefined, today: string): DependentAge =>
  !birthDate || !C.IsoDateSchema.safeParse(birthDate).success
    ? "unknown"
    : C.isMinorOn(birthDate, today)
      ? "minor"
      : "adult";

/** Uma caixa de marcar com o rótulo ao lado, para as opções curtas junto do campo. */
export function InlineCheck({
  label,
  checked,
  onChange,
  disabled,
  describedBy,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  describedBy?: string;
}) {
  return (
    <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
      <input
        type="checkbox"
        className="size-5 shrink-0 accent-primary"
        checked={checked}
        disabled={disabled}
        aria-describedby={describedBy}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

/** Um grupo que recolhe sem desmontar os campos: o que foi digitado e o foco em caso de erro continuam valendo. */
export function Disclosure({
  title,
  summary,
  open,
  onOpenChange,
  children,
}: {
  title: string;
  summary?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="min-w-0">
      <Button
        type="button"
        variant="ghost"
        className="h-auto min-h-11 w-full justify-between gap-3 whitespace-normal px-0 text-left hover:bg-transparent"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => onOpenChange(!open)}
      >
        <span className="min-w-0">
          <span className="block font-semibold">{title}</span>
          {!open && summary && <span className="block break-words font-normal text-muted-foreground">{summary}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-1 text-link">
          {open ? "Recolher" : "Abrir"}
          <ChevronDown
            aria-hidden="true"
            className={open ? "rotate-180 motion-safe:transition-transform" : "motion-safe:transition-transform"}
          />
        </span>
      </Button>
      <div id={id} hidden={!open} className="space-y-4 pt-3">
        {children}
      </div>
    </div>
  );
}

/**
 * A identificação de uma pessoa: CPF, nascimento e busca na mesma linha, e o nome civil com mais espaço. Serve à ficha
 * e ao "Cadastrar aqui" do vínculo, sempre num formulário próprio (nomes sem prefixo).
 */
export function IdentityFields({
  editing,
  contactRef,
  birthRequired,
  optional,
  onOptional,
}: {
  editing?: C.Patient;
  contactRef: RefObject<ContactFieldsHandle | null>;
  birthRequired: boolean;
  /** No vínculo, os detalhes opcionais começam recolhidos. Ausente = sempre abertos (ficha). */
  optional?: boolean;
  onOptional?: (open: boolean) => void;
}) {
  const form = useFormContext<C.PatientCreateRequest>();
  const session = useSession();
  const [birthDate, isPatient, undeclared, foreignDocument] = useWatch({
    control: form.control,
    name: ["birthDate", "isPatient", "motherUndeclared", "foreignDocument"],
  });
  const minor = ageOf(birthDate, unitToday(session)) === "minor";
  const foreign = !!foreignDocument;
  const details = (
    <>
      <div className="grid min-w-0 gap-4 @md:grid-cols-2 @xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_11rem]">
        <div className="min-w-0 space-y-1">
          {!undeclared && <TextField name="motherName" label="Nome da mãe" />}
          <InlineCheck
            label="Mãe não declarada"
            checked={!!undeclared}
            onChange={(checked) => {
              form.setValue("motherUndeclared", checked, { shouldDirty: true });
              if (checked) form.setValue("motherName", null, { shouldDirty: true });
            }}
          />
        </div>
        <TextField name="socialName" label="Nome social (opcional)" help="Exibido no atendimento." />
        <TextField
          name="cns"
          label="CNS (opcional)"
          help={editing?.cnsHint ? `Gravado: ${editing.cnsHint}. Digite só para trocar.` : undefined}
          format={(v) => C.formatCns(C.onlyDigits(v).slice(0, 15))}
        />
      </div>
    </>
  );
  return (
    <div className="@container space-y-3">
      <CpfLookupSection
        line
        minor={minor}
        birthRequired={birthRequired}
        contactRef={contactRef}
        currentCpf={editing?.cpfHint}
      >
        <InlineCheck
          label="Estrangeiro sem CPF"
          checked={foreign}
          onChange={(checked) => {
            form.setValue("foreignDocument", checked ? { type: "passport", country: "", number: "" } : undefined, {
              shouldDirty: true,
            });
            // Desmarcar volta ao estado de antes: nulo no CPF quer dizer "sem CPF", e a pessoa pode ter um gravado.
            form.setValue("cpf", checked ? null : undefined, { shouldDirty: true });
            if (checked) form.setValue("cpfPending", false, { shouldDirty: true });
          }}
        />
      </CpfLookupSection>
      {editing?.foreignDocument && !foreign && (
        <p className="text-sm text-muted-foreground">
          Documento gravado: {C.FOREIGN_DOCUMENT_TYPE_LABELS[editing.foreignDocument.type]} de{" "}
          {editing.foreignDocument.country}, {editing.foreignDocument.hint}. Marque Estrangeiro sem CPF só para trocar.
        </p>
      )}
      {foreign && (
        <div className="grid min-w-0 gap-4 sm:grid-cols-3">
          <TextField
            name="foreignDocument.type"
            label="Tipo de documento"
            required
            options={C.FOREIGN_DOCUMENT_TYPE_LABELS}
          />
          <TextField
            name="foreignDocument.country"
            label="País emissor (duas letras)"
            required
            format={(v) => v.toUpperCase().slice(0, 2)}
          />
          <TextField name="foreignDocument.number" label="Número do documento" required />
        </div>
      )}
      <div className="grid min-w-0 gap-4 @md:grid-cols-[minmax(0,1fr)_11rem]">
        <TextField name="fullName" label="Nome civil" required />
        <TextField name="sex" label="Sexo" options={C.PATIENT_SEX_LABELS} required={!!isPatient} />
      </div>
      {optional === undefined ? (
        details
      ) : (
        <Disclosure title="Detalhes opcionais" open={optional} onOpenChange={onOptional ?? (() => undefined)}>
          {details}
        </Disclosure>
      )}
    </div>
  );
}

export function AddressFields({
  form,
  lookup,
}: {
  form: UseFormReturn<C.PatientCreateRequest>;
  lookup: ReturnType<typeof useCepLookup<C.PatientCreateRequest, C.PatientCreateRequest>>;
}) {
  return (
    <div className="space-y-4">
      <div className="max-w-md">
        <CepLookupField form={form} lookup={lookup} />
      </div>
      <div className="grid min-w-0 gap-4 sm:grid-cols-6">
        <div className="sm:col-span-4">
          <TextField name="address.street" label="Logradouro" />
        </div>
        <div className="sm:col-span-2">
          <TextField name="address.number" label="Número" />
        </div>
        <div className="sm:col-span-3">
          <TextField name="address.complement" label="Complemento" />
        </div>
        <div className="sm:col-span-3">
          <TextField name="address.district" label="Bairro" />
        </div>
        <div className="sm:col-span-4">
          <TextField name="address.city" label="Cidade" />
        </div>
        <div className="sm:col-span-2">
          <TextField name="address.uf" label="UF" options={Object.fromEntries(C.UF_CODES.map((uf) => [uf, uf]))} />
        </div>
      </div>
    </div>
  );
}
const present = (value: string | null | undefined) => !!value?.trim();
export const addressComplete = (a: C.AddressInput | null | undefined) =>
  !!a && [a.postalCode, a.street, a.number, a.district, a.city, a.uf].every(present);
export function addressLine(a: C.AddressInput | null | undefined) {
  if (!a) return "";
  const street = [a.street, a.number, a.complement].filter(present).join(", ");
  const place = [a.district, [a.city, a.uf].filter(present).join("/")].filter(present).join(", ");
  return [street, place].filter(Boolean).join(" · ");
}
