"use client";
import Link from "next/link";
import { PatientFormPage } from "../form";
import { PatientRecordPage } from "./record-form";
import { returnTarget, type RecordParams } from "./return";
import { usePatientRedesign } from "./rollout";

/** (ADR-0065) A mesma rota abre a ficha nova ou a anterior, conforme a unidade ativa. Os dados são os mesmos. */
export function PatientFormEntry({ id, params }: { id?: string; params?: RecordParams }) {
  const redesign = usePatientRedesign();
  if (redesign) return <PatientRecordPage id={id} params={params} />;
  // Com a ficha nova desligada, um termo já enviado ainda abre a pessoa por aqui: o caminho de volta fica à vista.
  const target = returnTarget(params ?? {});
  return (
    <>
      {target && (
        <p className="mb-4">
          <Link className="text-link underline" href={target.href}>
            {target.back}
          </Link>
        </p>
      )}
      {/* (ADR-0066) Quem vem do Envio ao DATASUS chega ao CPF e, depois de salvar, volta para lá. */}
      <PatientFormPage id={id} after={target?.place === "envio" ? target.href : undefined} />
    </>
  );
}
