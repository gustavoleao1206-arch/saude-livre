"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ReasonDialog } from "@/features/accounting/reason-dialog";
import { linkClass, monthLabel, shortMonth, signedMoney } from "@/features/accounting/shared";
import {
  AdvanceMonthFilter,
  Filter,
  ResponsiveFinanceTable,
  unitToday,
  validAdvanceMonth,
} from "@/features/finance/shared";
import { Notice, SupplyBadge } from "@/features/purchases/shared";
import { formatDate } from "@/lib/format";
import { AdjustmentDialog, CloseAssessmentDialog, OfficialDialog } from "./assessment-dialogs";
import { AssessmentSplit } from "./assessment-split";
import { dateTime, FiscalPage, formatMoney, LoadState, Result, Section, useFiscal, useLoad } from "./shared";

/** Apuração mensal de CBS e IBS por empresa, com a Matriz e as filiais juntas (ADR-0057 §2). */
export function FiscalAssessmentsPage() {
  return (
    <FiscalPage
      title="Apuração de CBS e IBS"
      description="Os débitos e os créditos do mês, com a Matriz e as filiais juntas"
      permission="fiscal.assessment.read"
      network
    >
      <Assessments />
    </FiscalPage>
  );
}

const STATE_LABELS: Record<C.AssessmentState, string> = {
  test: "Ano de teste",
  running: "Mês em andamento",
  later: "Espera o mês anterior",
  blocked: "Com pendência",
  ready: "Pronta para fechar",
  closed: "Fechada",
};
type Action =
  | { kind: "close" | "adjust" | "official" }
  | { kind: "revoke"; adjustment: C.AssessmentAdjustment }
  | { kind: "reopen"; closing: C.AssessmentClosing };

const capital = (text: string) => `${text[0]!.toUpperCase()}${text.slice(1)}`;
const taxLabel = (tax: C.AssessmentTax) => C.ASSESSMENT_TAX_LABELS[tax];
const nonZero = (value: string) => C.moneyToCents(value) !== 0n;
/** O que diminui o imposto aparece com o sinal de menos. */
const minus = (value: string) => signedMoney(C.centsToMoney(-C.moneyToCents(value)));
const balanceLabel = (value: string) =>
  nonZero(value)
    ? `${formatMoney(value.replace("-", ""))} ${value.startsWith("-") ? "a recuperar" : "a pagar"}`
    : formatMoney("0.00");

