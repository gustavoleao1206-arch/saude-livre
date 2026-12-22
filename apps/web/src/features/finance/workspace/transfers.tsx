"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, Plus } from "lucide-react";
import { useFormContext, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  brazilianMoneySchema,
  Check,
  Field,
  Modal,
  optionsFor,
  Stamp,
  useCommerce,
  useLoad,
} from "@/features/sales/shared";
import { CommerceForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { manualExpenseCategories } from "../category-options";
import { unitToday } from "../shared";
import { useFinanceOptions } from "../title-form";
import { DepositConfirmation, ReverseTransferDialog, TransferAccounts, useTransferLock } from "../transfers";
import { FinanceFrame, FinanceGate } from "./frame";
import {
  AppliedFilters,
  Balance,
  Cell,
  Chip,
  Choice,
  DataTable,
  DateBox,
  Drawer,
  Facts,
  ListFooter,
  Loading,
  Money,
  MoreFilters,
  Panel,
  plural,
  Problem,
  Row,
  shortDate,
  Toolbar,
  type Tone,
} from "./ui";
import { useFinanceUrl, validDate, validId } from "./url";
import { useList } from "./use-list";

const STATUS: Record<C.FinanceTransferStatus, { param: string; label: string; tone: Tone }> = {
  in_transit: { param: "transito", label: "Esperando confirmação", tone: "warning" },
  done: { param: "concluidas", label: "Concluída", tone: "success" },
  reversed: { param: "estornadas", label: "Estornada", tone: "neutral" },
};
const KIND: Record<C.FinanceTransferKind, { param: string; label: string }> = {
  transfer: { param: "entre-contas", label: "Entre contas" },
  deposit: { param: "deposito", label: "Depósito do cofre" },
};
const cents = C.moneyToCents;
const sumOf = (...values: string[]) => C.centsToMoney(values.reduce((n, v) => n + cents(v), 0n));
const less = (a: string, b: string) => C.centsToMoney(cents(a) - cents(b));

export function TransfersWorkspace() {
  return (
    <FinanceGate title="Transferências">
      <Transfers />
    </FinanceGate>
  );
}
function Transfers() {
  const { finance, canAt } = useCommerce();
  const { params, update } = useFinanceUrl();
  const [creating, setCreating] = useState(false);
  const status = C.FINANCE_TRANSFER_STATUSES.find((s) => STATUS[s].param === params.get("situacao"));
  const kind = C.FINANCE_TRANSFER_KINDS.find((k) => KIND[k].param === params.get("tipo"));
  const accountId = validId(params.get("de-conta"));
  const from = validDate(params.get("de"));
  const to = validDate(params.get("ate"));
  const inverted = !!from && !!to && from > to;
  const list = useList(
    useCallback(
      (cursor?: string) =>
        finance.transfers({
          cursor,
          status,
          kind,
          accountId: accountId ?? undefined,
          from: from ?? undefined,
          to: inverted ? undefined : (to ?? undefined),
          limit: 30,
        }),
      [finance, status, kind, accountId, from, to, inverted],
    ),
  );
  const waiting = useLoad(useCallback(() => finance.transfers({ status: "in_transit", limit: 100 }), [finance]));
  const accounts = useLoad(useCallback(() => finance.accounts({}), [finance]));
  const refresh = () => {
    list.reload();
    waiting.reload();
    accounts.reload();
  };
  // O extrato e a conciliação abrem uma transferência pelo endereço antigo, `#transfer-<id>`.
  useEffect(() => {
    const id = validId(/^#transfer-(.+)$/.exec(window.location.hash)?.[1] ?? null);
    if (!id) return;
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    update({ transferencia: id });
  }, [update]);
  const opened = validId(params.get("transferencia"));
  const usable = accounts.data?.items.filter((a) => a.status === "active" && ["bank", "safe"].includes(a.kind)) ?? [];
  const names = Object.fromEntries((accounts.data?.items ?? []).map((a) => [a.id, a.name]));
  const filters = [
    status && { key: "situacao", label: STATUS[status].label },
    kind && { key: "tipo", label: KIND[kind].label },
    accountId && { key: "de-conta", label: names[accountId] ?? "Conta escolhida" },
    from && { key: "de", label: `Desde ${shortDate(from)}` },
    to && { key: "ate", label: `Até ${shortDate(to)}` },
  ].filter((f): f is { key: string; label: string } => !!f);
  const clear = () => update({ situacao: null, tipo: null, "de-conta": null, de: null, ate: null });
  const stuck = waiting.data?.items ?? [];
  return (
    <FinanceFrame
      title="Transferências"
      every
      description="Entre bancos e cofres do mesmo CNPJ. O sistema registra; quem move o dinheiro é o banco."
      action={
        usable.some((a) => canAt(a.unitId, "finance.write")) && (
          <Button onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" />
            Nova transferência
          </Button>
        )
      }
    >
      <Problem state={accounts} />
      {stuck.length > 0 && status !== "in_transit" && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning-soft px-4 py-3 text-sm">
          <p className="min-w-0">
            <strong className="font-semibold">
              {plural(stuck.length, "depósito espera", "depósitos esperam")} a confirmação do banco:{" "}
              <Money value={sumOf("0.00", ...stuck.map((t) => t.amount))} />.
            </strong>{" "}
            O dinheiro já saiu do cofre e ainda não entrou na conta.
          </p>
          <Button
            variant="outline"
            onClick={() =>
              stuck.length === 1 ? update({ transferencia: stuck[0]!.id }) : update({ situacao: "transito" })
            }
          >
            {stuck.length === 1 ? "Abrir" : "Ver depósitos"}
          </Button>
        </div>
      )}
      <div className="space-y-2">
        <Toolbar>
          <DateBox label="De" value={from ?? ""} onChange={(v) => update({ de: v })} />
          <DateBox label="Até" value={to ?? ""} onChange={(v) => update({ ate: v })} />
          <Choice
            label="Situação"
            value={status ? STATUS[status].param : ""}
            options={[
              ["", "Todas"],
              ...C.FINANCE_TRANSFER_STATUSES.map((s) => [STATUS[s].param, STATUS[s].label] as const),
            ]}
            onChange={(v) => update({ situacao: v })}
          />
          <MoreFilters count={Number(!!kind) + Number(!!accountId)}>
            <Choice
              label="Tipo"
              value={kind ? KIND[kind].param : ""}
              options={[["", "Todos"], ...C.FINANCE_TRANSFER_KINDS.map((k) => [KIND[k].param, KIND[k].label] as const)]}
              onChange={(v) => update({ tipo: v })}
            />
            <Choice
              label="Conta"
              value={accountId ?? ""}
              options={[
                ["", "Todas"],
                ...(accounts.data?.items ?? [])
                  .filter((a) => a.kind !== "transit" && a.kind !== "cash_register")
                  .map((a) => [a.id, a.name] as const),
              ]}
              onChange={(v) => update({ "de-conta": v })}
            />
          </MoreFilters>
        </Toolbar>
        {inverted && (
          <p role="alert" className="text-sm text-danger">
            O fim do período precisa ser igual ou posterior ao início.
          </p>
        )}
        <AppliedFilters
          items={filters.map((f) => ({ ...f, onRemove: () => update({ [f.key]: null }) }))}
          onClear={clear}
        />
      </div>
      <Panel>
        {list.items.length > 0 && (
          <DataTable
            caption="Transferências"
            columns={[
              { label: "Data", kind: "date" },
              { label: "De onde para onde", kind: "main" },
              { label: "Tarifa", kind: "money" },
              { label: "Valor", kind: "money" },
              { label: "Situação", kind: "aux" },
              { label: "Ação", kind: "action" },
            ]}
          >
            {list.items.map((t) => (
              <Row key={t.id} data-open={opened === t.id}>
                <Cell kind="date">{shortDate(t.movedOn)}</Cell>
                <Cell kind="main">
                  <button
                    type="button"
                    onClick={() => update({ transferencia: t.id })}
                    className="text-left font-semibold break-words underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {t.from.name} <span aria-hidden="true">→</span>
                    <span className="sr-only">para</span> {t.to.name}
                  </button>
                  <span className="block text-xs break-words text-muted-foreground">
                    {[KIND[t.kind].label, t.note].filter(Boolean).join(" · ")}
                  </span>
                </Cell>
                <Cell kind="money" label={t.fee ? "Tarifa" : undefined}>
                  {t.fee && <Money value={t.fee.amount} />}
                </Cell>
                <Cell kind="money" lead className="font-semibold">
                  <Money value={t.amount} />
                </Cell>
                <Cell kind="aux">
                  <Chip tone={STATUS[t.status].tone}>{STATUS[t.status].label}</Chip>
                </Cell>
                <Cell kind="action">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-9 px-3"
                    aria-label={`Abrir: ${t.from.name} para ${t.to.name}, ${shortDate(t.movedOn)}`}
                    onClick={() => update({ transferencia: t.id })}
                  >
                    Abrir
                  </Button>
                </Cell>
              </Row>
            ))}
          </DataTable>
        )}
        <ListFooter
          list={list}
          noun={["transferência", "transferências"]}
          filtered={filters.length > 0}
          onClear={clear}
          empty={{
            title: "Nenhuma transferência",
            description: "Registre aqui o dinheiro que mudou de conta ou foi do cofre para o banco.",
          }}
        />
      </Panel>
      {creating && accounts.data && (
        <Modal
          title="Nova transferência"
          description="Registra no sistema o que você fez no banco. Nenhum dinheiro é movido por aqui."
          onClose={() => setCreating(false)}
        >
          <TransferForm
            accounts={usable}
            onDone={(t) => {
              setCreating(false);
              refresh();
              toast.success(
                t.kind === "deposit"
                  ? "Depósito registrado. Confirme quando ele aparecer no banco."
                  : "Transferência registrada.",
              );
            }}
          />
        </Modal>
      )}
      {opened && (
        <TransferDrawer
          key={opened}
          id={opened}
          known={[...list.items, ...stuck].find((t) => t.id === opened)}
          accounts={accounts.data?.items}
          onClose={() => update({ transferencia: null })}
          onChange={refresh}
        />
      )}
    </FinanceFrame>
  );
}

function TransferDrawer({
  id,
  known,
  accounts,
  onClose,
  onChange,
}: {
  id: string;
  known?: C.FinanceTransfer;
  accounts?: readonly C.FinanceAccount[];
  onClose: () => void;
  onChange: () => void;
}) {
  const { finance, canAt, session } = useCommerce();
  const lock = useTransferLock(accounts);
  const [task, setTask] = useState<"confirm" | "reverse" | null>(null);
  // Aberta por um atalho, ela pode estar em outra página da lista: procura da mais nova para a mais antiga.
  const missing = !known;
  const found = useLoad(
    useCallback(async () => {
      if (!missing) return null;
      let cursor: string | undefined;
      for (let page = 0; page < 20; page++) {
        const result = await finance.transfers({ cursor, limit: 100 });
        const hit = result.items.find((t) => t.id === id);
        if (hit) return hit;
        if (!result.nextCursor) break;
        cursor = result.nextCursor;
      }
      return null;
    }, [finance, id, missing]),
  );
  const t = known ?? found.data ?? undefined;
  const unitOf = (accountId: string) => accounts?.find((a) => a.id === accountId)?.unitId ?? null;
  const blocked = t && lock(t);
  const confirmable = t?.status === "in_transit" && t.kind === "deposit" && canAt(unitOf(t.to.id), "finance.write");
  const arrived = t?.receivedAmount ?? null;
  return (
    <Drawer
      title={t ? KIND[t.kind].label : "Transferência"}
      description={
        t ? `Registrada em ${shortDate(t.recorded.at)} por ${t.recorded.name}` : "Procurando a transferência…"
      }
      onClose={onClose}
    >
      <Problem state={found} />
      {!t && found.loading && <Loading rows={2} />}
      {!t && !found.loading && !found.error && (
        <p className="text-sm text-muted-foreground">
          Transferência não encontrada. Ela pode ser de uma unidade a que você não tem acesso.
        </p>
      )}
      {t && (
        <>
          <section className="space-y-3 rounded-xl border bg-card p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <p className="text-2xl font-bold tracking-tight">
                <Money value={t.amount} />
              </p>
              <Chip tone={STATUS[t.status].tone}>{STATUS[t.status].label}</Chip>
            </div>
            <ol className="grid gap-3 text-sm @md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] @md:items-center">
              <Side title="Saiu de" account={t.from} on={t.movedOn} amount={`-${t.amount}`} />
              <ArrowRight className="hidden size-5 text-muted-foreground @md:block" aria-hidden="true" />
              <Side
                title={t.status === "in_transit" ? "Vai entrar em" : "Entrou em"}
                account={t.to}
                on={t.receivedOn}
                amount={arrived ?? t.amount}
                waiting={t.status === "in_transit"}
              />
            </ol>
            {arrived !== null && arrived !== t.amount && t.status !== "reversed" && (
              <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
                Chegou com diferença de <Money value={less(arrived, t.amount)} signed />.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {confirmable && <Button onClick={() => setTask("confirm")}>Confirmar depósito</Button>}
              {t.status !== "reversed" && (
                <Button variant="outline" disabled={!!blocked} onClick={() => setTask("reverse")}>
                  Estornar
                </Button>
              )}
            </div>
            {blocked && t.status !== "reversed" && <p className="text-xs text-muted-foreground">{blocked}</p>}
          </section>
          <Facts
            items={[
              [
                "Tarifa do banco",
                t.fee ? (
                  <>
                    <Money value={t.fee.amount} /> ·{" "}
                    <Link className="text-link underline" href={`/financeiro/titulos/${t.fee.titleId}`}>
                      ver a despesa
                    </Link>
                  </>
                ) : (
                  "Nenhuma"
                ),
              ],
              ["Observação", t.note ?? "Sem observação"],
              t.received && ["Confirmada por", <Stamp key="r" value={t.received} />],
              t.receiveNote ? ["Nota da confirmação", t.receiveNote] : null,
              t.reversed && ["Estornada por", <Stamp key="e" value={t.reversed} />],
              t.reversed && ["Motivo do estorno", t.reversed.reason],
            ]}
          />
          <p className="rounded-lg bg-info-soft px-3 py-2 text-sm">
            As duas pontas ficam ligadas: um estorno desfaz a saída e a entrada juntas. No total das contas, a
            transferência não muda nada além da tarifa.
          </p>
          {task === "confirm" && (
            <Modal title="Confirmar depósito" onClose={() => setTask(null)}>
              <DepositConfirmation
                transfer={t}
                own={t.recorded.userId === session.user.id}
                onSave={async (v) => {
                  await finance.confirmDeposit(t.id, v);
                  setTask(null);
                  onChange();
                  found.reload();
                  toast.success("Depósito confirmado.");
                }}
              />
            </Modal>
          )}
          {task === "reverse" && (
            <ReverseTransferDialog
              transfer={t}
              onClose={() => setTask(null)}
              onDone={() => toast.success("Transferência estornada.")}
              onSettled={() => {
                onChange();
                found.reload();
              }}
            />
          )}
        </>
      )}
    </Drawer>
  );
}
function Side({
  title,
  account,
  on,
  amount,
  waiting = false,
}: {
  title: string;
  account: C.FinanceTransfer["from"];
  on: string | null;
  amount: string;
  waiting?: boolean;
}) {
  return (
    <li className="min-w-0 rounded-lg bg-muted/50 p-3">
      <span className="block text-xs text-muted-foreground">{title}</span>
      <Link className="font-semibold break-words text-link underline" href={`/financeiro/contas?conta=${account.id}`}>
        {account.name}
      </Link>
      <span className="block text-xs text-muted-foreground">
        {waiting ? "ainda não confirmado" : on && shortDate(on)} · <Money value={amount} signed />
      </span>
    </li>
  );
}

const feeInput = z.object({ amount: z.string(), side: z.string(), unitId: z.string(), categoryId: z.string() });
const schema = z
  .object({
    kind: C.FinanceTransferKindSchema,
    fromAccountId: z.string(),
    toAccountId: z.string(),
    amount: brazilianMoneySchema(),
    movedOn: z.string(),
    note: z.string(),
    hasFee: z.boolean(),
    fee: feeInput,
  })
  .transform(({ hasFee, fee, ...rest }, ctx) => {
    if (!hasFee) return contractInput(C.FinanceTransferCreateRequestSchema)({ ...rest, fee: null }, ctx);
    const amount = brazilianMoneySchema().safeParse(fee.amount);
    if (!amount.success) {
      ctx.addIssue({ code: "custom", path: ["fee", "amount"], message: amount.error.issues[0]!.message });
      return z.NEVER;
    }
    return contractInput(C.FinanceTransferCreateRequestSchema)({ ...rest, fee: { ...fee, amount: amount.data } }, ctx);
  });
function TransferForm({
  accounts,
  onDone,
}: {
  accounts: C.FinanceAccount[];
  onDone: (transfer: C.FinanceTransfer) => void;
}) {
  const { finance, timezone, unitId } = useCommerce();
  return (
    <CommerceForm
      schema={schema}
      defaults={{
        kind: "transfer",
        fromAccountId: "",
        toAccountId: "",
        amount: "",
        movedOn: unitToday(timezone),
        note: "",
        hasFee: false,
        fee: { amount: "", side: "from", unitId, categoryId: "" },
      }}
      label="Registrar transferência"
      onSave={async (v) => onDone(await finance.createTransfer(v))}
    >
      <Field
        name="kind"
        label="O que aconteceu"
        options={{ transfer: "Dinheiro mudou de conta", deposit: "Dinheiro do cofre foi depositado no banco" }}
      />
      <TransferAccounts accounts={accounts} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="amount" label="Valor" type="money" />
        <Field name="movedOn" label="Data" type="date" help="Como aparece no extrato do banco." />
      </div>
      <Fee accounts={accounts} />
      <Field name="note" label="Observação" />
      <Effect accounts={accounts} />
    </CommerceForm>
  );
}
function useSides(accounts: readonly C.FinanceAccount[]) {
  const { control } = useFormContext();
  const [kind, fromId, toId, amount, hasFee, fee] = useWatch({
    control,
    name: ["kind", "fromAccountId", "toAccountId", "amount", "hasFee", "fee"],
  }) as [C.FinanceTransferKind, string, string, string, boolean, z.infer<typeof feeInput>];
  const from = accounts.find((a) => a.id === fromId);
  const to = accounts.find((a) => a.id === toId);
  return { kind, from, to, amount, hasFee, fee };
}
/** A tarifa nasce junto, como despesa já paga pela conta do banco. */
function Fee({ accounts }: { accounts: readonly C.FinanceAccount[] }) {
  const { session, canAt } = useCommerce();
  const { from, to, hasFee } = useSides(accounts);
  const options = useFinanceOptions();
  const banks = {
    ...(from?.kind === "bank" ? { from: from.name } : {}),
    ...(to?.kind === "bank" ? { to: to.name } : {}),
  };
  const units = session.units.filter(
    (u) => canAt(u.id, "finance.write") && (!from || u.legalEntityId === from.legalEntityId),
  );
  // Com a conta de outro CNPJ escolhida, a unidade ativa não serve: vale a da conta ou a única que resta.
  const unit = units.find((u) => u.id === from?.unitId) ?? (units.length === 1 ? units[0] : undefined);
  const { setValue, getValues } = useFormContext();
  const only = from && from.kind !== "bank" && to?.kind === "bank" ? "to" : from?.kind === "bank" ? "from" : null;
  useEffect(() => {
    // O cofre não paga tarifa: com um banco só, é ele quem paga.
    if (only && !(getValues("fee.side") in banks)) setValue("fee.side", only);
    const chosen = getValues("fee.unitId");
    if (chosen !== (unit?.id ?? "") && !units.some((u) => u.id === chosen)) setValue("fee.unitId", unit?.id ?? "");
  });
  return (
    <div className="space-y-4">
      <Check name="hasFee" label="O banco cobrou tarifa" />
      {hasFee && (
        <div className="space-y-4 rounded-lg border p-3">
          <Problem state={options} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field name="fee.amount" label="Valor da tarifa" type="money" />
            <Field name="fee.side" label="Quem pagou a tarifa" options={banks} />
            <Field name="fee.unitId" label="Unidade da despesa" options={optionsFor(units)} />
            <Field
              name="fee.categoryId"
              label="Categoria da tarifa"
              options={optionsFor(manualExpenseCategories(options.data?.categories ?? []))}
            />
          </div>
        </div>
      )}
    </div>
  );
}
/** O saldo de cada conta antes e depois, e a soma das duas. */
function Effect({ accounts }: { accounts: readonly C.FinanceAccount[] }) {
  const { kind, from, to, amount, hasFee, fee } = useSides(accounts);
  const value = brazilianMoneySchema().safeParse(amount);
  const feeValue = brazilianMoneySchema().safeParse(fee.amount);
  const result = useMemo(() => {
    if (!from || !to || !value.success || cents(value.data) <= 0n) return null;
    const charge = hasFee && feeValue.success ? feeValue.data : "0.00";
    const out = sumOf(value.data, fee.side === "from" ? charge : "0.00");
    const waits = kind === "deposit";
    const arrives = less(waits ? "0.00" : value.data, fee.side === "to" ? charge : "0.00");
    return { charge, out, arrives, waits };
  }, [from, to, value.success, value.data, hasFee, feeValue.success, feeValue.data, fee.side, kind]);
  if (!from || !to || !result) return null;
  const { charge, out, arrives, waits } = result;
  if (from.balance === null || to.balance === null)
    return (
      <p className="rounded-lg bg-info-soft px-3 py-2 text-sm">
        O saldo de uma das contas é da rede e não aparece para você. A transferência pode ser registrada assim mesmo.
      </p>
    );
  const after = { from: less(from.balance, out), to: sumOf(to.balance, arrives) };
  return (
    <section aria-label="Antes e depois" aria-live="polite" className="space-y-2">
      <h3 className="text-sm font-semibold">Antes e depois, no sistema</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <Balance
          rows={[
            [`${from.name}, hoje`, from.balance],
            [charge !== "0.00" && fee.side === "from" ? "Sai, com a tarifa" : "Sai", `-${out}`],
            ["Fica com", after.from, "total"],
          ]}
        />
        <Balance
          rows={[
            [`${to.name}, hoje`, to.balance],
            [
              waits
                ? "Entra depois da confirmação"
                : fee.side === "to" && charge !== "0.00"
                  ? "Entra, sem a tarifa"
                  : "Entra",
              waits ? value.data! : arrives,
            ],
            [waits ? "Fica com, por enquanto" : "Fica com", after.to, "total"],
          ]}
        />
      </div>
      {after.from.startsWith("-") && (
        <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
          {from.kind === "safe"
            ? "O cofre não tem esse valor: confira antes de registrar."
            : "A conta de origem fica negativa no sistema. Confira se falta registrar alguma entrada."}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        {waits
          ? "Até a confirmação, o valor fica em trânsito e continua somando no total."
          : charge === "0.00"
            ? "A soma das duas contas não muda."
            : "A soma das duas contas diminui só o valor da tarifa."}
      </p>
    </section>
  );
}
