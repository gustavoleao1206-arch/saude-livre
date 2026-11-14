"use client";
import { contractInput } from "@/features/sales/validation";
import { useCallback, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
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
  CommerceForm,
  SupplyForm,
  Field,
  Notice,
  Result,
  formatMoney,
  dateTime,
  brazilianMoneySchema,
  moneyInput,
} from "./shared";
export function PricesPage() {
  return (
    <CommercePage title="Preços e serviços">
      <Prices />
    </CommercePage>
  );
}
function Prices() {
  const { sales, unitId, timezone, network } = useCommerce();
  const state = useLoad(useCallback(() => sales.currentPrices({ unitId }), [sales, unitId]));
  const services = useCursor(useCallback((cursor?: string) => sales.services({ cursor }), [sales]));
  const [tab, setTab] = useState("prices"),
    [price, setPrice] = useState<C.SaleCurrentPrice | "new" | null>(null),
    [history, setHistory] = useState<C.SaleCurrentPrice | null>(null),
    [service, setService] = useState<C.SaleService | "new" | null>(null),
    [toggle, setToggle] = useState<C.SaleService | null>(null),
    [result, setResult] = useState("");
  const manage = network("sales.prices.manage");
  return (
    <>
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Preços, serviços e alçadas">
        {[
          ["prices", "Preços"],
          ["services", "Serviços"],
          ...(network("admin.settings.manage") ? [["limits", "Alçadas"]] : []),
        ].map(([key, label]) => (
          <Button
            key={key}
            role="tab"
            id={`price-tab-${key}`}
            aria-controls="price-tab-panel"
            tabIndex={tab === key ? 0 : -1}
            onKeyDown={(event) => {
              const keys = network("admin.settings.manage") ? ["prices", "services", "limits"] : ["prices", "services"];
              const current = keys.indexOf(tab);
              const next =
                event.key === "ArrowRight"
                  ? (current + 1) % keys.length
                  : event.key === "ArrowLeft"
                    ? (current + keys.length - 1) % keys.length
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? keys.length - 1
                        : null;
              if (next === null) return;
              event.preventDefault();
              setTab(keys[next]!);
              document.getElementById(`price-tab-${keys[next]}`)?.focus();
            }}
            aria-selected={tab === key}
            variant={tab === key ? "default" : "outline"}
            onClick={() => setTab(key!)}
          >
            {label}
          </Button>
        ))}
      </div>
      <Result focusKey={result}>{result}</Result>
      <div id="price-tab-panel" role="tabpanel" aria-labelledby={`price-tab-${tab}`} className="space-y-6">
        {tab === "prices" && (
          <Section title="Preços vigentes">
            <LoadState state={state} />
            {manage && <Button onClick={() => setPrice("new")}>Novo preço</Button>}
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
                {manage && (
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" onClick={() => setService(r)}>
                      Editar {r.name}
                    </Button>
                    <Button variant="outline" onClick={() => setToggle(r)}>
                      {r.status === "active" ? "Desativar" : "Reativar"} {r.name}
                    </Button>
                  </div>
                )}
              </article>
            ))}
            <ListState list={services} />
          </Section>
        )}
        {tab === "limits" && network("admin.settings.manage") && <DiscountLimits />}
      </div>
      {price && (
        <Modal title="Novo preço" onClose={() => setPrice(null)}>
          <PriceForm
            initial={price === "new" ? undefined : price}
            onDone={() => {
              setPrice(null);
              state.reload();
              setResult("Preço cadastrado com a vigência informada.");
            }}
          />
        </Modal>
      )}
      {history && (
        <Modal title={`Histórico de ${history.itemName}`} onClose={() => setHistory(null)}>
          <PriceHistory item={history} />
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
function PriceHistory({ item }: { item: C.SaleCurrentPrice }) {
  const { sales, unitId, timezone } = useCommerce();
  const list = useCursor(
    useCallback(
      (cursor?: string) => sales.priceHistory({ unitId, itemKind: item.itemKind, itemId: item.itemId, cursor }),
      [sales, unitId, item],
    ),
  );
  return (
    <>
      <Table caption="Histórico de preços" labels={["Preço", "Origem", "Vigência", "Quem cadastrou"]}>
        {list.items.map((p) => (
          <tr key={p.id}>
            <td>{formatMoney(p.price)}</td>
            <td>{p.unitName ?? "Rede"}</td>
            <td>{dateTime(p.validFrom, timezone)}</td>
            <td>{p.created.name}</td>
          </tr>
        ))}
      </Table>
      <ListState list={list} />
    </>
  );
}
export const futureDate = z.string().transform((v, ctx) => {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) {
    ctx.addIssue({ code: "custom", message: "Informe uma data e hora com fuso, como 2026-12-01T09:00:00-03:00" });
    return z.NEVER;
  }
  return d.toISOString();
});
function PriceForm({ initial, onDone }: { initial?: C.SaleCurrentPrice; onDone: () => void }) {
  const { sales, catalog, unitId } = useCommerce();
  const state = useLoad(
    useCallback(
      async () => ({
        vaccines: await catalog.listVaccines({ status: "active", limit: 100 }),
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
    .transform((v) => ({ ...v, unitId: v.scope === "network" ? null : unitId }))
    .transform(contractInput(C.SalePriceCreateRequestSchema));
  return (
    <>
      <LoadState state={state} />
      {state.data && (
        <CommerceForm
          schema={schema}
          defaults={{
            itemKind: initial?.itemKind ?? "vaccine",
            itemId: initial?.itemId ?? "",
            scope: "unit",
            price: initial ? moneyInput(initial.price) : "",
            validFrom: "",
          }}
          label="Cadastrar preço"
          onSave={async (v) => {
            await sales.createPrice(v);
            onDone();
          }}
        >
          <Field name="itemKind" label="Tipo do item" options={C.SALE_ITEM_KIND_LABELS} />
          <PriceItem vaccines={state.data.vaccines.items} services={state.data.services.items} />
          <Field name="scope" label="Origem do preço" options={{ network: "Rede", unit: "Unidade ativa" }} />
          <Field name="price" label="Novo preço" type="money" />
          <Field
            name="validFrom"
            label="Vigência (data, hora e fuso)"
            help="Deixe vazio para agora. Para depois, use 2026-12-01T09:00:00-03:00, com o fuso da unidade."
          />
        </CommerceForm>
      )}
    </>
  );
}
function PriceItem({ vaccines, services }: { vaccines: C.Vaccine[]; services: C.SaleService[] }) {
  const { control } = useFormContext();
  const kind = useWatch({ control, name: "itemKind" });
  return (
    <Field
      name="itemId"
      label="Item"
      options={Object.fromEntries((kind === "vaccine" ? vaccines : services).map((v) => [v.id, v.name]))}
    />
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
