"use client";
import { useCallback } from "react";
import * as C from "@sl/contracts";
import { useOfficialPending } from "../center/official";
import { useRoomView } from "./rollout";

/**
 * A situação do envio na sala nova. Com o envio desligado, a dose guardada na fila diz isso, em vez de "Aguardando envio", que
 * parece que vai sair sozinha. Na Central anterior, o texto continua o mesmo.
 */
export function useOfficialLabel() {
  const room = useRoomView().enabled;
  const off = !!useOfficialPending(room).data?.off && room;
  return useCallback(
    (r: Parameters<typeof C.officialRecordLabel>[0]) =>
      off && r.status === "pending" ? "Envio desligado, guardada na fila" : C.officialRecordLabel(r),
    [off],
  );
}
