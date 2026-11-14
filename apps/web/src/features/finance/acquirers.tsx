"use client";
import { contractInput } from "@/features/sales/validation";
import { useCallback, useState } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  CommercePage,
  useCommerce,
  useLoad,
  LoadState,
  Section,
  Table,
  Modal,
  CommerceForm,
  Field,
  Result,
  Notice,
  optionsFor,
  brazilianMoneySchema,
  dateTime,
} from "@/features/sales/shared";
import { futureDate } from "@/features/sales/prices";
export function AcquirersPage() {
  return (
    <CommercePage title="Adquirentes e taxas" finance permission="finance.read">
      <Acquirers />
    </CommercePage>
  );
}
function Acquirers() {
  const { finance, network, timezone } = useCommerce();
  const state = useLoad(useCallback(() => finance.acquirers(), [finance]));
  const [edit, setEdit] = useState<C.CardAcquirer | "new" | null>(null),
    [fee, setFee] = useState<C.CardAcquirer | null>(null),
    [toggle, setToggle] = useState<C.CardAcquirer | null>(null),
    [result, setResult] = useState("");
  const manage = network("finance.settings.manage");
  return (
    <>
      <LoadState state={state} />
      <Result focusKey={result}>{result}</Result>
      {manage && <Button onClick={() => setEdit("new")}>Nova adquirente</Button>}
      {state.data?.items.map((a) => (
        <Section title={a.name} key={a.id}>
          <p>
            {a.status === "active" ? "Ativa" : "Desativada"} · Recebimento: {a.settlementAccount.name}
          </p>
          <p>{a.settlementAccount.legalEntityName}</p>
          <Table
            caption={`Regras de taxa de ${a.name}`}
            labels={["Modo", "Parcelas", "Taxa", "Primeira parcela", "Intervalo", "Vigência"]}
          >
            {a.feeRules.map((f) => (
              <tr key={f.id}>
                <td>{C.CARD_MODE_LABELS[f.mode]}</td>
                <td>
                  {f.installmentsFrom} a {f.installmentsTo}
                </td>
                <td>{f.feePercent.replace(".", ",")}%</td>
                <td>{f.firstSettlementDays} dias</td>
                <td>{f.intervalDays} dias</td>
                <td>{dateTime(f.validFrom, timezone)}</td>
              </tr>
            ))}
          </Table>
          {manage && (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setEdit(a)}>
                Editar {a.name}
              </Button>
              <Button variant="outline" onClick={() => setFee(a)}>
                Nova regra de taxa
              </Button>
              <Button variant="outline" onClick={() => setToggle(a)}>
                {a.status === "active" ? "Desativar" : "Reativar"} {a.name}
              </Button>
            </div>
          )}
        </Section>
      ))}
      {edit && (
        <Modal title={edit === "new" ? "Nova adquirente" : "Editar adquirente"} onClose={() => setEdit(null)}>
          <AcquirerForm
            acquirer={edit === "new" ? undefined : edit}
            onDone={() => {
              setEdit(null);
              state.reload();
              setResult("Adquirente salva.");
            }}
          />
        </Modal>
      )}
      {fee && (
        <Modal title={`Nova taxa de ${fee.name}`} onClose={() => setFee(null)}>
          <CommerceForm
            schema={z
              .object({
                mode: C.CardModeSchema,
                installmentsFrom: z.number(),
                installmentsTo: z.number(),
                feePercent: brazilianMoneySchema(),
                firstSettlementDays: z.number(),
                intervalDays: z.number(),
                validFrom: futureDate,
              })
              .transform(contractInput(C.CardFeeRuleCreateRequestSchema))}
            defaults={{
              mode: "credit",
              installmentsFrom: 1,
              installmentsTo: 1,
              feePercent: "0,00",
              firstSettlementDays: 30,
              intervalDays: 30,
              validFrom: "",
            }}
            label="Cadastrar regra de taxa"
            onSave={async (v) => {
              await finance.createFeeRule(fee.id, v);
              setFee(null);
              state.reload();
              setResult("Nova regra de taxa cadastrada.");
            }}
          >
            <Notice>
              Regras são acrescentadas ao histórico. Faixas do mesmo modo e da mesma vigência não podem se sobrepor.
            </Notice>
            <Field name="mode" label="Modo do cartão" options={C.CARD_MODE_LABELS} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field name="installmentsFrom" label="De quantas parcelas" type="number" />
              <Field name="installmentsTo" label="Até quantas parcelas" type="number" />
            </div>
            <Field
              name="feePercent"
              label="Taxa (%)"
              type="money"
              help="Percentual entre 0 e 100, com até duas casas decimais."
            />
            <Field name="firstSettlementDays" label="Dias até a primeira parcela" type="number" />
            <Field name="intervalDays" label="Intervalo entre parcelas (dias)" type="number" />
            <Field
              name="validFrom"
              label="Vigência (data, hora e fuso)"
              help="Vazio para agora; para depois, use 2026-12-01T09:00:00-03:00."
            />
          </CommerceForm>
        </Modal>
      )}
      {toggle && (
        <Modal title="Alterar situação da adquirente" onClose={() => setToggle(null)}>
          <CommerceForm
            schema={C.FinanceVersionRequestSchema}
            defaults={{ version: toggle.version }}
            label={toggle.status === "active" ? "Desativar adquirente" : "Reativar adquirente"}
            onSave={async (v) => {
              await finance[toggle.status === "active" ? "deactivateAcquirer" : "reactivateAcquirer"](toggle.id, v);
              setToggle(null);
              state.reload();
              setResult("Situação da adquirente atualizada.");
            }}
          >
            <p>{toggle.name}</p>
          </CommerceForm>
        </Modal>
      )}
    </>
  );
}
function AcquirerForm({ acquirer, onDone }: { acquirer?: C.CardAcquirer; onDone: () => void }) {
  const { finance } = useCommerce();
  const banks = useLoad(useCallback(() => finance.accounts({ kind: "bank", status: "active" }), [finance]));
  return (
    <>
      <LoadState state={banks} />
      {banks.data && (
        <CommerceForm
          schema={C.CardAcquirerCreateRequestSchema}
          defaults={{ name: acquirer?.name ?? "", settlementAccountId: acquirer?.settlementAccount.id ?? "" }}
          label="Salvar adquirente"
          onSave={async (v) => {
            if (acquirer) await finance.updateAcquirer(acquirer.id, { ...v, version: acquirer.version });
            else await finance.createAcquirer(v);
            onDone();
          }}
        >
          <Field name="name" label="Nome da adquirente" />
          <Field
            name="settlementAccountId"
            label="Conta de recebimento da adquirente"
            options={optionsFor(banks.data.items)}
          />
        </CommerceForm>
      )}
    </>
  );
}
