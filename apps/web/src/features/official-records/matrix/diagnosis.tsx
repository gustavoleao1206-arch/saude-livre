"use client";
import type { ReactNode } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, CircleDashed, CircleX, type LucideIcon } from "lucide-react";
import * as C from "@sl/contracts";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { useCatalogView } from "@/features/catalog/workspace/rollout";
import { Details, plural, shortDate } from "@/features/finance/workspace/ui";
import { formatDateTimeIn } from "@/lib/format";
import { useSession } from "@/lib/session/session-provider";
import { FROM_SENDS } from "../return";
import { SETTINGS_PATH } from "../view";
import { beforeTest, diagnose, joined } from "./model";

type Check = C.OfficialRecordCheck;
type UnitSettings = C.OfficialRecordUnitSettings;
/** O nome de cada conferência na operação da matriz. O motivo é sempre o que o servidor respondeu. */
const NAMES: Record<Check["key"], string> = {
  cnes: "CNES da matriz",
  credential: "Credencial da RNDS",
  certificate: "Certificado digital A1",
  vaccines: "Códigos de vacinas e fabricantes",
  environment: "Ambiente do servidor",
  connection: "Conexão com a RNDS",
  professionals: "CNS de quem aplica",
  queue: "Fila de envio",
};
interface Shortcut {
  href: string;
  label: string;
}

/** Cada atalho leva a unidade ou o CNPJ da matriz no endereço. Sem permissão para corrigir, a pessoa sabe a quem pedir. */
function useShortcuts(value: UnitSettings) {
  const session = useSession();
  const catalog = useCatalogView();
  const unit = session.units.find((u) => u.id === value.unit.id);
  const can = (code: C.PermissionCode) => session.networkPermissions.includes(code);
  return (key: Check["key"]): Shortcut | string | null => {
    switch (key) {
      case "cnes":
        return { href: `/unidades?voltar=${FROM_SENDS}&unidade=${value.unit.id}`, label: "Abrir a unidade" };
      case "credential":
        return { href: `${SETTINGS_PATH}#credencial`, label: value.credential ? "Ver a credencial" : "Cadastrar" };
      case "certificate":
        return can("fiscal.settings.manage") && unit
          ? { href: `/fiscal/configuracao?aba=certificado&cnpj=${unit.legalEntityId}`, label: "Abrir o certificado" }
          : "Peça a quem cuida da configuração fiscal.";
      case "vaccines":
        if (!can("stock.catalog.manage")) return "Peça a quem cuida do catálogo.";
        return catalog.enabled
          ? {
              href: `/catalogo?voltar=${FROM_SENDS}&aba=apresentacoes&unidade=${value.unit.id}&estoque=disponivel&integracao=pendente`,
              label: "Abrir no catálogo",
            }
          : { href: `/catalogo?voltar=${FROM_SENDS}`, label: "Abrir o catálogo" };
      case "professionals":
        return session.permissions.includes("admin.users.manage") || can("admin.users.manage")
          ? { href: "/usuarios", label: "Abrir os usuários" }
          : "Peça ao administrador para completar o cadastro.";
      case "queue":
        return { href: "/aplicacoes/envios?grupo=acao", label: "Ver as doses" };
      default:
        return null;
    }
  };
}

/** O que mais a pessoa precisa saber de cada pendência, além do motivo que veio do servidor. */
function useNotes(value: UnitSettings) {
  const catalog = useCatalogView();
  const missing = beforeTest(value.checks);
  return (check: Check): string | null => {
    if (check.key === "environment")
      return check.status === "pending"
        ? "Este bloqueio é do servidor e vale para todas as unidades. A equipe não resolve por aqui."
        : "Vale para todas as unidades. A troca de ambiente é feita no servidor.";
    if (check.key === "connection")
      return missing.length ? `O teste fica disponível depois de ${joined(missing)}.` : "O teste já pode ser feito.";
    if (check.key === "vaccines")
      return catalog.enabled
        ? "O catálogo abre com as doses liberadas da matriz. Dose bloqueada ou código antigo pode ficar fora desse filtro."
        : "Confira, nas vacinas que a matriz tem em estoque, o código do SI-PNI e o do fabricante.";
    return null;
  };
}

/** O que de fato foi conferido. Um conjunto que pode estar vazio não é dado como verificado. */
function confirmed(check: Check, value: UnitSettings): string {
  if (check.key === "certificate" && value.certificate)
    return `Válido até ${formatDateTimeIn(value.certificate.validUntil, value.unit.timezone).slice(0, 10)}.`;
  if (check.key === "connection" && value.connection)
    return `A RNDS aceitou a credencial em ${formatDateTimeIn(value.connection.at, value.unit.timezone)}.`;
  if (check.key === "vaccines") return "Nenhuma apresentação em estoque com código pendente.";
  if (check.key === "professionals") return "Ninguém que aplicou nos últimos 90 dias está sem CNS.";
  return check.message;
}

