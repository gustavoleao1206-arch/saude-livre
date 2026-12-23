"use client";
import { useCallback, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, CheckCircle2, CircleDashed, PlugZap } from "lucide-react";
import { toast } from "sonner";
import * as C from "@sl/contracts";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/ds/empty-state";
import { ErrorNotice } from "@/features/applications/shared";
import { Chip, Loading, Panel, Problem, shortDate } from "@/features/finance/workspace/ui";
import { useLoad } from "@/features/purchases/shared";
import { localMeasurement, measurementIso } from "@/features/stock/cold-chain/time";
import { formatDateTimeIn } from "@/lib/format";
import { useSession } from "@/lib/session/session-provider";
import { createOfficialRecordsData, type OfficialRecordsData } from "./data";
import { sendsHref } from "./return";
import { connection, ENVIRONMENT_NAMES } from "./view";

const TITLE = "Configuração do Envio ao DATASUS";
const FISCAL = "/fiscal/configuracao";

/** Só para quem administra as unidades. Nenhum segredo aparece aqui: o certificado fica no cofre do servidor. */
export function OfficialRecordsSettings() {
  const s = useSession();
  const allowed = s.networkPermissions.includes("admin.units.manage");
  return (
    <div className="@container min-w-0 space-y-5">
      <header>
        <Link
          href={sendsHref()}
          className="mb-1 inline-flex min-h-6 items-center gap-1.5 text-sm font-medium text-link hover:underline"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          Envio ao DATASUS
        </Link>
        <h1 className="text-xl font-bold tracking-tight sm:text-[28px] sm:leading-9">{TITLE}</h1>
        <p className="mt-0.5 text-sm text-muted-foreground">
          Cada unidade envia com o próprio CNES, credencial e certificado. Uma nunca usa os dados da outra.
        </p>
      </header>
      {allowed ? (
        <Units key={[s.tenant.id, s.user.id].join(":")} />
      ) : (
        <EmptyState
          title="Você não tem acesso a esta área"
          description="Só quem administra as unidades da rede configura o envio. Procure o administrador."
        />
      )}
    </div>
  );
}

function Units() {
  const session = useSession();
  const [data] = useState(() => createOfficialRecordsData(session));
  const state = useLoad(useCallback(() => data.settings(), [data]));
  const [saved, setSaved] = useState<Record<string, C.OfficialRecordUnitSettings>>({});
  const settings = state.data;
  const { terminology } = settings ?? {};
  return (
    <>
      <Problem state={state} />
      {!settings && !state.error && <Loading rows={3} />}
      {settings && settings.provider !== "fhir" && (
        <p className="rounded-lg border bg-card px-4 py-3 text-sm">
          {settings.provider === "disabled" ? (
            <>
              <strong className="font-semibold">O envio oficial ainda não foi liberado no servidor.</strong> Dá para
              deixar a credencial cadastrada. Nenhuma dose sai antes da liberação.
            </>
          ) : (
            <>
              <strong className="font-semibold">Demonstração.</strong> Nenhum registro sai para a RNDS.
            </>
          )}
        </p>
      )}
      {settings?.units.map((u) => {
        const unit = saved[u.unit.id] ?? u;
        return (
          <UnitCard
            key={u.unit.id}
            value={unit}
            environment={settings.environment}
            data={data}
            onSaved={(value) => setSaved((all) => ({ ...all, [value.unit.id]: value }))}
            onStale={() => {
              setSaved({});
              state.reload();
            }}
          />
        );
      })}
      {terminology && (
        <Panel title="Tabelas oficiais">
          <div className="space-y-2 px-4 py-3 text-sm">
            {terminology.overdue && (
              <p className="rounded-lg bg-warning-soft px-3 py-2 text-warning">
                <strong className="font-semibold">Hora de conferir as tabelas.</strong> Peça ao suporte para comparar
                com a versão mais nova do DATASUS e do PNI.
              </p>
            )}
            <p>
              Padrão do registro: <strong className="font-semibold">{terminology.profile}</strong>, de{" "}
              {shortDate(terminology.profileDate)}.
            </p>
            <p>
              Doses permitidas: <strong className="font-semibold">{terminology.doses}</strong>, de{" "}
              {shortDate(terminology.dosesDate)}.
            </p>
            <p className="text-muted-foreground">
              Conferidas em {shortDate(terminology.reviewedOn)}. Próxima conferência até{" "}
              {shortDate(terminology.reviewDueOn)}.
            </p>
          </div>
        </Panel>
      )}
    </>
  );
}

