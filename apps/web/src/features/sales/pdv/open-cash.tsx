"use client";
import { useCallback, useMemo, useState } from "react";
import type * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { createCashData } from "@/features/cash/data";
import { OpeningForm } from "@/features/cash/opening";
import { Notice, useLoad } from "@/features/purchases/shared";
import { LoadState } from "@/features/stock/shared";
import { useSession } from "@/lib/session/session-provider";

/** Abre a sessão oficial da pessoa num painel, sem desmontar a venda que está atrás. */
export function OpenCashPanel({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const unitId = session.activeUnitId;
  const cash = useMemo(() => createCashData(session), [session]);
  const options = useLoad(useCallback(() => cash.options({ unitId }), [cash, unitId]));
  const [review, setReview] = useState(false);
  const free = options.data?.registers.filter((r) => !r.busy) ?? [];
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-[30rem]">
        <SheetHeader className="border-b pe-12">
          <SheetTitle>Abrir caixa</SheetTitle>
          <SheetDescription>
            {session.units.find((u) => u.id === unitId)?.name} · {session.user.name}
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-4 p-5 text-sm">
          <LoadState state={options} />
          {review ? (
            <>
              <Notice>Abertura em revisão: aguarde a recontagem de outra pessoa para receber.</Notice>
              <Button type="button" onClick={onClose}>
                Continuar o atendimento
              </Button>
            </>
          ) : (
            options.data &&
            (free.length ? (
              <OpeningForm
                unitId={unitId}
                registers={free}
                desk
                open={async (input) => {
                  let opened: C.CashSessionMine;
                  try {
                    opened = await cash.open(input);
                  } catch (error) {
                    // O caixa pode ter sido aberto por outra pessoa agora há pouco: a situação é relida.
                    window.dispatchEvent(new Event("cash-session-changed"));
                    throw error;
                  }
                  window.dispatchEvent(new Event("cash-session-changed"));
                  if (opened.status === "open") onClose();
                  else setReview(true);
                }}
              />
            ) : (
              <>
                <p role="status">Nenhum caixa livre nesta unidade agora.</p>
                <Button type="button" variant="outline" onClick={options.reload}>
                  Consultar de novo
                </Button>
              </>
            ))
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