/** Os três grupos: o que a equipe resolve, o que depende de liberação e o que já está em ordem. */
export function Diagnosis({ value, onLeave }: { value: UnitSettings; onLeave?: () => void }) {
  const shortcut = useShortcuts(value);
  const note = useNotes(value);
  const { team, release, done } = diagnose(value.checks);
  return (
    <div className="space-y-6">
      <Group
        title="O que a equipe pode resolver"
        count={team.length}
        empty="Nenhuma pendência de cadastro ou de credencial."
      >
        {team.map((c) => (
          <Entry key={c.key} check={c} note={note(c)} target={shortcut(c.key)} onLeave={onLeave} />
        ))}
      </Group>
      <Group title="O que depende de liberação" count={release.length} empty="Nenhuma etapa esperando liberação.">
        {release.map((c) => (
          <Entry
            key={c.key}
            check={c}
            failed={c.key === "connection" && !!value.connection}
            state={c.key === "connection" ? (value.connection ? "Falha na conexão" : "Ainda não testada") : undefined}
            note={note(c)}
            target={shortcut(c.key)}
            onLeave={onLeave}
          />
        ))}
      </Group>
      <Details title="Itens em ordem" aside={done.length ? plural(done.length, "item", "itens") : "Nenhum ainda"}>
        {done.length ? (
          <ul className="space-y-3 text-sm">
            {done.map((c) => (
              <li key={c.key} className="flex gap-3">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="font-medium">{NAMES[c.key]}</p>
                  <p className="text-muted-foreground">{confirmed(c, value)}</p>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">Os requisitos aparecem aqui depois de conferidos.</p>
        )}
      </Details>
    </div>
  );
}

/** CNS de quem aplica, fila e tabelas oficiais: acompanham a operação, sem se misturar ao que impede o envio. */
export function MoreChecks({
  value,
  terminology,
}: {
  value: UnitSettings;
  terminology: C.OfficialRecordSettings["terminology"];
}) {
  const shortcut = useShortcuts(value);
  const { more } = diagnose(value.checks);
  const attention = more.filter((c) => c.status !== "ok").length + (terminology.overdue ? 1 : 0);
  return (
    <Details
      title="Outras conferências"
      aside={attention ? plural(attention, "ponto de atenção", "pontos de atenção") : "Profissionais, fila e tabelas"}
    >
      <ul className="space-y-3 text-sm">
        {more.map((c) => (
          <Entry
            key={c.key}
            check={c.status === "ok" ? { ...c, message: confirmed(c, value) } : c}
            note={null}
            target={c.status === "ok" ? null : shortcut(c.key)}
          />
        ))}
        <li className="flex gap-3">
          {terminology.overdue ? (
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <div className="min-w-0 space-y-1">
            <p className="font-medium">Tabelas oficiais</p>
            {terminology.overdue && (
              <p className="text-warning">
                <strong className="font-semibold">Hora de conferir as tabelas.</strong> Peça ao suporte para comparar
                com a versão mais nova do DATASUS e do PNI. Vale para todas as unidades.
              </p>
            )}
            <p className="text-muted-foreground">
              Padrão do registro: {terminology.profile}, de {shortDate(terminology.profileDate)}. Doses permitidas:{" "}
              {terminology.doses}, de {shortDate(terminology.dosesDate)}.
            </p>
            <p className="text-muted-foreground">
              Conferidas em {shortDate(terminology.reviewedOn)}. Próxima conferência até{" "}
              {shortDate(terminology.reviewDueOn)}.
            </p>
          </div>
        </li>
      </ul>
    </Details>
  );
}

function Group({
  title,
  count,
  empty,
  children,
}: {
  title: string;
  count: number;
  empty: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={title}>
      <h3 className="mb-2 flex items-center gap-2 text-base font-semibold">
        {title}
        {count > 0 && (
          <span className="rounded-md bg-muted px-2 py-0.5 text-sm font-medium text-muted-foreground tabular-nums">
            {count}
            <span className="sr-only"> {count === 1 ? "pendência" : "pendências"}</span>
          </span>
        )}
      </h3>
      {count ? (
        <ul className="divide-y text-sm">{children}</ul>
      ) : (
        <p className="text-sm text-muted-foreground">{empty}</p>
      )}
    </section>
  );
}

const LOOK = {
  ok: [CheckCircle2, "text-success", "Em ordem"],
  warning: [AlertTriangle, "text-warning", "Atenção"],
  pending: [CircleDashed, "text-warning", "Falta resolver"],
} as const satisfies Record<Check["status"], readonly [LucideIcon, string, string]>;
function Entry({
  check,
  state,
  failed = false,
  note,
  target,
  onLeave,
}: {
  check: Check;
  /** O nome certo da situação, quando "falta resolver" diria menos. */
  state?: string;
  failed?: boolean;
  note: string | null;
  target: Shortcut | string | null;
  onLeave?: () => void;
}) {
  const [icon, color, word] = LOOK[check.status];
  const Icon = failed ? CircleX : icon;
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3 first:pt-1 last:pb-1">
      <div className="flex min-w-0 flex-1 basis-60 gap-3">
        <Icon className={cn("mt-0.5 size-4 shrink-0", failed ? "text-danger" : color)} aria-hidden="true" />
        <div className="min-w-0">
          <p className="font-medium">
            {NAMES[check.key]}
            {state ? (
              <span className={cn("font-normal", failed ? "text-danger" : "text-muted-foreground")}> · {state}</span>
            ) : (
              <span className="sr-only">: {word}</span>
            )}
          </p>
          {/* "Ainda não testada" já é o motivo inteiro: não se repete embaixo. */}
          {(!state || failed) && <p className="text-muted-foreground">{check.message}</p>}
          {note && <p className="text-muted-foreground">{note}</p>}
          {typeof target === "string" && <p className="text-muted-foreground">{target}</p>}
        </div>
      </div>
      {target && typeof target !== "string" && (
        <Button size="sm" variant="outline" className="ml-7 text-sm @lg:ml-0" asChild>
          <Link href={target.href} onClick={onLeave} aria-label={`${target.label}: ${NAMES[check.key]}`}>
            {target.label}
          </Link>
        </Button>
      )}
    </li>
  );
}
