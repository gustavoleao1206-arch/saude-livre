"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { FROM_SENDS, sendsHref } from "./return";

/** O caminho de volta nas telas de correção que não têm o próprio "salvar e voltar". */
export function BackToSends() {
  if (useSearchParams().get("voltar") !== FROM_SENDS) return null;
  return (
    <p className="rounded-lg border bg-info-soft px-4 py-2.5 text-sm">
      <Link
        href={sendsHref()}
        className="inline-flex min-h-6 items-center gap-1.5 font-medium text-link underline underline-offset-4"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        Voltar ao Envio ao DATASUS
      </Link>{" "}
      <span className="text-muted-foreground">Depois de salvar a correção, o envio continua sozinho.</span>
    </p>
  );
}
