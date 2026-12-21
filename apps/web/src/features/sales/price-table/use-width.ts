"use client";
import { useCallback, useState } from "react";

export type PriceLayout = "wide" | "compact" | "list";

/**
 * (ADR-0062) A largura que a lista tem de fato, e não a da janela: com o menu aberto, 1300 px de janela dão uns
 * 980 px de conteúdo. Abaixo de 640 px, lista empilhada; abaixo de 880 px, ações só com ícone e origem única no topo.
 * Sem medida (servidor, testes sem layout), vale a tabela larga.
 */
export function layoutFor(width: number | null): PriceLayout {
  if (!width) return "wide";
  if (width < 640) return "list";
  if (width < 880) return "compact";
  return "wide";
}

export function useLayoutWidth<T extends HTMLElement>() {
  const [width, setWidth] = useState<number | null>(null);
  // Ref de função com limpeza (React 19): a aba desmonta e monta o conteúdo, e a medida acompanha o elemento novo.
  const ref = useCallback((element: T | null) => {
    if (!element) return;
    setWidth(element.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, layoutFor(width)] as const;
}
