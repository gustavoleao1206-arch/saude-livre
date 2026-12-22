"use client";
import { useCallback } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import type * as C from "@sl/contracts";
import { recordHref } from "@/features/patients/redesign/return";
import { LoadState, useCommerce, useLoad } from "@/features/sales/shared";
import type { ContractChoice, Person } from "./choice";
import { ContractParties } from "./parties";

/** A contratação no formulário da venda anterior, onde as pessoas são só ids: aqui os nomes são lidos do cadastro. */
export function PartiesField({ prefix, known }: { prefix: string; known: readonly (Person | null | undefined)[] }) {
  const { control, setValue } = useFormContext();
  const beneficiaryId = useWatch({ control, name: `${prefix}.beneficiaryPersonId` }) as string | null;
  const payerId = useWatch({ control, name: "payerPersonId" }) as string | null;
  const value = useWatch({ control, name: `${prefix}.parties` }) as ContractChoice | null | undefined;
  const beneficiary = usePerson(beneficiaryId, known);
  const payer = usePerson(payerId, known);
  if (!beneficiaryId) return null;
  if (!beneficiary.data) return <LoadState state={beneficiary} />;
  return (
    <ContractParties
      key={beneficiaryId}
      beneficiary={beneficiary.data}
      payer={payer.data ?? null}
      onPayer={(person) => setValue("payerPersonId", person.personId, { shouldDirty: true, shouldValidate: true })}
      value={value ?? null}
      onChange={(choice) => setValue(`${prefix}.parties`, choice, { shouldDirty: true })}
      openRecord={(personId, focus) => {
        // O formulário ainda não foi salvo: a ficha abre em outra aba, e o vínculo novo aparece na volta.
        window.open(recordHref(personId, undefined, focus), "_blank", "noopener");
      }}
    />
  );
}
function usePerson(personId: string | null, known: readonly (Person | null | undefined)[]) {
  const { patients, can } = useCommerce();
  const name = known.find((p) => p?.personId === personId)?.name;
  return useLoad(
    useCallback(async (): Promise<Person | null> => {
      if (!personId) return null;
      if (name || !can("patients.read")) return { personId, name: name ?? "Pessoa selecionada" };
      const patient: C.Patient = await patients.get(personId);
      return { personId, name: patient.displayName };
    }, [personId, name, patients, can]),
  );
}
