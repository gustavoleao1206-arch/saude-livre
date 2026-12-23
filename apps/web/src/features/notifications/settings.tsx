"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import * as C from "@sl/contracts";
import { PageHeader } from "@/components/ds/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useSession } from "@/lib/session/session-provider";
import { notificationScope, useNotificationsApi } from "./feed";
import { NotificationError } from "./items";

/** Cada prazo diz do que é: com um nome só, o leitor de tela anunciaria dois campos iguais. */
const daysLabel: Partial<Record<C.NotificationRoutine, string>> = {
  lot_expiring: "Avisar quantos dias antes de o lote vencer",
  inventory_overdue: "Avisar depois de quantos dias sem inventário completo",
  title_due_soon: "Avisar quantos dias antes de o título vencer",
};

export function NotificationSettingsPage() {
  const session = useSession();
  const allowed = session.networkPermissions.includes("admin.settings.manage");
  return (
    <div className="min-w-0 space-y-6">
      <PageHeader
        title="Rotinas de avisos"
        description="Configure os avisos automáticos de toda a rede."
        breadcrumb={[{ label: "Avisos", href: "/avisos" }, { label: "Rotinas" }]}
      />
      {allowed ? (
        <SettingsContent key={notificationScope(session)} />
      ) : (
        <p role="status" className="rounded-lg border bg-card p-6">
          Esta configuração é do Administrador da rede.
        </p>
      )}
    </div>
  );
}
function SettingsContent() {
  const api = useNotificationsApi();
  const [settings, setSettings] = useState<C.NotificationSettingList | null>(null);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let disposed = false;
    api
      .settings()
      .then((value) => {
        if (!disposed) {
          setSettings(value);
          setError(false);
        }
      })
      .catch(() => {
        if (!disposed) setError(true);
      });
    return () => {
      disposed = true;
    };
  }, [api, revision]);
  if (error)
    return (
      <NotificationError
        message="Não foi possível carregar as rotinas."
        retry={() => setRevision((value) => value + 1)}
      />
    );
  if (!settings) return <p role="status">Carregando rotinas…</p>;
  return <SettingsForm settings={settings} />;
}
function SettingsForm({ settings }: { settings: C.NotificationSettingList }) {
  const api = useNotificationsApi();
  const [enabled, setEnabled] = useState(() =>
    Object.fromEntries(settings.items.map((item) => [item.routine, item.enabled])),
  );
  const [days, setDays] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      C.NOTIFICATION_ROUTINES.filter((r) => C.NOTIFICATION_ROUTINE_CATALOG[r].days).map((r) => [
        r,
        String(
          settings.items.find((item) => item.routine === r)?.days ?? C.NOTIFICATION_ROUTINE_CATALOG[r].days!.default,
        ),
      ]),
    ),
  );
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [saveError, setSaveError] = useState(false);
  const daysInputs = useRef<Record<string, HTMLInputElement | null>>({});
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const input = C.NotificationSettingsUpdateSchema.safeParse({
      items: C.NOTIFICATION_ROUTINES.map((routine) => ({
        routine,
        enabled: enabled[routine] ?? C.NOTIFICATION_ROUTINE_CATALOG[routine].enabledByDefault,
        days: C.NOTIFICATION_ROUTINE_CATALOG[routine].days ? Number(days[routine]) : null,
      })),
    });
    if (!input.success) {
      const fields = input.error.issues.flatMap((issue) => {
        const routine = C.NOTIFICATION_ROUTINES[Number(issue.path[1])];
        return routine && issue.path[2] === "days" ? [routine] : [];
      });
      setInvalid(Object.fromEntries(fields.map((routine) => [routine, true])));
      setFeedback("");
      if (fields[0]) daysInputs.current[fields[0]]?.focus();
      return;
    }
    setInvalid({});
    setSaving(true);
    setFeedback("");
    setSaveError(false);
    try {
      await api.updateSettings(input.data);
      setFeedback("Rotinas salvas para toda a rede.");
    } catch {
      setSaveError(true);
      setFeedback("Não foi possível salvar as rotinas. Tente salvar novamente.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <form method="post" noValidate onSubmit={save} className="space-y-6">
      <p className="rounded-lg border bg-muted p-4 text-sm leading-relaxed">
        Ao desligar uma rotina, seus avisos deixam de aparecer para toda a rede. Os avisos sem rotina aparecem sempre.
      </p>
      <fieldset disabled={saving} className="min-w-0 space-y-3">
        <legend className="sr-only">Rotinas prontas</legend>
        {C.NOTIFICATION_ROUTINES.map((routine) => {
          const entry = C.NOTIFICATION_ROUTINE_CATALOG[routine];
          return (
            <div key={routine} className="min-w-0 space-y-4 rounded-lg border bg-card p-4 sm:p-5">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0 space-y-1">
                  <label
                    htmlFor={`routine-${routine}`}
                    className="block text-sm font-semibold [overflow-wrap:anywhere]"
                  >
                    {entry.label}
                  </label>
                  <p className="text-xs text-muted-foreground">
                    {C.NOTIFICATION_SOURCE_LABELS[entry.source]} · {enabled[routine] ? "Ligada" : "Desligada"}
                  </p>
                </div>
                <Switch
                  id={`routine-${routine}`}
                  checked={enabled[routine] ?? C.NOTIFICATION_ROUTINE_CATALOG[routine].enabledByDefault}
                  onCheckedChange={(value) => {
                    setEnabled((previous) => ({ ...previous, [routine]: value }));
                    setFeedback("");
                  }}
                  className="data-unchecked:border-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-foreground motion-reduce:transition-none [&_span]:motion-reduce:transition-none"
                />
              </div>
              {entry.days && (
                <div className="max-w-xs space-y-2">
                  <label htmlFor={`notification-days-${routine}`} className="block text-sm font-medium">
                    {daysLabel[routine] ?? `Antecedência em dias: ${entry.label}`}
                  </label>
                  <Input
                    ref={(node) => {
                      daysInputs.current[routine] = node;
                    }}
                    id={`notification-days-${routine}`}
                    type="number"
                    inputMode="numeric"
                    min={entry.days.min}
                    max={entry.days.max}
                    step={1}
                    value={days[routine] ?? ""}
                    aria-invalid={invalid[routine] || undefined}
                    aria-describedby={`notification-days-help-${routine}`}
                    onChange={(event) => {
                      setDays((previous) => ({ ...previous, [routine]: event.target.value }));
                      setInvalid((previous) => ({ ...previous, [routine]: false }));
                      setFeedback("");
                    }}
                  />
                  <p
                    id={`notification-days-help-${routine}`}
                    className="text-xs text-muted-foreground"
                    role={invalid[routine] ? "alert" : undefined}
                  >
                    {invalid[routine]
                      ? `Informe um número inteiro de ${entry.days.min} a ${entry.days.max} dias.`
                      : `Escolha de ${entry.days.min} a ${entry.days.max} dias.`}
                  </p>
                </div>
              )}
            </div>
          );
        })}
      </fieldset>
      {feedback && (
        <p role={saveError ? "alert" : "status"} className="text-sm">
          {feedback}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={saving}>
          {saving ? "Salvando…" : "Salvar"}
        </Button>
        <Button asChild variant="outline">
          <Link href="/avisos">Voltar aos avisos</Link>
        </Button>
      </div>
    </form>
  );
}
