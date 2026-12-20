"use client";
import { useState } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { unitToday } from "@/features/finance/shared";
import { SupplyForm } from "@/features/sales/form-errors";
import {
  brazilianMoneySchema,
  Field,
  Modal,
  moneyInput,
  Notice,
  Section,
  Stamp,
  useCommerce,
} from "@/features/sales/shared";
import { contractInput } from "@/features/sales/validation";

/**
 * O que a empresa cliente retém dos pagamentos (ADR-0057 §4). O padrão é sem retenção; ligar pede o motivo, e a mudança fica na
 * auditoria. Serve só de sugestão na baixa: quem registra confirma o que foi retido.
 */
export function ContractWithholding({
  contract: c,
  onSaved,
}: {
  contract: C.CompanyContract;
  onSaved: (text: string) => void;
}) {
  const { network, timezone } = useCommerce();
  const [editing, setEditing] = useState(false);
  const w = c.withholding;
  const taxes = C.CONTRACT_WITHHOLDING_TAXES.filter((tax) => Number(w?.rates[tax] ?? 0) > 0);
  const notices = w ? C.contractWithholdingNotices(w, unitToday(timezone)) : [];
  return (
    <Section title="Retenção na fonte">
      <p>
        {taxes.length
          ? `O cliente retém ${taxes.map((tax) => `${C.WITHHOLDING_TAX_LABELS[tax]} ${percent(w!.rates[tax])}`).join(" · ")}.`
          : "Sem retenção: o cliente paga o valor cheio."}
      </p>
      {w && (
        <dl className="grid gap-3 sm:grid-cols-2">
          {[
            ["Quem contrata", C.CONTRACT_SPHERE_LABELS[w.sphere]],
            ["Onde as doses são aplicadas", w.onSite ? PLACES.client : PLACES.clinic],
            ...(w.reason ? [["Motivo", w.reason]] : []),
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className="break-words">{value}</dd>
            </div>
          ))}
          <div>
            <dt className="text-sm text-muted-foreground">Última mudança</dt>
            <dd>
              <Stamp value={w.recorded} />
            </dd>
          </div>
        </dl>
      )}
      {notices.map((text) => (
        <Notice key={text}>{text}</Notice>
      ))}
      {network("companies.manage") && ["draft", "active"].includes(c.status) && (
        <Button variant="outline" onClick={() => setEditing(true)}>
          Alterar retenção
        </Button>
      )}
      {editing && (
        <Modal
          title="Retenção na fonte do contrato"
          description="Vale como sugestão nas próximas baixas. O que já foi baixado não muda."
          onClose={() => setEditing(false)}
        >
          <WithholdingForm
            contract={c}
            onDone={() => {
              setEditing(false);
              onSaved("Retenção do contrato atualizada.");
            }}
          />
        </Modal>
      )}
    </Section>
  );
}

const percent = (value: string) => `${moneyInput(value)}%`;
const PLACES = { clinic: "Na clínica", client: "Na sede do cliente" } as const;
const rate = z
  .string()
  .transform((value) => value.trim() || "0")
  .pipe(brazilianMoneySchema());
const FormSchema = z
  .object({
    sphere: z.string(),
    place: z.enum(["clinic", "client"], { error: "Selecione onde as doses são aplicadas" }),
    rates: z.object({ irrf: rate, csll: rate, pis: rate, cofins: rate, iss: rate }),
    reason: z.string(),
  })
  .transform(({ place, ...v }) => ({ ...v, onSite: place === "client" }))
  .transform(contractInput(C.ContractWithholdingUpdateRequestSchema));

function WithholdingForm({ contract: c, onDone }: { contract: C.CompanyContract; onDone: () => void }) {
  const { companies } = useCommerce();
  const w = c.withholding;
  const rates = w?.rates ?? C.NO_WITHHOLDING_RATES;
  return (
    <SupplyForm
      schema={FormSchema}
      defaults={{
        sphere: w?.sphere ?? "",
        place: w ? (w.onSite ? "client" : "clinic") : "",
        rates: Object.fromEntries(C.CONTRACT_WITHHOLDING_TAXES.map((tax) => [tax, moneyInput(rates[tax])])),
        reason: w?.reason ?? "",
      }}
      label="Salvar retenção"
      savedMessage=""
      onSave={async (value) => {
        await companies.updateWithholding(c.id, value);
        onDone();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="sphere" label="Quem contrata" options={C.CONTRACT_SPHERE_LABELS} required />
        <Field name="place" label="Onde as doses são aplicadas" options={PLACES} required />
        {C.CONTRACT_WITHHOLDING_TAXES.map((tax) => (
          <Field key={tax} name={`rates.${tax}`} label={`${C.WITHHOLDING_TAX_LABELS[tax]} (%)`} />
        ))}
      </div>
      <p className="text-sm text-muted-foreground">
        Deixe zerado o que o cliente não retém. A retenção de PIS e Cofins acaba nos pagamentos feitos a partir de 2027.
      </p>
      <Field
        name="reason"
        label="Motivo"
        type="textarea"
        help="Obrigatório quando há retenção: a cláusula do contrato, o ofício ou a orientação do contador."
      />
    </SupplyForm>
  );
}
