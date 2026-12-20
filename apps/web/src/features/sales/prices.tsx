"use client";
import { RecordControls } from "@/components/ds/record-controls";
import { RecordActions } from "@/components/ds/record-actions";
import { DeleteDialog } from "@/components/ds/delete-dialog";
import { Badge } from "@/components/ui/badge";
import { usePackages } from "@/features/packages/shared";
import { SupplyForm, CommerceForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { useSearchParams } from "next/navigation";
import { suggestedPrice, suggestPrice } from "@/features/packages/price-transfer";
import { usePackageWorkspace } from "@/features/packages/rollout";
import { CatalogReturn, catalogArrival } from "@/features/catalog/workspace/arrival";
import { useCallback, useEffect, useState, Suspense } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ValidityField } from "./validity-field";
import { Button } from "@/components/ui/button";
import {
  CommercePage,
  useCommerce,
  useLoad,
  useCursor,
  LoadState,
  ListState,
  Section,
  Table,
  Modal,
  Field,
  Notice,
  Result,
  formatMoney,
  dateTime,
  brazilianMoneySchema,
  moneyInput,
  allPages,
} from "./shared";
export function PricesPage() {
  return (
    <CommercePage title="Preços e serviços">
      <Suspense fallback={<p>Carregando tabela…</p>}>
        <Prices />
      </Suspense>
    </CommercePage>
  );
}
function Prices() {
  const enabled = usePackageWorkspace();
  const { session, network } = useCommerce();
  const params = useSearchParams();
  const arrival = catalogArrival(params, session);
  // O atalho do catálogo abre o preço daquela vacina, e só de quem gere a tabela da rede.
  if (arrival)
    return (
      <>
        <CatalogReturn arrival={arrival} />
        <PricesTable
          key={arrival.vaccineId}
          vaccineId={network("sales.prices.manage") ? arrival.vaccineId : undefined}
        />
      </>
    );
  return enabled ? <PackagePriceStart /> : <PricesTable />;
}
function PackagePriceStart() {
  const { unitId, network } = useCommerce();
  const params = useSearchParams();
  const id = C.UuidSchema.safeParse(params.get("pacote"));
  const target = id.success && params.get("unidade") === unitId && network("sales.prices.manage") ? id.data : undefined;
  return <PricesTable key={target} target={target} />;
}
function PricesTable({ target, vaccineId }: { target?: string; vaccineId?: string }) {
  const { sales, unitId, timezone, network } = useCommerce();
  const state = useLoad(useCallback(() => sales.currentPrices({ unitId }), [sales, unitId]));
  // Vindo do catálogo, o formulário espera a tabela para mostrar o preço atual ao lado do novo.
  const [arrived, setArrived] = useState(!!vaccineId);
  const chosen =
    arrived && state.data
      ? (state.data.items.find((p) => p.itemKind === "vaccine" && p.itemId === vaccineId) ?? "vaccine")
      : null;
  const services = useCursor(useCallback((cursor?: string) => sales.services({ cursor }), [sales]));
  const [tab, setTab] = useState("prices"),
    [opened, setPrice] = useState<C.SaleCurrentPrice | C.SalePriceEntry | "new" | "offer" | null>(
      target ? "offer" : null,
    ),
    [history, setHistory] = useState<C.SaleCurrentPrice | null>(null),
    [service, setService] = useState<C.SaleService | "new" | null>(null),
    [toggle, setToggle] = useState<C.SaleService | null>(null),
    [result, setResult] = useState("");
  const manage = network("sales.prices.manage");
  const price = opened ?? chosen;
  const closePrice = () => {
    setPrice(null);
    setArrived(false);
  };
  return (
    <>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList
          aria-label="Preços, serviços e alçadas"
          className="h-auto flex-wrap [&_button]:flex-none [&_button]:whitespace-nowrap!"
        >
          <TabsTrigger value="prices">Preços</TabsTrigger>
          <TabsTrigger value="services">Serviços</TabsTrigger>
          {network("admin.settings.manage") && <TabsTrigger value="limits">Alçadas</TabsTrigger>}
        </TabsList>
        <Result focusKey={result}>{result}</Result>
        <TabsContent value={tab} className="space-y-6">
          {tab === "prices" && (
            <Section title="Preços vigentes">
              <LoadState state={state} />
              {manage && <Button onClick={() => setPrice("new")}>Novo preço</Button>}
              {state.data && !state.data.items.length && (
                <p className="text-sm text-muted-foreground">
                  Sem preços vigentes.{" "}
                  {manage ? "Cadastre um preço para liberar o item no balcão." : "Consulte a gestão da rede."}
                </p>
              )}
              <Table caption="Tabela vigente da unidade" labels={["Item", "Preço", "Origem", "Vigência", "Histórico"]}>
                {state.data?.items.map((p) => (
                  <tr key={`${p.itemKind}:${p.itemId}`}>
                    <td>
                      {p.itemName}
                      {p.unitPriceOlderThanNetwork && (
                        <Notice>O preço da unidade é anterior ao último reajuste da rede.</Notice>
                      )}
                    </td>
                    <td>{formatMoney(p.price)}</td>
                    <td>{p.source === "unit" ? "Unidade" : "Rede"}</td>
                    <td>{dateTime(p.validFrom, timezone)}</td>
                    <td>
                      <div className="flex flex-wrap gap-2">
                        <Button variant="outline" onClick={() => setHistory(p)}>
                          Histórico de {p.itemName}
                        </Button>
                        {manage && (
                          <Button variant="outline" onClick={() => setPrice(p)}>
                            Novo preço de {p.itemName}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </Table>
            </Section>
          )}
          {tab === "services" && (
            <Section title="Serviços vendáveis">
              {manage && <Button onClick={() => setService("new")}>Novo serviço</Button>}
              {services.items.map((r) => (
                <article key={r.id} className="space-y-3 rounded-lg border p-4">
                  <h3 className="font-semibold">{r.name}</h3>
                  <p>{r.description}</p>
                  <p>{r.status === "active" ? "Ativo" : "Desativado"}</p>
                  <RecordControls
                    label={r.name}
                    edit={{
                      onSelect: () => setService(r),
                      disabledReason: !manage ? "Sem permissão para gerir serviços." : null,
                    }}
                    remove={{
                      effect: "deactivate",
                      recordName: "este serviço",
                      disabledReason: !manage
                        ? "Sem permissão para gerir serviços."
                        : r.status !== "active"
                          ? "Este serviço já está inativo."
                          : null,
                      onConfirm: async () => {
                        await sales.deactivateService(r.id, { version: r.version });
                        services.reload();
                        state.reload();
                        setResult("Situação do serviço atualizada.");
                      },
                    }}
                  />
                  {manage && r.status !== "active" && (
                    <Button variant="outline" onClick={() => setToggle(r)}>
                      Reativar {r.name}
                    </Button>
                  )}
                </article>
              ))}
              <ListState list={services} />
            </Section>
          )}
          {tab === "limits" && network("admin.settings.manage") && <DiscountLimits />}
        </TabsContent>
      </Tabs>
      {price && (
        <Modal title="Novo preço" onClose={closePrice}>
          <PriceForm
            initial={typeof price === "string" ? undefined : price}
            target={price === "offer" ? target : undefined}
            vaccineId={price === "vaccine" ? vaccineId : undefined}
            onDone={() => {
              closePrice();
              state.reload();
              setResult("Preço cadastrado com a vigência informada.");
            }}
          />
        </Modal>
      )}
      {history && (
        <Modal title={`Histórico de ${history.itemName}`} onClose={() => setHistory(null)}>
          <PriceHistory
            item={history}
            onChange={() => state.reload()}
            onEdit={(entry) => {
              setHistory(null);
              setPrice(entry);
            }}
          />
        </Modal>
      )}
      {service && (
        <Modal title={service === "new" ? "Novo serviço" : "Editar serviço"} onClose={() => setService(null)}>
          <SupplyForm
            schema={C.SaleServiceCreateRequestSchema}
            defaults={
              service === "new"
                ? { name: "", description: null }
                : { name: service.name, description: service.description }
            }
            label="Salvar serviço"
            onSave={async (v) => {
              if (service === "new") await sales.createService(v);
              else await sales.updateService(service.id, { ...v, version: service.version });
              setService(null);
              services.reload();
              setResult("Serviço salvo.");
            }}
          >
            <Field name="name" label="Nome do serviço" />
            <Field name="description" label="Descrição" type="textarea" />
          </SupplyForm>
        </Modal>
      )}
      {toggle && (
        <Modal
          title={toggle.status === "active" ? "Desativar serviço" : "Reativar serviço"}
          onClose={() => setToggle(null)}
        >
          <CommerceForm
            schema={C.SaleVersionRequestSchema}
            defaults={{ version: toggle.version }}
            onSave={async (v) => {
              await sales[toggle.status === "active" ? "deactivateService" : "reactivateService"](toggle.id, v);
              setToggle(null);
              services.reload();
              state.reload();
              setResult("Situação do serviço atualizada.");
            }}
          >
            <p>{toggle.name}</p>
          </CommerceForm>
        </Modal>
      )}
    </>
  );
}
function PriceHistory({
  item,
  onEdit,
  onChange,
}: {
  item: C.SaleCurrentPrice;
  onEdit: (entry: C.SalePriceEntry) => void;
  onChange: () => void;
}) {
  const { sales, unitId, timezone, network } = useCommerce();
  const [remove, setRemove] = useState<C.SalePriceEntry | null>(null);
  const [evaluatedAt, setEvaluatedAt] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setEvaluatedAt(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const permissionReason = network("sales.prices.manage") ? null : "Só a gestão da rede altera a tabela de preços.";
  const list = useCursor(
    useCallback(
      (cursor?: string) => sales.priceHistory({ unitId, itemKind: item.itemKind, itemId: item.itemId, cursor }),
      [sales, unitId, item],
    ),
  );
  return (
    <>
      <Table caption="Histórico de preços" labels={["Preço", "Origem", "Vigência", "Quem cadastrou", "Ações"]}>
        {list.items.map((p) => (
          <tr key={p.id}>
            <td>{formatMoney(p.price)}</td>
            <td>{p.unitName ?? "Rede"}</td>
            <td>{dateTime(p.validFrom, timezone)}</td>
            <td>
              {p.created.name}
              {p.cancelled && (
                <div>
                  <Badge variant="secondary">Cancelado</Badge>
                  <p>
                    Cancelado por {p.cancelled.name} em {dateTime(p.cancelled.at, timezone)}
                  </p>
                </div>
              )}
            </td>
            <td>
              <RecordActions
                label={`${item.itemName} · ${p.unitName ?? "Rede"} · ${dateTime(p.validFrom, timezone)}`}
                items={[
                  { key: "edit", label: "Alterar", disabledReason: permissionReason, onSelect: () => onEdit(p) },
                  {
                    key: "delete",
                    label: "Excluir",
                    tone: "danger",
                    disabledReason:
                      permissionReason ??
                      (p.cancelled
                        ? "Preço já cancelado."
                        : Date.parse(p.validFrom) <= evaluatedAt
                          ? "Preço em vigor: para trocá-lo, cadastre um preço novo."
                          : null),
                    onSelect: () => setRemove(p),
                  },
                ]}
              />
            </td>
          </tr>
        ))}
      </Table>
      <ListState list={list} />
      {remove && (
        <DeleteDialog
          effect="cancel"
          recordName="este preço agendado"
          title="Excluir este preço agendado?"
          description="Ele não entra em vigor e fica no histórico como cancelado."
          onClose={() => setRemove(null)}
          onConfirm={async () => {
            try {
              await sales.cancelPrice(remove.id);
            } finally {
              list.reload();
              onChange();
            }
          }}
        />
      )}
    </>
  );
}
export const futureDate = z.string().transform((v, ctx) => {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) {
    ctx.addIssue({ code: "custom", message: "Selecione uma data e hora válidas." });
    return z.NEVER;
  }
  return d.toISOString();
});
function PriceForm({
  initial,
  onDone,
  target,
  vaccineId,
}: {
  target?: string;
  /** (ADR-0060) A vacina do atalho do catálogo que ainda não tem preço. */
  vaccineId?: string;
  initial?: C.SaleCurrentPrice | C.SalePriceEntry;
  onDone: () => void;
}) {
  const { sales, catalog, unitId, session } = useCommerce();
  const [suggestion] = useState(() => (target ? suggestedPrice(session, target) : undefined));
  const state = useLoad(
    useCallback(
      async () => ({
        vaccines: await allPages((cursor) => catalog.listVaccines({ status: "active", limit: 100, cursor })),
        services: await sales.services({ status: "active", limit: 100 }),
      }),
      [sales, catalog],
    ),
  );
  const schema = z
    .object({
      itemKind: C.SaleItemKindSchema,
      itemId: z.string(),
      scope: z.enum(["network", "unit"]),
      price: brazilianMoneySchema(),
      validFrom: futureDate,
    })
    .transform((v) => ({
      ...v,
      unitId: v.scope === "network" ? null : initial && "unitId" in initial ? (initial.unitId ?? unitId) : unitId,
    }))
    .transform(contractInput(C.SalePriceCreateRequestSchema));
  return (
    <>
      {suggestion && (
        <Notice>Valor sugerido pelo assistente. Confira o pacote, o preço e a unidade antes de cadastrar.</Notice>
      )}
      {initial && "created" in initial && (
        <Notice>Alterar cria um preço novo, com a vigência que você escolher; o atual continua no histórico.</Notice>
      )}
      <LoadState state={state} />
      {state.data && (
        <CommerceForm
          schema={schema}
          defaults={{
            itemKind: initial?.itemKind ?? (target ? "package" : "vaccine"),
            itemId: initial?.itemId ?? target ?? vaccineId ?? "",
            scope: initial && "unitId" in initial && initial.unitId === null ? "network" : "unit",
            price: initial ? moneyInput(initial.price) : suggestion ? moneyInput(suggestion) : "",
            validFrom: "",
          }}
          label="Cadastrar preço"
          onSave={async (v) => {
            await sales.createPrice(v);
            if (target) suggestPrice(session, target, null);
            onDone();
          }}
        >
          <Field name="itemKind" label="Tipo do item" options={C.SALE_ITEM_KIND_LABELS} />
          <PriceItem vaccines={state.data.vaccines} services={state.data.services.items} />
          <Field name="scope" label="Origem do preço" options={{ network: "Rede", unit: "Unidade ativa" }} />
          <Field name="price" label="Novo preço" type="money" />
          {initial && "source" in initial && <PriceChange current={initial} />}
          <ValidityField />
        </CommerceForm>
      )}
    </>
  );
}
/** O valor de agora, de onde ele vem, e onde o novo vai valer, antes de cadastrar. */
function PriceChange({ current }: { current: C.SaleCurrentPrice }) {
  const { session, unitId } = useCommerce();
  const { control } = useFormContext();
  const [price, scope, itemId] = useWatch({ control, name: ["price", "scope", "itemId"] });
  const next = brazilianMoneySchema().safeParse(price);
  if (itemId !== current.itemId) return null;
  const here = session.units.find((u) => u.id === unitId)?.name;
  return (
    <p className="text-sm text-muted-foreground">
      Hoje em {here}: {formatMoney(current.price)},{" "}
      {current.source === "network" ? "preço da rede" : "preço da unidade"}. O novo,{" "}
      <strong className="text-foreground">{next.success ? formatMoney(next.data) : "a definir"}</strong>, vale{" "}
      {scope === "network" ? "para toda a rede. Unidade com preço próprio continua com o dela." : `só em ${here}.`}
    </p>
  );
}
function PriceItem({ vaccines, services }: { vaccines: C.Vaccine[]; services: C.SaleService[] }) {
  const { control } = useFormContext();
  const kind = useWatch({ control, name: "itemKind" });
  return kind === "package" ? (
    <PackagePriceItem />
  ) : (
    <Field
      name="itemId"
      label="Item"
      options={Object.fromEntries((kind === "vaccine" ? vaccines : services).map((v) => [v.id, v.name]))}
    />
  );
}
function PackagePriceItem() {
  const api = usePackages();
  const state = useLoad(
    useCallback(() => allPages((cursor) => api.list({ status: "active", cursor, limit: 100 })), [api]),
  );
  return (
    <>
      <LoadState state={state} />
      <Field name="itemId" label="Item" options={Object.fromEntries((state.data ?? []).map((p) => [p.id, p.name]))} />
    </>
  );
}
function DiscountLimits() {
  const { sales } = useCommerce();
  const state = useLoad(useCallback(() => sales.discountLimits(), [sales]));
  const [result, setResult] = useState("");
  const schema = z
    .object({ limits: z.array(z.object({ roleId: z.string(), maxPercent: brazilianMoneySchema() })) })
    .transform(contractInput(C.SaleDiscountLimitsUpdateRequestSchema));
  return (
    <Section title="Alçadas de desconto">
      <LoadState state={state} />
      <Result>{result}</Result>
      <Notice>
        Salvar substitui a tabela inteira. Papéis sem limite configurado têm alçada de 0%. Vale o maior limite entre os
        papéis da pessoa na unidade e na rede.
      </Notice>
      {state.data && (
        <CommerceForm
          key={JSON.stringify(state.data)}
          schema={schema}
          defaults={{
            limits: state.data.items.map((r) => ({ roleId: r.roleId, maxPercent: moneyInput(r.maxPercent ?? "0.00") })),
          }}
          label="Salvar tabela de alçadas"
          onSave={async (v) => {
            await sales.updateDiscountLimits(v);
            state.reload();
            setResult("Tabela de alçadas substituída.");
          }}
        >
          {state.data.items.map((r, i) => (
            <Field
              key={r.roleId}
              name={`limits.${i}.maxPercent`}
              label={`${r.roleName} · ${r.scope === "network" ? "rede" : "unidade"} (%)`}
              type="money"
              help="Percentual de 0 a 100, com até duas casas decimais."
            />
          ))}
        </CommerceForm>
      )}
    </Section>
  );
}
