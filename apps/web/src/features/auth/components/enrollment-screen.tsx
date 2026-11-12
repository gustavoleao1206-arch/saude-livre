"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { MfaEnrollConfirmRequestSchema, type MfaEnrollResponse, type MfaEnrollConfirmResponse } from "@sl/contracts";
import { ProblemError } from "@/lib/api/problem";
import { z } from "zod";
import QRCode from "qrcode";
import { FormField } from "@/components/ds/form-field";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { startMfaEnrollment, confirmMfaEnrollment } from "../data";
import { navigateAuthStatus } from "../navigation";
import { StepHeading, RememberDevice, Feedback, PasswordInput, useFormFeedback } from "./form-parts";
const schema = MfaEnrollConfirmRequestSchema.extend({ rememberDevice: z.boolean() });
// Senha atual pedida pela API antes do cadastro (contratos 0.2.2, revisão final do M01, S2).
const passwordSchema = z.object({ currentPassword: z.string().min(1, "Informe a senha atual").max(256) });
export function EnrollmentScreen({ onComplete }: { onComplete?: () => void }) {
  const router = useRouter();
  const [enrollment, setEnrollment] = useState<MfaEnrollResponse | null>(null);
  const [qr, setQr] = useState("");
  const [stage, setStage] = useState<1 | 2 | 3>(1);
  const [result, setResult] = useState<MfaEnrollConfirmResponse | null>(null);
  const [saved, setSaved] = useState(false);
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { code: "", rememberDevice: true },
  });
  const rememberDevice = useWatch({ control: form.control, name: "rememberDevice" });
  const feedback = useFormFeedback(form);
  const [needsPassword, setNeedsPassword] = useState(false);
  const passwordForm = useForm<z.infer<typeof passwordSchema>>({
    resolver: zodResolver(passwordSchema),
    defaultValues: { currentPassword: "" },
  });
  const passwordFeedback = useFormFeedback(passwordForm);
  useEffect(() => {
    let cancelled = false;
    async function start() {
      try {
        const response = await startMfaEnrollment();
        const image = await QRCode.toDataURL(response.otpauthUri, { width: 224, margin: 4, errorCorrectionLevel: "M" });
        if (!cancelled) {
          setEnrollment(response);
          setQr(image);
        }
      } catch (error) {
        if (cancelled) return;
        // Fora do primeiro acesso a API pede a senha atual: mostra o campo (não é um erro).
        if (error instanceof ProblemError && error.code === "auth.password_confirmation_required")
          setNeedsPassword(true);
        else feedback.report(error);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void start();
    return () => {
      cancelled = true;
      setEnrollment(null);
      setQr("");
      setResult(null);
      setSaved(false);
    };
    // A requisição de cadastro só reinicia por ação explícita do usuário.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice("Copiado para a área de transferência.");
    } catch {
      setNotice("Não foi possível copiar. Selecione o texto e copie manualmente.");
    }
  }
  function download() {
    if (!result) return;
    const url = URL.createObjectURL(
      new Blob(
        [
          "Saúde Livre — códigos de recuperação\nGuarde em local seguro. Cada código vale uma vez.\n\n" +
            result.recoveryCodes.join("\n"),
        ],
        { type: "text/plain;charset=utf-8" },
      ),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "saude-livre-codigos-recuperacao.txt";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const confirmPassword = passwordForm.handleSubmit(async ({ currentPassword }) => {
    passwordFeedback.clear();
    try {
      const response = await startMfaEnrollment({ currentPassword });
      const image = await QRCode.toDataURL(response.otpauthUri, { width: 224, margin: 4, errorCorrectionLevel: "M" });
      passwordForm.reset();
      if (passwordFeedback.mounted.current) {
        setEnrollment(response);
        setQr(image);
        setNeedsPassword(false);
      }
    } catch (error) {
      passwordFeedback.report(error);
    }
  });
  const submit = form.handleSubmit(async (input) => {
    feedback.clear();
    try {
      const response = await confirmMfaEnrollment(input);
      form.reset();
      if (feedback.mounted.current) {
        setEnrollment(null);
        setQr("");
        setResult(response);
        setStage(3);
        setNotice("");
      }
    } catch (error) {
      feedback.report(error);
    }
  });
  function finish() {
    if (!saved || !result) return;
    const status = result.status;
    setResult(null);
    setSaved(false);
    if (onComplete) onComplete();
    else navigateAuthStatus(status, router);
  }
  return (
    <div className="space-y-6">
      <StepHeading
        title={
          stage === 3 ? "Guarde seus códigos" : stage === 2 ? "Confirme o autenticador" : "Cadastre o autenticador"
        }
      >
        Etapa {stage} de 3 ·{" "}
        {stage === 3
          ? "Estes 10 códigos aparecem uma única vez. Cada um permite um acesso se você perder o autenticador."
          : stage === 1
            ? needsPassword
              ? "Por segurança, confirme sua senha atual antes de cadastrar o aplicativo autenticador."
              : "No aplicativo autenticador, adicione uma conta e leia o QR ou digite a chave abaixo."
            : "Informe o código de 6 dígitos exibido no aplicativo."}
      </StepHeading>
      <Feedback message={feedback.message} />
      {stage === 1 && (
        <>
          {loading && <p role="status">Preparando seu cadastro…</p>}
          {needsPassword && !enrollment && (
            <form method="post" onSubmit={confirmPassword} noValidate className="space-y-5">
              <Feedback message={passwordFeedback.message} />
              <FormField control={passwordForm.control} name="currentPassword" label="Senha atual">
                {(field, a11y) => <PasswordInput {...field} {...a11y} autoComplete="current-password" />}
              </FormField>
              <Button className="w-full" type="submit" loading={passwordForm.formState.isSubmitting}>
                Confirmar senha
              </Button>
            </form>
          )}
          {enrollment && (
            <>
              <div className="flex justify-center">
                {/* QR local, gerado a partir do contrato; data: é permitido pela CSP. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={qr}
                  width={224}
                  height={224}
                  alt="QR para cadastrar sua conta no aplicativo autenticador"
                  className="max-w-full rounded-lg"
                />
              </div>
              <div className="space-y-2 rounded-lg border p-4">
                <p className="text-sm font-medium">Chave de configuração manual</p>
                <code className="block break-all text-base">{enrollment.secret}</code>
                <Button variant="outline" onClick={() => void copy(enrollment.secret)}>
                  Copiar chave
                </Button>
              </div>
              <Button
                className="w-full"
                onClick={() => {
                  setStage(2);
                  setNotice("");
                }}
              >
                Já adicionei ao aplicativo
              </Button>
            </>
          )}
          {!loading && !enrollment && !needsPassword && (
            <Button
              variant="outline"
              onClick={() => {
                feedback.clear();
                setLoading(true);
                setAttempt((value) => value + 1);
              }}
            >
              Tentar novamente
            </Button>
          )}
        </>
      )}
      {stage === 2 && (
        <form method="post" onSubmit={submit} noValidate className="space-y-5">
          <FormField control={form.control} name="code" label="Código do autenticador">
            {(field, a11y) => (
              <Input
                {...field}
                {...a11y}
                value={String(field.value ?? "")}
                autoComplete="one-time-code"
                inputMode="numeric"
                maxLength={12}
                className="font-mono text-lg tracking-widest"
                onChange={(event) => field.onChange(event.target.value.replace(/\s/g, ""))}
              />
            )}
          </FormField>
          <RememberDevice checked={rememberDevice} onChange={(value) => form.setValue("rememberDevice", value)} />
          <Button className="w-full" type="submit" loading={form.formState.isSubmitting}>
            Ativar autenticador
          </Button>
          <Button type="button" variant="ghost" disabled={form.formState.isSubmitting} onClick={() => setStage(1)}>
            Voltar ao QR
          </Button>
        </form>
      )}
      {stage === 3 && result && (
        <>
          <ul
            aria-label="Códigos de recuperação"
            className="grid grid-cols-1 gap-2 rounded-lg border bg-muted p-4 min-[360px]:grid-cols-2"
          >
            {result.recoveryCodes.map((code) => (
              <li key={code} className="font-mono text-sm">
                {code}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => void copy(result.recoveryCodes.join("\n"))}>
              Copiar códigos
            </Button>
            <Button variant="outline" onClick={download}>
              Baixar .txt
            </Button>
          </div>
          <div className="flex items-start gap-3">
            <Checkbox id="codes-saved" checked={saved} onCheckedChange={(value) => setSaved(value === true)} />
            <Label htmlFor="codes-saved" className="leading-relaxed">
              Guardei os códigos em local seguro
            </Label>
          </div>
          <Button className="w-full" disabled={!saved} onClick={finish}>
            Continuar
          </Button>
        </>
      )}
      <p role="status" className="text-sm text-muted-foreground">
        {notice}
      </p>
      {!onComplete && stage !== 3 && (
        <Button asChild variant="link">
          <Link href="/login">Voltar ao login</Link>
        </Button>
      )}
    </div>
  );
}
