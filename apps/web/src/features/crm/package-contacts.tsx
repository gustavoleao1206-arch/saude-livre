"use client";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { formatDate, maskPhone } from "@/lib/format";

/** Agrupa pelo contato autorizado, sem reunir canais de finalidades ou consentimentos diferentes. */
export function contactGroups(items: C.CrmContactListItem[]) {
  const grouped = new Map<string, C.CrmContactListItem[]>();
  for (const item of items) {
    const key = item.contact.personId;
    const batch = grouped.get(key) ?? [];
    batch.push(item);
    grouped.set(key, batch);
  }
  return [...grouped].map(([key, records]) => ({
    key,
    records,
    channels: records[0]!.channels.filter((channel) => records.every((item) => item.channels.includes(channel))),
  }));
}

export function PackageContacts({
  items,
  timezone,
  mayRegister,
  select,
  partial,
}: {
  items: C.CrmContactListItem[];
  timezone: string;
  mayRegister: boolean;
  select: (row: C.CrmContactListItem) => void;
  partial: boolean;
}) {
  const groups = contactGroups(items);
  if (!groups.length) return null;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        O calendário, os agendamentos e as preferências de contato determinam quem chamar. Registre o resultado por
        beneficiário.
        {partial && " Há mais registros. Carregue os demais para conferir o último grupo de contatos."}
      </p>
      {groups.map(({ key, records, channels }, index) => (
        <section key={key} className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
          <h2 className="text-lg font-semibold">{records[0]!.contact.name}</h2>
          <p className="text-sm">{records.length === 1 ? "1 beneficiário" : records.length + " beneficiários"}</p>
          {partial && index === groups.length - 1 ? (
            <p>Carregue mais registros antes de contatar este grupo.</p>
          ) : channels.length ? (
            <details className="rounded-lg bg-muted px-3 text-sm">
              <summary className="cursor-pointer py-3 font-medium">
                Prévia do contato · {channels.map((c) => C.CONSENT_CHANNEL_LABELS[c]).join(" ou ")}
              </summary>
              <p className="pb-3">
                Olá! Aqui é a equipe Saúde Livre. Podemos combinar um horário para o próximo atendimento?
              </p>
              <p className="pb-3 text-xs text-muted-foreground">
                Confira o canal autorizado e a identidade de quem atende. Nenhuma mensagem foi enviada.
              </p>
            </details>
          ) : (
            <p className="text-sm">Os beneficiários têm canais de contato diferentes. Confira cada autorização.</p>
          )}
          {records.map((item) => (
            <article key={item.person.id} aria-label={item.person.name} className="space-y-2 border-t pt-3 text-sm">
              <h3 className="font-semibold">
                {item.person.name} · {C.CRM_CONTACT_RELATION_LABELS[item.contact.relation]}
              </h3>
              <p>{item.channels.map((c) => C.CONSENT_CHANNEL_LABELS[c]).join(" · ")}</p>
              {item.contact.phones.map((p) => (
                <p key={p.number}>
                  {p.number.startsWith("+55") ? maskPhone(p.number.slice(3)) : p.number}
                  {p.whatsapp && " · WhatsApp"}
                </p>
              ))}
              {item.contact.email && <p className="break-all">{item.contact.email}</p>}
              <ul className="space-y-1">
                {item.lines.map((line) => (
                  <li key={line.group}>
                    {C.VACCINE_CARD_GROUP_LABELS[line.group]} · {C.APPLICATION_DOSE_LABELS[line.dose]} · desde{" "}
                    {formatDate(line.dueFrom)}
                    <span className="block text-muted-foreground">
                      {line.purchased.map((d) => d.vaccineName + " · Venda " + d.saleNumber).join(" / ")}
                    </span>
                  </li>
                ))}
              </ul>
              {item.lastContact && (
                <p className="text-muted-foreground">
                  Último contato em{" "}
                  {new Intl.DateTimeFormat("pt-BR", { timeZone: timezone }).format(new Date(item.lastContact.at))} ·{" "}
                  {C.CRM_CONTACT_OUTCOME_LABELS[item.lastContact.outcome]} ·{" "}
                  {C.CONSENT_CHANNEL_LABELS[item.lastContact.channel]}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {mayRegister && !(partial && index === groups.length - 1) && (
                  <Button type="button" onClick={() => select(item)}>
                    Registrar contato
                  </Button>
                )}
                <Button asChild variant="outline">
                  <Link href={`/crm/historico?personId=${encodeURIComponent(item.person.id)}`} prefetch={false}>
                    Histórico de contatos
                  </Link>
                </Button>
              </div>
            </article>
          ))}
        </section>
      ))}
    </div>
  );
}
