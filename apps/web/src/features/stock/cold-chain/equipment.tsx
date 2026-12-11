"use client";
import * as C from "@sl/contracts";
import { Field, dateLabel, dateTime, SupplyBadge, useStock } from "../shared";
export const equipmentFields = {
  manufacturer: "Fabricante",
  model: "Modelo",
  serialNumber: "Número de série",
  capacityLiters: "Capacidade (litros)",
  location: "Localização",
  installedOn: "Data de instalação",
  technicalResponsible: "Responsável técnico",
  backupPower: "Energia de reserva",
  contingencyPlan: "Plano de contingência",
} as const;
export function EquipmentFields() {
  return (
    <fieldset className="grid min-w-0 gap-4 sm:grid-cols-2">
      <legend className="mb-3 font-medium">Cadastro complementar (opcional)</legend>
      {Object.entries(equipmentFields).map(([name, label]) => (
        <Field
          key={name}
          name={name}
          label={label}
          options={name === "backupPower" ? C.COLD_EQUIPMENT_BACKUP_POWER_LABELS : undefined}
          type={name === "installedOn" ? "date" : name === "contingencyPlan" ? "textarea" : "text"}
          help={name === "capacityLiters" ? "Em litros, como 280 ou 280,5." : undefined}
          format={name === "capacityLiters" ? (v) => v.replace(",", ".") : undefined}
        />
      ))}
    </fieldset>
  );
}
export function ManualReading({ equipment: e }: { equipment: C.ColdEquipment }) {
  const { timezone } = useStock();
  return (
    <p>
      Registro manual —{" "}
      {e.lastReading ? `última medição em ${dateTime(e.lastReading.measuredAt, timezone)}` : "sem medição"}
    </p>
  );
}
export function EquipmentDates({ equipment: e }: { equipment: C.ColdEquipment }) {
  return (
    <div className="space-y-2">
      <p>
        Próxima manutenção: {dateLabel(e.nextMaintenanceOn)}{" "}
        {e.maintenanceDue && <SupplyBadge warning>Vencida</SupplyBadge>}
      </p>
      <p>
        Próxima calibração: {dateLabel(e.nextCalibrationOn)}{" "}
        {e.calibrationDue && <SupplyBadge warning>Vencida</SupplyBadge>}
      </p>
    </div>
  );
}
export function EquipmentSummary({ equipment: e }: { equipment: C.ColdEquipment }) {
  return (
    <>
      <ManualReading equipment={e} />
      <EquipmentDates equipment={e} />
      <dl className="grid min-w-0 gap-4 sm:grid-cols-2">
        {Object.entries(equipmentFields).map(([name, label]) => {
          const value = e[name as keyof typeof equipmentFields];
          return (
            <div key={name} className="min-w-0 break-words">
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className="whitespace-pre-wrap">
                {name === "installedOn"
                  ? dateLabel(value)
                  : name === "backupPower" && value
                    ? C.COLD_EQUIPMENT_BACKUP_POWER_LABELS[value as C.ColdEquipmentBackupPower]
                    : name === "capacityLiters" && value
                      ? new Intl.NumberFormat("pt-BR").format(Number(value))
                      : value || "—"}
              </dd>
            </div>
          );
        })}
      </dl>
    </>
  );
}
