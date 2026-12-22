import * as C from "@sl/contracts";
import { SupplyBadge } from "@/features/purchases/shared";

/** A situação do termo em texto: a cor nunca é o único sinal. */
export function TermStatus({ status }: { status: C.PackageTermDocumentStatus | null | undefined }) {
  return <SupplyBadge>{status ? C.PACKAGE_TERM_DOCUMENT_STATUS_LABELS[status] : "Termo não enviado"}</SupplyBadge>;
}
