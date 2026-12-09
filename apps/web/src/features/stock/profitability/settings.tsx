"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { ProblemError } from "@/lib/api/problem";
import { Button } from "@/components/ui/button";
import { StockPage, Section, useLoad, useStock, Stamp, Modal, SupplyForm, Field, Result } from "../shared";
import { FinancialState, cnpjLabel, pctFields, percent } from "./common";

export function MarginSettingsPage() {
  const session = useSession();
  const network = session.networkPermissions.includes("sales.prices.manage");
  return (
    <StockPage
      title="Margens e tributos"
      permission={network ? "sales.prices.manage" : "stock.costs.read"}
      network={network}
    >
      <SettingsContent />
    </StockPage>
  );
}
function SettingsContent() {
  const { stock } = useStock();
  const state = useLoad(useCallback(() => stock.marginSettings(), [stock]));
  const [editing, setEditing] = useState<C.StockMarginSettings>();
  const [notice, setNotice] = useState("");
  return (
    <>
      <p className="text-sm text-muted-foreground">
        Estes percentuais valem para as contas de rentabilidade e o simulador; não mudam preço nenhum.
      </p>
      <Result focusKey={notice}>{notice}</Result>
      <FinancialState state={state} />
      {!state.loading && !state.error && state.data && (
        <div className="grid min-w-0 gap-6 xl:grid-cols-2">
          {state.data.items.map((item) => (
            <Section key={item.legalEntityId} title={item.legalEntityName}>
              <p className="text-sm">CNPJ {cnpjLabel(item.cnpj)}</p>
              {item.settings ? (
                <>
                  <dl className="grid gap-3 sm:grid-cols-2">
                    {pctFields.map(([key, label]) => (
                      <div key={key}>
                        <dt className="text-sm text-muted-foreground">{label}</dt>
                        <dd>{item.settings![key] === null ? "—" : percent(Number(item.settings![key]))}</dd>
                      </div>
                    ))}
                  </dl>
                  {item.settings.notes && (
                    <p className="whitespace-pre-wrap break-words text-sm">{item.settings.notes}</p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Última alteração: <Stamp value={item.settings.updated} />
                  </p>
                </>
              ) : (
                <p>Não cadastrado: a margem de contribuição fica vazia até cadastrar</p>
              )}
              {item.fiscal ? (
                <div className="space-y-2 rounded-lg border p-3 text-sm">
                  <p>Configuração fiscal — referência; não entra sozinha na conta</p>
                  <p>
                    Regime:{" "}
                    {
                      {
                        lucro_real: "Lucro real",
                        lucro_presumido: "Lucro presumido",
                        simples_nacional: "Simples Nacional",
                      }[item.fiscal.taxRegime]
                    }
                  </p>
                  <p>
                    ISS: {percent(Number(item.fiscal.issRate))} · CBS: {percent(Number(item.fiscal.cbsRate))} · IBS:{" "}
                    {percent(Number(item.fiscal.ibsRate))}
                  </p>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">Referência fiscal não informada.</p>
              )}
              {state.data!.canManage && (
                <Button
                  variant="outline"
                  aria-label={`${item.settings ? "Alterar" : "Cadastrar"} · ${item.legalEntityName}`}
                  onClick={() => {
                    setNotice("");
                    setEditing(item);
                  }}
                >
                  {item.settings ? "Alterar" : "Cadastrar"}
                  <span className="sr-only"> · {item.legalEntityName}</span>
                </Button>
              )}
            </Section>
          ))}
        </div>
      )}
      {!state.loading && state.data?.items.length === 0 && <p>Nenhum CNPJ disponível.</p>}
      {editing && (
        <Modal
          title={`${editing.settings ? "Alterar" : "Cadastrar"} margens · ${editing.legalEntityName}`}
          description="Estes percentuais valem para as contas de rentabilidade e o simulador; não mudam preço nenhum."
          onClose={() => setEditing(undefined)}
        >
          <SupplyForm
            schema={C.StockMarginSettingsUpdateRequestSchema}
            defaults={
              editing.settings
                ? {
                    ...editing.settings,
                    targetMarginPct: editing.settings.targetMarginPct ?? "",
                    minimumMarginPct: editing.settings.minimumMarginPct ?? "",
                    notes: editing.settings.notes ?? "",
                  }
                : {
                    taxPct: "",
                    commissionPct: "0",
                    otherVariablePct: "0",
                    targetMarginPct: "",
                    minimumMarginPct: "",
                    notes: "",
                  }
            }
            onSave={async (input) => {
              try {
                await stock.updateMarginSettings(editing.legalEntityId, input);
                setEditing(undefined);
                setNotice("Parâmetros salvos. Nenhum preço foi alterado.");
                state.reload();
              } catch (error) {
                if (error instanceof ProblemError && error.code === "resource.version_conflict") {
                  setEditing(undefined);
                  setNotice(
                    "Outra pessoa alterou estes parâmetros. Recarregamos os dados; confira a versão atual antes de alterar novamente.",
                  );
                  state.reload();
                } else throw error;
              }
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              {pctFields.map(([name, label]) => (
                <Field
                  key={name}
                  name={name}
                  label={label}
                  format={(v) => v.replace(",", ".")}
                  help={
                    name === "targetMarginPct" || name === "minimumMarginPct"
                      ? "Opcional. Percentual sobre a venda."
                      : "Percentual sobre a venda."
                  }
                />
              ))}
            </div>
            <Field name="notes" label="Observações" type="textarea" />
          </SupplyForm>
        </Modal>
      )}
    </>
  );
}
