"use client";
import { useCallback } from "react";
import * as C from "@sl/contracts";
import { useFiscal, useLoad, LoadState, Section, Table, dateTime, formatMoney } from "./shared";
import { descriptionModes } from "./description-settings";
export function NoteLines({ lines }: { lines: readonly C.FiscalNoteLine[] }) {
  return (
    <div className="min-w-0 max-w-full break-normal">
      <Table
        caption="Linhas da nota"
        labels={[
          "Vacina / serviço",
          "Pacote",
          "Lote",
          "Validade",
          "Aplicada",
          "Quantidade",
          "Valor unitário",
          "Desconto",
          "Total",
        ]}
      >
        {lines.map((l) => (
          <tr key={l.number}>
            <td>{l.name}</td>
            <td>{l.packageName ?? "—"}</td>
            <td className="whitespace-nowrap">{l.lotNumber ?? "Lote: a registrar na aplicação"}</td>
            <td className="whitespace-nowrap">{l.expiresOn ? C.formatFiscalDate(l.expiresOn) : "—"}</td>
            <td className="whitespace-nowrap">
              {l.applied ? "Sim" : "Não"}
              {l.appliedOn && ` · ${C.formatFiscalDate(l.appliedOn)}`}
            </td>
            <td className="whitespace-nowrap">{l.quantity}</td>
            <td className="whitespace-nowrap">{formatMoney(l.unitPrice)}</td>
            <td className="whitespace-nowrap">{formatMoney(l.discount)}</td>
            <td className="whitespace-nowrap">{formatMoney(l.total)}</td>
          </tr>
        ))}
      </Table>
    </div>
  );
}
export function NoteTaxes({ taxes }: { taxes: C.FiscalNoteTaxes }) {
  return (
    <section className="min-w-0 space-y-3" aria-label="Tributos da nota">
      <h3 className="font-semibold">Tributos da nota</h3>
      <p>Competência: {C.formatFiscalDate(taxes.competence)}</p>
      <p>
        ISS: base {formatMoney(taxes.iss.base)} · {C.formatFiscalPercent(taxes.iss.rate)} ·{" "}
        {formatMoney(taxes.iss.amount)} · {taxes.iss.withheld ? "Retido pelo tomador" : "Não retido"}
      </p>
      {taxes.ibsCbs ? (
        <>
          <p>
            Base IBS/CBS: {formatMoney(taxes.ibsCbs.base)} · CST {taxes.ibsCbs.cst} · cClassTrib{" "}
            {taxes.ibsCbs.classCode}
          </p>
          <div className="min-w-0 max-w-full break-normal">
            <Table caption="Cálculo de IBS e CBS" labels={["Tributo", "Nominal", "Redução", "Efetiva", "Valor"]}>
              {(
                [
                  ["CBS", taxes.ibsCbs.cbs],
                  ["IBS estadual", taxes.ibsCbs.ibsState],
                  ["IBS municipal", taxes.ibsCbs.ibsMunicipal],
                ] as const
              ).map(([label, tax]) => (
                <tr key={label} className="[&_td]:whitespace-nowrap">
                  <td>{label}</td>
                  <td>{C.formatFiscalPercent(tax.nominalRate)}</td>
                  <td>{C.formatFiscalPercent(tax.reduction)}</td>
                  <td>{C.formatFiscalPercent(tax.effectiveRate)}</td>
                  <td>{formatMoney(tax.amount)}</td>
                </tr>
              ))}
            </Table>
          </div>
          <p>Total IBS/CBS: {formatMoney(taxes.ibsCbs.total)}</p>
          <p className="text-sm text-muted-foreground">{taxes.ibsCbs.legalBasis}</p>
        </>
      ) : (
        <p>IBS/CBS: sem regra ou classificação para a competência.</p>
      )}
      <h4 className="font-medium">Tributos aproximados</h4>
      {taxes.approximate ? (
        <>
          <p>
            Federais: {formatMoney(taxes.approximate.federal)} ({C.formatFiscalPercent(taxes.approximate.federalRate)})
            · Estaduais: {formatMoney(taxes.approximate.state)} ({C.formatFiscalPercent(taxes.approximate.stateRate)}) ·
            Municipais: {formatMoney(taxes.approximate.municipal)} (
            {C.formatFiscalPercent(taxes.approximate.municipalRate)})
          </p>
          <p>
            Fonte: {taxes.approximate.source}
            {taxes.approximate.version && ` · ${taxes.approximate.version}`}
          </p>
        </>
      ) : (
        <p>Sem tabela válida de tributos aproximados.</p>
      )}
    </section>
  );
}
export function DocumentContent({ id, revision }: { id: string; revision: string }) {
  const { api, timezone } = useFiscal();
  const state = useLoad(
    useCallback(() => {
      void revision;
      return api.documentContent(id);
    }, [api, id, revision]),
  );
  const snapshot = state.data?.snapshot;
  return (
    <Section title="O que a nota descreveu">
      <LoadState state={state} />
      {state.data &&
        (snapshot ? (
          <>
            <p>
              Retrato de {dateTime(snapshot.createdAt, timezone)} · {descriptionModes[snapshot.mode]}
            </p>
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{snapshot.description}</p>
            {snapshot.additionalInfo && (
              <div>
                <h3 className="font-medium">Informações complementares</h3>
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{snapshot.additionalInfo}</p>
              </div>
            )}
            <NoteLines lines={snapshot.lines} />
            <NoteTaxes taxes={snapshot.taxes} />
            <p className="text-sm text-muted-foreground">
              Gravado na emissão: mudar a vacina, o lote ou o preço depois não muda esta nota.
            </p>
          </>
        ) : (
          <p>A nota ainda não saiu da fila: o retrato é gravado quando ela é preparada para o envio.</p>
        ))}
    </Section>
  );
}
