"use client";
import { useFrontDesk, usePdv } from "./rollout";
import Link from "next/link";
import { useCallback, useMemo, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ProblemError } from "@/lib/api/problem";
import {
  CommercePage,
  useCommerce,
  useLoad,
  LoadState,
  Field,
  PersonField,
  Section,
  Notice,
  Modal,
  SupplyError,
  formatMoney,
  moneyInput,
  dateTime,
  brazilianMoneySchema,
  parseBrazilianMoney,
  optionsFor,
  Result,
} from "./shared";
import { CommerceForm, SupplyForm } from "./form-errors";
import { contractInput } from "./validation";
import { createOtherUnitSalesData } from "./other-unit-data";
import { Receipt } from "./receipt";
import { OtherUnitReceive } from "./pdv/other-unit";
export function OtherUnitSalesPage() {
  return (
    <CommercePage title="Receber venda de outra unidade" permission="sales.cash.operate">
      <OtherUnitSales />
    </CommercePage>
  );
}
function OtherUnitSales() {
  const { session, unitId, sales, timezone } = useCommerce();
  const desk = useFrontDesk();
  const pdv = usePdv();
  const data = useMemo(() => createOtherUnitSalesData(session, desk), [session, desk]);
  const [results, setResults] = useState<C.SaleOtherUnitSummary[]>();
  const [selected, setSelected] = useState<C.SaleOtherUnitSummary>();
  const [receipt, setReceipt] = useState<C.SaleReceipt>();
  const [receiptError, setReceiptError] = useState<unknown>();
  const [pendingReceipt, setPendingReceipt] = useState<{ saleId: string; paymentId: string }>();
  const [printing, setPrinting] = useState(false);
  const [message, setMessage] = useState("");
  // (ADR-0063) O saldo é o da hora da consulta: a busca fica guardada só nesta tela, para reler antes de receber.
  const [query, setQuery] = useState<C.SaleOtherUnitQuery>();
  const [readAt, setReadAt] = useState<string>();
  const [refreshing, setRefreshing] = useState(false);
  const [readError, setReadError] = useState<unknown>();
  const [conferring, setConferring] = useState(false);
  async function reread() {
    if (!query) return;
    setReadError(undefined);
    setRefreshing(true);
    try {
      setResults((await data.find(query)).items);
      setReadAt(new Date().toISOString());
    } catch (error) {
      setReadError(error);
    } finally {
      setRefreshing(false);
    }
  }
  function paid(sale: C.Sale, payment?: C.SalePayment) {
    setSelected(undefined);
    setConferring(false);
    setResults((rows) =>
      rows?.map((r) =>
        r.id === sale.id ? { ...r, paid: sale.paidTotal, openBalance: sale.openBalance, version: sale.version } : r,
      ),
    );
    setMessage("Pagamento recebido na unidade ativa do caixa.");
    if (payment) {
      setPendingReceipt({ saleId: sale.id, paymentId: payment.id });
      void print(sale.id, payment.id);
    } else
      setMessage(
        "Pagamento recebido. Não foi possível identificar o recibo; procure a conferência do caixa antes de tentar outro recebimento.",
      );
  }
  async function print(saleId: string, paymentId: string) {
    setPrinting(true);
    setReceiptError(undefined);
    try {
      setReceipt(await sales.printPaymentReceipt(saleId, paymentId));
    } catch (error) {
      setReceiptError(error);
    } finally {
      setPrinting(false);
    }
  }
  return (
    <>
      <Notice>A consulta de vendas de outras unidades do mesmo CNPJ fica registrada na auditoria.</Notice>
      <Section title="Localizar venda">
        <fieldset disabled={conferring} className="min-w-0">
          <SupplyForm
            schema={C.SaleOtherUnitQuerySchema}
            defaults={{ unitId, number: "", personId: "" }}
            label="Buscar venda"
            onSave={async (v) => {
              setResults(undefined);
              setSelected(undefined);
              const result = await data.find(v);
              setResults(result.items);
              setQuery(v);
              setReadAt(new Date().toISOString());
            }}
          >
            <PersonField name="personId" label="Pessoa que paga" />
            <Field name="number" label="Número da venda" type="number" required />
          </SupplyForm>
        </fieldset>
      </Section>
      <Result focusKey={message}>{message}</Result>
      {results?.length === 0 && (
        <p role="status">Nenhuma venda deste número para esta pessoa nas outras unidades do mesmo CNPJ.</p>
      )}
      {results?.map((sale) => (
        <Section key={sale.id} title={`Venda ${sale.number}`}>
          <p>
            Unidade da venda: <strong>{sale.unit.name}</strong>
          </p>
          <ul className="space-y-2">
            {sale.items.map((item, index) => (
              <li key={index} className="break-words">
                {item.itemName} · Quantidade: {item.quantity} · {formatMoney(item.total)}
              </li>
            ))}
          </ul>
          <dl className="grid gap-3 sm:grid-cols-3">
            {[
              ["Total", sale.total],
              ["Pago", sale.paid],
              ["Saldo", sale.openBalance],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-sm text-muted-foreground">{label}</dt>
                <dd className="font-semibold">{formatMoney(value!)}</dd>
              </div>
            ))}
          </dl>
          {C.moneyToCents(sale.openBalance) > 0 ? (
            !(pdv && selected?.id === sale.id) && (
              <Button disabled={conferring} onClick={() => setSelected(sale)}>
                Receber venda {sale.number}
              </Button>
            )
          ) : (
            <p>Venda quitada.</p>
          )}
          {pdv && readAt && (
            <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              Saldo consultado às {dateTime(readAt, timezone).slice(-5)}.
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={refreshing}
                disabled={conferring}
                onClick={() => void reread()}
              >
                Atualizar saldo
              </Button>
            </p>
          )}
          {pdv && selected?.id === sale.id && (conferring || C.moneyToCents(sale.openBalance) > 0n) && (
            <OtherUnitReceive
              sale={sale}
              read={async () => (query ? (await data.find(query)).items : [])}
              onStale={() => void reread()}
              onPaid={paid}
              onClose={() => setSelected(undefined)}
              onPending={setConferring}
            />
          )}
        </Section>
      ))}
      <SupplyError error={readError} />
      <SupplyError error={receiptError} />
      {pendingReceipt && (
        <Button
          variant="outline"
          loading={printing}
          onClick={() => void print(pendingReceipt.saleId, pendingReceipt.paymentId)}
        >
          Imprimir recibo do pagamento
        </Button>
      )}
      {selected && !pdv && (
        <Modal title={`Receber venda ${selected.number}`} onClose={() => setSelected(undefined)}>
          <OtherUnitPaymentForm sale={selected} onPaid={paid} />
        </Modal>
      )}
      {receipt && <Receipt receipt={receipt} onClose={() => setReceipt(undefined)} />}
    </>
  );
}
export function OtherUnitPaymentForm({
  sale,
  onPaid,
}: {
  sale: C.SaleOtherUnitSummary;
  onPaid: (sale: C.Sale, payment?: C.SalePayment) => void;
}) {
  const { sales, cash, unitId, session } = useCommerce();
  const state = useLoad(
    useCallback(
      async () => ({ current: await cash.current({ unitId }), options: await cash.options({ unitId }) }),
      [cash, unitId],
    ),
  );
  const [sessionRequired, setSessionRequired] = useState(false);
  const schema = z
    .object({
      method: C.PaymentMethodSchema,
      amount: brazilianMoneySchema(),
      tendered: z.string().optional(),
      pixE2eId: z.string().optional(),
      bankReference: z.string().optional(),
      acquirerId: z.string().optional(),
      cardBrand: z.string().optional(),
      nsu: z.string().optional(),
      cardMode: z.string().optional(),
      installments: z.number().optional(),
    })
    .transform((v, ctx) => {
      if (v.method === "cash") {
        try {
          return { ...v, tendered: parseBrazilianMoney(v.tendered ?? "") };
        } catch {
          ctx.addIssue({ code: "custom", path: ["tendered"], message: "Informe o valor entregue, em reais." });
          return z.NEVER;
        }
      }
      return { ...v, bankReference: v.bankReference || null };
    })
    .transform(contractInput(C.SalePaymentCreateRequestSchema))
    .superRefine((v, ctx) => {
      if (C.moneyToCents(v.amount) > C.moneyToCents(sale.openBalance))
        ctx.addIssue({ code: "custom", path: ["amount"], message: "O valor a receber não pode ultrapassar o saldo" });
    });
  return (
    <>
      <LoadState state={state} />
      {(sessionRequired || (state.data && state.data.current.session?.status !== "open")) && (
        <Notice>
          É necessário um caixa aberto da sua pessoa para receber.{" "}
          <Link className="underline" href="/caixa">
            Abrir caixa
          </Link>
        </Notice>
      )}
      {state.data?.current.session?.dayOver && (
        <Notice>A sessão é de outro dia. Faça a sangria e o fechamento antes de receber.</Notice>
      )}
      {state.data?.current.session?.status === "open" && !state.data.current.session.dayOver && (
        <CommerceForm
          schema={schema}
          defaults={{
            method: "cash",
            amount: moneyInput(sale.openBalance),
            tendered: moneyInput(sale.openBalance),
            pixE2eId: "",
            bankReference: "",
            acquirerId: "",
            cardBrand: "visa",
            nsu: "",
            cardMode: "credit",
            installments: 1,
          }}
          label="Confirmar recebimento"
          onSave={async (v) => {
            setSessionRequired(false);
            let result: C.Sale;
            try {
              result = await sales.pay(sale.id, sale.version ? { ...v, saleVersion: sale.version } : v);
            } catch (error) {
              if (error instanceof ProblemError && error.code === "cash.session_required") setSessionRequired(true);
              throw error;
            }
            const payment = result.payments
              .filter(
                (p) =>
                  p.unitId === unitId &&
                  p.sessionId === state.data?.current.session?.id &&
                  p.received.userId === session.user.id &&
                  !p.corrected,
              )
              .sort((a, b) => b.received.at.localeCompare(a.received.at) || b.receiptNumber - a.receiptNumber)[0];
            onPaid(result, payment);
          }}
        >
          <p>Unidade do caixa: {session.units.find((u) => u.id === unitId)?.name}</p>
          <p>
            Saldo em aberto: <strong>{formatMoney(sale.openBalance)}</strong>
          </p>
          <Field name="method" label="Forma de pagamento" options={C.PAYMENT_METHOD_LABELS} />
          <Field name="amount" label="Valor a receber" type="money" />
          <OtherPaymentFields options={state.data.options} />
        </CommerceForm>
      )}
    </>
  );
}

