import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { dateTime, formatMoney } from "@/features/sales/shared";

const BLANK = "Não informado";
const date = (iso: string | null) => (iso ? iso.split("-").reverse().join("/") : null);
/** As marcas do devedor (cláusula 9). Exatamente uma fica marcada. */
const mark = (on: boolean) => (on ? "( X )" : "(   )");

/**
 * (ADR-0065) O termo do pacote como sai no papel: o resumo da contratação, as cláusulas publicadas e as assinaturas. O
 * mesmo componente mostra a prévia e o documento guardado; a diferença está só no conteúdo que o servidor manda.
 */
export function TermDocument({
  content: c,
  kind,
  signers = [],
  sha256,
  timeZone,
  as: Heading = "h2",
}: {
  content: C.PackageTermContent;
  kind: C.PackageTermPrint["kind"];
  signers?: readonly C.PackageTermSigner[];
  sha256?: string | null;
  /** O fuso da unidade, para a hora das assinaturas. */
  timeZone: string;
  as?: "h2" | "h3";
}) {
  const T = C.PACKAGE_TERM_MODEL_TEXTS;
  const signed = (role: C.PackageTermSignerRole) => {
    const at = signers.find((s) => s.role === role)?.signedAt;
    return at ? dateTime(at, timeZone) : null;
  };
  const Sub = Heading === "h2" ? "h3" : "h4";
  return (
    <article className="term-document min-w-0 space-y-5 break-words text-sm leading-relaxed">
      {kind !== "original" && (
        <p className="rounded-lg border border-current p-2 text-center font-semibold uppercase">
          {kind === "draft" ? "Prévia do orçamento · sem valor de contrato" : "Prévia com pendências · não assinar"}
        </p>
      )}
      <header className="space-y-1">
        <Heading className="text-lg font-semibold">
          {c.officialModel ? T.title : `Termo do pacote · versão ${c.termVersion}`}
        </Heading>
        <p>
          {c.saleNumber === null
            ? "Orçamento ainda sem número de venda"
            : `Venda nº ${c.saleNumber} · Data ${date(c.saleDate)}`}
        </p>
      </header>
      <section className="space-y-3">
        <Sub className="font-semibold">Resumo da contratação</Sub>
        <dl className="grid min-w-0 gap-x-6 gap-y-2 sm:grid-cols-2 print:grid-cols-2">
          <Line label="Unidade contratada" value={`${c.unit.corporateName} · ${c.unit.name}`} />
          <Line label="CNPJ" value={C.formatCnpj(c.unit.cnpj)} />
          <Line label="Endereço" value={c.unit.address} />
          <Line label="Contato" value={c.unit.contact} />
          <Line label="Contratante" value={c.contractor?.name} />
          <Line label="CPF do contratante" value={c.contractor?.document} />
          {c.payerIfDifferent && <Line label="Pagador, se diferente" value={c.payerIfDifferent} />}
          <Line
            label="Devedor (cláusula 9)"
            value={
              <>
                {mark(c.debtor === "contractor")} Contratante {mark(c.debtor === "financial_guardian")} Responsável
                financeiro
              </>
            }
          />
          {c.financialGuardian && (
            <>
              <Line label="Responsável financeiro" value={c.financialGuardian.name} />
              <Line label="CPF do responsável financeiro" value={c.financialGuardian.document} />
            </>
          )}
          <Line label="Beneficiário" value={c.beneficiary.name} />
          <Line label="Nascimento do beneficiário" value={date(c.beneficiary.birthDate)} />
          {c.legalRepresentative && (
            <Line
              label="Representante legal"
              value={
                c.legalRepresentative.name +
                (c.legalRepresentative.relationship
                  ? ` (${C.GUARDIAN_RELATIONSHIP_LABELS[c.legalRepresentative.relationship].toLowerCase()})`
                  : "")
              }
            />
          )}
          <Line label="Pacote contratado" value={c.packageName} />
          <Line label="Unidades de uso" value={c.units.join(", ")} />
          <Line
            label="Prazo do pacote"
            value={
              c.startsOn
                ? `Início ${date(c.startsOn)} · ${c.endsOn ? `Data final ${date(c.endsOn)}` : "Sem data final"}`
                : "Conta da confirmação da venda"
            }
          />
        </dl>
        <table className="w-full border-collapse text-left">
          <caption className="pb-1 text-left font-semibold">Vacinas e valores do pacote</caption>
          <thead>
            <tr className="border-b border-current align-bottom">
              <th scope="col" className="py-1 pr-2 font-medium">
                Vacina
              </th>
              <th scope="col" className="py-1 pr-2 text-right font-medium whitespace-nowrap">
                Doses
              </th>
              <th scope="col" className="py-1 pr-2 text-right font-medium whitespace-nowrap">
                Por dose
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                Subtotal
              </th>
            </tr>
          </thead>
          <tbody>
            {c.lines.map((l, i) => (
              <tr key={i} className="border-b align-top">
                <td className="py-1 pr-2 wrap-anywhere">{l.vaccineName}</td>
                <td className="py-1 pr-2 text-right tabular-nums">{l.doses}</td>
                <td className="py-1 pr-2 text-right whitespace-nowrap tabular-nums">{formatMoney(l.unitPrice)}</td>
                <td className="py-1 text-right whitespace-nowrap tabular-nums">{formatMoney(l.subtotal)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" colSpan={3} className="py-1 pr-2 text-right font-semibold">
                Total do pacote
              </th>
              <td className="py-1 text-right font-semibold whitespace-nowrap tabular-nums">{formatMoney(c.total)}</td>
            </tr>
          </tfoot>
        </table>
        {c.officialModel && <p>{T.priceNote}</p>}
        <div>
          <p className="font-medium">Pagamento</p>
          {c.payments.length ? (
            <ul>
              {c.payments.map((p, i) => (
                <li key={i}>
                  {C.PAYMENT_METHOD_LABELS[p.method]} · {formatMoney(p.amount)}
                  {p.installments > 1 &&
                    (p.firstInstallmentAmount
                      ? ` em ${p.installments} parcelas: a primeira de ${formatMoney(p.firstInstallmentAmount)} e as outras de ${formatMoney(p.installmentAmount)}`
                      : ` em ${p.installments} parcelas de ${formatMoney(p.installmentAmount)}`)}{" "}
                  · Registrado em {date(p.paidOn)}
                </li>
              ))}
            </ul>
          ) : (
            <p>Ainda não registrado</p>
          )}
          {c.paymentSharedWithSale && (
            <p>O pagamento é o da venda inteira, de {formatMoney(c.paymentSharedWithSale)}, que inclui outros itens.</p>
          )}
        </div>
        {c.officialModel && <p>{T.summaryNote}</p>}
      </section>
      <section className="space-y-2">
        <Sub className="font-semibold">Cláusulas · versão {c.termVersion}</Sub>
        <p className="whitespace-pre-wrap">{c.body}</p>
      </section>
      <section className="space-y-3 break-inside-avoid">
        <Sub className="font-semibold">Assinaturas</Sub>
        {c.officialModel && <p>{T.signaturesNote}</p>}
        <div className="grid gap-x-8 gap-y-6 sm:grid-cols-2 print:grid-cols-2">
          <Signature
            title="Contratante"
            name={c.contractor?.name}
            detail={c.contractor?.document ? `CPF ${c.contractor.document}` : undefined}
            at={signed("contractor")}
          />
          <Signature
            title="Representante da Clínica"
            name={c.clinicRepresentative?.name}
            detail={c.clinicRepresentative?.role}
            at={signed("clinic")}
          />
          {c.financialGuardian && (
            <Signature
              title="Responsável financeiro"
              name={c.financialGuardian.name}
              detail={c.financialGuardian.document ? `CPF ${c.financialGuardian.document}` : undefined}
              at={signed("financial_guardian")}
            />
          )}
        </div>
        {c.officialModel && c.financialGuardian && <p>{T.financialNote}</p>}
        {c.officialModel && <p>{T.copyNote}</p>}
        <p>Este documento não é nota fiscal.</p>
        {sha256 && <p className="break-all text-xs">Código de integridade (SHA-256): {sha256}</p>}
      </section>
    </article>
  );
}
function Line({ label, value }: { label: string; value?: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground print:text-black">{label}</dt>
      <dd className="break-words font-medium">{value || BLANK}</dd>
    </div>
  );
}
function Signature({ title, name, detail, at }: { title: string; name?: string; detail?: string; at: string | null }) {
  return (
    <div className="min-w-0 break-inside-avoid border-t border-current pt-2">
      <p className="font-medium">{title}</p>
      <p className="break-words">{name ?? BLANK}</p>
      {detail && <p>{detail}</p>}
      {at && <p>Assinado em {at}</p>}
    </div>
  );
}
