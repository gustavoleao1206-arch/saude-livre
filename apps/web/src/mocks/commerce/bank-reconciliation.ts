import * as C from "@sl/contracts";
import type { FinanceData } from "@/features/finance/data";
import { ProblemError } from "@/lib/api/problem";
import { openedOn, receiveDeposit, recordSettlement, recordTransfer } from "./settlements";
import {
  atomic,
  authorize,
  balance,
  cents,
  clone,
  day,
  fail,
  find,
  getCommerceStore,
  id,
  money,
  page,
  parse,
  reversedMovement,
  stamp,
  type BankStore,
  type Movement,
  type Title,
} from "./store";
import { recordSettledTitle, settledCents, titleView } from "./titles";

/*
 * Conciliação bancária e de cartões na API fictícia (ADR-0059). As regras são as da API: o mesmo leitor do extrato, o mesmo
 * casamento automático (`matchBankLines`) e as mesmas recusas. O dia do banco vale para a baixa, o depósito e a transferência.
 */
export type BankReconciliationOperations = Pick<
  FinanceData,
  | "bankAccounts"
  | "bankStatements"
  | "uploadBankStatement"
  | "bankLines"
  | "bankLineOptions"
  | "bankMovements"
  | "bankSuggestions"
  | "reconcileBank"
  | "bankReconciliation"
  | "undoBankReconciliation"
  | "cardReceivables"
  | "missingDocuments"
>;
type Line = BankStore["lines"][number];
type Resolution = C.BankReconciliationCreateInput["items"][number]["resolution"];
type CardGroup = { key: string; acquirer: { id: string; name: string }; dueOn: string; open: bigint; titles: Title[] };
/** Acima do limite da baixa, o repasse vem sem as parcelas. */
const fits = (group: CardGroup) => group.titles.length <= C.MAX_SETTLEMENT_LINES;

const DAY_MS = 86_400_000;
const shift = (on: string, by: number) =>
  new Date(Date.parse(`${on}T00:00:00Z`) + by * DAY_MS).toISOString().slice(0, 10);
const abs = (v: bigint) => (v < 0n ? -v : v);
const distance = (a: string, b: string) => Math.abs(C.daysBetween(a, b));
const brDay = (on: string) => on.split("-").reverse().join("/");
const sumCents = <T>(rows: readonly T[], of: (row: T) => bigint) => rows.reduce((total, row) => total + of(row), 0n);
const isCard = (t: Title) => t.origin === "card" || t.origin === "acquirer_debit";
const percent = (part: bigint, total: bigint) => {
  const value = ((abs(part) * 1_000_000n) / total + 50n) / 100n;
  return part < 0n && value > 0n ? `-${money(value)}` : money(value);
};
/** Só para reconhecer o mesmo arquivo: a API guarda o SHA-256. */
const contentKey = (bytes: Uint8Array) =>
  `${bytes.length}:${bytes.reduce((hash, b) => Math.imul(hash ^ b, 16777619) >>> 0, 2166136261)}`;

