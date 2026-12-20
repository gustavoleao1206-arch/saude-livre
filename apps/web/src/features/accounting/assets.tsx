"use client";
import { useCallback, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ResponsiveFinanceTable } from "@/features/finance/shared";
import { saveFiscalFile } from "@/features/fiscal/data";
import { formatMoney } from "@/features/purchases/money";
import {
  Filter,
  ListState,
  Modal,
  SupplyBadge,
  SupplyError,
  useCursor,
  useDebounced,
  useLoad,
} from "@/features/purchases/shared";
import { LoadState, Result, Section } from "@/features/stock/shared";
import { formatDate } from "@/lib/format";
import { AssetDialog } from "./asset-dialog";
import { AssetCreateForm } from "./asset-form";
import { assetLabel, KIND_OPTIONS } from "./asset-shared";
import {
  AccountingPage,
  initialFilters,
  monthLabel,
  monthsOf,
  MonthSelect,
  Provisional,
  type Scope,
  scopeQuery,
  ScopeSelect,
  Select,
  useAccounting,
} from "./shared";
import { WithContext } from "./with-context";

export function FixedAssetsPage() {
  return (
    <AccountingPage
      title="Imobilizado"
      description="Câmaras frias, geradores, móveis e computadores da empresa, com a depreciação de cada mês"
      permission="accounting.read"
    >
      <WithContext>{(context) => <Assets context={context} />}</WithContext>
    </AccountingPage>
  );
}

type Dialog = { kind: "create"; purchase?: C.FixedAssetPurchase } | { kind: "asset"; id: string };

function Assets({ context }: { context: C.AccountingContext }) {
  const { api, can } = useAccounting();
  const options = useLoad(useCallback(() => api.fixedAssetOptions(), [api]));
  const [dialog, setDialog] = useState<Dialog>();
  const [notice, setNotice] = useState({ text: "", key: 0 });
  // Sobe a cada mudança: a lista e os totais são relidos.
  const [revision, setRevision] = useState(0);
  const changed = () => {
    setRevision((n) => n + 1);
    options.reload();
  };
  const manage = can("accounting.manage");
  return (
    <>
      <div className="surface space-y-2 p-4 text-sm sm:p-6">
        <p>
          A depreciação entra sozinha na DRE e no balancete, do mês em que o bem começou a ser usado até o fim da vida
          útil. O cadastro não paga nem recebe nada: o dinheiro fica em Contas a pagar e a receber.
        </p>
        <p className="text-muted-foreground">Base legal: RIR/2018, arts. 317 a 322, e IN RFB 1.700/2017, Anexo III.</p>
      </div>
      <Result focusKey={notice.key || undefined}>{notice.text}</Result>
      {options.data ? (
        <Purchases
          purchases={options.data.purchases}
          onPick={manage ? (purchase) => setDialog({ kind: "create", purchase }) : undefined}
        />
      ) : (
        <LoadState state={options} />
      )}
      {manage && (
        <Button
          variant="outline"
          className="h-auto min-h-11 max-w-full whitespace-normal"
          disabled={!options.data}
          onClick={() => setDialog({ kind: "create" })}
        >
          Cadastrar bem que já era da empresa
        </Button>
      )}
      <Filters context={context} revision={revision} onOpen={(id) => setDialog({ kind: "asset", id })} />
      {dialog?.kind === "create" && options.data && (
        <Modal
          title={dialog.purchase ? `Cadastrar o bem: ${dialog.purchase.description}` : "Cadastrar bem da empresa"}
          description={
            dialog.purchase
              ? `${dialog.purchase.supplierName}: faltam ${formatMoney(dialog.purchase.missing)} a cadastrar. Uma compra pode virar vários bens.`
              : "Para o bem comprado antes do CRM, sem conta a pagar aqui."
          }
          onClose={() => setDialog(undefined)}
        >
          <AssetCreateForm
            purchase={dialog.purchase}
            startMonth={context.startMonth}
            equipments={options.data.equipments}
            onSaved={(asset) => {
              setDialog(undefined);
              setNotice({ text: `Bem cadastrado: ${assetLabel(asset)}.`, key: Date.now() });
              changed();
            }}
          />
        </Modal>
      )}
      {dialog?.kind === "asset" && (
        <AssetDialog
          id={dialog.id}
          equipments={options.data?.equipments ?? []}
          onClose={() => setDialog(undefined)}
          onChanged={changed}
        />
      )}
    </>
  );
}

