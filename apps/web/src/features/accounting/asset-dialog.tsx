"use client";
import Link from "next/link";
import { useCallback, useState, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/features/purchases/money";
import { dateTime, Field, Modal, Notice, SupplyBadge, useLoad } from "@/features/purchases/shared";
import { SupplyForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { LoadState, Result } from "@/features/stock/shared";
import { formatDate } from "@/lib/format";
import { z } from "zod";
import { AssetEditForm } from "./asset-form";
import { assetLabel, lifeText } from "./asset-shared";
import { linkClass, useAccounting } from "./shared";

type Mode = "view" | "edit" | "move" | "dispose" | "undo" | "cancel";
const TITLES: Record<Exclude<Mode, "view">, string> = {
  edit: "Corrigir o cadastro",
  move: "Mudar de unidade",
  dispose: "Dar baixa",
  undo: "Desfazer a baixa",
  cancel: "Cancelar o cadastro",
};
const DESCRIPTIONS: Record<Exclude<Mode, "view">, string> = {
  edit: "Confira os dados do bem.",
  move: "Entre CNPJs da mesma empresa, o custo e a depreciação passam para o destino, sem afetar o resultado.",
  dispose: "O valor que ainda não foi depreciado vai para o resultado no mês da baixa.",
  undo: "O bem volta para o imobilizado, e a depreciação dos meses desde a baixa é recalculada.",
  cancel: "Use quando o cadastro foi feito por engano. Ele sai das contas e continua no histórico.",
};

/** A ficha do bem, com o que aconteceu com ele e as ações. Uma janela só: a ação troca o conteúdo e volta para a ficha. */
export function AssetDialog({
  id,
  equipments,
  onClose,
  onChanged,
}: {
  id: string;
  equipments: C.FixedAssetOptions["equipments"];
  onClose: () => void;
  onChanged: () => void;
}) {
  const { api } = useAccounting();
  const state = useLoad(useCallback(() => api.fixedAsset(id), [api, id]));
  const [fresh, setFresh] = useState<C.FixedAsset>();
  const [mode, setMode] = useState<Mode>("view");
  const [notice, setNotice] = useState({ text: "", key: 0 });
  // Depois de salvar, vale a resposta da API; recarregar lê de novo e descarta as duas versões anteriores.
  const asset = fresh ?? (state.loading || state.error ? undefined : state.data);
  const saved = (next: C.FixedAsset, text: string) => {
    setFresh(next);
    setMode("view");
    setNotice({ text, key: Date.now() });
    onChanged();
  };
  const reload = () => {
    setFresh(undefined);
    setMode("view");
    state.reload();
  };
  return (
    <Modal
      title={!asset ? "Ficha do bem" : mode === "view" ? assetLabel(asset) : `${TITLES[mode]}: ${assetLabel(asset)}`}
      description={mode === "view" ? "Os valores são os do mês corrente." : DESCRIPTIONS[mode]}
      onClose={onClose}
    >
      {!asset ? (
        <LoadState state={state} />
      ) : mode === "view" ? (
        <>
          <Result focusKey={notice.key || undefined}>{notice.text}</Result>
          <Sheet asset={asset} />
          <Actions asset={asset} onPick={setMode} />
        </>
      ) : (
        <div className="space-y-5">
          <Button variant="outline" size="sm" className="min-h-11" onClick={() => setMode("view")}>
            Voltar para a ficha
          </Button>
          {mode === "edit" && (
            <AssetEditForm
              asset={asset}
              equipments={equipments}
              onReload={reload}
              onSaved={(next) => saved(next, "Cadastro corrigido.")}
            />
          )}
          {mode === "move" && (
            <MoveForm asset={asset} onReload={reload} onSaved={(next) => saved(next, "Mudança registrada.")} />
          )}
          {mode === "dispose" && (
            <DisposeForm asset={asset} onReload={reload} onSaved={(next) => saved(next, "Baixa registrada.")} />
          )}
          {(mode === "undo" || mode === "cancel") && (
            <ReasonForm
              label={TITLES[mode]}
              version={asset.version}
              onReload={reload}
              onSave={async (input) =>
                mode === "undo"
                  ? saved(await api.undoFixedAssetDisposal(asset.id, input), "Baixa desfeita.")
                  : saved(await api.cancelFixedAsset(asset.id, input), "Cadastro cancelado.")
              }
            />
          )}
        </div>
      )}
    </Modal>
  );
}

function Actions({ asset, onPick }: { asset: C.FixedAsset; onPick: (mode: Mode) => void }) {
  const { can, session } = useAccounting();
  if (!can("accounting.manage") || asset.cancelled) return null;
  const modes: Exclude<Mode, "view">[] = asset.disposal
    ? ["undo"]
    : ["edit", ...(session.units.length > 1 ? (["move"] as const) : []), "dispose", "cancel"];
  return (
    <div className="flex flex-wrap gap-3 border-t pt-4">
      {modes.map((mode) => (
        <Button key={mode} variant="outline" className="min-h-11" onClick={() => onPick(mode)}>
          {TITLES[mode]}
        </Button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- a ficha

function Sheet({ asset }: { asset: C.FixedAsset }) {
  const { timezone } = useAccounting();
  const { title, disposal, cancelled } = asset;
  return (
    <div className="min-w-0 space-y-5 text-sm">
      <div className="flex flex-wrap gap-2">
        {cancelled ? (
          <SupplyBadge warning>Cadastro cancelado</SupplyBadge>
        ) : disposal ? (
          <SupplyBadge>Baixado: {C.FIXED_ASSET_DISPOSAL_LABELS[disposal.kind].toLowerCase()}</SupplyBadge>
        ) : asset.inServiceOn ? (
          <SupplyBadge>Em uso</SupplyBadge>
        ) : (
          <SupplyBadge warning>Ainda não entrou em uso</SupplyBadge>
        )}
      </div>
      {title && !cancelled && C.moneyToCents(title.registered) > C.moneyToCents(title.total) && (
        <Notice>
          Os bens desta compra somam {formatMoney(title.registered)}, e a conta a pagar lançou{" "}
          {formatMoney(title.total)} no Imobilizado. Ela foi cancelada, mudou de categoria ou diminuiu: corrija o custo
          ou cancele este cadastro.
        </Notice>
      )}
      {!asset.inServiceOn && !cancelled && !disposal && (
        <Notice>A depreciação ainda não começou. Informe o início do uso em “Corrigir o cadastro”.</Notice>
      )}
      <dl className="grid gap-3 sm:grid-cols-2">
        <Item label="Custo">{formatMoney(asset.cost)}</Item>
        <Item label="Valor contábil">{formatMoney(asset.bookValue)}</Item>
        <Item label="Depreciação deste mês">{formatMoney(asset.quota)}</Item>
        <Item label="Depreciação acumulada">{formatMoney(asset.accumulated)}</Item>
        <Item label="Tipo">{C.fixedAssetKindRule(asset.kind).label}</Item>
        <Item label="Uso">{C.FIXED_ASSET_USE_LABELS[asset.use]}</Item>
        <Item label="Unidade">{asset.unit.name}</Item>
        <Item label="CNPJ">{C.formatCnpj(asset.legalEntity.cnpj)}</Item>
        <Item label="Data da compra">{formatDate(asset.acquiredOn)}</Item>
        <Item label="Início do uso">{asset.inServiceOn ? formatDate(asset.inServiceOn) : "—"}</Item>
        <Item label="Vida útil">{lifeText(asset.lifeMonths)}</Item>
        {asset.firstUsedOn && <Item label="Primeiro uso, antes da compra">{formatDate(asset.firstUsedOn)}</Item>}
        <Item label="Marca, modelo e série">
          {[asset.manufacturer, asset.model, asset.serialNumber].filter(Boolean).join(" · ") || "—"}
        </Item>
        {asset.equipment && <Item label="Equipamento da cadeia de frio">{asset.equipment.name}</Item>}
        <Item label="De onde veio">
          {title ? (
            <>
              <Link className={linkClass} href={`/financeiro/titulos/${title.id}`}>
                {title.description}
              </Link>{" "}
              · {[title.supplierName, title.documentNumber].filter(Boolean).join(" · ")}
            </>
          ) : (
            "Já era da empresa"
          )}
        </Item>
      </dl>
      {asset.note && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{asset.note}</p>}
      <History asset={asset} timezone={timezone} />
      <Years asset={asset} />
    </div>
  );
}

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function History({ asset, timezone }: { asset: C.FixedAsset; timezone: string }) {
  const { disposal, cancelled } = asset;
  const by = (stamp: C.PersonStamp) => `${stamp.name}, ${dateTime(stamp.at, timezone)}`;
  return (
    <section aria-label="Histórico do bem" className="space-y-2">
      <h3 className="font-semibold">Histórico</h3>
      <ul className="list-disc space-y-2 pl-5 [overflow-wrap:anywhere]">
        <li>
          Cadastrado em {asset.firstUnit.name}. <Who>{by(asset.created)}</Who>
        </li>
        {asset.moves.map((m) => (
          <li key={m.id}>
            {formatDate(m.movedOn)}: de {m.from.name} para {m.to.name}. Motivo: {m.moved.reason}{" "}
            <Who>{by(m.moved)}</Who>
          </li>
        ))}
        {asset.undoneDisposals.map((d) => (
          <li key={d.id}>
            {formatDate(d.disposedOn)}: baixa por {C.FIXED_ASSET_DISPOSAL_LABELS[d.kind].toLowerCase()}, desfeita
            depois. Motivo da baixa: {d.disposed.reason} <Who>{by(d.disposed)}</Who> Motivo de desfazer:{" "}
            {d.undone.reason} <Who>{by(d.undone)}</Who>
          </li>
        ))}
        {disposal && (
          <li>
            {formatDate(disposal.disposedOn)}: baixa por {C.FIXED_ASSET_DISPOSAL_LABELS[disposal.kind].toLowerCase()}.{" "}
            {formatMoney(disposal.writtenOff)} foram para o resultado. Motivo: {disposal.disposed.reason}{" "}
            <Who>{by(disposal.disposed)}</Who>
          </li>
        )}
        {cancelled && (
          <li>
            Cadastro cancelado. Motivo: {cancelled.reason} <Who>{by(cancelled)}</Who>
          </li>
        )}
        {asset.updated && !cancelled && (
          <li>
            Última alteração. <Who>{by(asset.updated)}</Who>
          </li>
        )}
      </ul>
    </section>
  );
}
const Who = ({ children }: { children: ReactNode }) => <span className="text-muted-foreground">({children})</span>;

function Years({ asset }: { asset: C.FixedAsset }) {
  if (!asset.years.length) return null;
  return (
    <details className="rounded-lg border px-4 py-2">
      <summary className="flex min-h-11 cursor-pointer items-center rounded-md font-semibold focus-visible:outline-2 focus-visible:outline-ring">
        Depreciação de cada ano
      </summary>
      <table className="my-2 w-full tabular-nums">
        <caption className="sr-only">Depreciação de cada ano, do início do uso ao fim da vida útil ou da baixa</caption>
        <thead>
          <tr className="text-right text-muted-foreground">
            <th scope="col" className="py-1 text-left font-medium">
              Ano
            </th>
            <th scope="col" className="py-1 font-medium">
              No ano
            </th>
            <th scope="col" className="py-1 font-medium">
              Valor contábil
            </th>
          </tr>
        </thead>
        <tbody>
          {asset.years.map((y) => (
            <tr key={y.year} className="border-t text-right">
              <th scope="row" className="py-1.5 text-left font-medium">
                {y.year}
              </th>
              <td className="py-1.5">{formatMoney(y.quota)}</td>
              <td className="py-1.5">{formatMoney(y.bookValue)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

// ---------------------------------------------------------------- as ações

interface FormProps {
  asset: C.FixedAsset;
  onSaved: (asset: C.FixedAsset) => void;
  onReload: () => void;
}
const versioned = <S extends z.ZodType>(schema: S, version: number) =>
  z
    .record(z.string(), z.unknown())
    .transform((v) => ({ ...v, kind: v.kind || undefined, version }))
    .transform(contractInput(schema));

function MoveForm({ asset, onSaved, onReload }: FormProps) {
  const { api, session } = useAccounting();
  const root = asset.legalEntity.cnpj.slice(0, 8);
  const units = session.units.filter((u) => u.id !== asset.unit.id && u.legalEntityCnpj.slice(0, 8) === root);
  if (!units.length)
    return (
      <Notice>
        As outras unidades são de outra empresa. Para passar o bem, registre a venda: dê baixa neste cadastro.
      </Notice>
    );
  return (
    <SupplyForm
      schema={versioned(C.FixedAssetMoveRequestSchema, asset.version)}
      defaults={{ unitId: units.length === 1 ? units[0]!.id : "", movedOn: "", reason: "" }}
      label="Registrar a mudança"
      onReload={onReload}
      onSave={async (input) => onSaved(await api.moveFixedAsset(asset.id, input))}
    >
      <p className="text-sm">O bem está em {asset.unit.name}.</p>
      <Field
        name="unitId"
        label="Unidade de destino"
        options={Object.fromEntries(units.map((u) => [u.id, u.name]))}
        required
      />
      <Field
        name="movedOn"
        label="Data da mudança"
        type="date"
        help="A depreciação do mês inteiro fica com o destino."
        required
      />
      <Field name="reason" label="Motivo" type="textarea" required />
      <p className="text-sm text-muted-foreground">
        O transporte entre CNPJs pede nota fiscal de transferência do bem. Ela é emitida fora do CRM.
      </p>
    </SupplyForm>
  );
}

function DisposeForm({ asset, onSaved, onReload }: FormProps) {
  const { api } = useAccounting();
  return (
    <SupplyForm
      schema={versioned(C.FixedAssetDisposalRequestSchema, asset.version)}
      defaults={{ kind: "", disposedOn: "", reason: "" }}
      label="Registrar a baixa"
      onReload={onReload}
      onSave={async (input) => onSaved(await api.disposeFixedAsset(asset.id, input))}
    >
      <Field name="kind" label="O que aconteceu" options={C.FIXED_ASSET_DISPOSAL_LABELS} required />
      <Field
        name="disposedOn"
        label="Data da baixa"
        type="date"
        help="A depreciação vai até o mês desta data."
        required
      />
      <Field name="reason" label="Motivo" type="textarea" required />
      <p className="text-sm text-muted-foreground">
        Na venda, o valor recebido entra em Contas a receber, na categoria “Venda de imobilizado”. O ganho ou a perda é
        a diferença entre ele e o valor contábil.
      </p>
    </SupplyForm>
  );
}

function ReasonForm({
  label,
  version,
  onSave,
  onReload,
}: {
  label: string;
  version: number;
  onSave: (input: C.FixedAssetReasonRequest) => Promise<void>;
  onReload: () => void;
}) {
  return (
    <SupplyForm
      schema={versioned(C.FixedAssetReasonRequestSchema, version)}
      defaults={{ reason: "" }}
      label={label}
      onReload={onReload}
      onSave={onSave}
    >
      <Field name="reason" label="Motivo" type="textarea" required />
    </SupplyForm>
  );
}
