"use client";
import { useMemo, useRef, useState } from "react";
import type * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { createPatientsData } from "@/features/patients/data";
import { idempotencyKey } from "@/lib/api/idempotency";
import { ProblemError, problemMessage } from "@/lib/api/problem";
import { number } from "./import-summary";

// Ajuste do Claude na integração da T-0068: o singular com 1 ("Ligar 1 mãe", "1 mãe ligada.").
const mothers = (n: number) => `${number(n)} ${n === 1 ? "mãe" : "mães"}`;

export function MotherLinksCard({ session }: { session: C.SessionContext }) {
  const api = useMemo(() => createPatientsData(session), [session]);
  const [preview, setPreview] = useState<C.MotherLinkPreview>();
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState<{ expectedLinkable: number; key: string }>();
  const sending = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const checkButton = useRef<HTMLButtonElement>(null);
  const timezone = session.units.find((unit) => unit.id === session.activeUnitId)?.timezone ?? "America/Maceio";

  async function check(keepError = false) {
    setChecking(true);
    setPreview(undefined);
    if (!keepError) {
      setError(undefined);
      setNotice(undefined);
    }
    try {
      setPreview(await api.motherLinksPreview());
    } catch (cause) {
      setError(problemMessage(cause));
    } finally {
      setChecking(false);
    }
  }

  async function apply() {
    if (sending.current || !attempt) return;
    sending.current = true;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await api.applyMotherLinks({ expectedLinkable: attempt.expectedLinkable }, attempt.key);
      setPreview(result.preview);
      setNotice(
        `${mothers(result.linked)} ${result.linked === 1 ? "ligada" : "ligadas"}.${result.skipped > 0 ? ` ${number(result.skipped)} ${result.skipped === 1 ? "pulada" : "puladas"} porque o cadastro mudou.` : ""}`,
      );
      setOpen(false);
      setAttempt(undefined);
    } catch (cause) {
      setError(problemMessage(cause));
      if (cause instanceof ProblemError && cause.code === "patient.mother_links_changed") {
        setAttempt(undefined);
        await check(true);
        setOpen(false);
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <Card className="min-w-0" role="region" aria-label="Mães como responsáveis legais">
      <CardHeader>
        <h2 className="text-lg font-semibold">Mães como responsáveis legais</h2>
        <p className="text-sm text-muted-foreground">
          Para os menores sem responsável legal, procura a mãe pelo nome entre os cadastrados e liga como mãe,
          responsável legal e financeira. Homônimos não são ligados.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <Button ref={checkButton} variant="outline" disabled={checking || busy || open} onClick={() => void check()}>
          Conferir
        </Button>
        {checking && <p role="status">Conferindo os cadastros…</p>}
        {notice && <p role="status">{notice}</p>}
        {error && !open && (
          <div className="space-y-2">
            <p role="alert" className="text-destructive">
              {error}
            </p>
            {!preview && !checking && (
              <Button variant="outline" onClick={() => void check()}>
                Tentar de novo
              </Button>
            )}
          </div>
        )}
        {preview && (
          <>
            <dl className="space-y-2 text-sm">
              {(
                [
                  ["Menores sem responsável legal", preview.minorsWithoutLegalGuardian],
                  ["Mãe cadastrada encontrada", preview.linkable],
                  ["Mãe ainda não cadastrada", preview.motherNotFound],
                  ["Mais de um cadastro com o nome da mãe", preview.ambiguous],
                  ["Cadastro da mãe sem data de nascimento", preview.motherMissingBirthDate],
                  ["Cadastro com o nome da mãe que não pode ser responsável", preview.notEligible],
                  ["Sem o nome da mãe", preview.withoutMotherName],
                ] as const
              ).map(([label, count], index) => (
                <div
                  key={label}
                  className={`flex items-start justify-between gap-4 ${index === 1 ? "rounded-lg bg-info-soft p-3 font-semibold text-info" : ""}`}
                >
                  <dt className="min-w-0 break-words">{label}:</dt>
                  <dd className="shrink-0 tabular-nums">{number(count)}</dd>
                </div>
              ))}
            </dl>
            <p className="text-sm text-muted-foreground">
              Conferido às{" "}
              {new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: timezone }).format(
                new Date(preview.checkedAt),
              )}
            </p>
            <p className="text-sm">Os demais são ligados no cadastro de cada menor, no balcão.</p>
            {preview.linkable === 0 && <p>Nenhuma mãe a ligar agora.</p>}
            <Button
              ref={trigger}
              disabled={preview.linkable === 0 || checking || busy}
              onClick={() => {
                setAttempt({ expectedLinkable: preview.linkable, key: idempotencyKey() });
                setError(undefined);
                setOpen(true);
              }}
            >
              Ligar {mothers(preview.linkable)}
            </Button>
          </>
        )}
      </CardContent>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!sending.current) setOpen(value);
        }}
      >
        <DialogContent
          className="max-h-[90dvh] overflow-y-auto motion-reduce:animate-none"
          showCloseButton={!busy}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (trigger.current && !trigger.current.disabled ? trigger.current : checkButton.current)?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              Ligar {mothers(attempt?.expectedLinkable ?? 0)} como{" "}
              {attempt?.expectedLinkable === 1 ? "responsável legal e financeira" : "responsáveis legais e financeiras"}
              ?
            </DialogTitle>
            <DialogDescription>
              Cada vínculo fica no histórico do cadastro e pode ser encerrado depois.
            </DialogDescription>
          </DialogHeader>
          {busy && <p role="status">Ligando as mães…</p>}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>
              Voltar
            </Button>
            <Button loading={busy} onClick={() => void apply()}>
              {error ? "Tentar de novo" : "Ligar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
