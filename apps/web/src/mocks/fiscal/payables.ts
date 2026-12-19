import * as C from "@sl/contracts";
import { fail, getCommerceStore } from "@/mocks/commerce/store";
import { newTitle, titleView } from "@/mocks/commerce/titles";
import { getSuppliesStore } from "@/mocks/supplies/store";

/*
 * A conta a pagar da nota recebida (ADR-0054 §13) na API fictícia: nasce "a conferir", uma vez por nota, e a nota volta a
 * poder ser lançada quando a conta é cancelada.
 */

type NoteRef = NonNullable<C.FinanceTitle["note"]>;
interface Payable {
  readonly amount: string;
  readonly dueOn: string | null;
  readonly documentNumber: string;
}

const titlesOf = (session: C.SessionContext, ref: NoteRef) =>
  getCommerceStore(session).titles.filter(
    (t) => t.status !== "cancelled" && t.meta?.note?.kind === ref.kind && t.meta.note.id === ref.id,
  );

/** Nulo para quem não lê o Financeiro. */
export function notePayables(session: C.SessionContext, ref: NoteRef): C.FinanceNotePayable[] | null {
  if (![...session.permissions, ...session.networkPermissions].includes("finance.read")) return null;
  const db = getCommerceStore(session);
  return titlesOf(session, ref)
    .map((t) => titleView(db, session, t))
    .map(({ id, status, dueOn, amount, installment, installments }) => ({
      id,
      status,
      dueOn,
      amount,
      installment,
      installments,
    }))
    .sort((a, b) => a.installment - b.installment);
}

export function issueNotePayables(
  session: C.SessionContext,
  ref: NoteRef,
  note: {
    readonly unitId: string;
    readonly issuer: { readonly cnpj: string | null; readonly name: string };
    readonly description: string;
    readonly issuedOn: string;
    readonly payables: readonly Payable[];
    /** A busca automática lança sem autor. */
    readonly automatic?: boolean;
  },
): void {
  if (titlesOf(session, ref).length) fail("fiscal.note_payable_exists");
  const supplier = getSuppliesStore(session).suppliers.find((s) => s.cnpj === note.issuer.cnpj);
  note.payables.forEach((payable, index) =>
    newTitle(getCommerceStore(session), session, {
      unitId: note.unitId,
      direction: "payable",
      origin: "received_note",
      status: "to_review",
      counterparty: supplier
        ? { kind: "supplier", id: supplier.id, name: supplier.corporateName }
        : { kind: "other", id: null, name: note.issuer.name },
      description:
        note.payables.length > 1
          ? `${note.description} · duplicata ${index + 1}/${note.payables.length}`
          : note.description,
      documentNumber: payable.documentNumber,
      issuedOn: note.issuedOn,
      dueOn: payable.dueOn,
      amount: payable.amount,
      installment: index + 1,
      installments: note.payables.length,
      note: ref,
      ...(note.automatic ? { created: { userId: null, name: "", at: new Date().toISOString() } } : {}),
    }),
  );
}
