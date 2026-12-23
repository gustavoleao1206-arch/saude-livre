"use client";
import { useCallback } from "react";
import type * as C from "@sl/contracts";
import type { OfficialRecordsData } from "../data";
import { useReading } from "./use-reading";

/**
 * Os totais do recorte e a situação da matriz, na mesma leitura. Com todas as unidades juntas, o resumo fala da rede, e a
 * situação do envio continua sendo só a da matriz: por isso a segunda consulta, que só existe nesse caso.
 */
export function useOverview(
  data: OfficialRecordsData,
  filter: () => C.OfficialRecordOverviewRequest,
  matrixId: string,
  all: boolean,
) {
  return useReading(
    useCallback(async () => {
      const [totals, matrix] = await Promise.all([
        data.overview(filter()),
        all ? data.overview({ unitId: matrixId }) : null,
      ]);
      return { totals, matrix: matrix ?? totals };
    }, [data, filter, matrixId, all]),
  );
}

/**
 * O diagnóstico, só para quem administra e só quando o canal já é conhecido. É uma leitura por estado do canal: a atualização
 * automática não o repete.
 */
export function useDiagnosis(
  data: OfficialRecordsData,
  manages: boolean,
  channel: C.OfficialRecordChannelState | undefined,
) {
  return useReading(
    useCallback(() => (manages && channel ? data.settings() : Promise.resolve(undefined)), [data, manages, channel]),
  );
}