/** O que o Contas a pagar já lançou como imobilizado e ainda não tem bem: sem o cadastro, não deprecia. */
function Purchases({
  purchases,
  onPick,
}: {
  purchases: readonly C.FixedAssetPurchase[];
  onPick?: (purchase: C.FixedAssetPurchase) => void;
}) {
  if (!purchases.length) return null;
  return (
    <Section title="Compras a cadastrar">
      <p className="text-sm text-muted-foreground">
        Contas a pagar numa categoria ligada ao Imobilizado, como “Compra de imobilizado”. Enquanto o bem não é
        cadastrado, a compra não deprecia.
      </p>
      <ResponsiveFinanceTable
        caption="Compras de imobilizado sem o cadastro do bem"
        labels={["Compra", "Unidade", "Valor", "Falta cadastrar", "Ação"]}
      >
        {purchases.map((p) => (
          <tr key={p.titleId}>
            <td>
              <span className="font-medium [overflow-wrap:anywhere]">{p.description}</span>
              <span className="block text-muted-foreground">
                {[p.supplierName, p.documentNumber, formatDate(p.issuedOn)].filter(Boolean).join(" · ")}
              </span>
            </td>
            <td>{p.unit.name}</td>
            <td className="tabular-nums">{formatMoney(p.total)}</td>
            <td className="tabular-nums">{formatMoney(p.missing)}</td>
            <td>
              {onPick ? (
                <Button
                  size="sm"
                  className="min-h-11"
                  aria-label={`Cadastrar o bem de ${p.description}`}
                  onClick={() => onPick(p)}
                >
                  Cadastrar
                </Button>
              ) : (
                "—"
              )}
            </td>
          </tr>
        ))}
      </ResponsiveFinanceTable>
    </Section>
  );
}

type Situation = "" | NonNullable<C.FixedAssetQuery["situation"]>;

