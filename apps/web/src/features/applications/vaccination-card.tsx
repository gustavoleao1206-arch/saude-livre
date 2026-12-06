"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import { brandImageSource, NetworkBrand } from "@/components/shell/network-brand";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { date, Modal } from "./shared";
import { AdultVaccinationCard } from "./adult-vaccination-card";
import "./print.css";

export type CardProps = {
  patient: C.Patient;
  items: C.VaccineApplication[];
  externalDoses?: C.ExternalDose[];
  timezone: string;
};
const modelNote = "As linhas do cartão seguem o modelo impresso da rede e estão a validar pelo responsável técnico.";

function CardCover({ patient: p }: { patient: C.Patient }) {
  const { brand } = useSession();
  const address = p.address;
  const fields = {
    Nome: p.displayName,
    CPF: p.cpfHint ?? "Ainda sem CPF",
    "Data de nascimento": p.birthDate ? date(p.birthDate) : "",
    "Nome da mãe": p.motherUndeclared === true ? "Mãe não declarada" : p.motherName,
    "Nome do pai":
      p.guardians.find((g) => g.relationship === "father" && g.endedAt === null)?.guardian.displayName ?? "",
    Endereço: address
      ? [address.street, address.number, address.complement, address.district].filter(Boolean).join(" · ")
      : "",
    CEP: address?.postalCode ? C.formatCep(address.postalCode) : "",
    Cidade: address?.city ?? "",
    Estado: address?.uf ?? "",
    Telefone: p.phones[0] ? C.formatPhone(p.phones[0].number) : "",
  };
  return (
    <section className="vaccine-card-cover vaccine-card-sheet" aria-label="Capa do cartão">
      <header className="vaccine-card-brand">
        {brand && brandImageSource(brand.logoUrl) ? (
          <NetworkBrand brand={brand} />
        ) : (
          <Image
            src="/brand/saude-livre-marca-branca.png"
            width={1200}
            height={441}
            unoptimized
            loading="eager"
            alt="Saúde Livre"
          />
        )}
        <h2>Cartão de vacinas</h2>
      </header>
      <dl className="vaccine-card-person">
        {Object.entries(fields).map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value || "\u00a0"}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export type CardEntry = C.VaccineApplication | C.ExternalDoseCardEntry;
export function ApplicationLines({ application, timezone }: { application?: CardEntry; timezone: string }) {
  const external = application && "source" in application ? application.source : undefined;
  const a = application && "unit" in application ? application : undefined;
  const session = useSession();
  const unitTimezone = session.units.find((unit) => unit.id === a?.unit.id)?.timezone ?? timezone;
  const fields = external
    ? {
        "Lab.": external.manufacturer,
        Lote: external.lotNumber,
        Dose: C.APPLICATION_DOSE_LABELS[external.dose],
        Data: date(external.appliedOn),
        "Ass.": `Outro local · ${external.placeName || C.EXTERNAL_DOSE_PLACE_LABELS[external.place]}`,
      }
    : {
        "Lab.": a?.product.manufacturer,
        Lote: a?.lot.number,
        Dose: a ? C.APPLICATION_DOSE_LABELS[a.dose] : undefined,
        Data: a
          ? new Intl.DateTimeFormat("pt-BR", { timeZone: unitTimezone }).format(new Date(a.applied.at))
          : undefined,
        "Ass.": a
          ? `${a.applied.name} · ${a.vaccinatorRegistry.council} ${a.vaccinatorRegistry.number}/${a.vaccinatorRegistry.uf}`
          : undefined,
      };
  return (
    <>
      {external && <span className="vaccine-card-external">Outro local</span>}
      {!application && <span className="sr-only">sem registro</span>}
      <dl className="vaccine-card-lines">
        {Object.entries(fields).map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value || "\u00a0"}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

// Only presentation grouping: placement and dose rules belong to @sl/contracts.
function rowGroups(row: readonly string[]) {
  const groups: { group: C.VaccineCardGroup; count: number }[] = [];
  for (const key of row) {
    const { group } = C.vaccinationCardSlot(key);
    const previous = groups.at(-1);
    if (previous?.group === group) previous.count++;
    else groups.push({ group, count: 1 });
  }
  return groups;
}

export function VaccinationCard({
  patient,
  items,
  externalDoses = [],
  timezone,
  onAdd,
}: CardProps & { onAdd?: (target: C.VaccinationCardTarget) => void }) {
  const { slots, others } = C.placeOnVaccinationCard<CardEntry>(
    [...items, ...externalDoses.map(C.externalDoseCardEntry)],
    patient.birthDate,
  );
  return (
    <div className="vaccine-card">
      <CardCover patient={patient} />
      {C.VACCINATION_CARD_PAGES.map((page, index) => (
        <section
          className="vaccine-card-sheet vaccine-card-page"
          aria-label={`Grade ${index + 1} do cartão`}
          key={index}
        >
          <h3>Cartão de vacinas · {index + 1}/2</h3>
          <div className="vaccine-card-grid">
            {page.map((row, rowIndex) => (
              <table
                key={rowIndex}
                className="vaccine-card-row"
                aria-label={`Grade ${index + 1}, linha ${rowIndex + 1}`}
              >
                <colgroup>
                  {row.map((key) => (
                    <col key={key} />
                  ))}
                </colgroup>
                <thead>
                  <tr>
                    {rowGroups(row).map(({ group, count }, i) => (
                      <th key={i} colSpan={count} scope="colgroup" className={`vaccine-color-${group}`}>
                        {C.VACCINE_CARD_GROUP_LABELS[group]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    {row.map((key) => {
                      const slot = C.vaccinationCardSlot(key);
                      return (
                        <td key={key} className={`vaccine-color-${slot.group}`}>
                          <div
                            className="vaccine-card-slot"
                            role="group"
                            aria-label={`${C.VACCINE_CARD_GROUP_LABELS[slot.group]}${slot.label ? ` · ${slot.label}` : ""}`}
                          >
                            <h4>
                              <span className="vaccine-card-screen-title">
                                {C.VACCINE_CARD_GROUP_LABELS[slot.group]}
                              </span>
                              {slot.label && <span>{slot.label}</span>}
                            </h4>
                            <ApplicationLines application={slots[key]} timezone={timezone} />
                            {!slots[key] && onAdd && (
                              <Button
                                type="button"
                                size="sm"
                                className="vaccine-card-add mt-2 h-auto min-h-8 max-w-full whitespace-normal"
                                aria-label={`Adicionar dose: ${C.VACCINE_CARD_GROUP_LABELS[slot.group]}${slot.label ? ` · ${slot.label}` : ""}`}
                                onClick={() => onAdd(C.vaccinationCardSlotTarget(slot))}
                              >
                                Adicionar
                              </Button>
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                </tbody>
              </table>
            ))}
          </div>
          <p className="vaccine-card-note">{modelNote}</p>
        </section>
      ))}
      {others.length > 0 && (
        <section className="vaccine-card-sheet vaccine-card-others" aria-label="Outras vacinas">
          <h3>Outras vacinas</h3>
          <ul>
            {others.map((a) => (
              <li key={"source" in a ? a.source.id : a.id}>
                <h4>{"source" in a ? a.source.vaccine.name : a.vaccine.name}</h4>
                <ApplicationLines application={a} timezone={timezone} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function PrintVaccinationCard({
  onClose,
  model = "child",
  ...props
}: CardProps & { model?: C.VaccinationCardModel; onClose: () => void }) {
  const printRoot = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    document.body.classList.add("applications-printing");
    return () => document.body.classList.remove("applications-printing");
  }, []);
  async function print() {
    setBusy(true);
    setError(false);
    try {
      await Promise.all(Array.from(printRoot.current?.querySelectorAll("img") ?? []).map((img) => img.decode()));
      await document.fonts?.ready;
      window.print();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Modal
        title="Imprimir cartão"
        description={
          model === "adult"
            ? "A carteira sai em duas folhas (frente e verso), no tamanho do modelo impresso, no centro da folha A4. Imprima frente e verso e recorte."
            : "O cartão inclui os dados da pessoa, as duas grades e outras vacinas quando houver. Aplicações estornadas e doses anuladas ficam apenas no histórico. A situação vacinal não entra na impressão."
        }
        onClose={onClose}
      >
        <p>Impressão em A4 paisagem, com cores.</p>
        {error && <p role="alert">Não foi possível preparar a impressão. Tente novamente.</p>}
        <Button loading={busy} onClick={() => void print()}>
          Imprimir
        </Button>
      </Modal>
      {createPortal(
        <div ref={printRoot} className="applications-booklet">
          {model === "adult" ? <AdultVaccinationCard {...props} /> : <VaccinationCard {...props} />}
        </div>,
        document.body,
      )}
    </>
  );
}
