"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { UserPlus } from "lucide-react";
import * as C from "@sl/contracts";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { createPatientsData } from "@/features/patients/data";
import { PatientForm } from "@/features/patients/form";
import { useDebounced } from "@/features/purchases/shared";
import { useAppointments, useLoad, Loading } from "./shared";

export function PatientPicker({
  value,
  onChange,
}: {
  value?: C.PatientListItem;
  onChange: (patient?: C.PatientListItem) => void;
}) {
  const { session, can } = useAppointments();
  const patients = useMemo(() => createPatientsData(session), [session]);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState<number>();
  const creation = useRef(0);
  const [announcement, setAnnouncement] = useState("");
  const [existing, setExisting] = useState<{ id: string; loading: boolean; inactive?: boolean; error?: unknown }>();
  const createButton = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef(false);
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current++;
      creation.current++;
    },
    [],
  );
  useEffect(() => {
    if (creating) title.current?.focus();
    else if (returnFocus.current) {
      createButton.current?.focus();
      returnFocus.current = false;
    }
  }, [creating]);
  const term = useDebounced(query);
  const results = useLoad(
    useCallback(
      async () =>
        !creating && !value && term.trim().length >= 3
          ? patients.search({ query: term, includeInactive: false })
          : null,
      [patients, term, creating, value],
    ),
  );
  const active = results.data?.items.filter((p) => p.status === "active");
  const noResults = !results.loading && !results.error && active?.length === 0 && term === query;
  const initialName = query.trim();
  function select(patient: C.Patient, created = false) {
    request.current++;
    setCreating(undefined);
    setQuery("");
    setExisting(undefined);
    setAnnouncement(
      created
        ? `Cadastro criado. Pessoa escolhida para o agendamento: ${patient.displayName}.`
        : `Pessoa escolhida para o agendamento: ${patient.displayName}.`,
    );
    onChange(patient);
  }
  async function loadExisting(id: string) {
    const current = ++request.current;
    setExisting({ id, loading: true });
    try {
      const patient = await patients.get(id);
      if (current !== request.current) return;
      if (patient.status === "active") select(patient);
      else setExisting({ id, loading: false, inactive: true });
    } catch (error) {
      if (current === request.current) setExisting({ id, loading: false, error });
    }
  }
  return (
    <section className="surface min-w-0 space-y-4 break-words p-4 [&_button]:h-auto [&_button]:min-h-11 [&_button]:max-w-full [&_button]:whitespace-normal">
      <h2 className="font-semibold">1. Pessoa</h2>
      <p role="status">{announcement}</p>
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
              setAnnouncement("");
            }}
          >
            Trocar pessoa
          </Button>
        </div>
      ) : creating ? (
        <div className="min-w-0 space-y-4">
          <h3 ref={title} tabIndex={-1} className="font-semibold focus-visible:outline-2 focus-visible:outline-ring">
            Cadastro novo
          </h3>
          <p className="text-sm text-muted-foreground">
            Preencha o cadastro. Ao salvar, a pessoa já fica escolhida para o agendamento.
          </p>
          {existing && (
            <>
              <Loading
                loading={existing.loading}
                error={existing.error}
                reload={() => void loadExisting(existing.id)}
                retryLabel="Tentar novamente"
              />
              {existing.inactive && (
                <p role="alert" className="text-sm text-danger">
                  Este cadastro está inativo. Reative-o em Pacientes antes de agendar.
                </p>
              )}
            </>
          )}
          <PatientForm
            embedded={{
              initialName:
                !/\p{N}/u.test(initialName) && (initialName.match(/\p{L}/gu)?.length ?? 0) >= 3
                  ? initialName
                  : undefined,
              onCreated: (patient) => {
                if (creating === creation.current) select(patient, true);
              },
              onCancel: () => {
                creation.current++;
                request.current++;
                setExisting(undefined);
                returnFocus.current = true;
                setCreating(undefined);
              },
              onUseExisting: (id) => void loadExisting(id),
            }}
          />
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
          {can("patients.write") && (
            <Button ref={createButton} type="button" variant="outline" onClick={() => setCreating(++creation.current)}>
              <UserPlus aria-hidden="true" />
              Cadastrar nova pessoa
            </Button>
          )}
          <Loading loading={results.loading && term.length >= 3} error={results.error} reload={results.reload} />
          <p role="status">
            {noResults
              ? `Nenhuma pessoa ativa encontrada para "${term.trim()}".`
              : active
                ? `${active.length} pessoas ativas encontradas`
                : "Busque uma pessoa ativa para continuar."}
          </p>
          {noResults && can("patients.write") && (
            <p className="text-sm text-muted-foreground">
              Se a pessoa ainda não tem cadastro, cadastre aqui mesmo, sem sair do agendamento.
            </p>
          )}
          <ul className="space-y-2">
            {active?.map((p) => (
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