function Assessments() {
  const { api, session, timezone } = useFiscal();
  const current = unitToday(timezone).slice(0, 7);
  const [query, setQuery] = useState<C.FiscalAssessmentQuery>({});
  // O mês digitado pode ainda não valer; a consulta só muda quando ele vale.
  const [typed, setTyped] = useState<string>();
  // Os filtros continuam na tela enquanto o outro mês carrega.
  const [known, setKnown] = useState<C.FiscalAssessment>();
  const state = useLoad(
    useCallback(async () => {
      const found = await api.assessment(query);
      setKnown(found);
      return found;
    }, [api, query]),
  );
  // A ação já devolve a apuração nova: a tela não busca de novo.
  const [fresh, setFresh] = useState<C.FiscalAssessment>();
  const [action, setAction] = useState<Action>();
  const [notice, setNotice] = useState({ text: "", key: 0 });
  const [stale, setStale] = useState(false);
  const month = typed ?? known?.month ?? "";
  const open = (next: C.FiscalAssessmentQuery) => {
    setFresh(undefined);
    setNotice({ text: "", key: 0 });
    setStale(false);
    setQuery(next);
  };
  const show = (next: string) => {
    setTyped(next);
    if (validAdvanceMonth(next, current)) open({ ...query, month: next });
  };
  const a = fresh ?? state.data;
  const visible = validAdvanceMonth(month || current, current) ? a : undefined;
  const manage = session.networkPermissions.includes("fiscal.assessment.manage");
  const done = (next: C.FiscalAssessment, text: string) => {
    setFresh(next);
    setAction(undefined);
    setStale(false);
    setNotice({ text, key: Date.now() });
  };
  const changed = () => {
    setFresh(undefined);
    setAction(undefined);
    setStale(true);
    state.reload();
  };
  return (
    <>
      {known && (
        <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {known.companies.length > 1 && (
            <Filter
              label="Empresa"
              value={query.company ?? known.company.root}
              onChange={(company) => open({ ...query, company })}
              options={Object.fromEntries(known.companies.map((c) => [c.root, c.name]))}
            />
          )}
          <AdvanceMonthFilter value={month} current={current} onChange={show} />
        </div>
      )}
      <Result focusKey={notice.key || undefined}>{notice.text}</Result>
      {stale && (
        <div role="alert">
          <Notice>A apuração mudou enquanto você conferia. Veja os valores de agora antes de continuar.</Notice>
        </div>
      )}
      <LoadState state={state} />
      {visible && (
        <>
          <Summary assessment={visible} onClose={manage ? () => setAction({ kind: "close" }) : undefined} />
          <Issues issues={visible.issues} onMonth={show} />
          {visible.entities.length > 1 && <Entities assessment={visible} />}
          {!!visible.titles.length && <Titles titles={visible.titles} />}
          {visible.state !== "test" && (
            <>
              <Adjustments
                assessment={visible}
                onAdd={manage && visible.state !== "closed" ? () => setAction({ kind: "adjust" }) : undefined}
                onRevoke={
                  manage && visible.state !== "closed"
                    ? (adjustment) => setAction({ kind: "revoke", adjustment })
                    : undefined
                }
              />
              <Official assessment={visible} onInform={manage ? () => setAction({ kind: "official" }) : undefined} />
            </>
          )}
          <AssessmentSplit
            key={`${visible.company.root}:${visible.month}`}
            company={visible.company.root}
            month={visible.month}
          />
          <History
            closings={visible.closings}
            onReopen={manage ? (closing) => setAction({ kind: "reopen", closing }) : undefined}
          />
          {action?.kind === "close" && (
            <CloseAssessmentDialog
              assessment={visible}
              onClose={() => setAction(undefined)}
              onStale={changed}
              onDone={(next) =>
                done(
                  next,
                  `${capital(monthLabel(visible.month))}: apuração fechada.${
                    next.titles.some((t) => t.status === "open")
                      ? " As contas a pagar já estão no Financeiro e esperam a aprovação de outra pessoa."
                      : next.titles.length
                        ? " O que já foi pago cobre o imposto do mês."
                        : " Não há imposto a pagar."
                  }`,
                )
              }
            />
          )}
          {action?.kind === "adjust" && (
            <AdjustmentDialog
              assessment={visible}
              onClose={() => setAction(undefined)}
              onStale={changed}
              onDone={(next) => done(next, "Ajuste lançado.")}
            />
          )}
          {action?.kind === "official" && (
            <OfficialDialog
              assessment={visible}
              onClose={() => setAction(undefined)}
              onDone={(next) => done(next, "Valores da Receita gravados.")}
            />
          )}
          {action?.kind === "revoke" && (
            <ReasonDialog
              title="Desfazer o ajuste"
              description={`${taxLabel(action.adjustment.tax)}, ${signedMoney(action.adjustment.amount)}: ele sai da conta e fica no histórico da auditoria.`}
              label="Desfazer o ajuste"
              schema={C.AssessmentAdjustmentRevokeRequestSchema}
              onClose={() => setAction(undefined)}
              onSave={async (reason) =>
                done(await api.revokeAssessmentAdjustment(action.adjustment.id, { reason }), "Ajuste desfeito.")
              }
            />
          )}
          {action?.kind === "reopen" && (
            <ReasonDialog
              title={`Reabrir a apuração de ${monthLabel(action.closing.month)}`}
              description="As contas a pagar ainda não pagas são canceladas, e o mês volta a ser calculado."
              label="Reabrir a apuração"
              schema={C.AssessmentReopenRequestSchema}
              onClose={() => setAction(undefined)}
              onSave={async (reason) => {
                const next = await api.reopenAssessment(action.closing.id, { reason });
                setTyped(next.month);
                done(next, `${capital(monthLabel(next.month))}: apuração reaberta.`);
              }}
            />
          )}
        </>
      )}
    </>
  );
}

