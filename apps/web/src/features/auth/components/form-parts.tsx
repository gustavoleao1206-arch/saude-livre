"use client";
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import type { FieldValues, Path, UseFormReturn } from "react-hook-form";
import { Eye, EyeOff } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { ProblemError, problemFieldErrors, problemMessage } from "@/lib/api/problem";

export function StepHeading({ title, children }: { title: string; children?: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, [title]);
  return (
    <div className="space-y-2">
      <h1 ref={ref} tabIndex={-1} className="text-2xl font-semibold tracking-tight">
        {title}
      </h1>
      <div className="text-sm leading-relaxed text-muted-foreground">{children}</div>
    </div>
  );
}
export function PasswordInput(props: ComponentProps<typeof Input>) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <Input {...props} type={visible ? "text" : "password"} className="pr-12" />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="absolute top-0 right-0"
        aria-label={visible ? "Ocultar senha" : "Mostrar senha"}
        aria-pressed={visible}
        onClick={() => setVisible(!visible)}
      >
        {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
      </Button>
    </div>
  );
}
export function RememberDevice({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <Checkbox
          id="remember-device"
          checked={checked}
          onCheckedChange={(value) => onChange(value === true)}
          aria-describedby="remember-help"
        />
        <Label htmlFor="remember-device">Lembrar este dispositivo</Label>
      </div>
      <p id="remember-help" className="text-sm leading-relaxed text-muted-foreground">
        O código será pedido de novo depois do período sem uso definido pela administração (padrão: 4 horas). Desmarque
        em computador compartilhado.
      </p>
    </div>
  );
}
export function Feedback({ message }: { message: string }) {
  return (
    <div aria-live="polite" aria-atomic="true">
      {message && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {message}
        </p>
      )}
    </div>
  );
}
export function useFormFeedback<T extends FieldValues>(form: UseFormReturn<T>) {
  const [message, setMessage] = useState("");
  const [remaining, setRemaining] = useState(0);
  const deadline = useRef(0);
  const mounted = useRef(true);
  const { reset } = form;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      reset();
    };
  }, [reset]);
  useEffect(() => {
    const timer = setInterval(() => setRemaining(Math.max(0, Math.ceil((deadline.current - Date.now()) / 1000))), 1000);
    return () => clearInterval(timer);
  }, []);
  function report(error: unknown, remap?: (path: string) => string) {
    if (!mounted.current) return;
    setMessage(problemMessage(error));
    for (const { path, message } of problemFieldErrors(error))
      form.setError((remap?.(path) ?? path) as Path<T>, { message }, { shouldFocus: true });
    if (error instanceof ProblemError && (error.code === "auth.account_locked" || error.code === "auth.rate_limited")) {
      const seconds = error.problem.retryAfterSeconds ?? 0;
      deadline.current = Date.now() + seconds * 1000;
      setRemaining(seconds);
    }
  }
  return { message, remaining, report, clear: () => setMessage(""), mounted };
}
export function PasswordRules({ password, temporary = false }: { password: string; temporary?: boolean }) {
  const strength = password.length < 12 ? "Abaixo do mínimo" : password.length < 16 ? "Razoável" : "Boa extensão";
  return (
    <div className="rounded-lg bg-muted p-4 text-sm leading-relaxed">
      <ul className="list-inside list-disc">
        <li>Pelo menos 12 caracteres.</li>
        <li>Evite senhas comuns e informações pessoais.</li>
        <li>Diferente da senha {temporary ? "provisória" : "atual"}.</li>
      </ul>
      <p className="mt-2 text-muted-foreground">
        Força estimada: <strong>{strength}</strong>. Indicador apenas informativo; prefira uma frase longa e exclusiva.
      </p>
    </div>
  );
}
