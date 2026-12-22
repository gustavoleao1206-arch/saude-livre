"use client";
import { useCallback, useMemo, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { SupplyForm } from "@/features/sales/form-errors";
import { Field, LoadState, Modal, Result, useCommerce, useLoad } from "@/features/sales/shared";
import { contractInput } from "@/features/sales/validation";
import { createPackageTermData } from "../term-data";

const filled = z.string().transform((v) => v.trim() || null);
const schema = z
  .object({
    representativeUserId: filled,
    representativeRole: filled,
    contactPhone: filled,
    contactEmail: filled,
    version: z.number(),
  })
  .transform(contractInput(C.PackageTermUnitSettingsRequestSchema));

/** (ADR-0065) O que o cadastro da unidade não tem: quem assina pela clínica e o contato que sai no termo. */
export function UnitTermSettings() {
  const { session } = useCommerce();
  const api = useMemo(() => createPackageTermData(session), [session]);
  const state = useLoad(useCallback(() => api.settings(), [api]));
  const [editing, setEditing] = useState<C.PackageTermUnitSettings>();
  const [result, setResult] = useState("");
  return (
    <section
      id="dados-da-unidade"
      aria-labelledby="dados-da-unidade-titulo"
      className="scroll-mt-28 space-y-3 rounded-xl border bg-card p-5 text-sm"
    >
      <h2 id="dados-da-unidade-titulo" className="text-base font-semibold">
        Quem assina pela clínica
      </h2>
      <p className="text-muted-foreground">
        O CNPJ, a razão social e o endereço vêm do cadastro da unidade. Aqui ficam o representante e o contato do termo.
      </p>
      <Result>{result}</Result>
      {(state.error || !state.data) && <LoadState state={state} />}
      <ul className="space-y-3">
        {state.data?.units.map((u) => (
          <li key={u.unitId} className="flex min-w-0 flex-wrap items-start justify-between gap-3 border-t pt-3">
            <div className="min-w-0 flex-1 basis-60 break-words">
              <h3 className="font-medium">{u.unitName}</h3>
              <p className="text-muted-foreground">
                {u.corporateName} · CNPJ {C.formatCnpj(u.cnpj)}
              </p>
              <p>
                {u.representative ? (
                  <>
                    {u.representative.name}, {u.representative.role}
                    {!u.representative.active && (
                      <strong className="block font-medium text-warning">Sem acesso ativo: escolha outra pessoa</strong>
                    )}
                  </>
                ) : (
                  <span className="text-warning">Falta o representante</span>
                )}
              </p>
              <p>
                {[u.contactPhone && C.formatPhone(u.contactPhone), u.contactEmail].filter(Boolean).join(" · ") || (
                  <span className="text-warning">Falta o contato</span>
                )}
              </p>
              {!u.address && <p className="text-warning">Falta o endereço no cadastro da unidade</p>}
            </div>
            <Button
              type="button"
              variant="outline"
              aria-label={`Preencher dados do termo de ${u.unitName}`}
              onClick={() => {
                setResult("");
                setEditing(u);
              }}
            >
              {u.version ? "Alterar" : "Preencher"}
            </Button>
          </li>
        ))}
      </ul>
      {editing && (
        <Modal
          title={`Dados do termo · ${editing.unitName}`}
          description="Vale para os próximos envios e impressões. O que já foi enviado não muda."
          onClose={() => setEditing(undefined)}
        >
          <SupplyForm
            schema={schema}
            defaults={{
              representativeUserId: editing.representative?.userId ?? "",
              representativeRole: editing.representative?.role ?? "",
              contactPhone: editing.contactPhone ? C.formatPhone(editing.contactPhone) : "",
              contactEmail: editing.contactEmail ?? "",
              version: editing.version,
            }}
            label="Salvar dados do termo"
            onSave={async (input) => {
              await api.saveSettings(editing.unitId, input);
              setEditing(undefined);
              state.reload();
              setResult(`Dados do termo salvos para ${editing.unitName}.`);
            }}
          >
            <Field
              name="representativeUserId"
              label="Representante da clínica"
              options={Object.fromEntries(editing.candidates.map((c) => [c.userId, c.name]))}
              help="Recebe o convite no e-mail de acesso ao sistema."
            />
            <Field
              name="representativeRole"
              label="Função no termo"
              help="Como sai no documento: Administrador, por exemplo."
            />
            <Field name="contactPhone" label="Telefone da unidade" type="tel" />
            <Field name="contactEmail" label="E-mail da unidade" type="email" />
          </SupplyForm>
        </Modal>
      )}
    </section>
  );
}

/** Dentro do rascunho do termo: traz o modelo do proprietário, sem mudar uma palavra. */
export function OfficialModelButton() {
  const { control, setValue } = useFormContext();
  const body = String(useWatch({ control, name: "body" }) ?? "");
  if (C.isPackageTermModel(body)) return <p role="status">Modelo oficial, nove cláusulas, sem mudança de texto.</p>;
  return (
    <div className="space-y-1 text-sm">
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          if (
            body.trim() &&
            !window.confirm("Trocar o texto deste rascunho pelo modelo oficial? O que está escrito sai.")
          )
            return;
          setValue("body", C.PACKAGE_TERM_MODEL_BODY, { shouldDirty: true });
        }}
      >
        {body.trim() ? "Trocar pelo modelo oficial" : "Usar o modelo oficial"}
      </Button>
      <p className="text-muted-foreground">Os campos entre chaves são preenchidos em cada venda.</p>
    </div>
  );
}