function Summary({ assessment: a, onClose }: { assessment: C.FiscalAssessment; onClose?: () => void }) {
  const month = monthLabel(a.month);
  const blocking = a.issues.filter((i) => i.severity === "blocking").length;
  const some = (key: "carriedIn" | "adjustments" | "estimateDueOn") =>
    key === "estimateDueOn" ? a.cbs[key] || a.ibs[key] : nonZero(a.cbs[key]) || nonZero(a.ibs[key]);
  const dates = (key: "dueOn" | "estimateDueOn") =>
    C.ASSESSMENT_TAXES.map((tax) => (
      <td key={tax} className="tabular-nums">
        {a[tax][key] ? formatDate(a[tax][key]) : "—"}
      </td>
    ));
  const values = (of: (f: C.AssessmentTaxFigures) => string) =>
    C.ASSESSMENT_TAXES.map((tax) => (
      <td key={tax} className="tabular-nums">
        {of(a[tax])}
      </td>
    ));
  return (
    <Section title={`${a.company.name}: ${month}`}>
      <SupplyBadge warning={a.state === "blocked"}>{STATE_LABELS[a.state]}</SupplyBadge>
      {a.state === "test" && (
        <p className="text-sm">
          2026 é ano de teste: os valores são para conferência. O recolhimento é dispensado a quem cumpre as obrigações
          do período, e a apuração com fechamento começa em janeiro de 2027.
        </p>
      )}
      {a.state === "running" && (
        <p className="text-sm">O mês ainda não terminou: os valores mudam a cada venda, dose e crédito confirmado.</p>
      )}
      {a.state === "later" && (
        <Notice>Feche antes a apuração de {monthLabel(a.openMonth)}: o saldo dela entra neste mês.</Notice>
      )}
      {a.state === "blocked" && (
        <Notice>{blocking === 1 ? "Uma pendência impede" : `${blocking} pendências impedem`} o fechamento.</Notice>
      )}
      <ResponsiveFinanceTable caption={`CBS e IBS de ${month}`} labels={["No mês", "CBS", "IBS"]}>
        {some("carriedIn") && (
          <tr>
            <td>Saldo a recuperar do mês anterior</td>
            {values((f) => minus(f.carriedIn))}
          </tr>
        )}
        <tr>
          <td>Débitos das vendas e das doses</td>
          {values((f) => signedMoney(f.debits))}
        </tr>
        {some("adjustments") && (
          <tr>
            <td>Ajustes</td>
            {values((f) => signedMoney(f.adjustments))}
          </tr>
        )}
        <tr>
          <td>Créditos confirmados</td>
          {values((f) => minus(f.credits))}
        </tr>
        <tr className="font-semibold">
          <td>{a.state === "test" ? "Seria a pagar" : "A pagar"}</td>
          {values((f) => formatMoney(f.payable))}
        </tr>
        <tr>
          <td>Saldo para o mês seguinte</td>
          {values((f) => formatMoney(f.carriedOut))}
        </tr>
        {some("estimateDueOn") && (
          <tr>
            <td>Estimativa até</td>
            {dates("estimateDueOn")}
          </tr>
        )}
        {a.state !== "test" && (
          <tr>
            <td>Vencimento</td>
            {dates("dueOn")}
          </tr>
        )}
      </ResponsiveFinanceTable>
      {some("estimateDueOn") && (
        <p className="text-sm text-muted-foreground">
          Quem paga o saldo inteiro até a data da estimativa não precisa calcular a estimativa. Por isso a conta a pagar
          nasce com essa data.
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        O CRM prepara a conta; a apuração oficial é a da Receita e do Comitê Gestor. Base legal:{" "}
        {C.FISCAL_ASSESSMENT_LEGAL_BASIS}.
      </p>
      {a.state === "ready" && onClose && <Button onClick={onClose}>Fechar a apuração de {month}</Button>}
    </Section>
  );
}

const HELP: Record<C.AssessmentIssueKey, { text: string; href?: string; link?: string }> = {
  without_rule: {
    text: "Sem a alíquota do dia, o imposto destas vendas fica fora da conta.",
    href: "/fiscal/configuracao",
    link: "Abrir a Configuração fiscal",
  },
  credits_to_reverse: {
    text: "A nota foi cancelada depois que o crédito foi confirmado.",
    href: "/fiscal/creditos",
    link: "Abrir Créditos",
  },
  credits_pending: {
    text: "Só entra na conta o crédito que o Financeiro confirma. O que ficar de fora pode entrar num mês seguinte.",
    href: "/fiscal/creditos",
    link: "Abrir Créditos",
  },
  losses_pending: {
    text: "O crédito do insumo perdido precisa ser estornado ou mantido, com o motivo.",
    href: "/fiscal/creditos",
    link: "Abrir Créditos",
  },
  official_missing: { text: "Compare com a apuração assistida da Receita antes de pagar." },
  official_mismatch: { text: "Confira a tabela dos valores da Receita nesta tela." },
  closed_changed: {
    text: "Um lançamento posterior mudou a conta deste mês. A lei manda corrigir o próprio mês: combine com o contador se a apuração precisa ser reaberta.",
  },
  overpaid: {
    text: "O que foi pago antes da reabertura é maior que o saldo de agora. Combine a devolução com o contador.",
  },
};

function Issues({ issues, onMonth }: { issues: readonly C.AssessmentIssue[]; onMonth: (month: string) => void }) {
  const { session } = useFiscal();
  if (!issues.length) return null;
  const opens = (href: string) =>
    href !== "/fiscal/configuracao" || session.networkPermissions.includes("fiscal.settings.manage");
  return (
    <Section title="Pendências e avisos">
      <ul className="divide-y text-sm">
        {issues.map((issue) => {
          const help = HELP[issue.key];
          return (
            <li key={`${issue.key}:${issue.month ?? ""}`} className="space-y-1 py-3">
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium">{issue.label}</span>
                <SupplyBadge warning={issue.severity === "blocking"}>
                  {issue.severity === "blocking" ? "Impede o fechamento" : "Aviso"}
                </SupplyBadge>
                {issue.count !== null && <span className="tabular-nums">{issue.count}</span>}
                {issue.amount !== null && <span className="tabular-nums">{formatMoney(issue.amount)}</span>}
              </p>
              <p className="text-muted-foreground">{help.text}</p>
              {help.href && opens(help.href) && (
                <Link className={linkClass} href={help.href}>
                  {help.link}
                </Link>
              )}
              {issue.month && (
                <Button variant="outline" size="sm" className="min-h-11" onClick={() => onMonth(issue.month!)}>
                  Ver {monthLabel(issue.month)}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function Entities({ assessment: a }: { assessment: C.FiscalAssessment }) {
  return (
    <Section title="Por CNPJ">
      <p className="text-sm text-muted-foreground">A apuração é uma só por empresa. Aqui está a parte de cada CNPJ.</p>
      <ResponsiveFinanceTable
        caption="Débitos e créditos de cada CNPJ"
        labels={["CNPJ", "Débitos de CBS", "Créditos de CBS", "Débitos de IBS", "Créditos de IBS"]}
      >
        {a.entities.map((e) => (
          <tr key={e.legalEntity.id}>
            <td>
              <span className="font-medium">{e.legalEntity.name}</span>
              <span className="block text-xs text-muted-foreground">
                {e.legalEntity.branch === "matriz" ? "Matriz" : "Filial"} · {C.formatCnpj(e.legalEntity.cnpj)}
              </span>
            </td>
            <td className="tabular-nums">{signedMoney(e.cbs.debits)}</td>
            <td className="tabular-nums">{signedMoney(e.cbs.credits)}</td>
            <td className="tabular-nums">{signedMoney(e.ibs.debits)}</td>
            <td className="tabular-nums">{signedMoney(e.ibs.credits)}</td>
          </tr>
        ))}
      </ResponsiveFinanceTable>
    </Section>
  );
}

function Titles({ titles }: { titles: readonly C.AssessmentTitle[] }) {
  const { session } = useFiscal();
  const opens = session.networkPermissions.includes("finance.read");
  return (
    <Section title="Contas a pagar desta apuração">
      <ResponsiveFinanceTable
        caption="Contas a pagar desta apuração"
        labels={["Imposto", "Situação", "Vencimento", "Valor"]}
      >
        {titles.map((t) => (
          <tr key={t.id}>
            <td>
              {opens ? (
                <Link className={linkClass} href={`/financeiro/titulos/${t.id}`}>
                  {taxLabel(t.tax)}
                </Link>
              ) : (
                taxLabel(t.tax)
              )}
            </td>
            <td>{C.FINANCE_TITLE_STATUS_LABELS[t.status]}</td>
            <td className="tabular-nums">{t.dueOn ? formatDate(t.dueOn) : "—"}</td>
            <td className="tabular-nums">{formatMoney(t.amount)}</td>
          </tr>
        ))}
      </ResponsiveFinanceTable>
    </Section>
  );
}

function Adjustments({
  assessment: a,
  onAdd,
  onRevoke,
}: {
  assessment: C.FiscalAssessment;
  onAdd?: () => void;
  onRevoke?: (adjustment: C.AssessmentAdjustment) => void;
}) {
  const { timezone } = useFiscal();
  return (
    <Section title="Ajustes">
      <p className="text-sm text-muted-foreground">
        Para o que o CRM não calcula, como uma compensação ou uma correção da Receita.
      </p>
      {a.adjustments.length ? (
        <ul className="divide-y text-sm">
          {a.adjustments.map((item) => (
            <li key={item.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3">
              <div className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
                <p className="font-medium">
                  {taxLabel(item.tax)} <span className="tabular-nums">{signedMoney(item.amount)}</span>
                </p>
                <p>{item.reason}</p>
                <p className="text-muted-foreground">
                  {item.recorded.name}, {dateTime(item.recorded.at, timezone)}
                </p>
              </div>
              {onRevoke && (
                <Button
                  variant="outline"
                  aria-label={`Desfazer o ajuste de ${taxLabel(item.tax)}: ${item.reason}`}
                  onClick={() => onRevoke(item)}
                >
                  Desfazer
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm">Nenhum ajuste neste mês.</p>
      )}
      {onAdd && (
        <Button variant="outline" onClick={onAdd}>
          Lançar ajuste
        </Button>
      )}
    </Section>
  );
}

function Official({ assessment: a, onInform }: { assessment: C.FiscalAssessment; onInform?: () => void }) {
  const { timezone } = useFiscal();
  const { official } = a;
  const rows = C.ASSESSMENT_TAXES.flatMap((tax) => {
    if (!official) return [];
    const line = (label: string, crm: string, theirs: string, format = signedMoney) => ({
      key: `${taxLabel(tax)}: ${label}`,
      crm: format(crm),
      theirs: format(theirs),
      difference: C.centsToMoney(C.moneyToCents(theirs) - C.moneyToCents(crm)),
    });
    // Na apuração da Receita o ajuste que aumenta o imposto vem junto dos débitos.
    const debits = C.centsToMoney(C.moneyToCents(a[tax].debits) + C.moneyToCents(a[tax].adjustments));
    return [
      line("débitos e ajustes", debits, official[tax].debits),
      line("créditos", a[tax].credits, official[tax].credits),
      line("saldo", C.assessmentBalance(a[tax]), official[tax].balance, balanceLabel),
    ];
  });
  return (
    <Section title="Valores da Receita">
      <p className="text-sm text-muted-foreground">
        Copie da apuração assistida, no portal da Receita e do Comitê Gestor. O CRM compara com a conta dele.
      </p>
      {official ? (
        <>
          <ResponsiveFinanceTable
            caption="Comparação com a apuração da Receita"
            labels={["Valor", "No CRM", "Na Receita", "Diferença"]}
          >
            {rows.map((row) => (
              <tr key={row.key}>
                <td>{row.key}</td>
                <td className="tabular-nums">{row.crm}</td>
                <td className="tabular-nums">{row.theirs}</td>
                <td className={nonZero(row.difference) ? "font-medium tabular-nums" : "tabular-nums"}>
                  {signedMoney(row.difference)}
                </td>
              </tr>
            ))}
          </ResponsiveFinanceTable>
          <p className="text-sm text-muted-foreground">
            Informado por {official.informed.name}, {dateTime(official.informed.at, timezone)}.
          </p>
        </>
      ) : (
        <p className="text-sm">Ainda não informados para {shortMonth(a.month)}.</p>
      )}
      {onInform && (
        <Button variant="outline" onClick={onInform}>
          {official ? "Atualizar os valores" : "Informar os valores"}
        </Button>
      )}
    </Section>
  );
}

function History({
  closings,
  onReopen,
}: {
  closings: readonly C.AssessmentClosing[];
  onReopen?: (closing: C.AssessmentClosing) => void;
}) {
  const { timezone } = useFiscal();
  const labels = new Map(C.ASSESSMENT_ISSUES.map((i) => [i.key, i.label]));
  return (
    <Section title="Apurações fechadas">
      {!closings.length && <p className="text-sm text-muted-foreground">Nenhuma apuração fechada ainda.</p>}
      <ul className="divide-y text-sm">
        {closings.map((c) => (
          <li key={c.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3">
            <div className="min-w-0 flex-1 basis-64 space-y-1">
              <p className="font-medium">
                {capital(monthLabel(c.month))} {c.reopened && <SupplyBadge warning>Reaberta</SupplyBadge>}
              </p>
              <p className="tabular-nums">
                {C.ASSESSMENT_TAXES.map((tax) => `${taxLabel(tax)}: ${balanceLabel(C.assessmentBalance(c[tax]))}`).join(
                  " · ",
                )}
              </p>
              <p className="text-muted-foreground">
                {c.closed.name}, {dateTime(c.closed.at, timezone)}
              </p>
              {!!c.warnings.length && (
                <p className="text-muted-foreground">
                  Fechada com avisos: {c.warnings.map((key) => labels.get(key)).join(", ")}
                </p>
              )}
              {c.note && <p>{c.note}</p>}
              {c.reopened && (
                <p>
                  Reaberta por {c.reopened.name}, {dateTime(c.reopened.at, timezone)}: {c.reopened.reason}
                </p>
              )}
            </div>
            {c.canReopen && onReopen && (
              <Button variant="outline" aria-label={`Reabrir ${monthLabel(c.month)}`} onClick={() => onReopen(c)}>
                Reabrir
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}
