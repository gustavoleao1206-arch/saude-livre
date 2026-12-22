"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { useFormContext, useWatch } from "react-hook-form";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ProblemError, problemMessage } from "@/lib/api/problem";
import { CommerceForm } from "../form-errors";
import { PaymentFields, PaymentPreview, paymentDefaults, paymentInput } from "../payment";
import { Field, formatMoney, LoadState, useCommerce, useLoad } from "../shared";
import { canReceive, useTill } from "../till";
import { useDraftGuard } from "../use-sale-draft";
import { usePaymentAttempt, type Conference } from "./attempt";
import { TillNotice } from "./till-actions";

const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? null) === (b ?? null);
/** O pagamento desta tentativa, se já estiver na venda: mesma forma, valor, identificador e pessoa, e não era conhecido. */
export function matchPayment(sale: C.Sale, input: C.SalePaymentCreateRequest, known: Set<string>, userId: string) {
  return sale.payments.find(
    (p) =>
      !known.has(p.id) &&
      !p.corrected &&
      p.method === input.method &&
      p.received.userId === userId &&
      C.moneyToCents(p.amount) === C.moneyToCents(input.amount) &&
      (!("pixE2eId" in input) || same(p.pixE2eId, input.pixE2eId)) &&
      (!("nsu" in input) || same(p.nsu, input.nsu)),
  );
}

export function PaymentConference({
  conference: { input, phase, error },
  consult,
  repeat,
  discard,
}: {
  conference: Conference;
  consult: () => void;
  repeat: () => void;
  discard: () => void;
}) {
  const checking = phase === "checking";
  const refused = phase === "refused";
  // O botão que tinha o foco saiu da tela com o formulário: o foco vem para o aviso.
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    box.current?.focus();
  }, []);
  return (
    <section
      ref={box}
      tabIndex={-1}
      aria-label="Pagamento em conferência"
      className="space-y-3 rounded-xl border border-warning/40 bg-warning-soft p-4 text-sm"
    >
      <h3 className="flex items-center gap-2 font-semibold">
        {checking ? (
          <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
        ) : (
          <AlertTriangle aria-hidden className="size-4" />
        )}
        Pagamento em conferência
      </h3>
      <p>
        {C.PAYMENT_METHOD_LABELS[input.method]} · <strong>{formatMoney(input.amount)}</strong>
      </p>
      <p key={refused ? "refused" : "status"} role={refused ? "alert" : "status"}>
        {checking && "Consultando a venda antes de qualquer nova tentativa…"}
        {phase === "unreachable" &&
          "Sem resposta do sistema. Não cobre de novo: consulte a venda quando a conexão voltar."}
        {phase === "absent" &&
          "O pagamento ainda não aparece na venda. Repetir usa o mesmo registro e não gera uma segunda cobrança."}
        {refused && `O registro não foi aceito. ${problemMessage(error)}`}
      </p>
      {!checking && input.method !== "cash" && (
        <p>Se o cliente já pagou no banco ou na maquininha, não passe o pagamento outra vez.</p>
      )}
      <div className="flex flex-wrap gap-2">
        {!refused && (
          <Button type="button" variant="outline" disabled={checking} onClick={consult}>
            Consultar de novo
          </Button>
        )}
        {phase === "absent" && (
          <Button type="button" onClick={repeat}>
            Repetir o mesmo registro
          </Button>
        )}
        {(phase === "absent" || refused) && (
          <Button type="button" variant="ghost" onClick={discard}>
            Corrigir os dados
          </Button>
        )}
      </div>
    </section>
  );
}

type Target = Pick<C.Sale, "id" | "total" | "openBalance"> & { version?: number };
/**
 * O recebimento (ADR-0063, 2.7): o mesmo para a venda da unidade e a de outra unidade do CNPJ. Só "Confirmar
 * recebimento" registra a cobrança, e uma resposta perdida é conferida antes de qualquer repetição.
 */
