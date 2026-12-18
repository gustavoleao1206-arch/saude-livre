"use client";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useFormContext } from "react-hook-form";
import { z } from "zod";
import { CircleCheck, CircleDashed, Clock3, TriangleAlert, type LucideIcon } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { SupplyForm } from "@/features/sales/form-errors";
import { useHydrated } from "@/hooks/use-hydrated";
import { ProblemError } from "@/lib/api/problem";
import { TabLink, type Tab } from "./config-panels";
import { decimal, validPercent } from "./config-controls";
import { useFiscal, useLoad, LoadState, Field, Modal, Result, SupplyError, Table, dateTime } from "./shared";

/*
 * Aba "Transparência tributária – IBPT" (T-0093, ADR-0049 etapa 2). O painel tem as próprias ações e não entra no
 * "Salvar" da configuração. O token só existe no estado do campo: não vai para URL, armazenamento, console nem mensagem,
 * e se perde ao sair da aba, porque o painel só fica montado com ela aberta.
 */

const STATUS: Record<C.FiscalIbptStatus, { icon: LucideIcon; tone: string }> = {
  valid: { icon: CircleCheck, tone: "bg-success-soft text-success" },
  expiring: { icon: Clock3, tone: "bg-warning-soft text-warning" },
  expired: { icon: TriangleAlert, tone: "bg-danger-soft text-danger" },
  missing: { icon: CircleDashed, tone: "bg-muted text-foreground" },
};
const EXAMPLE_CENTS = 58000n;
const period = (r: { validFrom: string; validTo: string }) =>
  `${C.formatFiscalDate(r.validFrom)} a ${C.formatFiscalDate(r.validTo)}`;
const author = (stamp: C.PersonStamp) => (stamp.userId ? stamp.name : "rotina automática");
const spheres = (r: Pick<C.FiscalIbptQuote, "federal" | "state" | "municipal">): [string, string][] => [
  ["Federal", C.formatFiscalPercent(r.federal)],
  ["Estadual", C.formatFiscalPercent(r.state)],
  ["Municipal", C.formatFiscalPercent(r.municipal)],
];