const CHECK_ICONS = { ok: CheckCircle2, warning: AlertTriangle, pending: CircleDashed } as const;
const CHECK_TONES = { ok: "text-success", warning: "text-warning", pending: "text-danger" } as const;
const CHECK_WORDS = { ok: "Em ordem", warning: "Atenção", pending: "Falta resolver" } as const;
/** Onde cada conferência se resolve. */
const CHECK_LINKS: Partial<Record<C.OfficialRecordCheck["key"], (unitId: string) => readonly [string, string]>> = {
  cnes: (id) => [`/unidades?voltar=envio&unidade=${id}`, "Abrir a unidade"],
  certificate: () => [FISCAL, "Abrir a configuração fiscal"],
  professionals: () => ["/usuarios", "Abrir os usuários"],
  vaccines: () => ["/catalogo", "Abrir o catálogo"],
};

function UnitCard({
  value,
  environment,
  data,
  onSaved,
  onStale,
}: {
  value: C.OfficialRecordUnitSettings;
  environment: C.OfficialRecordEnvironment | null;
  data: OfficialRecordsData;
  onSaved: (value: C.OfficialRecordUnitSettings) => void;
  onStale: () => void;
}) {
  const { unit } = value;
  const link = connection([{ id: unit.id, name: unit.name, timezone: unit.timezone, channel: value.channel }]);
  return (
    <Panel title={unit.name} aside={<Chip tone={link.tone}>{link.text}</Chip>}>
      <div className="grid gap-x-8 gap-y-5 px-4 py-4 @3xl:grid-cols-2">
        <div className="min-w-0 space-y-3">
          <h3 className="text-sm font-semibold">O que o envio precisa</h3>
          <ul className="space-y-2.5 text-sm">
            {value.checks.map((c) => {
              const Icon = CHECK_ICONS[c.status];
              const target = c.status !== "ok" ? CHECK_LINKS[c.key]?.(unit.id) : undefined;
              return (
                <li key={c.key} className="flex gap-3">
                  <Icon className={cn("mt-0.5 size-4 shrink-0", CHECK_TONES[c.status])} aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="font-medium">
                      {c.label} <span className="sr-only">: {CHECK_WORDS[c.status]}</span>
                    </p>
                    <p className="text-muted-foreground">
                      {c.message}{" "}
                      {target && (
                        <Link href={target[0]} className="font-medium text-link underline">
                          {target[1]}
                        </Link>
                      )}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
        <CredentialArea value={value} environment={environment} data={data} onSaved={onSaved} onStale={onStale} />
      </div>
    </Panel>
  );
}

/**
 * A credencial da unidade: os dados, o teste de conexão e o formulário que liga ou pausa. A tela da matriz (ADR-0075) usa
 * esta mesma área e passa o que falta antes de cada passo, para o motivo aparecer junto do controle.
 */
export function CredentialArea({
  value,
  environment,
  data,
  onSaved,
  onStale,
  beforeTest,
  beforeEnabling,
}: {
  value: C.OfficialRecordUnitSettings;
  environment: C.OfficialRecordEnvironment | null;
  data: OfficialRecordsData;
  onSaved: (value: C.OfficialRecordUnitSettings) => void;
  onStale: () => void;
  /** Por que o teste ainda não pode ser feito. Presente, o botão espera. */
  beforeTest?: string;
  /** O que falta para ligar, no lugar do aviso geral. */
  beforeEnabling?: string;
}) {
  const { unit, credential, connection: last } = value;
  const [editing, setEditing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<unknown>();
  const latch = useRef(false);
  const why = `teste-${unit.id}`;
  const test = async () => {
    if (latch.current) return;
    latch.current = true;
    setTesting(true);
    setError(undefined);
    try {
      const result = await data.testConnection(unit.id);
      onSaved(result.settings);
      if (result.ok) toast.success(result.message);
      else toast.error(result.message);
    } catch (cause) {
      setError(cause);
    } finally {
      latch.current = false;
      setTesting(false);
    }
  };
  return (
    <div className="min-w-0 space-y-4">
      <h3 className="text-sm font-semibold">
        Credencial
        {environment && environment !== "simulated" ? ` de ${ENVIRONMENT_NAMES[environment].toLowerCase()}` : ""}
      </h3>
      {editing || !credential ? (
        <CredentialForm
          key={credential?.version ?? "nova"}
          value={value}
          data={data}
          onCancel={credential ? () => setEditing(false) : undefined}
          onSaved={(next, message) => {
            setEditing(false);
            onSaved(next);
            toast.success(message);
          }}
          onStale={onStale}
          beforeEnabling={beforeEnabling}
        />
      ) : (
        <>
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            <Fact label="Identificador do solicitante">{credential.requesterId}</Fact>
            <Fact label="CNES autorizado">{credential.authorizedCnes}</Fact>
            <Fact label="Validade da credencial">
              {credential.validUntil ? shortDate(credential.validUntil) : "Não informada"}
            </Fact>
            <Fact label="Início do envio por aqui">
              {credential.sendsFrom ? formatDateTimeIn(credential.sendsFrom, unit.timezone) : "Ainda não definido"}
            </Fact>
            <Fact label="Envio desta unidade">{credential.enabled ? "Ligado" : "Pausado"}</Fact>
            <Fact label="Última mudança">
              {formatDateTimeIn(credential.updated.at, unit.timezone)}, por {credential.updated.name}
            </Fact>
          </dl>
          {last && (
            <p className="text-sm text-muted-foreground">
              Último teste em {formatDateTimeIn(last.at, unit.timezone)}: {last.message}
            </p>
          )}
          <ErrorNotice error={error} />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              loading={testing}
              disabled={!!beforeTest}
              aria-describedby={beforeTest ? why : undefined}
              onClick={() => void test()}
            >
              <PlugZap aria-hidden="true" />
              Testar conexão
            </Button>
            <Button size="sm" variant="outline" disabled={testing} onClick={() => setEditing(true)}>
              {credential.enabled ? "Alterar ou pausar" : "Alterar ou ligar"}
            </Button>
          </div>
          {beforeTest && (
            <p id={why} className="text-sm text-muted-foreground">
              {beforeTest}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            O teste entra na RNDS e sai. Nenhuma dose é criada nem enviada.
          </p>
        </>
      )}
    </div>
  );
}
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-medium break-words">{children}</dd>
    </div>
  );
}

function Labeled({
  label,
  help,
  error,
  children,
}: {
  label: string;
  help?: string;
  error?: string;
  children: (props: { id: string; "aria-invalid": boolean; "aria-describedby": string | undefined }) => ReactNode;
}) {
  const id = useId();
  const described = [help && `${id}-help`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;
  return (
    <div className="min-w-0 space-y-1.5 text-sm">
      <label htmlFor={id} className="block font-medium">
        {label}
      </label>
      {children({ id, "aria-invalid": !!error, "aria-describedby": described })}
      {help && (
        <p id={`${id}-help`} className="text-xs text-muted-foreground">
          {help}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** A credencial vem do portal do DATASUS. Trocou a credencial ou o CNES, o teste é refeito antes de ligar. */
function CredentialForm({
  value,
  data,
  onCancel,
  onSaved,
  onStale,
  beforeEnabling,
}: {
  value: C.OfficialRecordUnitSettings;
  data: OfficialRecordsData;
  onCancel?: () => void;
  onSaved: (value: C.OfficialRecordUnitSettings, message: string) => void;
  onStale: () => void;
  beforeEnabling?: string;
}) {
  const { unit, credential } = value;
  const [requesterId, setRequester] = useState(credential?.requesterId ?? "");
  const [cnes, setCnes] = useState(credential?.authorizedCnes ?? unit.cnes ?? "");
  const [validUntil, setValid] = useState(credential?.validUntil ?? "");
  const started = credential?.sendsFrom ? localMeasurement(credential.sendsFrom, unit.timezone) : "";
  const [start, setStart] = useState(started);
  const [enabled, setEnabled] = useState(credential?.enabled ?? false);
  const [sole, setSole] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const latch = useRef(false);
  const wasOn = !!credential?.enabled;
  /** Outra credencial ou outro CNES: a conexão precisa ser testada de novo. A validade não muda o acesso. */
  const swapped =
    requesterId.trim() !== (credential?.requesterId ?? "") || cnes.trim() !== (credential?.authorizedCnes ?? "");
  // A mesma regra do servidor: só liga com tudo conferido e a conexão testada com esta credencial. O que já está ligado
  // continua ligado ao salvar outro campo, mesmo com a RNDS fora do ar.
  const canEnable = !!credential && !swapped && (value.readyToEnable || wasOn);
  const on = enabled && canEnable;
  const asks = on && (!wasOn || start !== started);
  const pauses = wasOn && !on;
  const dirty = !credential || swapped || validUntil !== (credential.validUntil ?? "") || on !== wasOn || asks;
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (latch.current) return;
    setError(undefined);
    const parsed = C.OfficialRecordSettingsUpdateSchema.safeParse({
      requesterId,
      authorizedCnes: cnes,
      validUntil: validUntil || null,
      sendsFrom: !start ? null : start === started ? credential!.sendsFrom : measurementIso(start, unit.timezone),
      enabled: on,
      soleSender: asks ? sole : on,
      ...(credential ? { version: credential.version } : {}),
    });
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setErrors({});
    latch.current = true;
    setBusy(true);
    try {
      const next = await data.saveSettings(unit.id, parsed.data);
      onSaved(
        next,
        on && !wasOn
          ? "Envio ligado nesta unidade."
          : wasOn && !on
            ? "Envio pausado. As doses ficam guardadas na fila."
            : "Configuração salva.",
      );
    } catch (cause) {
      setError(cause);
    } finally {
      latch.current = false;
      setBusy(false);
    }
  };
  return (
    <form method="post" autoComplete="off" className="space-y-4" onSubmit={(e) => void save(e)}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Labeled
          label="Identificador do solicitante"
          help="Aparece no portal do DATASUS depois que a credencial é aprovada."
          error={errors.requesterId}
        >
          {(p) => <Input {...p} value={requesterId} maxLength={40} onChange={(e) => setRequester(e.target.value)} />}
        </Labeled>
        <Labeled label="CNES autorizado" help="O mesmo do cadastro da unidade." error={errors.authorizedCnes}>
          {(p) => (
            <Input
              {...p}
              value={cnes}
              inputMode="numeric"
              maxLength={7}
              onChange={(e) => setCnes(e.target.value.replace(/\D/g, ""))}
            />
          )}
        </Labeled>
        <Labeled label="Validade da credencial (se houver)" error={errors.validUntil}>
          {(p) => <Input {...p} type="date" value={validUntil} onChange={(e) => setValid(e.target.value)} />}
        </Labeled>
      </div>
      <fieldset disabled={!canEnable} className="space-y-3 rounded-lg border p-3 disabled:opacity-70">
        <legend className="px-1 text-sm font-medium">Ligar o envio</legend>
        {!canEnable && (
          <p className="text-sm text-muted-foreground">
            {beforeEnabling && !(swapped && credential)
              ? beforeEnabling
              : swapped || !credential
                ? "Salve a credencial e teste a conexão antes de ligar."
                : "Resolva o que falta na lista ao lado e teste a conexão antes de ligar."}
          </p>
        )}
        <label className="flex items-start gap-3 text-sm">
          <Checkbox
            className="mt-0.5 size-5"
            disabled={!canEnable}
            checked={on}
            onCheckedChange={(v) => setEnabled(v === true)}
          />
          <span>Enviar as doses desta unidade</span>
        </label>
        {on && (
          <>
            <Labeled
              label="Enviar as doses aplicadas a partir de"
              help={
                value.readyToEnable
                  ? "As anteriores não saem sozinhas: ficam separadas para conferência."
                  : "Para mudar o início, teste a conexão antes."
              }
              error={errors.sendsFrom}
            >
              {(p) => (
                <Input
                  {...p}
                  type="datetime-local"
                  value={start}
                  readOnly={!value.readyToEnable}
                  // Só um início novo não pode estar no passado: a unidade pausada volta com o início que já tinha.
                  min={start === started ? undefined : localMeasurement(new Date().toISOString(), unit.timezone)}
                  onChange={(e) => setStart(e.target.value)}
                  className="max-w-64"
                />
              )}
            </Labeled>
            {!wasOn && started && (
              <p className="rounded-lg bg-info-soft px-3 py-2 text-sm">
                As doses aplicadas durante a pausa também serão enviadas. Se outro sistema enviou alguma delas, marque-a
                antes como já registrada.
              </p>
            )}
            {asks && (
              <div>
                <label className="flex items-start gap-3 text-sm">
                  <Checkbox className="mt-0.5 size-5" checked={sole} onCheckedChange={(v) => setSole(v === true)} />
                  <span>
                    Confirmo que, a partir desse momento, <strong>nenhum outro sistema</strong> envia as doses desta
                    unidade. Dois sistemas enviando criam registros em dobro.
                  </span>
                </label>
                {errors.soleSender && (
                  <p role="alert" className="mt-1 text-sm text-danger">
                    {errors.soleSender}
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </fieldset>
      {pauses && (
        <p role="status" className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
          <strong className="font-semibold">Salvar vai pausar o envio desta unidade.</strong>{" "}
          {swapped
            ? "A credencial nova precisa ser testada antes de voltar a enviar."
            : "As doses ficam guardadas na fila até você ligar de novo."}
        </p>
      )}
      <ErrorNotice error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={busy} disabled={!dirty || busy}>
          {pauses ? "Salvar e pausar" : "Salvar"}
        </Button>
        {onCancel && (
          <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
            Cancelar
          </Button>
        )}
        {!!error && (
          <Button type="button" variant="ghost" disabled={busy} onClick={onStale}>
            Recarregar
          </Button>
        )}
      </div>
    </form>
  );
}
