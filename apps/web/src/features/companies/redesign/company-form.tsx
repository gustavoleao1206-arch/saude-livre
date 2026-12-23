"use client";
import { useFormContext } from "react-hook-form";
import * as C from "@sl/contracts";
import { CepLookupField, useCepLookup } from "@/features/addresses/cep-lookup";
import { withConflict } from "@/features/finance/shared";
import { SupplyForm } from "@/features/sales/form-errors";
import { Field, useCommerce } from "@/features/sales/shared";
import { companyFormDefaults, companyFormSchema } from "../companies";

/** O cadastro da empresa, com o endereço pelo CEP. O CNPJ não muda depois de salvo. */
export function CompanyForm({
  company,
  onDone,
  onConflict = () => {},
}: {
  company?: C.ClientCompany;
  onDone: (saved: C.ClientCompany) => void;
  onConflict?: () => void;
}) {
  const { companies } = useCommerce();
  return (
    <SupplyForm
      schema={companyFormSchema(company)}
      defaults={{ ...companyFormDefaults(company), ...(company && { version: company.version }) }}
      label={company ? "Salvar alterações" : "Cadastrar empresa"}
      preventUnchanged={!!company}
      savedMessage=""
      onSave={async (v) => {
        onDone(
          company
            ? await withConflict(
                companies.updateCompany(company.id, C.ClientCompanyUpdateRequestSchema.parse(v)),
                onConflict,
              )
            : await companies.createCompany(C.ClientCompanyCreateRequestSchema.parse(v)),
        );
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          name="cnpj"
          label="CNPJ"
          readOnly={!!company}
          help={company ? "O CNPJ não muda depois do cadastro." : "Com ou sem pontos, numérico ou alfanumérico."}
        />
        <Field name="billingEmail" label="E-mail de cobrança" type="email" />
        <div className="sm:col-span-2">
          <Field name="corporateName" label="Razão social" />
        </div>
        <div className="sm:col-span-2">
          <Field name="tradeName" label="Nome fantasia" />
        </div>
        <Field name="stateRegistration" label="Inscrição estadual" />
        <Field name="municipalRegistration" label="Inscrição municipal" />
      </div>
      <Address />
      <fieldset className="grid gap-4 border-t pt-4 sm:grid-cols-2">
        <legend className="float-left mb-1 w-full text-sm font-semibold">Contato</legend>
        <p className="clear-both text-xs text-muted-foreground sm:col-span-2">
          Só quem cuida das empresas da rede vê estes dados.
        </p>
        <div className="sm:col-span-2">
          <Field name="contactName" label="Nome do contato" />
        </div>
        <Field name="contactEmail" label="E-mail do contato" type="email" />
        <Field name="contactPhone" label="Telefone do contato" />
      </fieldset>
    </SupplyForm>
  );
}
function Address() {
  const form = useFormContext();
  const cep = useCepLookup(form, "address.");
  return (
    <fieldset className="grid gap-4 border-t pt-4 sm:grid-cols-2">
      <legend className="float-left mb-1 w-full text-sm font-semibold">Endereço</legend>
      <div className="clear-both sm:col-span-2">
        <CepLookupField form={form} lookup={cep} />
      </div>
      <div className="sm:col-span-2">
        <Field name="address.street" label="Logradouro" />
      </div>
      <Field name="address.number" label="Número" />
      <Field name="address.complement" label="Complemento" />
      <Field name="address.district" label="Bairro" />
      <Field name="address.city" label="Cidade" />
      <Field name="address.uf" label="UF" options={Object.fromEntries(C.UF_CODES.map((uf) => [uf, uf]))} />
    </fieldset>
  );
}
