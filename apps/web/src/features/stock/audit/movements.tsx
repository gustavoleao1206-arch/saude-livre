import type { ReactNode } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Badge } from "@/components/ui/badge";
import { dateLabel, dateTime } from "../shared";

export const number = (value: number) => new Intl.NumberFormat("pt-BR").format(value);
const signed = (value: number) => `${value < 0 ? "−" : value > 0 ? "+" : ""}${number(Math.abs(value))}`;
const linkClass = "underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring";
export function documentHref(document: NonNullable<C.StockAuditMovement["document"]>): string | null {
  switch (document.type) {
    case "receipt":
      return `/estoque/recebimentos/${document.id}`;
    case "stock_transfer":
      return `/estoque/transferencias/${document.id}`;
    case "stock_inventory":
      return "/estoque/inventarios";
    case "stock_block":
      return `/estoque/bloqueios/${document.id}`;
    case "stock_request":
      return "/estoque/aprovacoes";
    case "stock_disposal":
      return "/estoque/descartes";
    default:
      return null;
  }
}
function Document({ document }: { document: C.StockAuditMovement["document"] }) {
  if (!document) return <>—</>;
  const href = documentHref(document);
  return (
    <>
      <p className="text-xs text-muted-foreground">{C.STOCK_AUDIT_DOCUMENT_TYPE_LABELS[document.type]}</p>
      {href ? (
        <Link className={linkClass} href={href}>
          {document.label}
        </Link>
      ) : (
        document.label
      )}
    </>
  );
}
function Balance({ label, before, after }: { label: string; before: number; after: number }) {
  return (
    <p>
      <span aria-hidden="true">
        {label}:{" "}
        <strong>
          {number(before)} → {number(after)}
        </strong>
      </span>
      <span className="sr-only">
        saldo {label.toLocaleLowerCase("pt-BR")} de {number(before)} para {number(after)}
      </span>
    </p>
  );
}
function Reversals({
  movement,
  rows,
  timeZone,
}: {
  movement: C.StockAuditMovement;
  rows: C.StockAuditMovement[];
  timeZone: (unitId: string) => string;
}) {
  function reference(id: string, reversed: boolean) {
    const target = rows.find((row) => row.id === id);
    const date =
      target &&
      new Intl.DateTimeFormat("pt-BR", {
        timeZone: timeZone(target.unitId),
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(target.recordedAt));
    const label = reversed ? "Estornado" : target ? `Estorna o movimento de ${date}` : "Estorna outro movimento";
    return target ? (
      <a className={linkClass} href={`#movimento-${id}`}>
        {label}
      </a>
    ) : (
      <span>{label} · movimento relacionado fora desta página</span>
    );
  }
  return (
    <div className="space-y-1 text-sm">
      {movement.reversesId && <p>{reference(movement.reversesId, false)}</p>}
      {movement.reversedById && <p>{reference(movement.reversedById, true)}</p>}
    </div>
  );
}
function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <td role="cell">
      <span className="audit-cell-label" aria-hidden="true">
        {label}
      </span>
      {children}
    </td>
  );
}
export function MovementTable({ rows, units }: { rows: C.StockAuditMovement[]; units: C.SessionUnit[] }) {
  const timeZone = (id: string) => units.find((unit) => unit.id === id)?.timezone;
  // A API só retorna movimentos das unidades da sessão. Sem fuso conhecido, não inventa horário.
  const timestamp = (movement: C.StockAuditMovement) =>
    timeZone(movement.unitId) ? dateTime(movement.recordedAt, timeZone(movement.unitId)!) : "—";
  return (
    <div
      className="audit-table-region rounded-xl border focus-visible:outline-2 focus-visible:outline-ring"
      role="region"
      tabIndex={0}
      aria-label="Histórico das movimentações; tabela com rolagem horizontal"
    >
      <table className="audit-table" role="table">
        <caption className="sr-only">
          Movimentos do estoque, mais recentes primeiro. Saldos do lote antes e depois, em doses.
        </caption>
        <thead role="rowgroup">
          <tr role="row">
            {[
              "Data e hora / unidade",
              "Tipo",
              "Vacina e lote",
              "Quantidade",
              "Saldo anterior → posterior",
              "Documento",
              "Justificativa",
              "Equipe",
              "Detalhe",
            ].map((label) => (
              <th key={label} scope="col" role="columnheader">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((movement) => (
            <tr role="row" key={movement.id} id={`movimento-${movement.id}`} tabIndex={-1}>
              <Cell label="Data e hora / unidade">
                <time dateTime={movement.recordedAt}>{timestamp(movement)}</time>
                <p>{movement.unitName}</p>
                <p className="text-xs text-muted-foreground">{timeZone(movement.unitId) ?? "Fuso não informado"}</p>
              </Cell>
              <Cell label="Tipo">
                <Badge variant="secondary" className="h-auto whitespace-normal">
                  {C.STOCK_MOVEMENT_KIND_LABELS[movement.kind]}
                </Badge>
                <Reversals movement={movement} rows={rows} timeZone={(id) => timeZone(id) ?? "UTC"} />
              </Cell>
              <Cell label="Vacina e lote">
                <p className="font-semibold">{movement.vaccineName}</p>
                <p>{movement.tradeName}</p>
                <p>Lote {movement.lotNumber}</p>
                <p className="text-xs text-muted-foreground">Validade: {dateLabel(movement.expiresOn)}</p>
              </Cell>
              <Cell label="Quantidade">
                <p>Físico: {signed(movement.onHandDelta)}</p>
                {movement.reservedDelta !== 0 && <p>Reserva: {signed(movement.reservedDelta)}</p>}
                {movement.blockedDelta !== 0 && <p>Bloqueio: {signed(movement.blockedDelta)}</p>}
              </Cell>
              <Cell label="Saldo anterior → posterior">
                <Balance label="Físico" before={movement.before.onHand} after={movement.after.onHand} />
                <Balance label="Disponível" before={movement.before.available} after={movement.after.available} />
              </Cell>
              <Cell label="Documento">
                <Document document={movement.document} />
              </Cell>
              <Cell label="Justificativa">
                <p>Motivo: {movement.reason ?? "—"}</p>
                <p>Observação: {movement.note ?? "—"}</p>
              </Cell>
              <Cell label="Equipe">
                <p>Registrado por: {movement.recordedBy?.name ?? "Sistema"}</p>
                <p>Autorizado por: {movement.authorizedBy?.name ?? "—"}</p>
              </Cell>
              <Cell label="Detalhe">
                <details className="audit-detail">
                  <summary
                    className={`cursor-pointer rounded py-2 ${linkClass}`}
                    aria-label={`Detalhes do movimento de ${timestamp(movement)}, lote ${movement.lotNumber}`}
                  >
                    Ver detalhes
                  </summary>
                  <div className="space-y-3 py-3">
                    <p className="font-semibold">Saldos em doses</p>
                    <Balance label="Físico" before={movement.before.onHand} after={movement.after.onHand} />
                    <Balance label="Reservado" before={movement.before.reserved} after={movement.after.reserved} />
                    <Balance label="Bloqueado" before={movement.before.blocked} after={movement.after.blocked} />
                    <Balance label="Disponível" before={movement.before.available} after={movement.after.available} />
                    <p>
                      Variações: físico {signed(movement.onHandDelta)}; reserva {signed(movement.reservedDelta)};
                      bloqueio {signed(movement.blockedDelta)}.
                    </p>
                    <dl className="space-y-2">
                      {Object.entries({
                        "ID do movimento": movement.id,
                        "ID da unidade": movement.unitId,
                        "ID da vacina": movement.vaccineId,
                        "ID do lote": movement.lotId,
                        "ID do documento": movement.document?.id ?? "—",
                        "ID de quem registrou": movement.recordedBy?.id ?? "—",
                        "ID de quem autorizou": movement.authorizedBy?.id ?? "—",
                        "Movimento estornado": movement.reversesId ?? "—",
                        "Movimento do estorno": movement.reversedById ?? "—",
                      }).map(([label, value]) => (
                        <div key={label}>
                          <dt className="text-xs text-muted-foreground">{label}</dt>
                          <dd className="break-all">{value}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                </details>
              </Cell>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