function Filters({
  context,
  revision,
  onOpen,
}: {
  context: C.AccountingContext;
  revision: number;
  onOpen: (id: string) => void;
}) {
  const { can } = useAccounting();
  const initial = initialFilters(context);
  const [scope, setScope] = useState<Scope>(initial.scope);
  const [month, setMonth] = useState(initial.month);
  const [kind, setKind] = useState("");
  const [situation, setSituation] = useState<Situation>("");
  const [text, setText] = useState("");
  const search = useDebounced(text.trim());
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <ScopeSelect context={context} value={scope} onChange={setScope} />
        <MonthSelect value={month} months={monthsOf(context)} onChange={setMonth} />
        <Select label="Tipo" value={kind} onChange={setKind}>
          <option value="">Todos</option>
          {Object.entries(KIND_OPTIONS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
        <Select label="Situação" value={situation} onChange={(value) => setSituation(value as Situation)}>
          <option value="">Da empresa</option>
          {C.FIXED_ASSET_SITUATIONS.map((value) => (
            <option key={value} value={value}>
              {C.FIXED_ASSET_SITUATION_LABELS[value]}
            </option>
          ))}
        </Select>
        <Filter label="Nome, número, marca ou série" type="search" value={text} onChange={setText} />
      </div>
      <Provisional show={month >= context.firstOpenMonth} />
      <List
        key={revision}
        query={{
          ...scopeQuery(scope),
          month,
          kind: (kind || undefined) as C.FixedAssetKind | undefined,
          situation: situation || undefined,
          search: search.length >= 2 ? search : undefined,
        }}
        onOpen={onOpen}
      />
      {can("fiscal.export") && <Download key={`${scope}:${month}`} scope={scope} month={month} />}
    </>
  );
}

function List({ query, onOpen }: { query: C.FixedAssetQuery; onOpen: (id: string) => void }) {
  const { api } = useAccounting();
  const { legalEntityId, company, month, kind, situation, search } = query;
  // Os totais vêm com a primeira página: são do filtro inteiro, e não só do que foi carregado.
  const [summary, setSummary] = useState<C.FixedAssetPage["summary"]>();
  const list = useCursor(
    useCallback(
      async (cursor?: string) => {
        const page = await api.fixedAssets({
          legalEntityId,
          company,
          month,
          kind,
          situation,
          search,
          cursor,
          limit: 30,
        });
        if (!cursor) setSummary(page.summary);
        return page;
      },
      [api, legalEntityId, company, month, kind, situation, search],
    ),
  );
  return (
    <Section title={`Bens em ${monthLabel(month)}`}>
      {summary && (
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {(
            [
              ["Custo", summary.cost],
              ["Depreciação do mês", summary.quota],
              ["Depreciação acumulada", summary.accumulated],
              ["Valor contábil", summary.bookValue],
            ] as const
          ).map(([label, value]) => (
            <div key={label}>
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className="text-xl font-semibold tabular-nums">{formatMoney(value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {situation !== "disposed" && list.items.some((a) => a.disposedOn) && (
        <p className="text-sm text-muted-foreground">
          O bem baixado neste mês soma só na depreciação do mês. O custo dele já saiu do imobilizado.
        </p>
      )}
      {!!list.items.length && (
        <ResponsiveFinanceTable
          caption="Bens do imobilizado no mês"
          labels={["Bem", "Unidade", "Custo", "Depreciação do mês", "Valor contábil", "Ficha"]}
        >
          {list.items.map((a) => (
            <tr key={a.id}>
              <td>
                <span className="font-medium [overflow-wrap:anywhere]">{assetLabel(a)}</span>
                <span className="block text-muted-foreground">
                  {C.fixedAssetKindRule(a.kind).label} · {C.FIXED_ASSET_USE_LABELS[a.use]}
                </span>
                {a.disposedOn ? (
                  <SupplyBadge>Baixado em {formatDate(a.disposedOn)}</SupplyBadge>
                ) : (
                  (!a.inServiceOn || a.inServiceOn.slice(0, 7) > month) && (
                    <SupplyBadge warning>Ainda não entrou em uso</SupplyBadge>
                  )
                )}
              </td>
              <td>{a.unit.name}</td>
              <td className="tabular-nums">{formatMoney(a.cost)}</td>
              <td className="tabular-nums">{formatMoney(a.quota)}</td>
              <td className="tabular-nums">{formatMoney(a.bookValue)}</td>
              <td>
                <Button
                  variant="outline"
                  size="sm"
                  className="min-h-11"
                  aria-label={`Ver ficha de ${assetLabel(a)}`}
                  onClick={() => onOpen(a.id)}
                >
                  Ver ficha
                </Button>
              </td>
            </tr>
          ))}
        </ResponsiveFinanceTable>
      )}
      <ListState
        list={list}
        empty={{
          title: "Nenhum bem",
          description: "Nenhum bem com estes filtros. Cadastre uma compra ou um bem que já era da empresa.",
        }}
      />
    </Section>
  );
}

const FORMATS = { xlsx: "Baixar em Excel", csv: "Baixar em CSV" } as const;
type Format = keyof typeof FORMATS;

function Download({ scope, month }: { scope: Scope; month: string }) {
  const { api } = useAccounting();
  const [busy, setBusy] = useState<Format>();
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);
  const latch = useRef(false);
  async function download(format: Format) {
    if (latch.current) return;
    latch.current = true;
    setBusy(format);
    setError(undefined);
    setSaved(false);
    try {
      saveFiscalFile(await api.downloadFixedAssets({ ...scopeQuery(scope), month, format }));
      setSaved(true);
    } catch (error) {
      setError(error);
    } finally {
      latch.current = false;
      setBusy(undefined);
    }
  }
  return (
    <Section title="Mapa do mês para o contador">
      <p className="text-sm text-muted-foreground">
        Todos os bens do CNPJ em {monthLabel(month)}, com os que foram baixados no mês. Os outros filtros não entram no
        arquivo.
      </p>
      <div className="flex flex-wrap gap-3">
        {(Object.keys(FORMATS) as Format[]).map((format) => (
          <Button
            key={format}
            variant="outline"
            className="min-h-11"
            loading={busy === format}
            disabled={!!busy}
            onClick={() => void download(format)}
          >
            {FORMATS[format]}
          </Button>
        ))}
      </div>
      <SupplyError error={error} />
      <p role="status" className="text-sm">
        {saved ? "Mapa baixado." : busy ? "Gerando o mapa…" : ""}
      </p>
    </Section>
  );
}
