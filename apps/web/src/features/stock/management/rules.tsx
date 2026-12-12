"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import { useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { StockPage, useStock, useLoad, Section, Modal, SupplyForm, Field, Check, dateTime, Result } from "../shared";
import { ManagementState, PriorityBadge, integer } from "./common";
export function AlertRulesPage() {
  return (
    <StockPage title="Regras dos alertas">
      <Rules />
    </StockPage>
  );
}
function Rules() {
  const { stock, timezone } = useStock();
  const state = useLoad(useCallback(() => stock.alertRules(), [stock]));
  const [editing, setEditing] = useState<C.StockAlertRule | null>(null);
  const [message, setMessage] = useState("");
  return (
    <>
      <ManagementState {...state} />
      <Result focusKey={message}>{message}</Result>
      {state.data && (
        <>
          {!state.data.canManage && <p>Só o gestor da rede muda as regras</p>}
          <Section title="Tipos de alerta">
            <div
              role="region"
              aria-label="Regras dos alertas"
              tabIndex={0}
              className="relative max-w-full overflow-x-auto focus-visible:outline-2 focus-visible:outline-ring"
            >
              <table role="table" className="block w-full text-left text-sm lg:table">
                <caption className="sr-only">Regras por tipo de alerta</caption>
                <thead role="rowgroup" className="sr-only lg:not-sr-only lg:table-header-group">
                  <tr role="row">
                    {["Tipo", "Prioridade", "Ligado", "Limite", "Quem mudou e quando", "Ações"].map((label) => (
                      <th key={label} scope="col" role="columnheader" className="border-b p-3">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody role="rowgroup" className="grid gap-4 lg:table-row-group">
                  {state.data.items.map((rule) => (
                    <tr
                      role="row"
                      key={rule.kind}
                      aria-label={rule.label}
                      className="block min-w-0 rounded-xl border p-3 lg:table-row lg:rounded-none lg:border-0 lg:p-0 [&>td]:block [&>td]:p-2 [&>td]:align-top lg:[&>td]:table-cell lg:[&>td]:border-b lg:[&>td]:p-3"
                    >
                      <td role="cell" className="space-y-2">
                        <h3 className="font-semibold">{rule.label}</h3>
                        {rule.locked && (
                          <>
                            <span className="inline-block rounded border px-2 py-1 text-xs">Travado</span>
                            <p>Segurança sanitária e integridade do saldo: não desliga nem muda de prioridade</p>
                          </>
                        )}
                      </td>
                      <td role="cell">
                        <PriorityBadge priority={rule.priority} />{" "}
                        <span>{rule.customPriority ? "personalizada" : "padrão"}</span>
                      </td>
                      <td role="cell">
                        <span className="lg:sr-only">Ligado: </span>
                        {rule.enabled ? "Sim" : "Não"}
                        {rule.notificationRoutine && (
                          <p className="mt-2">
                            <Link className="underline" href="/configuracoes/avisos">
                              Liga e desliga em Configurações → Rotinas de avisos
                            </Link>
                          </p>
                        )}
                      </td>
                      <td role="cell">
                        {rule.thresholdDef
                          ? `${rule.thresholdDef.label}: ${rule.threshold === null ? "—" : integer(rule.threshold)} ${rule.thresholdDef.unit === "days" ? "dias" : "%"}`
                          : "Limite: —"}
                      </td>
                      <td role="cell" className="text-muted-foreground">
                        {rule.updatedBy ?? "—"} · {rule.updatedAt ? dateTime(rule.updatedAt, timezone) : "—"}
                      </td>
                      <td role="cell">
                        {state.data!.canManage && !rule.locked && (
                          <Button
                            variant="outline"
                            onClick={() => setEditing(rule)}
                            aria-label={`Editar ${rule.label}`}
                          >
                            Editar
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        </>
      )}
      {editing && (
        <RuleEditor
          rule={editing}
          onClose={() => setEditing(null)}
          onSave={async (input) => {
            await stock.updateAlertRule(editing.kind, input);
            setMessage(`Regra ${editing.label} salva.`);
            setEditing(null);
            state.reload();
          }}
        />
      )}
    </>
  );
}
function DisableConfirmation({ originallyEnabled }: { originallyEnabled: boolean }) {
  const enabled = useWatch({ name: "enabled" });
  return originallyEnabled && !enabled ? (
    <div className="space-y-3 rounded-lg border p-4">
      <p>Os alertas deste tipo deixam de aparecer na central e no painel do estoque.</p>
      <Check name="confirmDisable" label="Confirmo que quero desligar este tipo de alerta" />
    </div>
  ) : null;
}
function RuleEditor({
  rule,
  onClose,
  onSave,
}: {
  rule: C.StockAlertRule;
  onClose: () => void;
  onSave: (input: C.StockAlertRuleUpdate) => Promise<void>;
}) {
  const schema = C.StockAlertRuleUpdateSchema.extend({
    priority: z.preprocess((v) => (v === "default" ? null : v), C.StockAlertPrioritySchema.nullable()),
    confirmDisable: z.boolean().optional(),
  }).superRefine((input, ctx) => {
    const problem = C.stockAlertRuleProblem(rule.kind, input);
    if (problem) ctx.addIssue({ code: "custom", path: ["threshold"], message: problem });
    if (rule.enabled && !input.enabled && !input.confirmDisable)
      ctx.addIssue({
        code: "custom",
        path: ["confirmDisable"],
        message: "Confirme que deseja desligar os alertas deste tipo",
      });
  });
  return (
    <Modal title={`Editar ${rule.label}`} onClose={onClose} description="A regra vale para toda a rede.">
      <SupplyForm
        schema={schema}
        defaults={{
          enabled: rule.enabledEditable ? rule.enabled : true,
          priority: rule.customPriority ? rule.priority : "default",
          threshold: rule.threshold,
          confirmDisable: false,
        }}
        onSave={({ enabled, priority, threshold }) => onSave({ enabled, priority, threshold })}
      >
        {rule.enabledEditable && <Check name="enabled" label="Ligado" />}
        <Field
          name="priority"
          label="Prioridade"
          options={{
            default: `Padrão (${C.STOCK_ALERT_PRIORITY_LABELS[rule.defaultPriority]})`,
            ...C.STOCK_ALERT_PRIORITY_LABELS,
          }}
        />
        {rule.thresholdDef && (
          <Field
            name="threshold"
            label={rule.thresholdDef.label}
            type="number"
            help={`${rule.thresholdDef.min}–${rule.thresholdDef.max} ${rule.thresholdDef.unit === "days" ? "dias" : "%"}. Vazio = padrão (${rule.thresholdDef.default}).`}
          />
        )}
        <DisableConfirmation originallyEnabled={rule.enabled} />
      </SupplyForm>
    </Modal>
  );
}
