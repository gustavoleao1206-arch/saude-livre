"use client";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { focusClass } from "./common";
import { catalogReturn } from "./hooks";

/** Marca no endereço que a pessoa veio do catálogo: só então a tela de destino mostra a volta. */
export const FROM_CATALOG = { de: "catalogo" } as const;
export interface CatalogArrival {
  /** A vacina escolhida. Ausente quando o atalho é de outra unidade: nada é preenchido. */
  vaccineId?: string;
  productId?: string;
  /** O nome da outra unidade do atalho. */
  elsewhere?: string;
}
const id = (value: string | null) => (C.UuidSchema.safeParse(value).success ? value! : undefined);

/** O que um atalho do catálogo deixou no endereço da tela de destino (ADR-0060 §2.14), ou `null`. */
export function catalogArrival(
  params: { get(key: string): string | null },
  session: C.SessionContext,
): CatalogArrival | null {
  const vaccineId = id(params.get("vacina"));
  if (params.get("de") !== FROM_CATALOG.de || !vaccineId) return null;
  const unitId = params.get("unidade");
  if (unitId && unitId !== session.activeUnitId)
    return { elsewhere: session.units.find((u) => u.id === unitId)?.name ?? "outra unidade" };
  return { vaccineId, productId: id(params.get("apresentacao")) };
}

/** A volta ao mesmo ponto do catálogo e, se o atalho for de outra unidade, o aviso de que nada foi preenchido. */
export function CatalogReturn({ arrival, children }: { arrival: CatalogArrival | null; children?: React.ReactNode }) {
  const session = useSession();
  if (!arrival) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm" data-catalog-return>
      <Link
        href={catalogReturn(session)}
        className={`inline-flex min-h-9 items-center gap-1.5 font-medium text-link hover:underline pointer-coarse:min-h-11 ${focusClass}`}
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        Voltar ao catálogo
      </Link>
      {arrival.elsewhere ? (
        <p role="status" className="rounded-lg bg-warning-soft px-3 py-2 text-warning">
          Este atalho é de {arrival.elsewhere}. Nada foi preenchido: troque a unidade no topo da página para continuar
          lá.
        </p>
      ) : (
        <>
          {children}
          {arrival.productId && (
            <p className="text-muted-foreground">
              Aqui a escolha é da vacina. A marca aplicada é a do lote usado no dia.
            </p>
          )}
        </>
      )}
    </div>
  );
}
