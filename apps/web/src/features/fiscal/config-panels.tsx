"use client";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { createAdminData } from "@/features/admin/data";
import { useFiscal, useLoad, LoadState, Table, dateTime, SupplyError } from "./shared";
export const tabs = [
  ["estabelecimento", "Dados do estabelecimento"],
  ["certificado", "Certificado digital"],
  ["nfse", "Configuração da NFS-e"],
  ["descricao", "Descrição automática"],
  ["iss", "ISS"],
  ["ibs-cbs", "IBS e CBS"],
  ["ibpt", "Transparência tributária – IBPT"],
  ["dps", "Série e numeração da DPS"],
  ["integracoes", "Integrações"],
  ["diagnostico", "Diagnóstico fiscal"],
  ["historico", "Histórico de alterações"],
] as const;
export type Tab = (typeof tabs)[number][0];
export const sharedTabs: readonly Tab[] = ["estabelecimento", "nfse", "iss", "dps", "integracoes"];
export const checkTab: Record<C.FiscalDiagnosticCheck, Tab> = {
  certificate: "certificado",
  municipal_registration: "estabelecimento",
  tax_regime: "estabelecimento",
  service_code: "nfse",
  nbs: "nfse",
  dps_series: "dps",
  dps_numbering: "dps",
  iss: "iss",
  ibs_cbs: "ibs-cbs",
  tax_classification: "ibs-cbs",
  approximate_taxes: "ibpt",
  description: "descricao",
  issuer_channel: "integracoes",
  municipality: "estabelecimento",
  environment: "nfse",
};
/** Link para outra aba do mesmo CNPJ: troca sem recarregar e funciona em nova janela. */
export function TabLink({
  tab,
  id,
  openTab,
  children,
}: {
  tab: Tab;
  id: string;
  openTab: (tab: Tab) => void;
  children?: ReactNode;
}) {
  return (
    <a
      className="underline"
      href={`?${new URLSearchParams({ aba: tab, cnpj: id })}`}
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        openTab(tab);
      }}
    >
      {children}
      {tabs.find(([t]) => t === tab)?.[1]}
    </a>
  );
}
export function DiagnosticIndicator({ status }: { status: C.FiscalDiagnosticStatus }) {
  return (
    <span className="text-sm font-medium">
      <span aria-hidden>{{ ok: "🟢", warning: "🟡", error: "🔴", disabled: "⚪" }[status]}</span>{" "}
      {C.FISCAL_DIAGNOSTIC_STATUS_LABELS[status]}
    </span>
  );
}
export function diagnosticCount(item: C.FiscalDiagnostics["items"][number]) {
  return `${item.checks.filter((c) => c.status === "error").length} erros e ${item.checks.filter((c) => c.status === "warning").length} pendências`;
}
export function DiagnosticDetails({
  item,
  openTab,
}: {
  item?: C.FiscalDiagnostics["items"][number];
  openTab: (tab: Tab) => void;
}) {
  return (
    <ul className="divide-y">
      {item?.checks.map((c) => (
        <li key={c.check} className="space-y-2 py-4">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="font-semibold">{c.label}</h3>
            <DiagnosticIndicator status={c.status} />
          </div>
          <p>{c.message}</p>
          {c.fix && <p className="text-muted-foreground">Como resolver: {c.fix}</p>}
          {(c.status === "error" || c.status === "warning") && (
            <TabLink tab={checkTab[c.check]} id={item.legalEntityId} openTab={openTab}>
              Abrir{" "}
            </TabLink>
          )}
        </li>
      ))}
    </ul>
  );
}
export function DpsPanel({ id, revision }: { id: string; revision: number }) {
  const { api, timezone } = useFiscal();
  const state = useLoad(
    useCallback(() => {
      void revision;
      return api.dpsState(id);
    }, [api, id, revision]),
  );
  const time = (s: string | null) => (s ? dateTime(s, timezone) : "—");
  return (
    <div className="space-y-4 min-w-0">
      <p>O número da DPS é do sistema; o da NFS-e é dado pela prefeitura ou pela Sefin.</p>
      <LoadState state={state} />
      {state.data && (
        <>
          <Table
            caption="Sequências da DPS"
            labels={["Ambiente / série", "Próximo número", "Último usado", "Última autorizada", "Última transmissão"]}
          >
            {!state.data.sequences.length && (
              <tr>
                <td colSpan={5}>Nenhuma sequência usada ainda.</td>
              </tr>
            )}
            {state.data.sequences.map((s) => (
              <tr key={`${s.environment}:${s.series}`}>
                <td>
                  {s.environment === "homologation" ? "Produção Restrita" : "Produção"} · Série {s.series}
                  {s.current && <strong className="block">em uso</strong>}
                </td>
                <td>{s.nextNumber}</td>
                <td>{s.lastUsedNumber ?? "—"}</td>
                <td>
                  {s.lastAuthorized ? (
                    <>
                      DPS {s.lastAuthorized.dpsNumber} · NFS-e {s.lastAuthorized.nfseNumber}
                      <br />
                      {time(s.lastAuthorized.issuedAt)}
                    </>
                  ) : (
                    "—"
                  )}
                </td>
                <td>{time(s.lastTransmissionAt)}</td>
              </tr>
            ))}
          </Table>
          <Table
            caption="30 DPS mais recentes"
            labels={["Ambiente", "Série", "Número da DPS", "Situação", "Número da NFS-e", "Transmissão", "Emissão"]}
          >
            {state.data.history.map((h) => (
              <tr key={h.documentId}>
                <td>
                  {h.environment === null
                    ? "Não identificado"
                    : h.environment === "homologation"
                      ? "Produção Restrita"
                      : "Produção"}
                </td>
                <td>{h.series}</td>
                <td>{h.dpsNumber}</td>
                <td>{C.FISCAL_DOCUMENT_STATUS_LABELS[h.status]}</td>
                <td>{h.nfseNumber ?? "—"}</td>
                <td>{time(h.transmittedAt)}</td>
                <td>{time(h.issuedAt)}</td>
              </tr>
            ))}
          </Table>
          {!state.data.history.length && <p>Nenhuma DPS transmitida.</p>}
        </>
      )}
    </div>
  );
}
export function FiscalHistory({ id }: { id: string }) {
  const { session } = useFiscal();
  if (!session.networkPermissions.includes("admin.audit.read"))
    return <p>O histórico é visto por quem tem acesso à auditoria.</p>;
  return <HistoryList key={id} id={id} />;
}
const auditTypes = [
  "fiscal_settings",
  "fiscal_description_settings",
  "fiscal_ibpt_settings",
  "fiscal_ibpt_rate",
  "fiscal_tax_rate",
  "fiscal_tax_classification",
] as const;
// As alíquotas e as classificações são da rede; o resto é do CNPJ e não mistura matriz e filial.
const networkTypes: ReadonlySet<string> = new Set(["fiscal_tax_rate", "fiscal_tax_classification"]);
const changeLabels: Record<string, string> = {
  enabled: "Emissão automática",
  municipalRegistration: "Inscrição municipal",
  municipalityCode: "Município",
  taxRegime: "Regime tributário",
  serviceCode: "Código do serviço",
  serviceDescription: "Descrição do serviço",
  issRate: "ISS",
  cbsRate: "CBS",
  ibsRate: "IBS",
  national: "Emissor nacional",
  establishment: "Estabelecimento",
  noteTemplate: "Modelo da nota",
  itemTemplate: "Modelo de cada vacina",
  fields: "Campos da descrição",
  groupItems: "Agrupamento",
  validFrom: "Início da vigência",
  validTo: "Fim da vigência",
  ibsStateRate: "IBS estadual",
  ibsMunicipalRate: "IBS municipal",
  cbsReduction: "Redução da CBS",
  ibsStateReduction: "Redução do IBS estadual",
  ibsMunicipalReduction: "Redução do IBS municipal",
  excludeIss: "Base sem ISS",
  excludePisCofins: "Base sem PIS/COFINS",
  addsToNoteTotal: "Composição do total",
  legalBasis: "Base legal",
  source: "Fonte",
  reason: "Motivo",
  cst: "CST",
  classCode: "Classificação tributária",
  description: "Descrição",
  nbsCodes: "Códigos NBS",
  dpsSeries: "Série da DPS",
  dpsNextNumber: "Próximo número",
  environment: "Ambiente",
  approximateTaxes: "Tributos aproximados",
  federal: "Percentual federal",
  state: "Percentual estadual",
  municipal: "Percentual municipal",
  tableVersion: "Versão da tabela",
  accessChanged: "Token do IBPT",
  result: "Resultado da consulta",
  issuerChannel: "Canal de emissão",
};
function changeSummary({ changes, entityType }: C.AuditEvent) {
  if (!changes) return "";
  const keys = new Set(Object.keys(changes));
  for (const side of [changes.before, changes.after])
    if (side && typeof side === "object") Object.keys(side).forEach((k) => keys.add(k));
  // O token só entra no resumo quando mudou; o valor dele nunca é gravado.
  if (changes.accessChanged === false) keys.delete("accessChanged");
  // Na integração com o IBPT, "ligado" é a consulta à tabela, não a emissão da nota.
  const label = (k: string) =>
    k === "enabled" && entityType === "fiscal_ibpt_settings" ? "Consulta automática" : changeLabels[k];
  const labels = [...keys].map(label).filter((text) => text !== undefined);
  return labels.length
    ? ` · ${labels.slice(0, 4).join(", ")}${labels.length > 4 ? ` e mais ${labels.length - 4}` : ""}`
    : " · Alterações registradas";
}
function HistoryList({ id }: { id: string }) {
  const { session, timezone } = useFiscal();
  const api = useMemo(() => createAdminData(session), [session]);
  // Merge paginado: cada fonte mantém o próprio buffer/cursor. Só expõe eventos
  // posteriores à fronteira comum, para não inserir uma página fora de ordem.
  const load = useCallback(
    () =>
      Promise.all(
        auditTypes.map((entityType) =>
          api.listAuditEvents({
            entityType,
            entityId: networkTypes.has(entityType) ? undefined : id,
            limit: 20,
          }),
        ),
      ),
    [api, id],
  );
  const state = useLoad(load);
  const [pages, setPages] = useState<C.AuditEventPage[] | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>();
  const current = pages ?? state.data;
  const frontier = current
    ?.filter((p) => p.nextCursor && p.items.length)
    .map((p) => p.items[p.items.length - 1]!.occurredAt)
    .sort()
    .at(-1);
  const events =
    current
      ?.flatMap((p) => p.items)
      .filter((e) => !frontier || e.occurredAt >= frontier)
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id)) ?? [];
  return (
    <div className="space-y-4">
      <LoadState state={state} />
      <SupplyError error={error} />
      <Table caption="Histórico fiscal" labels={["Data e hora", "Quem", "Ação", "Resumo"]}>
        {events.map((e) => (
          <tr key={e.id}>
            <td>{dateTime(e.occurredAt, timezone)}</td>
            <td>{e.actor?.name ?? "Sistema"}</td>
            <td>{C.AUDIT_ACTION_LABELS[e.action]}</td>
            <td>
              {e.entityType ? C.AUDIT_ENTITY_TYPE_LABELS[e.entityType] : "Configuração fiscal"}
              {changeSummary(e)}
            </td>
          </tr>
        ))}
      </Table>
      {current && !events.length && <p>Nenhuma alteração registrada.</p>}
      {current?.some((p) => p.nextCursor) && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(undefined);
            try {
              const next = await Promise.all(
                current.map(async (p, i) => {
                  if (!p.nextCursor) return p;
                  const entityType = auditTypes[i]!;
                  const more = await api.listAuditEvents({
                    entityType,
                    entityId: networkTypes.has(entityType) ? undefined : id,
                    cursor: p.nextCursor,
                    limit: 20,
                  });
                  return { ...more, items: [...p.items, ...more.items] };
                }),
              );
              setPages(next);
            } catch (e) {
              setError(e);
            } finally {
              setBusy(false);
            }
          }}
        >
          Carregar mais
        </Button>
      )}
    </div>
  );
}
