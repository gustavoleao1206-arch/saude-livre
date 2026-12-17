"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Filter } from "@/features/purchases/shared";
import { formatMoney } from "@/features/purchases/money";
import { formatDate, maskPhone } from "@/lib/format";
import { CrmPage, PageState, useCrm, useCrmPages } from "./shared";
import { usePackageWorkspace } from "@/features/packages/rollout";
import { PackageContacts } from "./package-contacts";
import { RegisterContact } from "./register-contact";
const personKey = (item: C.CrmContactListItem) => item.person.id;
export function CrmContactListPage({ packagesOnly = false }: { packagesOnly?: boolean } = {}) {
  return (
    <CrmPage title="Lista de contatos">
      <ContactLists initial={packagesOnly} />
    </CrmPage>
  );
}
function ContactLists({ initial }: { initial: boolean }) {
  const enabled = usePackageWorkspace();
  const [packagesOnly, setPackagesOnly] = useState(initial);
  const [list, setList] = useState<C.CrmList>("purchased");
  const [group, setGroup] = useState("");
  return (
    <Tabs value={list} onValueChange={(value) => setList(C.CrmListSchema.parse(value))} className="min-w-0 gap-5">
      <TabsList aria-label="Listas de contatos" className="w-full group-data-horizontal/tabs:h-auto sm:w-fit">
        {C.CRM_LISTS.map((value) => (
          <TabsTrigger className="min-w-0 px-3 py-2" key={value} value={value}>
            {C.CRM_LIST_LABELS[value]}
          </TabsTrigger>
        ))}
      </TabsList>
      {list === "purchased" && (enabled || initial) && (
        <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            className="size-4"
            checked={packagesOnly}
            onChange={(e) => setPackagesOnly(e.target.checked)}
          />
          Somente doses de pacotes
        </label>
      )}
      <Filter
        label="Linha do cartão"
        value={group}
        onChange={setGroup}
        options={{ "": "Todas as linhas", ...C.VACCINE_CARD_GROUP_LABELS }}
      />
      {C.CRM_LISTS.map((value) => (
        <TabsContent key={value} value={value} className="min-w-0 space-y-5">
          {value === "offers" && <OffersNotice />}
          <ContactList
            key={`${value}:${group}:${packagesOnly}`}
            packagesOnly={value === "purchased" && packagesOnly}
            list={value}
            group={C.VaccineCardGroupSchema.safeParse(group).data}
          />
        </TabsContent>
      ))}
    </Tabs>
  );
}
function OffersNotice() {
  return (
    <aside aria-label="Aviso das oportunidades" className="space-y-3 rounded-xl border bg-muted p-4 text-sm">
      <p>Ofertas pelo contato do cadastro. Não insista com quem pediu para não receber.</p>
    </aside>
  );
}
function ContactList({
  list,
  group,
  packagesOnly,
}: {
  list: C.CrmList;
  group?: C.VaccineCardGroup;
  packagesOnly: boolean;
}) {
  const { api, unitId, session, timezone } = useCrm();
  const state = useCrmPages<C.CrmContactListItem, C.CrmContactListPage>(
    useCallback(
      (cursor?: string) =>
        api.contactList({ unitId, list, group, cursor, ...(packagesOnly ? { origin: "package" as const } : {}) }),
      [api, unitId, list, group, packagesOnly],
    ),
    personKey,
  );
  const [selected, setSelected] = useState<C.CrmContactListItem | null>(null);
  const { reload } = state;
  useEffect(() => {
    if (!packagesOnly || selected) return;
    const refresh = () => {
      if (!document.hidden) reload();
    };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [reload, packagesOnly, selected]);
  const [notice, setNotice] = useState("");
  const [forbidden, setForbidden] = useState(false);
  return (
    <>
      <p role="status" aria-live="polite" data-supply-result className="text-sm">
        {notice}
      </p>
      {state.page && <p className="text-sm text-muted-foreground">Calculada em {formatDate(state.page.evaluatedOn)}</p>}
      {packagesOnly ? (
        <PackageContacts
          timezone={timezone}
          items={state.page?.items ?? []}
          mayRegister={session.permissions.includes("crm.contact") && !forbidden && !state.busy && !state.error}
          select={setSelected}
          partial={!!state.page?.nextCursor}
        />
      ) : (
        <div className="grid min-w-0 gap-4 xl:grid-cols-2">
          {state.page?.items.map((item) => (
            <article
              key={item.person.id}
              aria-label={item.person.name}
              className="min-w-0 space-y-4 rounded-xl border bg-card p-4 sm:p-5"
            >
              <header>
                <h2 className="text-lg font-semibold">{item.person.name}</h2>
                <p className="text-sm text-muted-foreground">
                  {item.person.age === null
                    ? "Idade não informada"
                    : `${item.person.age} ${item.person.age === 1 ? "ano" : "anos"}${item.person.age < 18 ? " · menor" : ""}`}
                </p>
              </header>
              <div className="space-y-2 text-sm">
                <h3 className="font-semibold">Quem atende</h3>
                <p>
                  {C.CRM_CONTACT_RELATION_LABELS[item.contact.relation]} · {item.contact.name}
                </p>
                {item.contact.phones.map((phone) => (
                  <p key={phone.number} className="flex flex-wrap items-center gap-2">
                    {phone.number.startsWith("+55") ? maskPhone(phone.number.slice(3)) : phone.number}
                    {phone.whatsapp && <Badge variant="secondary">WhatsApp</Badge>}
                  </p>
                ))}
                {item.contact.email && <p className="break-all">{item.contact.email}</p>}
                <p>
                  Canais autorizados: {item.channels.map((channel) => C.CONSENT_CHANNEL_LABELS[channel]).join(" · ")}
                </p>
              </div>
              <div className="space-y-3 border-t pt-3 text-sm">
                <h3 className="font-semibold">Doses a tomar</h3>
                {item.lines.map((line) => (
                  <div key={line.group} className="space-y-1">
                    <p className="font-medium">
                      {C.VACCINE_CARD_GROUP_LABELS[line.group]} · {C.APPLICATION_DOSE_LABELS[line.dose]}
                    </p>
                    <p>pode tomar desde {formatDate(line.dueFrom)}</p>
                    {list === "purchased"
                      ? line.purchased.map((dose) => (
                          <p key={dose.entitlementId}>
                            Venda {dose.saleNumber} · {dose.vaccineName}
                          </p>
                        ))
                      : line.prices.map((price) => (
                          <p key={price.vaccineId}>
                            {price.vaccineName} · <span className="font-medium">{formatMoney(price.price)}</span>
                          </p>
                        ))}
                  </div>
                ))}
              </div>
              {item.lastContact && (
                <p className="text-sm text-muted-foreground">
                  Último contato:{" "}
                  {new Intl.DateTimeFormat("pt-BR", { timeZone: timezone }).format(new Date(item.lastContact.at))} ·{" "}
                  {C.CRM_CONTACT_OUTCOME_LABELS[item.lastContact.outcome]} ·{" "}
                  {C.CONSENT_CHANNEL_LABELS[item.lastContact.channel]}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {session.permissions.includes("crm.contact") && !forbidden && (
                  <Button onClick={() => setSelected(item)}>Registrar contato</Button>
                )}
                <Button asChild variant="outline">
                  <Link prefetch={false} href={`/crm/historico?personId=${encodeURIComponent(item.person.id)}`}>
                    Histórico
                  </Link>
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}
      <PageState state={state} empty="Ninguém para contatar nesta lista hoje." />
      {selected && (
        <RegisterContact
          item={selected}
          packagesOnly={packagesOnly}
          list={list}
          onClose={() => setSelected(null)}
          onDone={(message, denied) => {
            setSelected(null);
            setNotice(message);
            if (denied) setForbidden(true);
            state.reload();
          }}
        />
      )}
    </>
  );
}
