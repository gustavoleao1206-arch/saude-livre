"use client";
import Image from "next/image";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { date } from "./shared";
import { ApplicationLines, type CardEntry, type CardProps } from "./vaccination-card";
import "./print.css";

function AdultCover({ patient }: Pick<CardProps, "patient">) {
  return (
    <section className="adult-card-cover" aria-label="Capa do cartão">
      <Image
        src="/brand/carteira-vacinas-adulto-capa.jpg"
        width={1045}
        height={975}
        unoptimized
        loading="eager"
        alt="Saúde Livre · Carteira de vacinas · Adulto"
      />
      <dl>
        <div className="adult-card-name">
          <dt className="sr-only">Nome</dt>
          <dd title={patient.displayName}>{patient.displayName}</dd>
        </div>
        <div className="adult-card-birth">
          <dt className="sr-only">Data de nascimento</dt>
          <dd>{patient.birthDate ? date(patient.birthDate) : ""}</dd>
        </div>
      </dl>
    </section>
  );
}

function AdultLines({ entry, timezone }: { entry?: CardEntry; timezone: string }) {
  const session = useSession();
  const external = entry && "source" in entry ? entry.source : undefined;
  const application = entry && "unit" in entry ? entry : undefined;
  const unitTimezone = session.units.find((unit) => unit.id === application?.unit.id)?.timezone ?? timezone;
  const fields = {
    Data: external
      ? date(external.appliedOn)
      : application
        ? new Intl.DateTimeFormat("pt-BR", { timeZone: unitTimezone }).format(new Date(application.applied.at))
        : "  /  /  ",
    Lote: external?.lotNumber ?? application?.lot.number,
    "Unid.": external
      ? `Outro local · ${external.placeName || C.EXTERNAL_DOSE_PLACE_LABELS[external.place]}`
      : application?.unit.name,
    "Ass.": application
      ? `${application.applied.name} · ${application.vaccinatorRegistry.council} ${application.vaccinatorRegistry.number}/${application.vaccinatorRegistry.uf}`
      : undefined,
  };
  return (
    <>
      {!entry && <span className="sr-only">sem registro</span>}
      <dl className="adult-card-lines">
        {Object.entries(fields).map(([label, value]) => (
          <div key={label}>
            <dt>
              {label}
              <span aria-hidden="true">:</span>
            </dt>
            <dd>{value || "\u00a0"}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

export function AdultVaccinationCard({
  patient,
  items,
  externalDoses = [],
  timezone,
  onAdd,
}: CardProps & { onAdd?: (target: C.VaccinationCardTarget) => void }) {
  const { slots, others } = C.placeOnAdultVaccinationCard<CardEntry>([
    ...items,
    ...externalDoses.map(C.externalDoseCardEntry),
  ]);
  return (
    <div className="vaccine-card adult-card">
      {C.ADULT_VACCINATION_CARD_SIDES.map((columns, side) => (
        <div className="adult-card-sheet" key={side}>
          <div className={`adult-card-strip ${side === 0 ? "adult-card-front" : "adult-card-back"}`}>
            {side === 0 && <AdultCover patient={patient} />}
            <section className="adult-card-side" aria-label={side === 0 ? "Frente" : "Verso"}>
              <h3 className="adult-card-side-title">{side === 0 ? "Frente" : "Verso"}</h3>
              <div className="adult-card-grid">
                {columns.map((column) => {
                  const columnSlots = C.adultCardSlots(column);
                  return (
                    <table className="adult-card-column" key={column.key} aria-label={column.title}>
                      <thead>
                        <tr>
                          <th scope="col">{column.title}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Array.from({ length: C.ADULT_VACCINATION_CARD_ROWS }, (_, row) => {
                          const slot = columnSlots[row];
                          const entry = slot ? slots[slot.key] : undefined;
                          return (
                            <tr key={row} className={slot ? undefined : "adult-card-blank"}>
                              <td>
                                {slot && (
                                  <div
                                    role="group"
                                    aria-label={`${column.title} · espaço ${slot.position}`}
                                    className="adult-card-slot"
                                  >
                                    {entry && (column.ungrouped || column.groups.length > 1) && (
                                      <p className="adult-card-vaccine">
                                        {"source" in entry ? entry.source.vaccine.name : entry.vaccine.name}
                                      </p>
                                    )}
                                    <AdultLines entry={entry} timezone={timezone} />
                                    {!entry && onAdd && (
                                      <Button
                                        type="button"
                                        size="sm"
                                        className="vaccine-card-add mt-2 h-auto min-h-8 max-w-full whitespace-normal"
                                        aria-label={`Adicionar dose: ${column.title} · espaço ${slot.position}`}
                                        onClick={() => onAdd(C.adultCardSlotTarget(slot))}
                                      >
                                        Adicionar
                                      </Button>
                                    )}
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  );
                })}
              </div>
            </section>
          </div>
        </div>
      ))}
      {others.length > 0 && (
        <section className="vaccine-card-sheet vaccine-card-others" aria-label="Outras vacinas">
          <h3>Outras vacinas</h3>
          <ul>
            {others.map((entry) => (
              <li key={"source" in entry ? entry.source.id : entry.id}>
                <h4>{"source" in entry ? entry.source.vaccine.name : entry.vaccine.name}</h4>
                <ApplicationLines application={entry} timezone={timezone} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="vaccine-card-note adult-card-note">
        A carteira do adulto segue o modelo impresso da rede e está a validar pelo responsável técnico.
      </p>
    </div>
  );
}
