"use client";
import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent } from "react";
import type * as C from "@sl/contracts";

const ROW = "[id^=boleto-]";
const rowOf = (el: EventTarget | null) => (el instanceof Element ? el.closest<HTMLElement>(`li${ROW}`) : null);
const isField = (el: EventTarget) =>
  el instanceof Element && !!rowOf(el) && el.matches("textarea, input:not([type=checkbox])");
const placement = (d: C.BoletoDraft | undefined) =>
  d && JSON.stringify([d.groups.map((g) => [g.target.id, g.rowIds]), d.unassigned.map((u) => u.rowIds)]);

/**
 * Cada campo que a pessoa preenche pode levar o boleto para outra nota. A linha só troca de lugar depois que ela sai do
 * campo; no meio da digitação, o cursor sumiria junto. Se a linha com o foco muda de lugar, o foco vai com ela.
 */
export function useSteadyDraft(draft: C.BoletoDraft | undefined) {
  const [shown, setShown] = useState(draft);
  const [typing, setTyping] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const focused = useRef<string>(undefined);
  const held = typing && !!shown && placement(shown) !== placement(draft);
  if (!held && shown !== draft) setShown(draft);
  const place = placement(held ? shown : draft);
  useLayoutEffect(() => {
    if (focused.current && document.activeElement === document.body)
      document.getElementById(focused.current)?.focus({ preventScroll: true });
  }, [place]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    draft: held ? shown : draft,
    /** A tela ainda mostra a arrumação anterior: não é hora de confirmar. */
    held,
    typing: {
      onFocus: (e: FocusEvent) => {
        focused.current = rowOf(e.target)?.id;
        if (!isField(e.target)) return;
        clearTimeout(timer.current);
        setTyping(true);
      },
      onBlur: (e: FocusEvent) => {
        focused.current = undefined;
        if (!isField(e.target)) return;
        // Uma folga para o clique que tirou o foco acertar o botão antes de a tela se arrumar.
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setTyping(false), 250);
      },
    },
  };
}
