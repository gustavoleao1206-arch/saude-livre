import * as C from "@sl/contracts";
import type { CrmData } from "@/features/crm/data";
import { authorize, clone, day, fail, id, now, page, parse, stamp, unit } from "@/mocks/commerce/store";

const fixtureId = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
type Store = { unitId: string; lists: Record<C.CrmList, C.CrmContactListItem[]>; contacts: C.CrmContact[] };
const stores = new Map<string, Store>();
export function resetCrmStore() {
  stores.clear();
}
function seed(session: C.SessionContext): Store {
  const lists = Object.fromEntries(
    C.CRM_LISTS.map((list) => [
      list,
      [1, 2, 3].map((n): C.CrmContactListItem => {
        const name = ["Ana Exemplo CRM", "Bia Menor Exemplo", "Caio WhatsApp Exemplo"][n - 1]!;
        const groups: C.VaccineCardGroup[] =
          list === "purchased" ? (n === 1 ? ["hepatitis_b", "influenza"] : ["hepatitis_b"]) : ["dengue"];
        return C.CrmContactListItemSchema.parse({
          person: { id: fixtureId(n), name, age: n === 2 ? 12 : 30 + n },
          contact: {
            personId: fixtureId(n === 2 ? 4 : n),
            name: n === 2 ? "Daniela Responsável Exemplo" : name,
            relation: n === 2 ? "guardian" : "self",
            phones: [{ number: `+558290000000${n}`, whatsapp: true }],
            email: n === 1 ? "ana.crm@example.test" : null,
          },
          channels: n === 1 ? ["whatsapp", "phone_call", "email"] : ["whatsapp"],
          lines: groups.map((group, i) => ({
            group,
            dose: group === "influenza" ? "DA" : "D2",
            dueFrom: `2026-01-0${n}`,
            note: null,
            prices:
              list === "offers"
                ? [{ vaccineId: fixtureId(100 + i), vaccineName: "Vacina Dengue Exemplo", price: "1234.56" }]
                : [],
            purchased:
              list === "purchased"
                ? [
                    {
                      entitlementId: fixtureId(n * 10 + i),
                      saleId: fixtureId(50 + n),
                      saleNumber: 100 + n,
                      vaccineId: fixtureId(100 + i),
                      vaccineName: `${C.VACCINE_CARD_GROUP_LABELS[group]} Exemplo`,
                      doseIndex: 2,
                    },
                  ]
                : [],
          })),
          lastContact: null,
        });
      }),
    ]),
  ) as Store["lists"];
  return { unitId: session.units[0]!.id, lists, contacts: [] };
}
function db(session: C.SessionContext) {
  if (!stores.has(session.tenant.id)) stores.set(session.tenant.id, seed(session));
  return stores.get(session.tenant.id)!;
}
export function createCrmMock(session: C.SessionContext): CrmData {
  const store = () => db(session);
  const eligible = (unitId: string, list: C.CrmList, origin?: "package") => {
    if (origin && list !== "purchased") fail("validation_failed", "origin");
    if (unitId !== store().unitId) return [];
    return store()
      .lists[list].filter(
        (item) =>
          !store().contacts.some(
            (contact) =>
              contact.person.personId === item.person.id &&
              ((contact.consentRevoked && contact.list === list) ||
                (!contact.voided &&
                  C.CRM_REACHED_OUTCOMES.includes(contact.outcome) &&
                  new Date(now()).getTime() - new Date(contact.created.at).getTime() <
                    C.CRM_CONTACT_COOLDOWN_DAYS * 86400000)),
          ),
      )
      .map((item) => {
        const latest = store()
          .contacts.filter((c) => !c.voided && c.person.personId === item.person.id)
          .sort((a, b) => b.created.at.localeCompare(a.created.at))[0];
        return {
          ...item,
          // A gripe da primeira pessoa é uma compra avulsa neste cenário.
          lines: origin ? item.lines.filter((l) => l.group !== "influenza") : item.lines,
          lastContact: latest ? { at: latest.created.at, channel: latest.channel, outcome: latest.outcome } : null,
        };
      })
      .sort(
        (a, b) =>
          a.lines
            .reduce((min, line) => (line.dueFrom < min ? line.dueFrom : min), a.lines[0]!.dueFrom)
            .localeCompare(
              b.lines.reduce((min, line) => (line.dueFrom < min ? line.dueFrom : min), b.lines[0]!.dueFrom),
            ) || a.person.name.localeCompare(b.person.name, "pt-BR"),
      );
  };
  return {
    async contactList(input) {
      await authorize(session, "crm.read");
      const q = parse(C.CrmContactListQuerySchema, input);
      unit(session, q.unitId, "crm.read");
      const rows = eligible(q.unitId, q.list, q.origin)
        .map((item) => ({ ...item, lines: item.lines.filter((line) => !q.group || line.group === q.group) }))
        .filter((item) => !q.group || item.lines.some((line) => line.group === q.group));
      const result = page(
        rows.map((item) => ({ ...item, id: item.person.id })),
        q,
      );
      return C.CrmContactListPageSchema.parse({
        ...result,
        evaluatedOn: day(session, q.unitId),
        scheduleVersion: C.VACCINATION_SCHEDULE_VERSION,
      });
    },
    async registerContact(input) {
      await authorize(session, "crm.read");
      await authorize(session, "crm.contact");
      const v = parse(C.CrmContactCreateRequestSchema, input);
      unit(session, v.unitId, "crm.contact", false);
      const item =
        eligible(v.unitId, v.list, v.origin).find((row) => row.person.id === v.personId) ?? fail("crm.not_in_list");
      if (!item.channels.includes(v.channel)) fail("crm.channel_not_allowed", "channel");
      if (v.groups.some((group) => !item.lines.some((line) => line.group === group)))
        fail("validation_failed", "groups", "Escolha apenas as vacinas desta pessoa.");
      const contact = C.CrmContactSchema.parse({
        id: id(),
        unitId: v.unitId,
        list: v.list,
        person: { personId: item.person.id, name: item.person.name },
        contacted: { personId: item.contact.personId, name: item.contact.name, relation: item.contact.relation },
        channel: v.channel,
        outcome: v.outcome,
        groups: v.groups,
        consentRevoked: v.outcome === "opted_out",
        created: stamp(session),
        voided: null,
      });
      store().contacts.unshift(contact);
      return clone(contact);
    },
    async voidContact(key, input) {
      const contact = store().contacts.find((c) => c.id === key) ?? fail("resource.not_found");
      const can = (permission: C.PermissionCode) =>
        session.networkPermissions.includes(permission) ||
        (contact.unitId === session.activeUnitId && session.permissions.includes(permission));
      if (!can("crm.contact")) fail("resource.not_found");
      const v = parse(C.CrmContactVoidRequestSchema, input);
      if (contact.voided) return clone(contact);
      const authorInTime =
        contact.created.userId === session.user.id &&
        Date.parse(now()) - Date.parse(contact.created.at) <= C.CRM_CONTACT_VOID_WINDOW_HOURS * 3600000;
      if (!authorInTime && !can("crm.void")) fail("crm.void_not_allowed");
      contact.voided = { ...stamp(session), reason: v.reason };
      return clone(contact);
    },
    async history(input) {
      await authorize(session, "crm.read");
      const q = parse(C.CrmContactHistoryQuerySchema, input);
      unit(session, q.unitId, "crm.read");
      return C.CrmContactPageSchema.parse(
        page(
          store()
            .contacts.filter(
              (contact) => contact.unitId === q.unitId && (!q.personId || contact.person.personId === q.personId),
            )
            .sort((a, b) => b.created.at.localeCompare(a.created.at)),
          q,
        ),
      );
    },
  };
}
