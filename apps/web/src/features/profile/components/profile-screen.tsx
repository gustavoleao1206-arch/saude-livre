"use client";
import { RecordControls } from "@/components/ds/record-controls";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { PendingAuthStep, SessionContext, SessionList, TrustedDeviceList } from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { PageHeader } from "@/components/ds/page-header";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Feedback } from "@/features/auth/components/form-parts";
import { EnrollmentScreen } from "@/features/auth/components/enrollment-screen";
import { problemMessage } from "@/lib/api/problem";
import { ProfileCalendars } from "../calendars/profile-calendars";
import { ChangePasswordForm } from "./change-password-form";
import * as data from "../data";
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="surface min-w-0 space-y-5 p-5 sm:p-6">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}
type Action = { title: string; description: string; run: () => Promise<void>; exit?: boolean };
/** Sessão com a senha conferida e um passo do login pendente (contratos 0.2.2, revisão final do M01, S5). */
const PENDING_STEP_LABELS: Record<PendingAuthStep, string> = {
  mfa_required: "Aguardando o código do MFA",
  password_change_required: "Aguardando a troca da senha provisória",
  mfa_enrollment_required: "Aguardando o cadastro do MFA",
};
export function ProfileScreen() {
  const session = useSession();
  const router = useRouter();
  const [profile, setProfile] = useState<SessionContext | null>(null);
  const [sessions, setSessions] = useState<SessionList>({ items: [] });
  const [devices, setDevices] = useState<TrustedDeviceList>({ items: [] });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [enrolling, setEnrolling] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const alive = useRef(true);
  const refresh = useCallback(async () => {
    try {
      const nextProfile = await data.getProfile();
      const [nextSessions, nextDevices] = await Promise.all([data.listSessions(), data.listTrustedDevices()]);
      if (alive.current) {
        setProfile(nextProfile);
        setSessions(nextSessions);
        setDevices(nextDevices);
        setError("");
      }
    } catch (error) {
      if (alive.current) setError(problemMessage(error));
    } finally {
      if (alive.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    const timer = setTimeout(() => void refresh(), 0);
    return () => {
      clearTimeout(timer);
      alive.current = false;
    };
  }, [refresh]);
  function ask(next: Action) {
    setActionError("");
    setAction(next);
  }
  async function confirm() {
    if (!action) return;
    setBusy(true);
    setActionError("");
    try {
      await action.run();
      setAction(null);
      if (action.exit) {
        router.replace("/login");
        return;
      }
      setNotice("Alteração concluída.");
      await refresh();
    } catch (error) {
      setActionError(problemMessage(error));
    } finally {
      setBusy(false);
    }
  }
  const date = (value: string) =>
    new Intl.DateTimeFormat("pt-BR", {
      dateStyle: "short",
      timeStyle: "short",
      timeZone: session.units.find((unit) => unit.id === session.activeUnitId)?.timezone ?? "America/Maceio",
    }).format(new Date(value));
  return (
    <div className="space-y-6">
      <PageHeader
        title="Meu perfil"
        description="Seus dados e os acessos à sua conta."
        breadcrumb={[{ label: "Início", href: "/dashboard" }, { label: "Meu perfil" }]}
      />
      <Feedback message={error} />
      {error && (
        <Button
          variant="outline"
          onClick={() => {
            setLoading(true);
            void refresh();
          }}
        >
          Tentar novamente
        </Button>
      )}
      {loading && <p role="status">Carregando sua conta…</p>}
      <p role="status" className="text-sm text-success">
        {notice}
      </p>
      {profile && (
        <>
          <Section title="Dados da conta">
            <dl className="grid gap-5 sm:grid-cols-3">
              {[
                ["Nome", profile.user.name],
                ["E-mail", profile.user.email],
                ["Papéis", profile.user.roleLabel],
              ].map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className="mt-1 break-words font-medium">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="text-sm text-muted-foreground">
              Para atualizar seus dados ou papéis, procure o administrador.
            </p>
          </Section>
          <Section title="Trocar senha">
            <ChangePasswordForm onChanged={refresh} />
          </Section>
          <Section title="Autenticação em duas etapas (MFA)">
            <p className="text-sm">
              {profile.user.mfaEnrolled ? "Autenticador ativo." : "Autenticador ainda não cadastrado."}{" "}
              {profile.user.mfaRequired ? "Obrigatório para os seus papéis." : "Opcional para os seus papéis."}
            </p>
            {profile.user.mfaEnrolled ? (
              <p className="text-sm text-muted-foreground">
                Para trocar o autenticador, solicite a redefinição ao administrador.
              </p>
            ) : enrolling ? (
              <div className="max-w-md">
                <EnrollmentScreen
                  onComplete={() => {
                    setEnrolling(false);
                    setNotice("Autenticador ativado.");
                    void refresh();
                  }}
                />
              </div>
            ) : (
              !profile.user.mfaRequired && <Button onClick={() => setEnrolling(true)}>Ativar MFA</Button>
            )}
          </Section>
          <Section title="Sessões ativas">
            <p className="text-sm text-muted-foreground">
              Horários no fuso da unidade ativa. O endereço IP é exibido parcialmente.
            </p>
            {sessions.items.length === 0 ? (
              <p className="text-sm">Nenhuma sessão ativa.</p>
            ) : (
              <ul className="divide-y">
                {sessions.items.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center justify-between gap-4 py-4">
                    <div className="min-w-0 space-y-1">
                      <p className="break-words font-medium">
                        {item.userAgent ?? "Dispositivo não identificado"}
                        {item.current && " · Esta sessão"}
                      </p>
                      {item.pendingStep && (
                        <p className="text-sm text-warning">
                          {PENDING_STEP_LABELS[item.pendingStep]}: a senha foi digitada corretamente. Se não foi você,
                          encerre esta sessão e troque a senha.
                        </p>
                      )}
                      <p className="text-sm text-muted-foreground">IP: {item.ipHint ?? "Não informado"}</p>
                      <p className="text-sm text-muted-foreground">Última atividade: {date(item.lastSeenAt)}</p>
                    </div>
                    <RecordControls
                      label={`Sessão: ${item.userAgent ?? "dispositivo"}`}
                      remove={{
                        effect: "cancel",
                        recordName: "esta sessão",
                        title: "Encerrar sessão?",
                        description: item.current
                          ? "A sessão será encerrada. Você voltará à tela de login."
                          : "A sessão será encerrada. Esse dispositivo precisará entrar novamente.",
                        onConfirm: async () => {
                          await data.revokeSession(item.id);
                          if (item.current) router.replace("/login");
                          else {
                            setNotice("Alteração concluída.");
                            await refresh();
                          }
                        },
                      }}
                    />
                  </li>
                ))}
              </ul>
            )}
            <Button
              variant="outline"
              className="h-auto min-h-10 whitespace-normal"
              disabled={!sessions.items.some((item) => !item.current)}
              onClick={() =>
                ask({
                  title: "Encerrar todas as outras sessões?",
                  description:
                    "Sua sessão atual continua aberta. Os outros dispositivos confiáveis também serão removidos.",
                  run: data.revokeOtherSessions,
                })
              }
            >
              Encerrar todas as outras
            </Button>
          </Section>
          <Section title="Dispositivos confiáveis">
            <p className="text-sm text-muted-foreground">
              O código será pedido de novo depois do período sem uso definido pela administração (padrão: 4 horas). A
              confiança dura, no máximo, 7 dias.
            </p>
            {devices.items.length === 0 ? (
              <p className="text-sm">Nenhum dispositivo confiável.</p>
            ) : (
              <ul className="divide-y">
                {devices.items.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center justify-between gap-4 py-4">
                    <div className="min-w-0 space-y-1">
                      <p className="break-words font-medium">
                        {item.userAgent ?? "Dispositivo não identificado"}
                        {item.current && " · Este dispositivo"}
                      </p>
                      <p className="text-sm text-muted-foreground">Último uso: {date(item.lastUsedAt)}</p>
                      <p className="text-sm text-muted-foreground">Válido até: {date(item.expiresAt)}</p>
                    </div>
                    <RecordControls
                      label={`Dispositivo: ${item.userAgent ?? "dispositivo"}`}
                      remove={{
                        effect: "cancel",
                        recordName: "este dispositivo",
                        title: "Encerrar confiança neste dispositivo?",
                        description:
                          "A confiança será encerrada. O código MFA será solicitado no próximo login nesse dispositivo.",
                        onConfirm: async () => {
                          await data.revokeTrustedDevice(item.id);
                          setNotice("Alteração concluída.");
                          await refresh();
                        },
                      }}
                    />
                  </li>
                ))}
              </ul>
            )}
            <Button
              variant="outline"
              disabled={devices.items.length === 0}
              onClick={() =>
                ask({
                  title: "Remover todos os dispositivos?",
                  description: "Inclusive este dispositivo. O código MFA será solicitado no próximo login.",
                  run: data.revokeAllTrustedDevices,
                })
              }
            >
              Remover todos
            </Button>
          </Section>
        </>
      )}
      <ProfileCalendars />
      <Dialog
        open={action !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setAction(null);
        }}
      >
        <DialogContent showCloseButton={!busy}>
          <DialogTitle>{action?.title}</DialogTitle>
          <DialogDescription>{action?.description}</DialogDescription>
          <Feedback message={actionError} />
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setAction(null)}>
              Cancelar
            </Button>
            <Button variant="destructive" loading={busy} onClick={() => void confirm()}>
              Confirmar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
