"use client";
import { useSession } from "@/lib/session/session-provider";
import { useDocumentReadingStatus } from "@/features/finance/document-reader";
import { useState } from "react";
import { useForm, type FieldPath } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as C from "@sl/contracts";
import { FormField } from "@/components/ds/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { problemFieldErrors } from "@/lib/api/problem";
import { PatientDialog, PatientError } from "@/features/patients/shared";
import { useAdmin } from "../components/shared";

const sessionFields = [
  {
    name: "sessionIdleMinutes",
    label: "Inatividade da sessão (min)",
    min: 5,
    max: 240,
    help: "Tempo sem atividade até encerrar a sessão.",
  },
  {
    name: "sessionMaxHours",
    label: "Duração máxima da sessão (h)",
    min: 1,
    max: 24,
    help: "Duração total, mesmo com atividade.",
  },
  {
    name: "mfaReauthIdleHours",
    label: "Pedir o MFA de novo após X horas sem uso",
    min: 1,
    max: 24,
    help: "Prazo sem uso do dispositivo confiável. Padrão: 4 horas.",
  },
] as const;
const limits = [
  {
    name: "documentAiReadsPerMonth",
    label: "Leituras por IA por mês na rede",
    min: 0,
    max: 10000,
    help: "Leituras de fotos e PDFs escaneados com inteligência artificial (cerca de US$ 0,05 cada). 0 desliga.",
  },
  {
    name: "patientSearchesPerHour",
    label: "Buscas de pacientes por hora",
    min: 10,
    max: 5000,
    help: "Total de buscas por usuário em todas as sessões.",
  },
  {
    name: "patientIdentifierMissesPerDay",
    label: "Buscas por documento sem resultado por dia",
    min: 5,
    max: 500,
    help: "Limita tentativas de CPF, CNS ou documento sem correspondência.",
  },
  {
    name: "patientViewsPerDay",
    label: "Cadastros diferentes abertos por dia",
    min: 20,
    max: 5000,
    help: "Reabrir a mesma pessoa não conta como outro cadastro.",
  },
  {
    name: "identifierRevealsPerHour",
    label: "Mostrar documentos completos por hora",
    min: 5,
    max: 500,
    help: "Limita a exibição de CPF, CNS e documento. Não pode passar do limite por dia.",
  },
  {
    name: "identifierRevealsPerDay",
    label: "Mostrar documentos completos por dia",
    min: 10,
    max: 2000,
    help: "Total diário de exibições de documentos completos por usuário.",
  },
] as const;
export function SecurityForm({ defaults }: { defaults: C.SecuritySettings }) {
  const api = useAdmin();
  const session = useSession();
  const readingStatus = useDocumentReadingStatus(
    session.networkPermissions.includes("finance.write") ||
      session.permissions.includes("finance.write") ||
      session.units.some((unit) => unit.permissions?.includes("finance.write")),
  );
  const form = useForm<C.SecuritySettings>({
    resolver: zodResolver(C.SecuritySettingsSchema),
    defaultValues: defaults,
  });
  const [confirm, setConfirm] = useState<boolean>(),
    [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>();
  return (
    <form
      method="post"
      noValidate
      className="surface min-w-0 space-y-6 p-4 sm:p-6"
      onSubmit={form.handleSubmit(async (v) => {
        setError(undefined);
        setSaved(false);
        try {
          const settings = await api.updateSecuritySettings(C.UpdateSecuritySettingsRequestSchema.parse(v));
          form.reset(settings);
          setSaved(true);
        } catch (e) {
          setError(e);
          problemFieldErrors(e).forEach((f) =>
            form.setError(f.path as FieldPath<C.SecuritySettings>, { message: f.message }),
          );
        }
      })}
    >
      <h2 className="text-lg font-semibold">Sessões e MFA</h2>
      <p className="text-sm text-muted-foreground">A inatividade deve ser menor ou igual à duração máxima da sessão.</p>
      <div className="grid gap-4 md:grid-cols-3">
        {sessionFields.map((f) => (
          <FormField
            key={f.name}
            control={form.control}
            name={f.name}
            label={f.label}
            help={`${f.help} De ${f.min} a ${f.max}.`}
          >
            {(field, a) => (
              <Input
                {...a}
                name={field.name}
                ref={field.ref}
                onBlur={field.onBlur}
                type="number"
                min={f.min}
                max={f.max}
                value={typeof field.value === "number" && Number.isFinite(field.value) ? field.value : ""}
                onChange={(e) => field.onChange(e.target.value === "" ? NaN : Number(e.target.value))}
              />
            )}
          </FormField>
        ))}
      </div>
      <div className="rounded-xl border p-4">
        <FormField
          control={form.control}
          name="mfaRequiredForAll"
          label="Exigir MFA de todos os usuários"
          help="Quando ligado, quem ainda não cadastrou o aplicativo autenticador precisa cadastrá-lo na próxima ação"
        >
          {(f, a) => <Switch {...a} checked={!!f.value} onCheckedChange={setConfirm} />}
        </FormField>
        <p className="mt-3 text-sm font-medium">Ligue antes de usar dados reais de pacientes</p>
      </div>
      <h2 className="text-lg font-semibold">Limites de uso</h2>
      <p className="text-sm text-muted-foreground">
        O limite de leituras por IA vale para toda a rede. Os demais limites valem em todas as sessões do usuário e não
        zeram ao sair e entrar.
      </p>
      <div className="grid gap-4 md:grid-cols-2">
        {limits.map((f) => (
          <div key={f.name} className="min-w-0 space-y-2">
            <FormField control={form.control} name={f.name} label={f.label} help={`${f.help} De ${f.min} a ${f.max}.`}>
              {(field, a) => (
                <Input
                  {...a}
                  name={field.name}
                  ref={field.ref}
                  onBlur={field.onBlur}
                  type="number"
                  min={f.min}
                  max={f.max}
                  value={typeof field.value === "number" && Number.isFinite(field.value) ? field.value : ""}
                  onChange={(e) => field.onChange(e.target.value === "" ? NaN : Number(e.target.value))}
                />
              )}
            </FormField>
            {f.name === "documentAiReadsPerMonth" && readingStatus && (
              <div className="text-sm text-muted-foreground">
                <p>
                  Neste mês: {readingStatus.usedThisMonth} de {readingStatus.monthlyLimit} (cerca de US${" "}
                  {new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2 }).format(
                    Number(readingStatus.estimatedCostUsd),
                  )}
                  ).
                </p>
                {!readingStatus.aiEnabled && (
                  <p>A leitura por inteligência artificial não está ligada neste servidor.</p>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
      <PatientError error={error} />
      <p role="status">{saved ? "Alterações salvas." : ""}</p>
      <Button type="submit" loading={form.formState.isSubmitting}>
        Salvar
      </Button>
      {confirm !== undefined && (
        <PatientDialog
          title={confirm ? "Exigir MFA de todos?" : "Desligar MFA para todos?"}
          description={
            confirm
              ? "Quem ainda não cadastrou o aplicativo autenticador, inclusive o próprio administrador, será levado ao cadastro na próxima ação após salvar as configurações."
              : "Desligar reduz a proteção dos dados de pacientes. A alteração entra em vigor após salvar as configurações."
          }
          onClose={() => setConfirm(undefined)}
        >
          <Button type="button" variant="outline" onClick={() => setConfirm(undefined)}>
            Cancelar
          </Button>
          <Button
            type="button"
            onClick={() => {
              form.setValue("mfaRequiredForAll", confirm, { shouldDirty: true });
              setConfirm(undefined);
              setSaved(false);
            }}
          >
            {confirm ? "Confirmar exigência de MFA" : "Confirmar desligamento de MFA"}
          </Button>
        </PatientDialog>
      )}
    </form>
  );
}