function OtherPaymentFields({ options }: { options: C.CashOptions }) {
  const { control } = useFormContext();
  const method = useWatch({ control, name: "method" });
  const amount = useWatch({ control, name: "amount" });
  const tendered = useWatch({ control, name: "tendered" });
  let change: string | null = null;
  try {
    const a = C.moneyToCents(parseBrazilianMoney(amount)),
      t = C.moneyToCents(parseBrazilianMoney(tendered));
    if (t >= a) change = C.centsToMoney(t - a);
  } catch {
    /* Validation belongs to the submitted field. */
  }
  return (
    <>
      {method === "cash" && (
        <>
          <Field name="tendered" label="Valor entregue pelo cliente" type="money" />
          {change && <p>Troco: {formatMoney(change)}</p>}
        </>
      )}
      {method === "pix" && (
        <>
          <Field
            name="pixE2eId"
            label="Código E2E do PIX"
            help="Abra o comprovante do PIX no aplicativo do banco e copie o identificador da transação: 32 caracteres, começando com E."
          />
          <Notice>O PIX fica a confirmar pelo Financeiro no extrato bancário.</Notice>
        </>
      )}
      {method === "bank_transfer" && <Field name="bankReference" label="Referência da transferência" />}
      {["pix", "bank_transfer"].includes(method) && !options.pixReceivingConfigured && (
        <Notice>A conta de recebimento ainda não foi configurada. Peça ao Financeiro.</Notice>
      )}
      {["debit_card", "credit_card"].includes(method) && (
        <>
          <Field name="acquirerId" label="Maquininha" options={optionsFor(options.acquirers)} />
          <Field name="cardBrand" label="Bandeira" options={C.CARD_BRAND_LABELS} />
          <Field
            name="nsu"
            label="NSU"
            help="Identificador no comprovante da maquininha, entre 4 e 20 letras ou números."
          />
          {method === "credit_card" && (
            <>
              <Field
                name="cardMode"
                label="Modo do crédito"
                options={{
                  credit: C.CARD_MODE_LABELS.credit,
                  installment_merchant: C.CARD_MODE_LABELS.installment_merchant,
                  installment_issuer: C.CARD_MODE_LABELS.installment_issuer,
                }}
              />
              <Field name="installments" label="Parcelas" type="number" />
            </>
          )}
          <Notice>O cartão fica a confirmar até a baixa do adquirente pelo Financeiro.</Notice>
        </>
      )}
    </>
  );
}