function Facts({ items }: { items: [label: string, value: ReactNode][] }) {
  return (
    <dl className="grid min-w-0 grid-cols-2 gap-4 text-sm sm:grid-cols-3 [&_dd]:mt-1 [&_dd]:[overflow-wrap:anywhere] [&_dt]:text-muted-foreground">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
function Block({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="min-w-0 space-y-4 border-t pt-5">
      <h3 id={id} className="font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

interface Feedback {
  at: "integration" | "actions";
  text?: string;
  error?: unknown;
  /** Leva o foco ao aviso: depois de um diálogo, o botão que o abriu pode sair da tela. */
  focus?: boolean;
}
interface Reporting {
  id: string;
  data: C.FiscalIbptState;
  feedback: Feedback | null;
  report: (next: Feedback | null) => void;
}
/** Durante o pedido o botão fica desabilitado e o navegador tira o foco dele: devolve no fim. */
function useRefocus(busy: boolean) {
  const origin = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (busy || !origin.current) return;
    const element = origin.current;
    origin.current = null;
    if (element.isConnected && (!document.activeElement || document.activeElement === document.body)) element.focus();
  }, [busy]);
  return useCallback(() => {
    origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, []);
}

export function IbptTab({
  s,
  active,
  openTab,
  onTypedChange,
  onChanged,
}: {
  s: C.FiscalSettings;
  active: boolean;
  openTab: (tab: Tab) => void;
  /** Valida os percentuais digitados, que são do formulário da configuração. */
  onTypedChange: () => void;
  onChanged: () => void;
}) {
  const { api } = useFiscal();
  const id = s.legalEntityId;
  const state = useLoad(useCallback(() => (active ? api.ibpt(id) : Promise.resolve(null)), [active, api, id]));
  const { reload } = state;
  // Salvar a configuração pode mudar o NBS ou o município, que dizem qual tabela vale.
  const version = useRef(s.version);
  useEffect(() => {
    if (version.current === s.version) return;
    version.current = s.version;
    reload();
  }, [reload, s.version]);
  return (
    <div className="min-w-0 space-y-6">
      <p className="text-sm text-muted-foreground">
        Percentuais aproximados que a nota mostra ao consumidor (Lei 12.741/2012 e Decreto 8.264/2014). Não são o ISS, o
        IBS nem a CBS devidos.
      </p>
      {active && (
        <>
          <LoadState state={state} />
          {state.data && <IbptPanel s={s} data={state.data} reload={reload} openTab={openTab} onChanged={onChanged} />}
        </>
      )}
      <TypedRates
        active={active}
        open={state.data ? !state.data.current : Boolean(state.error)}
        onChange={onTypedChange}
      />
    </div>
  );
}

function IbptPanel({
  s,
  data,
  reload,
  openTab,
  onChanged,
}: {
  s: C.FiscalSettings;
  data: C.FiscalIbptState;
  reload: () => void;
  openTab: (tab: Tab) => void;
  onChanged: () => void;
}) {
  // Um aviso por vez, junto da ação que o causou.
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const report = useCallback(
    (next: Feedback | null) => {
      setFeedback(next);
      if (next?.text) onChanged();
      // A recusa também muda a última consulta; a tabela guardada continua à vista.
      if (next) reload();
    },
    [onChanged, reload],
  );
  return (
    <>
      <Situation s={s} data={data} openTab={openTab} />
      <Integration id={s.legalEntityId} data={data} reload={reload} feedback={feedback} report={report} />
      <Actions id={s.legalEntityId} data={data} feedback={feedback} report={report} />
      <RateHistory data={data} />
    </>
  );
}

function Situation({
  s,
  data,
  openTab,
}: {
  s: C.FiscalSettings;
  data: C.FiscalIbptState;
  openTab: (tab: Tab) => void;
}) {
  const { timezone } = useFiscal();
  const { icon: Icon, tone } = STATUS[data.status];
  const table = data.current;
  // A última que valeu para este serviço e estado, para dizer desde quando falta tabela.
  const last = data.history
    .filter((r) => !r.revoked && r.serviceCode === data.serviceCode && r.uf === data.uf)
    .map((r) => r.validTo)
    .sort()
    .at(-1);
  return (
    <Block title="Situação da tabela">
      <p>
        <span className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-medium ${tone}`}>
          <Icon aria-hidden className="size-4 shrink-0" />
          {C.FISCAL_IBPT_STATUS_LABELS[data.status]}
        </span>
      </p>
      {(data.status === "expiring" || data.status === "expired") && (
        <p role="status" className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm text-warning">
          {data.status === "expiring" && table
            ? `A tabela em uso vence em ${C.formatFiscalDate(table.validTo)}. `
            : `A tabela venceu${last ? ` em ${C.formatFiscalDate(last)}` : ""}. `}
          Atualize a tabela.
        </p>
      )}
      {table ? (
        <>
          <Facts items={spheres(table).map(([label, value]) => [label, <strong key={label}>{value}</strong>])} />
          <Facts
            items={[
              ["Versão", table.tableVersion],
              ["Vigência", period(table)],
              ["Fonte", C.FISCAL_IBPT_RATE_SOURCE_LABELS[table.source]],
              ["Carregada em", dateTime(table.created.at, timezone)],
              ["Carregada por", author(table.created)],
              ...(table.reason ? ([["Motivo", table.reason]] as [string, ReactNode][]) : []),
            ]}
          />
        </>
      ) : (
        <p>
          Nenhuma tabela vigente para este serviço. A nota usa os percentuais digitados no fim desta aba; sem eles, sai
          sem esta linha.
        </p>
      )}
      <NoteText table={table} />
      <h4 className="text-sm font-medium">O que se consulta</h4>
      <Facts
        items={[
          ["CNPJ", C.formatCnpj(s.cnpj)],
          ["Estado", data.uf ?? "—"],
          ["Município (IBGE)", data.municipalityCode ?? "—"],
          ["NBS", data.serviceCode ?? "—"],
          ["Código do serviço", s.serviceCode ?? "—"],
        ]}
      />
      {!data.serviceCode && (
        <p className="text-sm">
          Preencha o NBS na aba <TabLink tab="nfse" id={s.legalEntityId} openTab={openTab} />.
        </p>
      )}
      {!data.uf && (
        <p className="text-sm">
          Preencha o município na aba <TabLink tab="estabelecimento" id={s.legalEntityId} openTab={openTab} />.
        </p>
      )}
      {(data.lastCheckedAt || data.nextCheckAt) && (
        <Facts
          items={[
            ...(data.lastCheckedAt
              ? ([["Última consulta", dateTime(data.lastCheckedAt, timezone)]] as [string, ReactNode][])
              : []),
            ...(data.lastResult
              ? ([["Resultado", C.FISCAL_IBPT_RESULT_LABELS[data.lastResult]]] as [string, ReactNode][])
              : []),
            ...(data.nextCheckAt
              ? ([["Próxima consulta", dateTime(data.nextCheckAt, timezone)]] as [string, ReactNode][])
              : []),
          ]}
        />
      )}
    </Block>
  );
}

/** O texto das informações complementares, com a tabela em uso ou, sem ela, com os percentuais digitados. */
function NoteText({ table }: { table: C.FiscalIbptRate | null }) {
  const typed = useFormContext().watch("national.approximateTaxes") as Record<string, unknown> | undefined;
  const rates = table
    ? {
        federal: table.federal,
        state: table.state,
        municipal: table.municipal,
        source: table.source === "manual" ? "tabela informada pelo administrador" : "IBPT",
        version: table.tableVersion,
      }
    : typed &&
        [typed.federal, typed.state, typed.municipal].every((v) => validPercent(v)) &&
        Number(decimal(typed.federal)) > 0
      ? {
          federal: decimal(typed.federal),
          state: decimal(typed.state),
          municipal: decimal(typed.municipal),
          source: "tabela informada pelo administrador",
          version: null,
        }
      : null;
  return (
    <div className="space-y-2 rounded-lg bg-muted/40 p-4 text-sm">
      <p className="font-medium">Como sai numa nota de R$ 580,00</p>
      <p>{rates ? C.approximateTaxesText(EXAMPLE_CENTS, rates) : "Sem percentuais, a nota sai sem esta linha."}</p>
    </div>
  );
}

const conflict = (e: unknown) => e instanceof ProblemError && e.code === "resource.version_conflict";

function Integration({ id, data, reload, feedback, report }: Reporting & { reload: () => void }) {
  const { api, timezone } = useFiscal();
  const hydrated = useHydrated();
  const fieldId = useId();
  // Nulo: vale o que está salvo.
  const [draft, setDraft] = useState<boolean | null>(null);
  const [token, setToken] = useState("");
  const [tokenError, setTokenError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const latch = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const keepFocus = useRefocus(busy);
  const mine = feedback?.at === "integration" ? feedback : null;
  const enabled = draft ?? data.enabled;
  function reset() {
    setToken("");
    setTokenError("");
    setDraft(null);
  }
  function refuse(message: string) {
    setTokenError(message);
    input.current?.focus();
  }
  async function send(change: { enabled: boolean; token?: string | null }, message: string) {
    if (latch.current) return;
    latch.current = true;
    keepFocus();
    report(null);
    setBusy(true);
    setNotice("");
    setTokenError("");
    try {
      await api.updateIbpt(id, { version: data.version, ...change });
      reset();
      setRemoving(false);
      report({ at: "integration", text: message, focus: true });
    } catch (e) {
      if (conflict(e)) {
        reset();
        setRemoving(false);
        setNotice(
          "A integração foi alterada por outra pessoa. Recarregando os dados atuais; revise antes de salvar novamente.",
        );
        reload();
      } else report({ at: "integration", error: e });
    } finally {
      latch.current = false;
      setBusy(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const typed = token.trim();
    report(null);
    setNotice("");
    if (!typed && enabled === data.enabled) {
      setNotice("Nenhuma alteração para salvar.");
      return;
    }
    if (enabled && !typed && !data.tokenConfigured) {
      refuse(C.problemCodeInfo("fiscal.ibpt_token_required").message);
      return;
    }
    const change = { enabled, ...(typed ? { token: typed } : {}) };
    const parsed = C.FiscalIbptUpdateSchema.safeParse({ version: data.version, ...change });
    if (!parsed.success) {
      refuse(parsed.error.issues[0]!.message);
      return;
    }
    void send(change, "Integração salva.");
  }
  return (
    <Block title="Integração">
      <form method="post" noValidate className="min-w-0 space-y-4" onSubmit={submit}>
        {!removing && <SupplyError error={mine?.error} />}
        <div className="space-y-2">
          <div className="flex items-center gap-3">
            <Switch
              id={`${fieldId}-enabled`}
              // A página fiscal dá altura mínima a todo botão, e o interruptor também é um.
              className="h-[18.4px]! min-h-0!"
              checked={enabled}
              disabled={busy}
              onCheckedChange={setDraft}
              aria-describedby={`${fieldId}-enabled-help`}
            />
            <Label htmlFor={`${fieldId}-enabled`}>Consultar o IBPT automaticamente</Label>
          </div>
          <p id={`${fieldId}-enabled-help`} className="text-sm text-muted-foreground">
            Uma vez por dia. A nota nunca espera o IBPT.
          </p>
        </div>
        <div className="max-w-xl space-y-2">
          <Label htmlFor={`${fieldId}-token`}>Token do IBPT</Label>
          <Input
            ref={input}
            id={`${fieldId}-token`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={token}
            disabled={busy}
            aria-invalid={Boolean(tokenError)}
            aria-describedby={`${fieldId}-token-help ${fieldId}-token-error`}
            onChange={(event) => {
              setToken(event.target.value);
              setTokenError("");
            }}
          />
          <div id={`${fieldId}-token-help`} className="space-y-1 text-sm text-muted-foreground">
            {data.tokenConfigured && (
              <p>
                Token guardado desde {data.tokenUpdatedAt ? dateTime(data.tokenUpdatedAt, timezone) : "antes"}. Cole
                outro só para trocar.
              </p>
            )}
            <p>O token é gratuito, um por CNPJ, no site deolhonoimposto.ibpt.org.br.</p>
          </div>
          <p id={`${fieldId}-token-error`} role={tokenError ? "alert" : undefined} className="text-sm text-danger">
            {tokenError}
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={!hydrated || busy} loading={busy && !removing}>
            Salvar integração
          </Button>
          {data.tokenConfigured && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                report(null);
                setNotice("");
                setRemoving(true);
              }}
            >
              Apagar token
            </Button>
          )}
        </div>
        <Result focusKey={mine?.focus ? mine : undefined}>{mine?.text}</Result>
        <p role="status" className="text-sm empty:hidden">
          {notice}
        </p>
        {data.updated && (
          <p className="text-sm text-muted-foreground">
            Alterada por {data.updated.name} em {dateTime(data.updated.at, timezone)}
          </p>
        )}
      </form>
      {removing && (
        <Modal
          title="Apagar o token do IBPT?"
          description="A consulta automática deste CNPJ é desligada. A tabela já guardada continua valendo até vencer."
          onClose={() => {
            if (!busy) setRemoving(false);
          }}
        >
          <SupplyError error={mine?.error} />
          <Button
            type="button"
            loading={busy}
            onClick={() => void send({ enabled: false, token: null }, "Token apagado e consulta automática desligada.")}
          >
            Apagar token
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setRemoving(false)}>
            Manter token
          </Button>
        </Modal>
      )}
    </Block>
  );
}

const manualSchema = z.preprocess((value) => {
  const v = { ...(value as Record<string, unknown>) };
  for (const key of ["federal", "state", "municipal"]) v[key] = v[key] === "" ? undefined : decimal(v[key]);
  return v;
}, C.FiscalIbptManualRateSchema);

function Actions({ id, data, feedback, report }: Reporting) {
  const { api, timezone } = useFiscal();
  const reasonId = useId();
  const [busy, setBusy] = useState<C.FiscalIbptSyncRequest["mode"] | null>(null);
  const [quote, setQuote] = useState<C.FiscalIbptQuote | null>(null);
  const [dialog, setDialog] = useState<"csv" | "manual" | "restore" | null>(null);
  const latch = useRef(false);
  const keepFocus = useRefocus(busy !== null);
  const mine = feedback?.at === "actions" ? feedback : null;
  const incomplete = !data.serviceCode || !data.uf;
  const blocked = incomplete
    ? "Preencha o NBS e o município deste CNPJ para usar a tabela do IBPT."
    : data.tokenConfigured
      ? ""
      : "Para consultar, guarde antes o token do IBPT.";
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const manual =
    data.current?.source === "manual" ||
    data.history.some((r) => r.source === "manual" && !r.revoked && r.validTo >= today);
  const settled = (result: C.FiscalIbptSync) =>
    `${result.outcome === "updated" ? `Tabela atualizada: versão ${result.quote.tableVersion}, de ${period(result.quote)}.` : "A tabela já estava em dia."}${
      result.state.current?.source === "manual"
        ? " O preenchimento manual continua valendo até vencer ou você restaurar."
        : ""
    }`;
  async function consult(mode: C.FiscalIbptSyncRequest["mode"]) {
    if (latch.current) return;
    latch.current = true;
    keepFocus();
    report(null);
    setQuote(null);
    setBusy(mode);
    try {
      const result = await api.syncIbpt(id, mode);
      if (result.outcome === "tested") setQuote(result.quote);
      else report({ at: "actions", text: settled(result) });
    } catch (e) {
      report({ at: "actions", error: e });
    } finally {
      latch.current = false;
      setBusy(null);
    }
  }
  function open(next: typeof dialog) {
    report(null);
    setQuote(null);
    setDialog(next);
  }
  function finish(message: string) {
    setDialog(null);
    report({ at: "actions", text: message, focus: true });
  }
  return (
    <Block title="Atualizar a tabela">
      <div className="flex flex-wrap gap-3">
        <Button
          type="button"
          disabled={Boolean(blocked) || busy !== null}
          loading={busy === "sync"}
          aria-describedby={blocked ? reasonId : undefined}
          onClick={() => void consult("sync")}
        >
          Atualizar tabela agora
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={Boolean(blocked) || busy !== null}
          loading={busy === "test"}
          aria-describedby={blocked ? reasonId : undefined}
          onClick={() => void consult("test")}
        >
          Testar e consultar tributação
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={incomplete || busy !== null}
          aria-describedby={incomplete ? reasonId : undefined}
          onClick={() => open("csv")}
        >
          Importar tabela CSV
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={incomplete || busy !== null}
          aria-describedby={incomplete ? reasonId : undefined}
          onClick={() => open("manual")}
        >
          Preencher manualmente
        </Button>
        {manual && (
          <Button type="button" variant="outline" disabled={busy !== null} onClick={() => open("restore")}>
            Restaurar configuração automática
          </Button>
        )}
      </div>
      {blocked && (
        <p id={reasonId} className="text-sm text-muted-foreground">
          {blocked}
        </p>
      )}
      <SupplyError error={mine?.error} />
      <Result focusKey={mine?.focus ? mine : undefined}>{mine?.text}</Result>
      <div role="status" className="empty:hidden">
        {busy && <p className="text-sm">Consultando o IBPT…</p>}
        {quote && (
          <div className="space-y-4 rounded-lg border p-4">
            <p className="font-medium">Consulta de teste: nada foi guardado.</p>
            <Facts items={[...spheres(quote), ["Versão", quote.tableVersion], ["Vigência", period(quote)]]} />
          </div>
        )}
      </div>
      {dialog === "csv" && (
        <ImportCsv id={id} onClose={() => setDialog(null)} onImported={(result) => finish(settled(result))} />
      )}
      {dialog === "manual" && (
        <Modal
          title="Preencher manualmente"
          description="Copie os percentuais da tabela vigente do IBPT para o serviço. Vale antes da tabela automática, até vencer ou você restaurar."
          onClose={() => setDialog(null)}
        >
          <SupplyForm
            schema={manualSchema}
            defaults={{
              federal: "",
              state: "",
              municipal: "",
              validFrom: "",
              validTo: "",
              tableVersion: "",
              reason: "",
            }}
            label="Guardar percentuais"
            onSave={async (input) => {
              await api.saveIbptRate(id, input);
              finish("Percentuais guardados. Valem antes da tabela automática.");
            }}
          >
            <div className="grid gap-4 sm:grid-cols-3">
              <Field name="federal" label="Federal (%)" required />
              <Field name="state" label="Estadual (%)" required />
              <Field name="municipal" label="Municipal (%)" required />
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field name="validFrom" label="Início da vigência" type="date" required />
              <Field name="validTo" label="Fim da vigência" type="date" required />
              <Field name="tableVersion" label="Versão da tabela" required />
            </div>
            <Field
              name="reason"
              label="Motivo"
              type="textarea"
              required
              help="De onde vieram os percentuais e por que foram digitados."
            />
          </SupplyForm>
          <Button type="button" variant="outline" onClick={() => setDialog(null)}>
            Cancelar
          </Button>
        </Modal>
      )}
      {dialog === "restore" && (
        <Modal
          title="Restaurar configuração automática?"
          description="O preenchimento manual é encerrado e fica no histórico. Volta a valer a tabela do IBPT guardada, se houver uma vigente."
          onClose={() => setDialog(null)}
        >
          <SupplyForm
            schema={C.FiscalIbptRestoreSchema}
            defaults={{ reason: "" }}
            label="Confirmar restauração"
            onSave={async (input) => {
              await api.restoreIbpt(id, input);
              finish("Configuração automática restaurada.");
            }}
          >
            <Field name="reason" label="Motivo" type="textarea" required />
          </SupplyForm>
          <Button type="button" variant="outline" onClick={() => setDialog(null)}>
            Cancelar
          </Button>
        </Modal>
      )}
    </Block>
  );
}

function ImportCsv({
  id,
  onClose,
  onImported,
}: {
  id: string;
  onClose: () => void;
  onImported: (result: C.FiscalIbptSync) => void;
}) {
  const { api } = useFiscal();
  const hydrated = useHydrated();
  const fieldId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState("");
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const latch = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const keepFocus = useRefocus(busy);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (latch.current) return;
    const refusal = !file
      ? "Escolha o arquivo da tabela."
      : !/\.csv$/i.test(file.name)
        ? "Escolha um arquivo .csv."
        : file.size > C.FISCAL_IBPT_FILE_MAX_BYTES
          ? "O arquivo passa de 5 MB."
          : "";
    setFileError(refusal);
    setError(undefined);
    if (!file || refusal) {
      input.current?.focus();
      return;
    }
    latch.current = true;
    keepFocus();
    setBusy(true);
    try {
      onImported(await api.importIbptTable(id, file));
    } catch (e) {
      setError(e);
    } finally {
      latch.current = false;
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Importar tabela CSV"
      description="Baixe a tabela do estado no site do IBPT e envie sem abrir no Excel e sem mudar o nome."
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form method="post" noValidate className="min-w-0 space-y-4" onSubmit={(event) => void submit(event)}>
        <SupplyError error={error} />
        <div className="space-y-2">
          <Label htmlFor={`${fieldId}-file`}>Arquivo da tabela do IBPT</Label>
          <Input
            ref={input}
            id={`${fieldId}-file`}
            type="file"
            accept=".csv"
            disabled={busy}
            aria-invalid={Boolean(fileError)}
            aria-describedby={`${fieldId}-file-help ${fieldId}-file-error`}
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              setFileError("");
              setError(undefined);
            }}
          />
          <p id={`${fieldId}-file-help`} className="text-sm text-muted-foreground">
            Um arquivo .csv, até 5 MB. Só a linha do NBS deste CNPJ é guardada.
          </p>
          <p id={`${fieldId}-file-error`} role={fileError ? "alert" : undefined} className="text-sm text-danger">
            {fileError}
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={!hydrated || busy} loading={busy}>
            Enviar tabela
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancelar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function RateHistory({ data }: { data: C.FiscalIbptState }) {
  const { timezone } = useFiscal();
  return (
    <Block title="Histórico de tabelas">
      {data.history.length ? (
        <Table
          caption="30 cargas mais recentes da tabela do IBPT"
          labels={["Carga", "Fonte", "Versão", "Vigência", "Federal / estadual / municipal", "Encerramento"]}
        >
          {data.history.map((r) => (
            <tr key={r.id}>
              <td className="whitespace-nowrap">
                {dateTime(r.created.at, timezone)}
                <span className="block text-muted-foreground">{author(r.created)}</span>
                {r.id === data.current?.id && <strong className="block">em uso</strong>}
              </td>
              <td>
                {C.FISCAL_IBPT_RATE_SOURCE_LABELS[r.source]}
                {r.reason && <span className="block text-muted-foreground">{r.reason}</span>}
              </td>
              <td className="whitespace-nowrap">
                {r.tableVersion}
                <span className="block text-muted-foreground">
                  NBS {r.serviceCode} · {r.uf}
                </span>
              </td>
              <td className="whitespace-nowrap">{period(r)}</td>
              <td className="whitespace-nowrap">
                {spheres(r)
                  .map(([, value]) => value)
                  .join(" / ")}
              </td>
              <td>
                {r.revoked ? (
                  <>
                    {dateTime(r.revoked.at, timezone)} · {r.revoked.name}
                    <span className="block text-muted-foreground">{r.revoked.reason}</span>
                  </>
                ) : (
                  "—"
                )}
              </td>
            </tr>
          ))}
        </Table>
      ) : (
        <p>Nenhuma tabela carregada ainda.</p>
      )}
    </Block>
  );
}

/** Os percentuais do formulário da configuração: a reserva de quando não há tabela do IBPT vigente. */
function TypedRates({ active, open, onChange }: { active: boolean; open: boolean; onChange: () => void }) {
  const { watch, getFieldState, formState } = useFormContext();
  const errorId = useId();
  const [chosen, setChosen] = useState<boolean | null>(null);
  const group = getFieldState("national.approximateTaxes", formState).error;
  const names = ["federal", "state", "municipal"] as const;
  const failed = Boolean(group || names.some((n) => getFieldState(`national.approximateTaxes.${n}`, formState).error));
  const required = watch("national.environment") !== "disabled";
  // Com erro fica sempre aberto: o "Salvar" leva o foco ao campo.
  const shown = failed || (chosen ?? open);
  return (
    <details open={shown} className="min-w-0 border-t pt-5">
      <summary
        className="cursor-pointer font-semibold"
        onClick={(event) => {
          event.preventDefault();
          setChosen(!shown);
        }}
      >
        Percentuais usados só sem tabela do IBPT vigente
      </summary>
      <div className="space-y-4 pt-4" onChange={onChange}>
        <fieldset
          disabled={formState.isSubmitting}
          aria-describedby={group?.message ? errorId : undefined}
          className="min-w-0 space-y-3"
        >
          <legend className="font-medium">Tributos aproximados (%)</legend>
          {group?.message && (
            <p id={errorId} role="alert" className="text-danger">
              {group.message}
            </p>
          )}
          <div className="grid gap-4 sm:grid-cols-3">
            <Field name="national.approximateTaxes.federal" label="Federal (%)" required={required} />
            <Field name="national.approximateTaxes.state" label="Estadual (%)" required={required} />
            <Field name="national.approximateTaxes.municipal" label="Municipal (%)" required={required} />
          </div>
        </fieldset>
        <p className="text-sm text-muted-foreground">
          Copie da tabela vigente do IBPT para o serviço. Não use percentual inventado.
        </p>
        <Button type="submit" form="fiscal-settings" disabled={formState.isSubmitting}>
          Salvar percentuais digitados
        </Button>
        {active && formState.isDirty && (
          <span className="ml-3 text-sm text-muted-foreground">Alterações não salvas</span>
        )}
      </div>
    </details>
  );
}
