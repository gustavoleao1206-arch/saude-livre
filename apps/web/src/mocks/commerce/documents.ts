// API fictícia dos documentos da conta (contratos 0.85.0): a leitura não acha nada, os arquivos ficam na memória e o
// vínculo completa a conta. As regras de verdade têm teste na API.
import * as C from "@sl/contracts";
import type { DocumentReadingData } from "@/features/finance/document-reading-data";
import { emptyFinanceDraft } from "@/features/finance/documents/empty-draft";
import { createFinanceMock } from "./finance";

const files = new Map<string, { attachment: C.FinanceTitleAttachment; file: File }[]>();

export function createDocumentReadingMock(session: Parameters<typeof createFinanceMock>[0]): DocumentReadingData {
  const finance = createFinanceMock(session);
  return {
    status: async () => ({
      aiEnabled: false,
      ocrEnabled: false,
      monthlyLimit: 0,
      usedThisMonth: 0,
      estimatedCostUsd: "0.00",
    }),
    read: async (_file, options) => {
      options?.onStage?.("reading");
      return emptyFinanceDraft({ source: "local", kind: "other", warnings: ["nothing_found"] });
    },
    toStore: async (file) => ({ file, sha256: "0".repeat(64) }),
    matches: async () => [],
    link: async ({ documentNumber, titles }) =>
      Promise.all(
        titles.map(({ titleId, version, parcels }) =>
          finance.updateTitle(titleId, {
            version,
            ...(parcels[0]!.dueOn ? { dueOn: parcels[0]!.dueOn } : {}),
            ...(documentNumber ? { documentNumber } : {}),
          }),
        ),
      ),
    attachments: async (titleId) => (files.get(titleId) ?? []).map((f) => f.attachment),
    attach: async (titleId, file) => {
      const list = files.get(titleId) ?? [];
      const attachment: C.FinanceTitleAttachment = {
        id: `00000000-0000-7000-8000-${String(900000 + files.size * 10 + list.length).padStart(12, "0")}`,
        titleId,
        fileName: file.name,
        contentType: "application/pdf",
        sizeBytes: file.size,
        created: { at: new Date().toISOString(), userId: session.user.id, name: session.user.name },
      };
      files.set(titleId, [...list, { attachment, file }]);
      return attachment;
    },
    attachmentFile: async (id) => [...files.values()].flat().find((f) => f.attachment.id === id)!.file,
  };
}
