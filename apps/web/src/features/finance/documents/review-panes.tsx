"use client";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export type ReviewTab = "data" | "document";

/**
 * O documento e os dados lado a lado; no celular, em duas abas. As duas partes ficam sempre montadas: trocar de aba nunca
 * apaga o que foi digitado.
 */
export function ReviewPanes({
  document,
  children,
  tab: chosen,
  onTab,
}: {
  document: ReactNode;
  children: ReactNode;
  /** A aba, quando a tela de fora também a troca ("Ver no documento"). */
  tab?: ReviewTab;
  onTab?: (tab: ReviewTab) => void;
}) {
  const [own, setOwn] = useState<ReviewTab>("data");
  const tab = chosen ?? own;
  const box = useRef<HTMLDivElement>(null);
  const places = useRef<Record<ReviewTab, number>>({ data: 0, document: 0 });
  const shown = useRef(tab);
  // Cada aba volta ao ponto em que a pessoa estava nela, por qualquer caminho ("Ver no documento" também troca a aba). O
  // ponto é anotado enquanto ela rola: depois da troca, a parte nova pode ser menor e o navegador já terá mudado a posição.
  useEffect(() => {
    const dialog = box.current?.closest<HTMLElement>("[role=dialog]");
    if (!dialog) return;
    const note = () => {
      places.current[shown.current] = dialog.scrollTop;
    };
    dialog.addEventListener("scroll", note, { passive: true });
    return () => dialog.removeEventListener("scroll", note);
  }, []);
  useLayoutEffect(() => {
    if (shown.current === tab) return;
    shown.current = tab;
    // Lado a lado não há aba: a posição fica como está.
    if (window.matchMedia("(min-width: 64rem)").matches) return;
    const dialog = box.current?.closest<HTMLElement>("[role=dialog]");
    if (dialog) dialog.scrollTop = places.current[tab];
  }, [tab]);
  const setTab = (next: ReviewTab) => {
    setOwn(next);
    onTab?.(next);
  };
  const id = useId();
  const refs = { document: useRef<HTMLButtonElement>(null), data: useRef<HTMLButtonElement>(null) };
  const other = tab === "data" ? "document" : "data";
  const onKeyDown = (event: KeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    setTab(other);
    refs[other].current?.focus();
  };
  return (
    <div ref={box} className="min-w-0 space-y-4">
      <div role="tablist" aria-label="Conferência" className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 lg:hidden">
        {(["document", "data"] as const).map((key) => (
          <button
            key={key}
            ref={refs[key]}
            type="button"
            role="tab"
            id={`${id}-${key}-aba`}
            aria-selected={tab === key}
            aria-controls={`${id}-${key}`}
            tabIndex={tab === key ? 0 : -1}
            onClick={() => setTab(key)}
            onKeyDown={onKeyDown}
            className="min-h-11 rounded-md text-sm font-medium text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring aria-selected:bg-background aria-selected:text-foreground aria-selected:shadow-sm"
          >
            {key === "document" ? "Documento" : "Dados"}
          </button>
        ))}
      </div>
      <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div
          id={`${id}-document`}
          role="tabpanel"
          aria-labelledby={`${id}-document-aba`}
          className={`min-w-0 lg:sticky lg:top-0 lg:block lg:self-start ${tab === "document" ? "" : "hidden"}`}
        >
          {document}
        </div>
        <div
          id={`${id}-data`}
          role="tabpanel"
          aria-labelledby={`${id}-data-aba`}
          className={`min-w-0 space-y-5 lg:block ${tab === "data" ? "" : "hidden"}`}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
