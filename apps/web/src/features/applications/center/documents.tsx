"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as C from "@sl/contracts";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Loading, Problem, shortDate } from "@/features/finance/workspace/ui";
import { Modal, useLoad } from "@/features/purchases/shared";
import styles from "./center.module.css";
import { dayAndHour, useCenter } from "./shared";
import { zoneOf } from "./url";

const TITLE = { receipt: "Comprovante de aplicação", label: "Etiqueta para o cartão" } as const;
/**
 * O comprovante e a etiqueta de uma dose já registrada. Emitir de novo não registra aplicação nem mexe no estoque: só fica
 * na auditoria quem emitiu.
 */
export function PrintDocument({
  applicationId,
  kind,
  onClose,
}: {
  applicationId: string;
  kind: "receipt" | "label";
  onClose: () => void;
}) {
  const { api } = useCenter();
  const state = useLoad(useCallback(() => api.document(applicationId, { kind }), [api, applicationId, kind]));
  const sheet = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    document.body.classList.add("center-printing");
    return () => document.body.classList.remove("center-printing");
  }, []);
  const doc = state.data;
  return (
    <>
      <Modal
        title={TITLE[kind]}
        description={
          kind === "receipt"
            ? "Confira e imprima, ou escolha “Salvar como PDF” na janela de impressão. Emitir de novo não registra outra aplicação."
            : "Etiqueta de 60 × 40 mm. Imprimir de novo não registra outra aplicação."
        }
        onClose={onClose}
      >
        {state.loading && <Loading />}
        {!state.loading && !!state.error && <Problem state={state} />}
        {doc && (
          <div className="space-y-4">
            <div className="overflow-x-auto rounded-lg border bg-white p-4 text-black">
              {kind === "receipt" ? <Receipt document={doc} /> : <Label document={doc} />}
            </div>
            {failed && (
              <p role="alert" className="text-sm text-danger">
                Não foi possível abrir a impressão. Tente de novo.
              </p>
            )}
            <div className="flex flex-wrap gap-3">
              <Button
                onClick={async () => {
                  setFailed(false);
                  try {
                    await document.fonts?.ready;
                    window.print();
                  } catch {
                    setFailed(true);
                  }
                }}
              >
                <Printer aria-hidden="true" />
                {kind === "receipt" ? "Imprimir ou salvar em PDF" : "Imprimir etiqueta"}
              </Button>
              <Button variant="outline" onClick={onClose}>
                Fechar
              </Button>
            </div>
          </div>
        )}
      </Modal>
      {doc &&
        createPortal(
          <div ref={sheet} className={styles.sheet} data-kind={kind} aria-hidden="true">
            {kind === "receipt" ? <Receipt document={doc} /> : <Label document={doc} />}
          </div>,
          document.body,
        )}
    </>
  );
}

function Receipt({ document: d }: { document: C.VaccinationDocument }) {
  const { session } = useCenter();
  const a = d.application;
  const zone = zoneOf(session, a.unit.id);
  return (
    <article className={styles.receipt}>
      <p>
        <strong>{d.unit.name}</strong>
        <br />
        {d.unit.legalName} · CNPJ {C.formatCnpj(d.unit.cnpj)}
        {d.unit.address && (
          <>
            <br />
            {d.unit.address}
          </>
        )}
      </p>
      <h1>Comprovante de aplicação de vacina</h1>
      <dl>
        <Item label="Paciente" value={d.patient.name} />
        <Item
          label="Nascimento e código"
          value={`${d.patient.birthDate ? shortDate(d.patient.birthDate) : "não informado"} · ${d.patient.code}`}
        />
        <Item label="Vacina" value={a.vaccine.name} />
        <Item label="Dose" value={C.APPLICATION_DOSE_LABELS[a.dose]} />
        <Item label="Produto" value={`${a.product.tradeName} · ${a.product.manufacturer}`} />
        <Item label="Lote e validade" value={`${a.lot.number} · ${shortDate(a.lot.expiresOn)}`} />
        <Item label="Via e local" value={`${C.VACCINE_ROUTE_LABELS[a.route]} · ${C.APPLICATION_SITE_LABELS[a.site]}`} />
        <Item label="Aplicada em" value={dayAndHour(a.applied.at, zone)} />
        <Item
          label="Profissional"
          value={`${a.applied.name} · ${a.vaccinatorRegistry.council} ${a.vaccinatorRegistry.number}/${a.vaccinatorRegistry.uf}`}
        />
        {a.guardian && <Item label="Responsável presente" value={a.guardian.name} />}
      </dl>
      {d.guidance && (
        <>
          <h2>Orientações</h2>
          <p style={{ whiteSpace: "pre-wrap" }}>{d.guidance}</p>
        </>
      )}
      {d.nextDue && (
        <>
          <h2>Próximo retorno</h2>
          <p>
            {d.nextDue.vaccineName} · {shortDate(d.nextDue.on)}
          </p>
        </>
      )}
      <footer>
        Emitido em {dayAndHour(d.issuedAt, zone)} por {d.issuedBy}. Registro {a.id.slice(-8).toUpperCase()}.
      </footer>
    </article>
  );
}
const Item = ({ label, value }: { label: string; value: string }) => (
  <div>
    <dt>{label}</dt>
    <dd>
      <strong>{value}</strong>
    </dd>
  </div>
);
/** O que cabe no quadrinho do cartão de papel. */
function Label({ document: d }: { document: C.VaccinationDocument }) {
  const { session } = useCenter();
  const a = d.application;
  return (
    <article className={styles.labelSheet}>
      <strong>{a.vaccine.name}</strong>
      <span>{d.patient.name}</span>
      <span>
        {C.APPLICATION_DOSE_LABELS[a.dose]} · {dayAndHour(a.applied.at, zoneOf(session, a.unit.id))}
      </span>
      <span>
        Lote {a.lot.number} · val. {shortDate(a.lot.expiresOn)}
      </span>
      <span>
        {a.product.tradeName} · {a.product.manufacturer}
      </span>
      <span>
        {a.applied.name} · {a.vaccinatorRegistry.council} {a.vaccinatorRegistry.number}/{a.vaccinatorRegistry.uf}
      </span>
      <span>{d.unit.name}</span>
    </article>
  );
}