export function createBankReconciliationMock(s: C.SessionContext): BankReconciliationOperations {
  const db = () => getCommerceStore(s);
  const network = (p: C.PermissionCode) => s.networkPermissions.includes(p);
  const inUnit = (unitId: string | null, p: C.PermissionCode) =>
    network(p) || (!!unitId && unitId === s.activeUnitId && s.permissions.includes(p));
  const readable = (a: C.FinanceAccount) => a.kind === "bank" && inUnit(a.unitId, "finance.read");
  const writes = (a: C.FinanceAccount) => inUnit(a.unitId, "finance.write");
  const today = () => day(s);
  const accountOf = (key: string, mode: "read" | "write" = "read") => {
    const account = db().accounts.find((a) => a.id === key && readable(a)) ?? fail("resource.not_found");
    if (mode === "write" && !writes(account)) fail("access.forbidden");
    return account;
  };

  // ---------------------------------------------------------------- os dois lados
  const opening = (accountId: string) => openedOn(db(), s, accountId);
  const dateOf = (m: Movement) => m.businessDate ?? day(s, m.unitId ?? s.activeUnitId!, m.at);
  const active = () => db().bank.reconciliations.filter((r) => !r.undone);
  const reconciliationOf = (line: Line) => active().find((r) => r.lines.some((l) => l.id === line.id));
  const beforeOpening = (line: Line) => {
    const opened = opening(line.accountId);
    return opened !== null && line.postedOn <= opened;
  };
  const statusOf = (line: Line): C.BankLineStatus => {
    const found = reconciliationOf(line);
    if (found) return found.kind === "ignored" ? "ignored" : "reconciled";
    return beforeOpening(line) ? "ignored" : "pending";
  };
  const core = ({ id, postedOn, amount, memo, reference }: Line) => ({ id, postedOn, amount, memo, reference });
  const lineView = (line: Line): C.BankStatementLine => {
    const found = reconciliationOf(line);
    return {
      ...core(line),
      accountId: line.accountId,
      status: statusOf(line),
      reconciliation: found
        ? {
            id: found.id,
            kind: found.kind,
            ignoreReason: found.ignoreReason,
            note: found.note,
            created: found.created,
          }
        : null,
    };
  };
  const linesOf = (accountId: string) =>
    db()
      .bank.lines.filter((l) => l.accountId === accountId)
      .sort((a, b) => b.postedOn.localeCompare(a.postedOn) || b.id.localeCompare(a.id));
  /** Os lançamentos da conta que o banco também mostra, pelo que sobrou depois dos estornos. */
  const movementsOf = (accountId: string) => {
    const rows = db().movements.filter((m) => m.accountId === accountId && m.kind !== "opening");
    return rows
      .filter((m) => m.kind !== "reversal" && m.kind !== "settlement_reversal")
      .map((m) => ({
        row: m,
        net:
          cents(m.amount) +
          sumCents(
            rows.filter((r) => reversedMovement(db(), r) === m.id),
            (r) => cents(r.amount),
          ),
      }))
      .filter((m) => m.net !== 0n);
  };
  const freeMovements = (accountId: string) =>
    movementsOf(accountId).filter((m) => !active().some((r) => r.movements.some((x) => x.id === m.row.id)));
  const movementView = ({ row, net }: { row: Movement; net: bigint }): C.BankReconciliationMovement => {
    const batch = db().batches.find((b) => b.id === row.refId);
    const transfer = db().financeTransfers.find((t) => t.id === row.refId);
    const label = C.FINANCE_MOVEMENT_KIND_LABELS[row.kind];
    const first = batch?.lines[0];
    const other = transfer && (transfer.from.id === row.accountId ? transfer.to : transfer.from);
    return {
      id: row.id,
      kind: row.kind,
      businessDate: dateOf(row),
      amount: money(net),
      description: first
        ? batch.lines.length === 1
          ? first.titleDescription
          : `Baixa de ${batch.lines.length} contas · ${titleView(db(), s, find(db().titles, first.titleId)).counterparty.name}`
        : other
          ? `${label} · ${other.name}`
          : label,
      settlementBatchId: batch?.id ?? null,
      transferId: transfer?.id ?? null,
    };
  };
  const importsOf = (accountId: string) => db().bank.imports.filter((i) => i.accountId === accountId);
  const covered = (accountId: string, on: string) =>
    importsOf(accountId).some((i) => on >= i.periodStart && on <= i.periodEnd);
  const importView = (key: string): C.BankStatementImport => {
    const row = find(db().bank.imports, key);
    const opened = opening(row.accountId);
    return parse(C.BankStatementImportSchema, {
      ...row,
      beforeOpening: db().bank.lines.filter((l) => l.importId === key && opened !== null && l.postedOn <= opened)
        .length,
      balance: network("finance.read") ? row.balance : null,
    });
  };

  // ---------------------------------------------------------------- contas e saldo
  const balanceOf = (account: C.FinanceAccount): C.BankBalanceCheck | null => {
    if (!network("finance.read")) return null;
    const opened = opening(account.id);
    const known = importsOf(account.id)
      .filter(
        ({ balance: b, periodStart, periodEnd }) =>
          b && b.on >= periodStart && b.on <= periodEnd && (!opened || b.on >= opened),
      )
      .sort((a, b) => a.balance!.on.localeCompare(b.balance!.on))
      .at(-1)?.balance;
    if (!known) return null;
    const until = linesOf(account.id).filter((l) => l.postedOn <= known.on);
    const total = (keep: (l: Line) => boolean) => sumCents(until.filter(keep), (l) => cents(l.amount));
    // Cada estorno conta no dia dele, junto do lançamento que desfaz.
    const parts = db()
      .movements.filter((m) => m.accountId === account.id && dateOf(m) <= known.on)
      .map((m) => ({ key: reversedMovement(db(), m) ?? m.id, kind: m.kind, value: cents(m.amount) }));
    const matched = (key: string) => active().some((r) => r.movements.some((m) => m.id === key));
    const crm = sumCents(parts, (p) => p.value);
    const bankParts = parts.filter((p) => p.kind !== "opening");
    const alone = sumCents(
      bankParts.filter((p) => !matched(p.key)),
      (p) => p.value,
    );
    const pending = total((l) => statusOf(l) === "pending");
    const ignored = total((l) => statusOf(l) === "ignored" && !beforeOpening(l));
    const otherDates =
      total((l) => statusOf(l) === "reconciled") -
      sumCents(
        bankParts.filter((p) => matched(p.key)),
        (p) => p.value,
      );
    const difference = cents(known.amount) - crm;
    return {
      on: known.on,
      bank: known.amount,
      crm: money(crm),
      difference: money(difference),
      pendingLines: money(pending),
      ignoredLines: money(ignored),
      missingInBank: money(-alone),
      otherDates: money(otherDates),
      unexplained: money(difference - pending - ignored + alone - otherDates),
    };
  };
  const accountView = (a: C.FinanceAccount): C.BankReconciliationAccount => {
    const pending = linesOf(a.id).filter((l) => statusOf(l) === "pending");
    const alone = freeMovements(a.id).filter((m) => covered(a.id, dateOf(m.row)));
    const imports = importsOf(a.id);
    const periods = imports.map((i) => ({ from: i.periodStart, to: i.periodEnd }));
    const side = (sign: 1n | -1n) =>
      money(
        sumCents(
          pending.map((l) => cents(l.amount) * sign).filter((v) => v > 0n),
          (v) => v,
        ),
      );
    return {
      id: a.id,
      name: a.name,
      legalEntity: { id: a.legalEntityId, name: a.legalEntityName },
      unit: a.unitId ? { id: a.unitId, name: a.unitName ?? "" } : null,
      bankCode: a.bankCode,
      branch: a.branch,
      accountNumber: a.accountNumber,
      status: a.status,
      openedOn: opening(a.id),
      canWrite: writes(a),
      pending: { count: pending.length, inflow: side(1n), outflow: side(-1n) },
      missingInBank: { count: alone.length, total: money(sumCents(alone, (m) => m.net)) },
      lastImport: imports.at(-1)?.imported ?? null,
      coverage: periods.length
        ? {
            from: periods.map((p) => p.from).sort()[0]!,
            to: periods
              .map((p) => p.to)
              .sort()
              .at(-1)!,
            gaps: C.statementGaps(periods),
          }
        : null,
      balance: balanceOf(a),
    };
  };

  // ---------------------------------------------------------------- o que pode ser o par
  const signedOpen = (t: Title) =>
    (cents(t.net) - settledCents(db(), t) - cents(t.meta?.writtenOff?.amount ?? "0")) *
    (t.direction === "payable" ? -1n : 1n);
  const openTitles = (account: C.FinanceAccount) =>
    db().titles.filter((t) => {
      const view = titleView(db(), s, t);
      return (
        view.legalEntityId === account.legalEntityId &&
        inUnit(t.unitId, "finance.write") &&
        (!account.unitId || t.unitId === account.unitId) &&
        ["open", "approved", "partially_settled"].includes(t.status) &&
        !view.approvalRequired &&
        signedOpen(t) !== 0n
      );
    });
  const dueOf = (t: Title) => t.dueOn ?? titleView(db(), s, t).issuedOn;
  const titleOption = (t: Title): C.BankTitleOption => {
    const view = titleView(db(), s, t);
    return {
      id: t.id,
      origin: t.origin,
      description: view.description,
      counterparty: view.counterparty.name,
      counterpartyId: ["company", "supplier", "acquirer"].includes(view.counterparty.kind)
        ? view.counterparty.id
        : null,
      unitName: view.unitName,
      issuedOn: view.issuedOn,
      dueOn: t.dueOn,
      open: money(signedOpen(t)),
      withholdings: t.direction === "payable" ? (view.withholdings?.items ?? []) : [],
    };
  };
  const cardGroups = (account: C.FinanceAccount, from: string, to: string): CardGroup[] => {
    const groups = new Map<string, CardGroup>();
    for (const t of openTitles(account).filter((t) => t.origin === "card")) {
      const { counterparty } = titleView(db(), s, t);
      const dueOn = dueOf(t);
      if (!counterparty.id || dueOn < from || dueOn > to) continue;
      const key = `${counterparty.id}|${dueOn}`;
      const group = groups.get(key) ?? {
        key,
        acquirer: { id: counterparty.id, name: counterparty.name },
        dueOn,
        open: 0n,
        titles: [],
      };
      groups.set(key, { ...group, open: group.open + signedOpen(t), titles: [...group.titles, t] });
    }
    return [...groups.values()];
  };
  /** O vendido na proporção do que falta receber; a taxa é a diferença para o líquido. */
  const cardAmounts = (titles: readonly CardGroup["titles"][number][], open: bigint) => {
    const gross = titles.reduce((sum, t) => sum + (signedOpen(t) * cents(t.gross)) / (cents(t.net) || 1n), 0n);
    return { gross: C.centsToMoney(gross), fee: C.centsToMoney(gross - open), net: C.centsToMoney(open) };
  };
  /** Os débitos em aberto das adquirentes: elas descontam de um repasse qualquer. */
  const cardDebits = (account: C.FinanceAccount): C.BankCardDebit[] =>
    openTitles(account)
      .filter((t) => t.origin === "acquirer_debit")
      .flatMap((t) => {
        const { id: acquirerId } = titleView(db(), s, t).counterparty;
        return acquirerId ? [{ ...titleOption(t), acquirerId }] : [];
      })
      .sort((a, b) => b.issuedOn.localeCompare(a.issuedOn));
  const deposits = (accountId: string) =>
    db().financeTransfers.filter((t) => t.kind === "deposit" && t.status === "in_transit" && t.to.id === accountId);
  /** A baixa de tudo o que falta, com as retenções previstas. */
  const settle = (titles: C.BankTitleOption[]): Extract<C.BankSuggestion["resolution"], { kind: "settlement" }> => ({
    kind: "settlement",
    titles: titles.map((t) => ({
      titleId: t.id,
      principal: money(abs(cents(t.open))),
      interest: "0.00",
      fine: "0.00",
      discount: "0.00",
      withheld: money(C.withholdingsCents(t.withholdings)),
      withholdings: t.withholdings,
    })),
    adjustment: null,
  });

  // ---------------------------------------------------------------- conciliar
  /** Registra o que ainda não existe no CRM, com a data e a conta do banco, e devolve os lançamentos a ligar. */
  const movementsFor = (account: C.FinanceAccount, line: Line, r: Resolution): string[] => {
    if (r.kind === "match") return r.movementIds;
    if (r.kind === "ignored" || r.kind === "offset") return [];
    const value = cents(line.amount);
    const amount = money(abs(value));
    const opened = opening(account.id);
    if (opened && line.postedOn < opened)
      fail(
        "finance.invalid_transition",
        undefined,
        `O lançamento é anterior ao saldo inicial da conta (${brDay(opened)}): esse dinheiro já está no saldo.`,
      );
    const recorded = (refId: string) =>
      db()
        .movements.filter((m) => m.accountId === account.id && m.refId === refId && m.kind !== "reversal")
        .map((m) => m.id);
    if (r.kind === "settlement")
      return recorded(
        recordSettlement(s, {
          accountId: account.id,
          settledOn: line.postedOn,
          lines: r.titles,
          adjustment: r.adjustment,
          reference: line.reference,
        }).id,
      );
    if (r.kind === "entry") {
      const { unitId, categoryId, counterparty, description, documentNumber, competence } = r;
      const title = recordSettledTitle(
        s,
        {
          unitId,
          categoryId,
          counterparty,
          description,
          documentNumber,
          competence,
          amount,
          accountId: account.id,
          settledOn: line.postedOn,
        },
        value > 0n ? "receivable" : "payable",
      );
      return recorded(title.settlements[0]!.batchId);
    }
    if (r.kind === "deposit") {
      if (!db().financeTransfers.some((t) => t.id === r.transferId && t.kind === "deposit" && t.to.id === account.id))
        fail("validation_failed", "transferId", "Selecione um depósito a caminho desta conta");
      if (value < 0n) fail("finance.reconciliation_mismatch");
      return recorded(
        receiveDeposit(s, r.transferId, { receivedAmount: amount, note: r.note, receivedOn: line.postedOn }).id,
      );
    }
    return recorded(
      recordTransfer(s, {
        kind: "transfer",
        fromAccountId: value > 0n ? r.accountId : account.id,
        toAccountId: value > 0n ? account.id : r.accountId,
        amount,
        note: r.note,
        movedOn: line.postedOn,
      }).id,
    );
  };
  const reconcileOne = (account: C.FinanceAccount, lines: Line[], r: Resolution): C.BankReconciliation => {
    if (lines.some(reconciliationOf)) fail("finance.bank_line_reconciled");
    const ids = movementsFor(account, lines[0]!, r);
    const total = sumCents(lines, (l) => cents(l.amount));
    const movements = ids.map(
      (key) => movementsOf(account.id).find((m) => m.row.id === key) ?? fail("resource.not_found"),
    );
    if (active().some((x) => x.movements.some((m) => ids.includes(m.id)))) fail("finance.movement_reconciled");
    const crm = r.kind === "ignored" ? total : sumCents(movements, (m) => m.net);
    if (total !== crm) fail("finance.reconciliation_mismatch");
    const created: C.BankReconciliation = {
      id: id(),
      accountId: account.id,
      kind: r.kind,
      ignoreReason: r.kind === "ignored" ? r.reason : null,
      note: r.kind === "ignored" ? r.note : null,
      lines: lines.map(core),
      movements: movements.map(movementView),
      created: stamp(s),
      undone: null,
    };
    db().bank.reconciliations.push(created);
    return created;
  };
  /** O erro de um item volta com a posição dele, para a tela mostrar no lugar certo. */
  const at = (error: unknown, index: number): unknown => {
    if (!(error instanceof ProblemError)) return error;
    const prefix = `items.${index}`;
    const inner = (path: string) =>
      path === "fromAccountId" || path === "toAccountId"
        ? "resolution.accountId"
        : `resolution.${path.replace(/^lines(?=\.|$)/, "titles")}`;
    const { errors, detail, title } = error.problem;
    return new ProblemError({
      ...error.problem,
      errors: errors?.length
        ? errors.map((e) => ({ ...e, path: `${prefix}.${inner(e.path)}` }))
        : [{ path: prefix, message: detail ?? title }],
    });
  };

  return {
    async bankAccounts() {
      await authorize(s, "finance.read");
      return parse(C.BankReconciliationAccountListSchema, {
        items: db()
          .accounts.filter(readable)
          .sort((a, b) => a.status.localeCompare(b.status) || a.name.localeCompare(b.name, "pt-BR"))
          .map(accountView),
      });
    },
    async bankStatements(input) {
      await authorize(s, "finance.read");
      const q = parse(C.BankStatementListQuerySchema, input);
      accountOf(q.accountId);
      return page(
        importsOf(q.accountId)
          .slice()
          .reverse()
          .map((i) => importView(i.id)),
        q,
      );
    },
    async uploadBankStatement(accountId, file) {
      await authorize(s, "finance.write");
      const refused = (detail: string) => fail("finance.bank_statement_invalid", undefined, detail);
      const account = accountOf(accountId, "write");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const read = C.readBankStatement(bytes);
      if (!read.ok) return refused(C.BANK_STATEMENT_FILE_PROBLEM_LABELS[read.problem]);
      if (!account.bankCode || !account.accountNumber)
        fail(
          "finance.bank_statement_other_account",
          undefined,
          "Complete o banco, a agência e o número desta conta em Contas antes de enviar o extrato.",
        );
      const problems = read.statements.map((statement) => C.bankStatementMismatch(statement, account));
      const ours = read.statements.filter((_, i) => problems[i] === null);
      if (!ours.length)
        fail(
          "finance.bank_statement_other_account",
          undefined,
          problems.includes("account")
            ? "A agência ou o número da conta no arquivo é diferente do cadastro."
            : "O arquivo é de outro banco.",
        );
      const statement = C.joinBankStatements(ours);
      if (!statement) return refused(C.BANK_STATEMENT_GAP_MESSAGE);
      return atomic(db(), () => {
        const content = contentKey(bytes);
        const same = importsOf(accountId).find((i) => i.content === content);
        if (same) return { ...importView(same.id), created: false };
        const { periodStart, periodEnd: end, balance, lines: all } = statement;
        if (periodStart > today()) return refused("O período do extrato ainda não começou.");
        const periodEnd = end > today() ? today() : end;
        const lines = all.filter((l) => l.postedOn <= today());
        const known = db()
          .bank.lines.filter((l) => l.accountId === accountId && l.postedOn >= periodStart && l.postedOn <= periodEnd)
          .map((l) => ({ ...l, cents: cents(l.amount) }));
        const added = C.newBankLines(known, lines);
        const importId = id();
        db().bank.imports.push({
          id: importId,
          accountId,
          periodStart,
          periodEnd,
          lines: lines.length,
          added: added.length,
          balance: balance ? { amount: money(balance.cents), on: balance.on } : null,
          imported: stamp(s),
          content,
        });
        for (const position of added) {
          const { postedOn, fitId, memo, reference, cents: value } = lines[position]!;
          db().bank.lines.push({
            id: id(),
            importId,
            accountId,
            postedOn,
            amount: money(value),
            fitId,
            memo,
            reference,
          });
        }
        return parse(C.BankStatementUploadedSchema, { ...importView(importId), created: true });
      });
    },
    async bankLines(input) {
      await authorize(s, "finance.read");
      const q = parse(C.BankStatementLineListQuerySchema, input);
      accountOf(q.accountId);
      return page(
        linesOf(q.accountId)
          .filter(
            (l) =>
              (!q.status || statusOf(l) === q.status) &&
              (!q.from || l.postedOn >= q.from) &&
              (!q.to || l.postedOn <= q.to) &&
              (!q.amount || abs(cents(l.amount)) === cents(q.amount)),
          )
          .map(lineView),
        q,
      );
    },
    async bankMovements(input) {
      await authorize(s, "finance.read");
      const q = parse(C.BankPendingMovementListQuerySchema, input);
      accountOf(q.accountId);
      return page(
        freeMovements(q.accountId)
          .filter(
            ({ row, net }) =>
              (!q.from || dateOf(row) >= q.from) &&
              (!q.to || dateOf(row) <= q.to) &&
              (!q.amount || abs(net) === cents(q.amount)) &&
              (q.covered === undefined || String(covered(q.accountId, dateOf(row))) === q.covered),
          )
          .sort((a, b) => dateOf(b.row).localeCompare(dateOf(a.row)) || b.row.id.localeCompare(a.row.id))
          .map((m) => ({ ...movementView(m), covered: covered(q.accountId, dateOf(m.row)) })),
        q,
      );
    },
    async bankLineOptions(key) {
      await authorize(s, "finance.write");
      const line = find(db().bank.lines, key);
      const account = accountOf(line.accountId, "write");
      const value = cents(line.amount);
      const incoming = value > 0n;
      const near = <T>(rows: T[], open: (row: T) => bigint, on: (row: T) => string) =>
        rows.sort(
          (a, b) =>
            Number(open(a) !== value) - Number(open(b) !== value) ||
            distance(on(a), line.postedOn) - distance(on(b), line.postedOn),
        );
      const movements = near(
        freeMovements(account.id).filter((m) => m.net > 0n === incoming),
        (m) => m.net,
        (m) => dateOf(m.row),
      );
      const titles = near(
        openTitles(account).filter((t) => !isCard(t) && (t.direction === "receivable") === incoming),
        signedOpen,
        dueOf,
      );
      const cards = incoming
        ? near(
            cardGroups(account, shift(line.postedOn, -45), shift(line.postedOn, 5)),
            (c) => c.open,
            (c) => c.dueOn,
          )
        : [];
      const debits = incoming ? cardDebits(account) : [];
      const waiting = incoming
        ? near(
            deposits(account.id),
            (d) => cents(d.amount),
            (d) => d.movedOn,
          )
        : [];
      const opposites = linesOf(account.id)
        .filter((l) => !reconciliationOf(l) && cents(l.amount) === -value)
        .sort((a, b) => distance(a.postedOn, line.postedOn) - distance(b.postedOn, line.postedOn));
      const cut = <T>(rows: T[]) => rows.slice(0, C.BANK_LINE_OPTIONS_LIMIT);
      return clone(
        parse(C.BankLineOptionsSchema, {
          line: lineView(line),
          movements: cut(movements).map(movementView),
          titles: cut(titles).map(titleOption),
          cards: cut(cards).map((c) => ({
            acquirer: c.acquirer,
            dueOn: c.dueOn,
            open: money(c.open),
            installments: c.titles.length,
            titles: fits(c) ? c.titles.map(titleOption) : [],
          })),
          cardDebits: cut(debits),
          deposits: cut(waiting).map((d) => ({ id: d.id, from: d.from.name, sentOn: d.movedOn, amount: d.amount })),
          opposites: cut(opposites).map(core),
          accounts: db()
            .accounts.filter(
              (a) =>
                a.id !== account.id &&
                a.legalEntityId === account.legalEntityId &&
                a.status === "active" &&
                (incoming ? ["bank"] : ["bank", "safe"]).includes(a.kind) &&
                writes(a),
            )
            .map(({ id, name }) => ({ id, name })),
          truncated: Object.entries({ movements, titles, cards, cardDebits: debits, deposits: waiting, opposites })
            .filter(([, rows]) => rows.length > C.BANK_LINE_OPTIONS_LIMIT)
            .map(([list]) => list),
        }),
      );
    },
    async bankSuggestions(accountId) {
      await authorize(s, "finance.write");
      const account = accountOf(accountId, "write");
      const rows = linesOf(account.id).filter((l) => statusOf(l) === "pending");
      if (!rows.length) return { items: [], total: 0 };
      const lines = rows.map((l) => ({ id: l.id, on: l.postedOn, cents: cents(l.amount) }));
      const first = shift(lines.at(-1)!.on, -10);
      const last = shift(lines[0]!.on, 10);
      const found = new Map<string, Omit<C.BankSuggestion, "line">>();
      const movements = freeMovements(account.id);
      for (const pair of C.matchBankLines(
        lines,
        movements.map((m) => ({
          key: m.row.id,
          on: dateOf(m.row),
          cents: m.net,
          ...C.BANK_MATCH_WINDOWS.movement,
        })),
      )) {
        const view = movementView(movements.find((m) => m.row.id === pair.key)!);
        found.set(pair.lineId, {
          kind: "movement",
          label: view.description,
          on: view.businessDate,
          card: null,
          resolution: { kind: "match", movementIds: [view.id] },
        });
      }
      const candidates: (C.BankMatchCandidate & Omit<C.BankSuggestion, "line">)[] =
        account.status !== "active"
          ? []
          : [
              ...deposits(account.id).map((d) => ({
                key: d.id,
                cents: cents(d.amount),
                ...C.BANK_MATCH_WINDOWS.deposit,
                kind: "deposit" as const,
                label: `Depósito · ${d.from.name}`,
                on: d.movedOn,
                card: null,
                resolution: { kind: "deposit" as const, transferId: d.id, note: null },
              })),
              ...cardGroups(account, first, last)
                .filter(fits)
                .map((c) => ({
                  key: c.key,
                  cents: c.open,
                  ...C.BANK_MATCH_WINDOWS.card,
                  kind: "card" as const,
                  label: `Repasse ${c.acquirer.name} · ${c.titles.length === 1 ? "1 parcela" : `${c.titles.length} parcelas`}`,
                  on: c.dueOn,
                  card: cardAmounts(c.titles, c.open),
                  resolution: settle(c.titles.map(titleOption).map((t) => ({ ...t, withholdings: [] }))),
                })),
              ...openTitles(account)
                .filter((t) => !isCard(t) && dueOf(t) >= first && dueOf(t) <= last)
                .map((t) => {
                  const option = titleOption(t);
                  return {
                    key: t.id,
                    cents: signedOpen(t) + C.withholdingsCents(option.withholdings),
                    ...C.bankTitleMatch(option),
                    kind: "title" as const,
                    label: `${option.description} · ${option.counterparty}`,
                    card: null,
                    resolution: settle([option]),
                  };
                }),
            ];
      for (const pair of C.matchBankLines(
        lines.filter((l) => !found.has(l.id)),
        candidates,
      )) {
        const { kind, label, on, card, resolution } = candidates.find((c) => c.key === pair.key)!;
        found.set(pair.lineId, { kind, label, on, card, resolution });
      }
      const items = rows.flatMap((l) => {
        const suggestion = found.get(l.id);
        return suggestion ? [{ line: core(l), ...suggestion }] : [];
      });
      return clone(
        parse(C.BankSuggestionListSchema, {
          items: items.slice(0, C.MAX_BANK_RECONCILIATION_ITEMS),
          total: items.length,
        }),
      );
    },
    async reconcileBank(input) {
      await authorize(s, "finance.write");
      const v = parse(C.BankReconciliationCreateRequestSchema, input);
      const account = accountOf(v.accountId, "write");
      return atomic(db(), () => ({
        items: v.items.map((item, i) => {
          const lines = item.lineIds.map((key) => {
            const line = find(db().bank.lines, key);
            return line.accountId === account.id ? line : fail("resource.not_found");
          });
          try {
            return reconcileOne(account, lines, item.resolution);
          } catch (error) {
            throw at(error, i);
          }
        }),
      }));
    },
    async bankReconciliation(key) {
      await authorize(s, "finance.read");
      const row = find(db().bank.reconciliations, key);
      accountOf(row.accountId);
      return clone(parse(C.BankReconciliationSchema, row));
    },
    async undoBankReconciliation(key, input) {
      await authorize(s, "finance.write");
      const v = parse(C.BankReconciliationUndoRequestSchema, input);
      return atomic(db(), () => {
        const row = find(db().bank.reconciliations, key);
        accountOf(row.accountId, "write");
        if (row.undone) fail("finance.reconciliation_undone");
        row.undone = { ...stamp(s), reason: v.reason };
        return row;
      });
    },

    // -------------------------------------------------------------- cartões e documentos
    async cardReceivables(input) {
      await authorize(s, "finance.read");
      const q = parse(C.CardReceivablesQuerySchema, input);
      const mine = (t: Title) =>
        inUnit(t.unitId, "finance.read") &&
        (!q.legalEntityId || titleView(db(), s, t).legalEntityId === q.legalEntityId);
      const acquirerOf = (t: Title) => titleView(db(), s, t).counterparty;
      const due = db().titles.filter(
        (t) => t.origin === "card" && t.status !== "cancelled" && t.dueOn?.slice(0, 7) === q.month && mine(t),
      );
      const dueView = (titles: Title[]): C.CardDue => {
        const open = (late: boolean) =>
          money(
            sumCents(
              titles.filter((t) => t.dueOn! < today() === late),
              signedOpen,
            ),
          );
        return {
          titles: titles.length,
          gross: money(sumCents(titles, (t) => cents(t.gross))),
          fee: money(sumCents(titles, (t) => cents(t.gross) - cents(t.net))),
          net: money(sumCents(titles, (t) => cents(t.net))),
          settled: money(sumCents(titles, (t) => settledCents(db(), t))),
          writtenOff: money(sumCents(titles, (t) => cents(t.meta?.writtenOff?.amount ?? "0"))),
          overdue: open(true),
          upcoming: open(false),
        };
      };
      const batches = db()
        .batches.filter((b) => b.direction === "receivable" && b.settledOn.slice(0, 7) === q.month)
        .map((b) => ({
          ...b,
          lines: b.lines
            .filter((l) => !l.reversed)
            .map((l) => ({ ...l, title: find(db().titles, l.titleId) }))
            .filter((l) => isCard(l.title) && mine(l.title)),
        }))
        .filter((b) => b.lines.length);
      const receivedView = (rows: typeof batches): C.CardReceived => {
        const lines = rows.flatMap((b) => b.lines);
        const cards = lines.filter((l) => l.title.origin === "card");
        const gross = sumCents(cards, (l) => (cents(l.principal) * cents(l.title.gross)) / cents(l.title.net));
        const fee = gross - sumCents(cards, (l) => cents(l.principal));
        const adjustments =
          sumCents(cards, (l) => cents(l.amount) - cents(l.principal)) +
          sumCents(rows, (b) => (network("finance.read") ? cents(b.adjustment?.amount ?? "0") : 0n));
        const debits = -sumCents(
          lines.filter((l) => l.title.origin === "acquirer_debit"),
          (l) => cents(l.amount),
        );
        return {
          gross: money(gross),
          fee: money(fee),
          adjustments: money(adjustments),
          debits: money(debits),
          amount: money(gross - fee + adjustments - debits),
          contractedPercent: gross > 0n ? percent(fee, gross) : null,
          effectivePercent: gross > 0n ? percent(fee - adjustments, gross) : null,
        };
      };
      const acquirers = [
        ...new Map(
          [...due, ...batches.flatMap((b) => b.lines.map((l) => l.title))]
            .map(acquirerOf)
            .map((a) => [a.id!, { id: a.id!, name: a.name }]),
        ).values(),
      ].sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
      const days = new Map<string, Title[]>();
      for (const t of due) {
        const key = `${t.dueOn}|${acquirerOf(t).id}`;
        days.set(key, [...(days.get(key) ?? []), t]);
      }
      return parse(C.CardReceivablesReportSchema, {
        month: q.month,
        acquirers: acquirers.map((a) => ({
          ...a,
          due: dueView(due.filter((t) => acquirerOf(t).id === a.id)),
          received: receivedView(batches.filter((b) => acquirerOf(b.lines[0]!.title).id === a.id)),
        })),
        total: { due: dueView(due), received: receivedView(batches) },
        days: [...days]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([, titles]) => {
            const { net, settled } = dueView(titles);
            const open = sumCents(titles, signedOpen);
            const { id, name } = acquirerOf(titles[0]!);
            return {
              dueOn: titles[0]!.dueOn,
              acquirer: { id, name },
              titles: titles.length,
              net,
              settled,
              open: money(open),
              status:
                open === 0n
                  ? "received"
                  : cents(settled) > 0n
                    ? "partial"
                    : titles[0]!.dueOn! < today()
                      ? "overdue"
                      : "upcoming",
            };
          }),
      });
    },
    async missingDocuments(input) {
      await authorize(s, "finance.read");
      const q = parse(C.MissingDocumentQuerySchema, input);
      const taxes = db().categories.find((c) => c.systemKey === "consumption_taxes")?.id;
      const rows = db()
        .titles.filter((t) => inUnit(t.unitId, "finance.read"))
        .map((t) => titleView(db(), s, t))
        .filter(
          (t) =>
            t.direction === "payable" &&
            ["manual", "received_note", "stock_receipt"].includes(t.origin) &&
            !["to_review", "cancelled"].includes(t.status) &&
            t.competence === q.month &&
            !t.documentNumber &&
            !t.note &&
            (!t.category || t.category.id !== taxes),
        )
        .map((t) => {
          const natural = (t.recurringPayableId ? t.dueOn : null) ?? t.issuedOn;
          return {
            id: t.id,
            titleId: t.id,
            description: t.description,
            counterparty: t.counterparty.name,
            unitName: t.unitName,
            category: t.category?.name ?? null,
            on: natural.slice(0, 7) === t.competence ? natural : `${t.competence}-01`,
            amount: t.amount,
            paid: t.status === "settled",
          };
        })
        .sort((a, b) => a.on.localeCompare(b.on) || a.id.localeCompare(b.id));
      return parse(C.MissingDocumentPageSchema, {
        ...page(rows, q),
        count: rows.length,
        total: money(sumCents(rows, (r) => cents(r.amount))),
      });
    },
  };
}

/** Saldo de uma conta da API fictícia, para os testes conferirem o livro-razão. */
export const bankLedgerBalance = (s: C.SessionContext, accountId: string) =>
  money(balance(getCommerceStore(s), accountId));
