"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SalePaymentCreateRequest } from "@sl/contracts";
import { idempotencyKey } from "@/lib/api/idempotency";
import { ProblemError } from "@/lib/api/problem";

/** A resposta se perdeu: o servidor pode ter gravado. Uma recusa da API (4xx) é resposta, não dúvida. */
export const isUncertain = (error: unknown) =>
  !(error instanceof ProblemError) || error.status >= 500 || error.status === 408;

type Attempt = { key: string; input: SalePaymentCreateRequest };
export type Conference = {
  input: SalePaymentCreateRequest;
  /** Consultando; ausente na venda; sem conexão para consultar; ou recusado pela API na repetição. */
  phase: "checking" | "absent" | "unreachable" | "refused";
  error?: unknown;
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * (ADR-0063, 2.7) Um pagamento tem uma chave só. Se a resposta se perde, a venda é relida antes de qualquer repetição,
 * e repetir usa a mesma chave e o mesmo corpo: o servidor devolve o resultado gravado em vez de cobrar de novo.
 * Fica só na memória da tela: identificadores de Pix e cartão não vão para o navegador.
 */
export function usePaymentAttempt<R>({
  send,
  find,
  done,
}: {
  send: (input: SalePaymentCreateRequest, key: string) => Promise<R>;
  /** Relê a venda na API e devolve o resultado, se este pagamento já estiver nela. A chave é a mesma do envio. */
  find: (input: SalePaymentCreateRequest, key: string) => Promise<R | null>;
  done: (result: R) => void;
}) {
  const [conference, setConference] = useState<Conference>();
  const attempt = useRef<Attempt | null>(null);
  const busy = useRef(false);
  const live = useRef(false);
  const calls = useRef({ send, find, done });
  useEffect(() => {
    calls.current = { send, find, done };
  });
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const settle = useCallback((result: R) => {
    attempt.current = null;
    if (!live.current) return;
    setConference(undefined);
    calls.current.done(result);
  }, []);
  const look = useCallback(
    async (current: Attempt, refusal?: unknown) => {
      const { input } = current;
      setConference({ input, phase: "checking" });
      try {
        // O primeiro envio pode ainda estar terminando no servidor: uma segunda leitura, logo depois.
        for (const wait of [0, 1500]) {
          if (wait) await pause(wait);
          const result = await calls.current.find(input, current.key);
          if (result) return settle(result);
          if (refusal) break;
        }
        if (live.current) setConference({ input, phase: refusal ? "refused" : "absent", error: refusal });
      } catch (error) {
        if (live.current) setConference({ input, phase: "unreachable", error });
      }
    },
    [settle],
  );
  const guard = useCallback(async (action: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    try {
      await action();
    } finally {
      busy.current = false;
    }
  }, []);
  /** Envia um pagamento novo. As recusas da API voltam ao formulário. */
  const submit = useCallback(
    (input: SalePaymentCreateRequest) =>
      guard(async () => {
        const current = { key: idempotencyKey(), input };
        attempt.current = current;
        try {
          settle(await calls.current.send(input, current.key));
        } catch (error) {
          if (!isUncertain(error)) {
            attempt.current = null;
            throw error;
          }
          if (live.current) await look(current);
        }
      }),
    [guard, look, settle],
  );
  const consult = useCallback(
    () =>
      guard(async () => {
        if (attempt.current) await look(attempt.current);
      }),
    [guard, look],
  );
  const repeat = useCallback(
    () =>
      guard(async () => {
        const current = attempt.current;
        if (!current) return;
        setConference({ input: current.input, phase: "checking" });
        try {
          settle(await calls.current.send(current.input, current.key));
        } catch (error) {
          const running = error instanceof ProblemError && error.code === "conflict.idempotency";
          if (live.current) await look(current, isUncertain(error) || running ? undefined : error);
        }
      }),
    [guard, look, settle],
  );
  /** Só depois de a API dizer que o pagamento não está na venda. */
  const discard = useCallback(() => {
    attempt.current = null;
    setConference(undefined);
  }, []);
  return { conference, submit, consult, repeat, discard };
}
