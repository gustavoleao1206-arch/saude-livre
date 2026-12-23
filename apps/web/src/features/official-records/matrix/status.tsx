"use client";
import type { ReactNode } from "react";
import { CircleAlert, CircleCheck, CloudOff, Info, TriangleAlert, type LucideIcon } from "lucide-react";
import { cn } from "cn";
import type * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import type { Tone } from "@/features/finance/workspace/ui";
import { ENVIRONMENT_NAMES } from "../view";
import { clock, connectionText, lastAcceptance, situation } from "./model";

const ICONS: Record<Tone, LucideIcon> = {
  success: CircleCheck,
  warning: TriangleAlert,
  danger: CircleAlert,
  info: Info,
  neutral: Info,
};
const TILES: Record<Tone, string> = {
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
  info: "bg-info-soft text-info",
  neutral: "bg-muted text-muted-foreground",
};
const TEXTS: Partial<Record<Tone, string>> = {
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
};

/**
 * "Posso enviar agora?", num bloco só: a causa, o próximo passo e, em segundo plano, ambiente, conexão e última
 * confirmação. Se a leitura falhar, é isso que o bloco diz, com a hora dos dados que continuam na tela.
 */
export function SituationBlock({
  overview,
  channel,
  settings,
  timezone,
  failed,
  busy,
  onRetry,
  onPendings,
}: {
  /** A leitura só da matriz: a origem escolhida na fila não muda esta resposta. */
  overview: C.OfficialRecordOverview | undefined;
  channel: C.OfficialRecordChannelState;
  settings: C.OfficialRecordUnitSettings | null | undefined;
  timezone: string;
  failed: boolean;
  busy: boolean;
  onRetry: () => void;
  /** Ausente para quem não administra: a pessoa sabe a quem pedir, sem um botão que não abre nada. */
  onPendings?: () => void;
}) {
  if (!overview)
    return failed ? (
      <Block
        tone="danger"
        icon={CloudOff}
        title="Não foi possível atualizar"
        text="A situação do envio e a fila não puderam ser lidas agora. Nenhuma dose foi alterada."
        alert
        action={
          <Button loading={busy} onClick={onRetry}>
            Tentar novamente
          </Button>
        }
      />
    ) : (
      <div role="status" className="h-28 animate-pulse rounded-xl bg-muted motion-reduce:animate-none">
        <span className="sr-only">Carregando a situação do envio…</span>
      </div>
    );

  const now = situation(overview, channel, settings);
  const link = connectionText(channel, settings, timezone);
  const last = lastAcceptance(overview, timezone);
  const read = clock(overview.refreshedAt, timezone);
  const facts = (
    <dl className="flex min-w-0 flex-wrap items-baseline gap-x-6 gap-y-1 text-sm">
      <Fact label="Ambiente">{overview.environment ? ENVIRONMENT_NAMES[overview.environment] : "Não liberado"}</Fact>
      <Fact label="Conexão">
        <span className={TEXTS[link.tone]}>{link.text}</span>
      </Fact>
      <Fact label={last.label}>
        {last.value ?? (
          <>
            <span aria-hidden="true">—</span>
            <span className="sr-only">nenhuma</span>
          </>
        )}
      </Fact>
      <Fact label="Atualizado às">{read}</Fact>
    </dl>
  );
  if (failed)
    return (
      <Block
        tone="danger"
        icon={CloudOff}
        title="Não foi possível atualizar"
        text={`Os dados abaixo são das ${read} e podem estar desatualizados.`}
        alert
        action={
          <Button loading={busy} onClick={onRetry}>
            Tentar novamente
          </Button>
        }
      >
        {facts}
      </Block>
    );
  return (
    <Block
      tone={now.tone}
      icon={ICONS[now.tone]}
      title={now.title}
      text={now.pending && !onPendings ? `${now.text} Em caso de dúvida, fale com o administrador da rede.` : now.text}
      // Funcionando, a faixa encolhe: o que importa é a última confirmação.
      compact={now.tone === "success"}
      action={now.pending && onPendings && <Button onClick={onPendings}>Ver pendências da matriz</Button>}
    >
      {facts}
    </Block>
  );
}

function Block({
  tone,
  icon: Icon,
  title,
  text,
  action,
  compact = false,
  alert = false,
  children,
}: {
  tone: Tone;
  icon: LucideIcon;
  title: string;
  text: string;
  action?: ReactNode;
  compact?: boolean;
  alert?: boolean;
  children?: ReactNode;
}) {
  return (
    <section
      aria-label="Situação do envio"
      className={cn("rounded-xl border bg-card px-4 py-3", !compact && "@2xl:py-4")}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 @2xl:flex-nowrap">
        <span
          className={cn(
            "flex shrink-0 items-center justify-center self-start rounded-lg",
            compact ? "size-8" : "size-10",
            TILES[tone],
          )}
        >
          <Icon className={compact ? "size-4" : "size-5"} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1 basis-56" role={alert ? "alert" : undefined}>
          {/* Na faixa reduzida, o título e a frase dividem a linha. */}
          <div className={cn(compact && "flex flex-wrap items-baseline gap-x-3")}>
            <h2 className="text-base leading-6 font-semibold">{title}</h2>
            <p className="text-sm text-muted-foreground">{text}</p>
          </div>
        </div>
        {action && <div className="w-full shrink-0 @2xl:w-auto [&>button]:w-full">{action}</div>}
      </div>
      {children && <div className={compact ? "mt-1.5" : "mt-3"}>{children}</div>}
    </section>
  );
}
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{children}</dd>
    </div>
  );
}
