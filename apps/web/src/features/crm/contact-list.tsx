"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Filter, SupplyError, useLoad } from "@/features/purchases/shared";
import { formatMoney } from "@/features/purchases/money";
import { formatDate, maskPhone } from "@/lib/format";
import { CrmPage, PageState, useCrm, useCrmPages } from "./shared";
import { RegisterContact } from "./register-contact";
const personKey = (item: C.CrmContactListItem) => item.person.id;
export function CrmContactListPage() {
  return (
    <CrmPage title="Lista de contatos">
      <ContactLists />
    </CrmPage>
  );
}
function ContactLists() {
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
      <Filter
        label="Linha do cartão"
        value={group}
        onChange={setGroup}
        options={{ "": "Todas as linhas", ...C.VACCINE_CARD_GROUP_LABELS }}
      />
      {C.CRM_LISTS.map((value) => (
        <TabsContent key={value} value={value} className="min-w-0 space-y-5">
          {value === "offers" && <OffersNotice />}
          <ContactList key={`${value}:${group}`} list={value} group={C.VaccineCardGroupSchema.safeParse(group).data} />
        </TabsContent>
      ))}
    </Tabs>
  );
}
function OffersNotice() {
  const { patients, session } = useCrm();
  const terms = useLoad(useCallback(() => patients.consentTerms(), [patients]));
  const published = terms.data?.items.some(
    (term) => term.purpose === "vaccine_history_offers" && term.status === "published",
  );
  return (
    <aside aria-label="Autorização para oportunidades" className="space-y-3 rounded-xl border bg-muted p-4 text-sm">
      <p role="status" aria-live="polite">
        {terms.loading
          ? "Conferindo o termo de Ofertas pelo histórico vacinal…"
          : terms.error
            ? "Não foi possível conferir a publicação do termo de Ofertas pelo histórico vacinal."
            : published
              ? "Ofertas só para quem autorizou, pelo canal autorizado. Não insista com quem pediu para não receber."
              : "A lista de oportunidades depende do termo 'Ofertas pelo histórico vacinal'. O texto está com o jurídico. Enquanto ele não for aprovado e publicado em Configurações, ninguém pode autorizar, e a lista fica vazia."}
      </p>
      <SupplyError error={terms.error} reload={terms.reload} />
      {!published && !terms.loading && session.networkPermissions.includes("admin.settings.manage") && (
        <Link
          href="/configuracoes"
          className="underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
        >
          Termos de consentimento em Configurações
        </Link>
      )}
    </aside>
  );
}
function ContactList({ list, group }: { list: C.CrmList; group?: C.VaccineCardGroup }) {
  const { api, unitId, session, timezone } = useCrm();
  const state = useCrmPages<C.CrmContactListItem, C.CrmContactListPage>(
    useCallback((cursor?: string) => api.contactList({ unitId, list, group, cursor }), [api, unitId, list, group]),
    personKey,
  );
  const [selected, setSelected] = useState<C.CrmContactListItem | null>(null);
  const [notice, setNotice] = useState("");
  const [forbidden, setForbidden] = useState(false);
  return (
    <>
      <p role="status" aria-live="polite" data-supply-result className="text-sm">
        {notice}
      </p>
      {state.page && <p className="text-sm text-muted-foreground">Calculada em {formatDate(state.page.evaluatedOn)}</p>}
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
              <p>Canais autorizados: {item.channels.map((channel) => C.CONSENT_CHANNEL_LABELS[channel]).join(" · ")}</p>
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
      <PageState state={state} empty="Ninguém para contatar nesta lista hoje." />
      {selected && (
        <RegisterContact
          item={selected}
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
