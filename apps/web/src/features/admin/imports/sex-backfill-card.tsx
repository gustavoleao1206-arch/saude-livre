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

const records = (n: number) => `${number(n)} ${n === 1 ? "cadastro" : "cadastros"}`;

/** (ADR-0069) O sexo que falta, deduzido do primeiro nome. Irmão do card das mães (ADR-0040). */
export function SexBackfillCard({ session }: { session: C.SessionContext }) {
  const api = useMemo(() => createPatientsData(session), [session]);
  const [preview, setPreview] = useState<C.SexBackfillPreview>();
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState<{ expectedFillable: number; key: string }>();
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
      setPreview(await api.sexBackfillPreview());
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
      const result = await api.applySexBackfill({ expectedFillable: attempt.expectedFillable }, attempt.key);
      setPreview(result.preview);
      setNotice(
        `${records(result.filled)} ${result.filled === 1 ? "preenchido" : "preenchidos"}.${result.skipped > 0 ? ` ${number(result.skipped)} ${result.skipped === 1 ? "pulado" : "pulados"} porque o cadastro mudou.` : ""}`,
      );
      setOpen(false);
      setAttempt(undefined);
    } catch (cause) {
      setError(problemMessage(cause));
      if (cause instanceof ProblemError && cause.code === "patient.sex_backfill_changed") {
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
    <Card className="min-w-0" role="region" aria-label="Sexo pelo primeiro nome">
      <CardHeader>
        <h2 className="text-lg font-semibold">Sexo pelo primeiro nome</h2>
        <p className="text-sm text-muted-foreground">
          Para os pacientes sem o sexo informado, deduz o sexo do primeiro nome e preenche. Nome usado nos dois sexos
          fica como está. Quem já tem o sexo preenchido, inclusive &ldquo;Não informado&rdquo;, não é alterado.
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
                  ["Pacientes sem o sexo informado", preview.withoutSex],
                  ["O primeiro nome resolve", preview.fillable],
                  ["Feminino", preview.female],
                  ["Masculino", preview.male],
                  ["Nome usado nos dois sexos ou fora da lista", preview.ambiguousName],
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
            <p className="text-sm">Os demais ficam para o balcão, no cadastro de cada paciente.</p>
            {preview.fillable === 0 && <p>Nada a preencher agora.</p>}
            <Button
              ref={trigger}
              disabled={preview.fillable === 0 || checking || busy}
              onClick={() => {
                setAttempt({ expectedFillable: preview.fillable, key: idempotencyKey() });
                setError(undefined);
                setOpen(true);
              }}
            >
              Preencher {records(preview.fillable)}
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
            <DialogTitle>Preencher o sexo de {records(attempt?.expectedFillable ?? 0)} pelo primeiro nome?</DialogTitle>
            <DialogDescription>
              O sexo será deduzido do primeiro nome, não informado pelo paciente. Cada alteração fica no histórico do
              cadastro e pode ser corrigida no balcão.
            </DialogDescription>
          </DialogHeader>
          {busy && <p role="status">Preenchendo os cadastros…</p>}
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
              {error ? "Tentar de novo" : "Preencher"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
