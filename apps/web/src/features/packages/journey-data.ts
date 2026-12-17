import * as C from "@sl/contracts";
import { browserApi } from "@/lib/api/browser";
import { unitHeaders } from "@/lib/api/params";
import { parseData, parseInput } from "@/lib/api/response";

export async function packageJourneys(session: C.SessionContext, query: Omit<C.PackageJourneyRequest, "unitId">) {
  return parseData(
    C.PackageJourneyPageSchema,
    await browserApi.POST("/api/v1/package-journeys/query", {
      params: { header: unitHeaders(session) },
      body: parseInput(C.PackageJourneyRequestSchema, { ...query, unitId: session.activeUnitId }),
    }),
  );
}
