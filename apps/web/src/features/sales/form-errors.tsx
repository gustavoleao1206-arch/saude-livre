"use client";
import { useEffect, useRef, type ComponentProps } from "react";
import { useFormContext } from "react-hook-form";
import type { z } from "zod";
import { SupplyForm as BaseSupplyForm } from "@/features/purchases/shared";
import { StockForm } from "@/features/stock/shared";

/** Junta as mensagens de campos sem controle, aninhados e condicionais, sem mostrar o caminho interno. */
function messagesFrom(errors: unknown): string[] {
  if (!errors || typeof errors !== "object") return [];
  return Object.entries(errors).flatMap(([key, value]) => {
    if (key === "ref" || key === "type" || key === "types") return [];
    if (key === "message") return typeof value === "string" ? [value] : [];
    return messagesFrom(value);
  });
}

function ValidationNotice() {
  const { formState, clearErrors } = useFormContext();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const form = ref.current?.closest("form");
    // O react-hook-form guarda os erros de caminhos sem campo registrado. Limpar antes do handleSubmit
    // garante que a próxima tentativa chegue de novo ao esquema.
    const retry = () => clearErrors();
    form?.addEventListener("submit", retry, true);
    return () => form?.removeEventListener("submit", retry, true);
  }, [clearErrors]);
  // O formulário base já mostra o erro `root`. Os erros de campo ficam no resumo e junto do controle,
  // para nenhuma recusa depender de um campo montado na tela.
  const messages = [
    ...new Set(
      Object.entries(formState.errors).flatMap(([path, error]) => (path === "root" ? [] : messagesFrom(error))),
    ),
  ];
  return (
    <div ref={ref} className="empty:hidden">
      {messages.length > 0 && (
        <p role="alert" className="rounded-lg border border-danger p-3 text-sm text-danger">
          Revise o formulário: {messages.join(" ")}
        </p>
      )}
    </div>
  );
}

export function SupplyForm<S extends z.ZodType>({ children, ...props }: ComponentProps<typeof BaseSupplyForm<S>>) {
  return (
    <BaseSupplyForm {...props}>
      <ValidationNotice />
      {children}
    </BaseSupplyForm>
  );
}

export function CommerceForm<S extends z.ZodType>({ children, ...props }: ComponentProps<typeof StockForm<S>>) {
  return (
    <StockForm {...props}>
      <ValidationNotice />
      {children}
    </StockForm>
  );
}
