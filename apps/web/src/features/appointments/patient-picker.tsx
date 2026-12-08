"use client";
import { useCallback, useMemo, useState } from "react";
import * as C from "@sl/contracts";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { createPatientsData } from "@/features/patients/data";
import { useDebounced } from "@/features/purchases/shared";
import { useAppointments, useLoad, Loading } from "./shared";

export function PatientPicker({
  value,
  onChange,
}: {
  value?: C.PatientListItem;
  onChange: (patient?: C.PatientListItem) => void;
}) {
  const { session } = useAppointments();
  const patients = useMemo(() => createPatientsData(session), [session]);
  const [query, setQuery] = useState("");
  const term = useDebounced(query);
  const results = useLoad(
    useCallback(
      async () => (term.trim().length >= 3 ? patients.search({ query: term, includeInactive: false }) : null),
      [patients, term],
    ),
  );
  return (
    <section className="surface space-y-4 p-4">
      <h2 className="font-semibold">1. Pessoa</h2>
      {value ? (
        <div className="flex flex-wrap items-center gap-3">
          <p>
            {value.displayName}
            {value.isMinor ? " · menor" : ""}
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              onChange(undefined);
              setQuery("");
            }}
          >
            Trocar pessoa
          </Button>
        </div>
      ) : (
        <>
          <label className="block space-y-2">
            Buscar pessoa por nome
            <Input
              value={query}
              autoComplete="off"
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Digite pelo menos 3 letras"
            />
          </label>
          <Loading loading={results.loading && term.length >= 3} error={results.error} reload={results.reload} />
          <p role="status">
            {results.data
              ? `${results.data.items.filter((p) => p.status === "active").length} pessoas ativas encontradas`
              : "Busque uma pessoa ativa para continuar."}
          </p>
          <ul className="space-y-2">
            {results.data?.items
              .filter((p) => p.status === "active")
              .map((p) => (
                <li key={p.id}>
                  <Button type="button" variant="outline" onClick={() => onChange(p)}>
                    {p.displayName} · {p.age === null ? "Idade não informada" : `${p.age} anos`}
                    {p.isMinor ? " · menor" : ""}
                  </Button>
                </li>
              ))}
          </ul>
        </>
      )}
    </section>
  );
}
