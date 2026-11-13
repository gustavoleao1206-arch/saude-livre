"use client";
import { useCallback, useEffect } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { FormField } from "@/components/ds/form-field";
import { LoadState, useLoad } from "@/features/admin/components/shared";
import { selectClass, usePatients } from "./shared";
import { ChannelChoices, publishedTerms, termNamesUnit, TermSelect } from "./consent-fields";

export type InitialConsentFormValues = Omit<C.PatientCreateRequest, "initialConsents"> & {
  initialConsents?: (Omit<C.InitialConsentInput, "method"> & { method?: C.ConsentMethod })[];
};
export function InitialConsents({
  minor,
  guardianNames = {},
}: {
  minor: boolean;
  guardianNames?: Record<string, string>;
}) {
  const api = usePatients();
  const session = useSession();
  const unitCnpj = session.units.find((unit) => unit.id === session.activeUnitId)?.legalEntityCnpj;
  const terms = useLoad(useCallback(() => api.consentTerms(), [api]));
  const form = useFormContext<InitialConsentFormValues>();
  const consents = useWatch({ control: form.control, name: "initialConsents" }) ?? [];
  const guardians = useWatch({ control: form.control, name: "guardians" });
  const legal = (guardians ?? []).flatMap((g, index) =>
    g.isLegal && C.isLegalRelationshipValidFor(g.relationship, minor)
      ? [
          {
            index,
            label:
              g.newGuardian?.fullName ||
              (g.guardianId ? guardianNames[g.guardianId] : undefined) ||
              "Selecione uma pessoa na busca",
          },
        ]
      : [],
  );
  useEffect(() => {
    const values = form.getValues("initialConsents") ?? [];
    const people = form.getValues("guardians") ?? [];
    values.forEach((c, index) => {
      const givenBy = minor ? "guardian" : "self";
      if (c.givenBy !== givenBy) form.setValue(`initialConsents.${index}.givenBy`, givenBy);
      const g = c.givenByGuardianIndex === undefined ? undefined : people[c.givenByGuardianIndex];
      if (
        c.givenByGuardianIndex !== undefined &&
        (!minor || !g?.isLegal || !C.isLegalRelationshipValidFor(g.relationship, minor))
      )
        form.setValue(`initialConsents.${index}.givenByGuardianIndex`, undefined);
    });
  }, [minor, guardians, form]);
  return (
    <section className="surface min-w-0 space-y-5 p-4 sm:p-6" aria-label="Consentimentos (opcional)">
      <h2 className="text-lg font-semibold">Consentimentos (opcional)</h2>
      <p className="text-sm text-muted-foreground">
        Sem registro = não autorizado. Só serão enviados os consentimentos com algum canal marcado.
      </p>
      {minor && <p className="text-sm">Quem autoriza é o responsável legal do próprio formulário.</p>}
      <LoadState loading={terms.loading} error={terms.error} retry={terms.refresh} />
      {!terms.loading &&
        !terms.error &&
        terms.data &&
        C.CONSENT_PURPOSES.map((purpose) => {
          const index = consents.findIndex((c) => c.purpose === purpose),
            consent = consents[index];
          const available = publishedTerms(terms.data!.items, purpose, unitCnpj);
          return (
            <fieldset key={purpose} className="min-w-0 space-y-4 rounded-lg border p-4">
              <legend className="px-2 font-medium">{C.CONSENT_PURPOSE_LABELS[purpose]}</legend>
              <ChannelChoices
                channels={consent?.channels ?? []}
                disabled={() => minor && !legal.length && !consent?.channels.length}
                onChange={(channels) => {
                  const next = [...consents];
                  if (!channels.length) {
                    if (index >= 0) next.splice(index, 1);
                  } else if (consent) next[index] = { ...consent, channels };
                  else
                    next.push({
                      purpose,
                      channels,
                      termId: available.find((term) => termNamesUnit(term, unitCnpj))?.id,
                      givenBy: minor ? "guardian" : "self",
                      ...(minor && legal.length === 1 ? { givenByGuardianIndex: legal[0]!.index } : {}),
                    });
                  form.clearErrors("initialConsents");
                  form.setValue("initialConsents", next, { shouldDirty: true });
                }}
              />
              {minor && !legal.length && (
                <p className="text-sm text-warning">Inclua um responsável legal para autorizar.</p>
              )}
              {consent && (
                <>
                  <FormField control={form.control} name={`initialConsents.${index}.termId`} label="Versão do termo *">
                    {(f, a) => (
                      <TermSelect
                        {...a}
                        terms={available}
                        unitCnpj={unitCnpj}
                        value={f.value as string | undefined}
                        onChange={f.onChange}
                      />
                    )}
                  </FormField>
                  {minor && legal.length > 0 ? (
                    <FormField
                      control={form.control}
                      name={`initialConsents.${index}.givenByGuardianIndex`}
                      label="Quem autorizou *"
                    >
                      {(f, a) => (
                        <select
                          {...a}
                          className={selectClass}
                          value={f.value === undefined ? "" : String(f.value)}
                          onChange={(e) => f.onChange(e.target.value === "" ? undefined : Number(e.target.value))}
                        >
                          <option value="">Selecione o responsável legal</option>
                          {legal.map((g) => (
                            <option key={g.index} value={g.index}>
                              {g.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </FormField>
                  ) : !minor ? (
                    <p className="text-sm">Quem autorizou: O próprio titular</p>
                  ) : null}
                  <FormField control={form.control} name={`initialConsents.${index}.method`} label="Forma *">
                    {(f, a) => (
                      <select {...f} {...a} value={String(f.value ?? "")} className={selectClass}>
                        <option value="">Selecione a forma</option>
                        {C.CONSENT_METHODS.map((m) => (
                          <option key={m} value={m}>
                            {C.CONSENT_METHOD_LABELS[m]}
                          </option>
                        ))}
                      </select>
                    )}
                  </FormField>
                </>
              )}
            </fieldset>
          );
        })}
    </section>
  );
}
