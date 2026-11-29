"use client";
import { useCallback, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { problemFieldErrors } from "@/lib/api/problem";
import { createCatalogData } from "@/features/catalog/data";
import { allPages } from "@/features/purchases/shared";
import { unitToday } from "@/features/patients/shared";
import { date, dateTime, ErrorNotice, Field, LoadState, Modal, selectClass, useApplications, useLoad } from "./shared";

export function ExternalDoseForm({
  patientId,
  onClose,
  onDone,
}: {
  patientId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { api, session } = useApplications();
  const catalog = useMemo(() => createCatalogData(session), [session]);
  const vaccines = useLoad(
    useCallback(() => allPages((cursor) => catalog.listVaccines({ cursor, limit: 100 })), [catalog]),
  );
  const [search, setSearch] = useState("");
  const [outside, setOutside] = useState(false);
  const [error, setError] = useState<unknown>();
  const latch = useRef(false);
  const form = useForm({
    resolver: zodResolver(C.ExternalDoseCreateRequestSchema),
    defaultValues: {
      vaccineId: null,
      vaccineName: "",
      cardGroup: null,
      dose: "D1",
      appliedOn: "",
      place: "public_network",
      placeName: "",
      lotNumber: "",
      manufacturer: "",
      source: "vaccination_card",
    },
  });
  const busy = form.formState.isSubmitting;
  const selected = useWatch({ control: form.control, name: "vaccineId" });
  const cardGroup = useWatch({ control: form.control, name: "cardGroup" });
  const fieldError = (name: keyof C.ExternalDoseCreateRequest) => form.formState.errors[name]?.message;
  const a11y = (name: keyof C.ExternalDoseCreateRequest) => ({
    id: `external-${name}`,
    "aria-invalid": !!fieldError(name),
    "aria-describedby": fieldError(name) ? `external-${name}-error` : undefined,
  });
  function textField(
    name: "vaccineName" | "appliedOn" | "placeName" | "lotNumber" | "manufacturer",
    label: string,
    maxLength?: number,
  ) {
    return (
      <Field id={`external-${name}`} label={label} error={fieldError(name)}>
        <Input
          {...form.register(name)}
          {...a11y(name)}
          type={name === "appliedOn" ? "date" : "text"}
          max={name === "appliedOn" ? unitToday(session) : undefined}
          maxLength={maxLength}
        />
      </Field>
    );
  }
  function selectField(name: "dose" | "place" | "source", label: string, labels: Record<string, string>) {
    return (
      <Field id={`external-${name}`} label={label} error={fieldError(name)}>
        <select {...form.register(name)} {...a11y(name)} className={selectClass}>
          {Object.entries(labels).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
      </Field>
    );
  }
  return (
    <Modal
      title="Registrar dose de outro local"
      description="Registre a dose do cartão antigo, do SUS ou da declaração da pessoa."
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        method="post"
        autoComplete="off"
        noValidate
        className="space-y-4"
        onSubmit={(event) => {
          void form.handleSubmit(async (input) => {
            if (latch.current) return;
            latch.current = true;
            setError(undefined);
            try {
              await api.recordExternalDose(patientId, input);
              onDone();
            } catch (e) {
              setError(e);
              for (const { path, message } of problemFieldErrors(e)) {
                if (path in input) form.setError(path as keyof C.ExternalDoseCreateRequest, { message });
              }
            } finally {
              latch.current = false;
            }
          })(event);
        }}
      >
        <ErrorNotice error={error} />
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <Field id="external-search" label="Buscar vacina no catálogo">
            <Input id="external-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </Field>
          <LoadState loading={vaccines.loading} error={vaccines.error} retry={vaccines.refresh} />
          <Field
            id="external-vaccineId"
            label="Vacina"
            error={fieldError("vaccineId") || (!outside ? fieldError("vaccineName") : undefined)}
          >
            <select
              id="external-vaccineId"
              className={selectClass}
              value={outside ? "outside" : (selected ?? "")}
              aria-invalid={!!fieldError("vaccineId") || (!outside && !!fieldError("vaccineName"))}
              aria-describedby={
                fieldError("vaccineId") || (!outside && fieldError("vaccineName"))
                  ? "external-vaccineId-error"
                  : undefined
              }
              onChange={(e) => {
                const isOutside = e.target.value === "outside";
                setOutside(isOutside);
                form.setValue("vaccineId", isOutside ? null : e.target.value || null);
                form.setValue("vaccineName", "");
                form.setValue("cardGroup", null);
                form.clearErrors(["vaccineId", "vaccineName"]);
              }}
            >
              <option value="">Selecione a vacina</option>
              <option value="outside">Vacina fora do catálogo</option>
              {(vaccines.data ?? [])
                .filter(
                  (v) =>
                    v.id === selected ||
                    C.normalizeCatalogName(`${v.name} ${v.abbreviation ?? ""}`).includes(
                      C.normalizeCatalogName(search),
                    ),
                )
                .map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
            </select>
          </Field>
          {outside && (
            <>
              {textField("vaccineName", "Nome da vacina", 120)}
              <Field id="external-cardGroup" label="Linha no cartão" error={fieldError("cardGroup")}>
                <select
                  {...a11y("cardGroup")}
                  className={selectClass}
                  value={cardGroup ?? ""}
                  onChange={(e) => form.setValue("cardGroup", (e.target.value || null) as C.VaccineCardGroup | null)}
                >
                  <option value="">Outras vacinas</option>
                  {Object.entries(C.VACCINE_CARD_GROUP_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>
            </>
          )}
          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            {selectField("dose", "Dose", C.APPLICATION_DOSE_LABELS)}
            {textField("appliedOn", "Data da aplicação")}
            {selectField("place", "Onde foi aplicada", C.EXTERNAL_DOSE_PLACE_LABELS)}
            {textField("placeName", "Nome do local (opcional)", 120)}
            {textField("lotNumber", "Lote (opcional)", 40)}
            {textField("manufacturer", "Fabricante (opcional)", 80)}
          </div>
          {selectField("source", "De onde veio a informação", C.EXTERNAL_DOSE_SOURCE_LABELS)}
        </fieldset>
        <div className="flex flex-wrap gap-3">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={busy}>
            Registrar dose
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function ExternalDoses({
  doses,
  timezone,
  canWrite,
  onVoid,
}: {
  doses: C.ExternalDose[];
  timezone: string;
  canWrite: boolean;
  onVoid: (dose: C.ExternalDose) => void;
}) {
  return (
    <section aria-label="Doses de outro local" className="surface min-w-0 space-y-4 p-4 sm:p-6">
      <h2 className="text-lg font-semibold">Doses de outro local</h2>
      {!doses.length && <p>Nenhuma dose de outro local registrada</p>}
      <ul className="space-y-4">
        {doses.map((dose) => (
          <li key={dose.id} className="space-y-3 break-words rounded-lg border p-4">
            <div className={dose.voided ? "space-y-1 line-through" : "space-y-1"}>
              <h3 className="font-semibold">
                {dose.vaccine.name} · {C.APPLICATION_DOSE_LABELS[dose.dose]}
              </h3>
              <p>
                {date(dose.appliedOn)} · {C.EXTERNAL_DOSE_PLACE_LABELS[dose.place]}
                {dose.placeName ? ` · ${dose.placeName}` : ""}
              </p>
              <p className="text-sm">Origem: {C.EXTERNAL_DOSE_SOURCE_LABELS[dose.source]}</p>
              <p className="text-sm">
                Registrada por {dose.recorded.name} em {dateTime(dose.recorded.at, timezone)}
              </p>
            </div>
            {dose.voided ? (
              <div className="text-sm">
                <p className="font-semibold">Dose anulada</p>
                <p>
                  Por {dose.voided.name} em {dateTime(dose.voided.at, timezone)}
                </p>
                <p>Motivo: {dose.voided.reason}</p>
              </div>
            ) : (
              canWrite && (
                <Button variant="outline" aria-label={`Anular ${dose.vaccine.name}`} onClick={() => onVoid(dose)}>
                  Anular<span className="sr-only"> {dose.vaccine.name}</span>
                </Button>
              )
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function VoidExternalDose({
  dose,
  onClose,
  onDone,
}: {
  dose: C.ExternalDose;
  onClose: () => void;
  onDone: () => void;
}) {
  const { api } = useApplications();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<unknown>();
  const [fieldError, setFieldError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const latch = useRef(false);
  return (
    <Modal
      title="Anular dose de outro local"
      description={`${dose.vaccine.name}. O registro permanece na lista com o motivo da anulação.`}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        method="post"
        autoComplete="off"
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (latch.current) return;
          const parsed = C.ExternalDoseVoidRequestSchema.safeParse({ reason });
          if (!parsed.success) {
            setFieldError("Informe o motivo da anulação (de 3 a 300 caracteres).");
            return;
          }
          latch.current = true;
          setBusy(true);
          setError(undefined);
          setFieldError(undefined);
          try {
            await api.voidExternalDose(dose.id, parsed.data);
            onDone();
          } catch (e) {
            setError(e);
            setFieldError(problemFieldErrors(e).find((f) => f.path === "reason")?.message);
          } finally {
            latch.current = false;
            setBusy(false);
          }
        }}
      >
        <ErrorNotice error={error} />
        <Field id="void-reason" label="Motivo da anulação" error={fieldError}>
          <Textarea
            id="void-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={300}
            disabled={busy}
            aria-invalid={!!fieldError}
            aria-describedby={fieldError ? "void-reason-error" : undefined}
          />
        </Field>
        <div className="flex flex-wrap gap-3">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={busy}>
            Confirmar anulação
          </Button>
        </div>
      </form>
    </Modal>
  );
}
