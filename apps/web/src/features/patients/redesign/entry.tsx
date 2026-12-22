"use client";
import { PatientFormPage } from "../form";
import { PatientRecordPage } from "./record-form";
import type { RecordParams } from "./return";
import { usePatientRedesign } from "./rollout";

/** (ADR-0065) A mesma rota abre a ficha nova ou a anterior, conforme a unidade ativa. Os dados são os mesmos. */
export function PatientFormEntry({ id, params }: { id?: string; params?: RecordParams }) {
  return usePatientRedesign() ? <PatientRecordPage id={id} params={params} /> : <PatientFormPage id={id} />;
}
