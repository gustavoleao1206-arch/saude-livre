"use client";
import { useRef, useState } from "react";
import Link from "next/link";
import type * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { useSession } from "@/lib/session/session-provider";
import { ageLabel, PatientError, unitToday, usePatients } from "./shared";

export type MotherGuardianInitial = {
  values?: Partial<C.GuardianLinkRequest>;
  search?: string;
};

export function MotherSuggestion({
  patient: p,
  onDone,
  onLinkForm,
}: {
  patient: C.Patient;
  onDone: () => void;
  onLinkForm: (initial?: MotherGuardianInitial) => void;
}) {
  const session = useSession();
  const api = usePatients();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const sending = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const suggestion = p.motherSuggestion;
  if (!suggestion || !session.permissions.includes("patients.write")) return null;
  const { outcome, mother } = suggestion;
  const buttonClass = "h-auto min-h-11 max-w-full whitespace-normal text-left";
  return (
    <aside
      aria-label="Menor sem responsável legal"
      className="min-w-0 space-y-3 rounded-xl border border-warning/40 bg-warning-soft p-4 text-sm text-warning"
    >
      <h3 className="font-semibold">Menor sem responsável legal</h3>
      {outcome === "linkable" && mother && (
        <>
          <p className="break-words">A mãe do cadastro, {mother.displayName}, está cadastrada.</p>
          <p className="break-words">
            {mother.displayName} · {ageLabel(mother, unitToday(session))} · {mother.cpfHint ?? "Sem CPF"}
          </p>
          <Button
            ref={trigger}
            className={buttonClass}
            onClick={() => {
              setError(undefined);
              setConfirm(true);
            }}
          >
            Ligar como mãe e responsável legal
          </Button>
        </>
      )}
      {outcome === "mother_missing_birth_date" && mother && (
        <p className="break-words">
          O cadastro de {mother.displayName} não tem a data de nascimento. Complete o cadastro dela para ligá-la como
          responsável legal.
        </p>
      )}
      {mother && (
        <Link className="block w-fit text-link underline" href={`/pacientes/${mother.id}`}>
          Abrir o cadastro da mãe
        </Link>
      )}
      {outcome === "mother_not_found" && (
        <>
          <p className="break-words">A mãe, {p.motherName}, ainda não está cadastrada.</p>
          <Button
            className={buttonClass}
            onClick={() =>
              onLinkForm({
                values: {
                  relationship: "mother",
                  isLegal: true,
                  isFinancial: true,
                  newGuardian: {
                    fullName: p.motherName ?? "",
                    isPatient: false,
                    phones: [{ number: "", whatsapp: true }],
                  },
                },
              })
            }
          >
            Cadastrar a mãe
          </Button>
        </>
      )}
      {outcome === "ambiguous" && (
        <>
          <p className="break-words">
            Há mais de um cadastro com o nome da mãe, {p.motherName}. Escolha a mãe certa com a pessoa.
          </p>
          <Button
            className={buttonClass}
            onClick={() =>
              onLinkForm({
                search: p.motherName ?? "",
                values: { relationship: "mother", isLegal: true, isFinancial: true, newGuardian: undefined },
              })
            }
          >
            Escolher a mãe
          </Button>
        </>
      )}
      {outcome === "not_eligible" && (
        <>
          <p>
            O cadastro com o nome da mãe não pode ser responsável (inativo, menor de idade, outro sexo, diferença de
            idade ou já vinculado). Vincule o responsável certo.
          </p>
          <Button className={buttonClass} disabled={p.guardians.length >= 4} onClick={() => onLinkForm()}>
            Vincular responsável
          </Button>
        </>
      )}
      <Dialog
        open={confirm}
        onOpenChange={(open) => {
          if (!sending.current) setConfirm(open);
        }}
      >
        <DialogContent
          className="max-h-[90dvh] overflow-y-auto motion-reduce:animate-none"
          showCloseButton={!busy}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
        >
          <DialogTitle>Ligar como mãe e responsável legal?</DialogTitle>
          <DialogDescription className="break-words">
            Confira o cadastro de {mother?.displayName}. Ela será ligada como mãe, responsável legal e financeira. O
            vínculo fica no histórico e pode ser encerrado depois.
          </DialogDescription>
          <PatientError error={error} />
          {busy && <p role="status">Ligando a mãe…</p>}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setConfirm(false)}>
              Voltar
            </Button>
            <Button
              loading={busy}
              onClick={async () => {
                if (sending.current || !mother) return;
                sending.current = true;
                setBusy(true);
                setError(undefined);
                try {
                  await api.linkGuardian(p.id, {
                    guardianId: mother.id,
                    relationship: "mother",
                    isLegal: true,
                    isFinancial: true,
                  });
                  setConfirm(false);
                  onDone();
                } catch (cause) {
                  setError(cause);
                } finally {
                  sending.current = false;
                  setBusy(false);
                }
              }}
            >
              Ligar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </aside>
  );
}
