"use client";
import { useEffect, useRef, useState } from "react";
import { classifyPatientQuery } from "@sl/contracts";

/** Pausa da digitação antes de buscar. */
export const TYPING_PAUSE_MS = 300;
/**
 * Com 10, 12 ou 13 algarismos, o número já serve como telefone, mas pode ser um CPF, um celular ou um CNS pela metade. A
 * busca espera mais: cada identificador sem resultado conta no limite do dia. Enter busca na hora.
 */
export const NUMBER_PAUSE_MS = 1200;

const isValid = (term: string) => classifyPatientQuery(term).kind !== "invalid";
function pauseFor(term: string) {
  const digits = /\p{L}/u.test(term) ? 0 : term.replace(/\D/g, "").length;
  return digits === 10 || digits === 12 || digits === 13 ? NUMBER_PAUSE_MS : TYPING_PAUSE_MS;
}

/**
 * (ADR-0073) O campo de busca: procura sozinho depois da pausa, na hora com Enter, e não envia um termo incompleto.
 * `search` é o termo que a lista mostra agora.
 */
export function useSearchField(search: string, onSearch: (term: string) => void) {
  const [typed, setTyped] = useState(search);
  /** O termo incompleto: depois da pausa, só um aviso; com Enter, um erro no campo. */
  const [incomplete, setIncomplete] = useState<"paused" | "asked" | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stop = () => clearTimeout(timer.current);
  useEffect(() => () => clearTimeout(timer.current), []);
  const term = typed.trim();

  function settle(next: string, asked = false) {
    stop();
    if (next && !isValid(next)) return setIncomplete(asked ? "asked" : "paused");
    setIncomplete(null);
    if (next !== search) onSearch(next);
  }
  return {
    typed,
    incomplete,
    /** Há algo digitado que a lista ainda não mostra. */
    waiting: term !== search && !incomplete,
    type(value: string) {
      const next = value.trim();
      stop();
      setTyped(value);
      // Apagar tudo, ou voltar ao termo que já está na tela, não precisa esperar.
      if (!next || next === search) settle(next);
      else {
        setIncomplete(null);
        timer.current = setTimeout(() => settle(next), pauseFor(next));
      }
    },
    submit: () => settle(term, true),
    /** O termo digitado, para ir junto quando a pessoa muda um filtro antes da pausa acabar. */
    take() {
      stop();
      return !term || isValid(term) ? term : search;
    },
    reset(value = "") {
      stop();
      setTyped(value);
      setIncomplete(null);
    },
  };
}