export function ReceiveForm<R>({
  sale,
  send,
  find,
  onPaid,
  onStale,
  onPending,
}: {
  sale: Target;
  send: (input: C.SalePaymentCreateRequest, key: string) => Promise<R>;
  find: (input: C.SalePaymentCreateRequest, key: string) => Promise<R | null>;
  onPaid: (result: R) => void;
  /** A venda mudou em outro lugar: quem mostra a venda relê. */
  onStale: () => void;
  /** Há um pagamento sem resposta: a tela em volta não oferece sair daqui. */
  onPending?: (pending: boolean) => void;
}) {
  const { cash, unitId } = useCommerce();
  const till = useTill();
  const live = canReceive(till);
  const [sending, setSending] = useState(false);
  // Uma falha de consulta não apaga o que já foi digitado: só uma resposta do caixa fecha o formulário. Quem decide se a
  // sessão recebe é a API, no envio.
  const [ready, setReady] = useState(live);
  if (live !== ready && (live || (typeof till === "object" && !sending))) setReady(live);
  const options = useLoad(
    useCallback(() => (ready ? cash.options({ unitId }) : Promise.resolve(null)), [cash, unitId, ready]),
  );
  const [changed, setChanged] = useState("");
  const { conference, submit, consult, repeat, discard } = usePaymentAttempt<R>({ send, find, done: onPaid });
  const pending = !!conference || sending;
  useEffect(() => {
    onPending?.(pending);
  }, [onPending, pending]);
  useDraftGuard(!!conference, sending, "Há um pagamento em conferência. Sair sem conferir o resultado?");
  if (conference)
    return (
      <PaymentConference
        conference={conference}
        consult={() => void consult()}
        repeat={() => void repeat()}
        discard={() => {
          discard();
          onStale();
        }}
      />
    );
  if (!ready)
    return (
      <>
        {till === "loading" && <p role="status">Consultando o caixa…</p>}
        <TillNotice />
      </>
    );
  return (
    <div className="space-y-3 [&_fieldset]:space-y-3 [&_form]:space-y-3 [&_form>button[type=submit]]:w-full">
      {!live && <TillNotice />}
      {(options.error || !options.data) && <LoadState state={options} />}
      {changed && (
        <p role="alert" className="rounded-lg bg-warning-soft p-3 text-sm text-warning">
          {changed}
        </p>
      )}
      {options.data && (
        <CommerceForm
          key={`${sale.version ?? ""}:${sale.openBalance}`}
          schema={paymentInput}
          defaults={paymentDefaults(sale.openBalance)}
          label="Confirmar recebimento"
          onSave={async (v) => {
            setChanged("");
            setSending(true);
            try {
              await submit(sale.version ? { ...v, saleVersion: sale.version } : v);
            } catch (error) {
              const code = error instanceof ProblemError ? error.code : undefined;
              if (code && closed.has(code)) window.dispatchEvent(new Event("cash-session-changed"));
              if (code && moved.has(code)) {
                setChanged(
                  "A venda mudou desde que você abriu esta tela. Confira o saldo atualizado antes de receber.",
                );
                onStale();
              }
              throw error;
            } finally {
              setSending(false);
            }
          }}
        >
          <Field name="method" label="Forma de pagamento" options={C.PAYMENT_METHOD_LABELS} />
          <Amounts />
          <PaymentFields options={options.data} inline />
          <PaymentPreview sale={sale} />
        </CommerceForm>
      )}
    </div>
  );
}
/** O valor e, em dinheiro, o que o cliente entregou: lado a lado, para o botão ficar à vista em 1280×800. */
function Amounts() {
  const { control } = useFormContext();
  const cash = useWatch({ control, name: "method" }) === "cash";
  return (
    <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(8rem,1fr))] items-end gap-3">
      <Field name="amount" label="Valor a receber" type="money" help="" />
      {cash && <Field name="tendered" label="Valor entregue pelo cliente" type="money" help="" />}
    </div>
  );
}
/** A sessão do caixa mudou em outro lugar: o cabeçalho e o aviso são relidos na hora. */
const closed = new Set<string>([
  "cash.session_required",
  "cash.session_not_open",
  "cash.session_day_over",
] satisfies C.ProblemCode[]);
const moved = new Set<string>([
  "resource.version_conflict",
  "sale.payment_exceeds_balance",
  "sale.invalid_transition",
] satisfies C.ProblemCode[]);

/** O recebimento da venda desta unidade, dentro do resumo do atendimento. */
export function Receive({
  sale,
  onPaid,
  onStale,
  onPending,
}: {
  sale: C.Sale;
  onPaid: (sale: C.Sale) => void;
  onStale: () => void;
  onPending?: (pending: boolean) => void;
}) {
  const { sales, session } = useCommerce();
  // O que já estava na venda quando a tentativa saiu: uma releitura no meio da conferência não muda a comparação.
  const known = useRef({ key: "", ids: new Set<string>() });
  return (
    <ReceiveForm
      sale={sale}
      send={(input, key) => {
        if (known.current.key !== key) known.current = { key, ids: new Set(sale.payments.map((p) => p.id)) };
        return sales.pay(sale.id, input, key);
      }}
      find={async (input) => {
        const current = await sales.get(sale.id);
        return matchPayment(current, input, known.current.ids, session.user.id) ? current : null;
      }}
      onPaid={onPaid}
      onStale={onStale}
      onPending={onPending}
    />
  );
}
