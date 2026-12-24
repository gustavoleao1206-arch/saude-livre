// Massa exclusivamente sintética da Central de Vacinação (T-0105), em memória, para testes. As datas acompanham o dia de
// hoje da unidade: a fila, os retornos e o "aplicadas hoje" dependem dele.
import * as C from "@sl/contracts";
import { generatedCpf } from "@/mocks/patients/store";
import { getMockSession } from "@/mocks/session";

export const centerId = (n: number) => `82000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const session = getMockSession("admin");
export const HERE = session.units[0]!;
/** Do mesmo CNPJ que `HERE`. */
export const SISTER = session.units[1]!;
/** De outro CNPJ. */
export const OTHER_COMPANY = session.units[2]!;

export interface MockPerson {
  personId: string;
  name: string;
  birthDate: string | null;
  cpf: string;
  isMinor: boolean;
  guardians: { id: string; displayName: string }[];
}
export interface MockDose {
  entitlementId: string;
  personId: string;
  vaccineId: string;
  number: number;
  count: number;
  packageName: string | null;
  soldUnitId: string;
  saleNumber: number;
  /** Comprada hoje para aplicar na hora. */
  immediate: boolean;
  payment: C.SalePaymentStatus;
  appointment: C.VaccinationDose["appointment"];
  appointmentUnitId: string | null;
  reservedLotId: string | null;
  /** O dia calculado pelo intervalo do pacote, quando já se sabe. */
  intervalDay: string | null;
  usableUntil: string | null;
  status: "open" | "applied";
  /** Vendida para uma empresa (convênio). */
  company?: boolean;
}
/** O atendimento é o horário da agenda: as horas ficam aqui, e a dose aponta para ele. */
export interface MockAttendance {
  id: string;
  personId: string;
  unitId: string;
  kind: "scheduled" | "fit_in" | "walk_in";
  slotted: boolean;
  status: NonNullable<C.VaccinationAttendance["status"]>;
  version: number;
  startsAt: string;
  arrived: C.PersonStamp | null;
  started: C.PersonStamp | null;
  finishedAt: string | null;
  transfers: C.VaccinationAttendanceDetail["transfers"];
  items: { entitlementId: string; status: "open" | "applied" | "released"; applicationId: string | null }[];
}
export interface MockLot extends C.ApplicationLotOption {
  vaccineId: string;
  unitId: string;
}
interface StoredApplication {
  application: C.VaccineApplication;
  recordedAt: string;
  backdateReason: string | null;
  notes: string | null;
  guidance: string | null;
  correctsId: string | null;
}
type Forecast = C.VaccinationForecast & { personId: string };
type Reaction = Omit<C.ReactionDetail, "canReadText" | "canWrite" | "followUpLate" | "patient"> & { personId: string };

export const CENTER = {
  ana: centerId(1),
  bia: centerId(2),
  jose71: centerId(3),
  jose01: centerId(4),
  longName: centerId(5),
  clara: centerId(6),
  hexa: centerId(21),
  flu: centerId(22),
  zoster: centerId(23),
  /** Ana, 1ª de 3 do pacote: chegou, com lote reservado. */
  anaFirst: centerId(31),
  anaSecond: centerId(32),
  anaThird: centerId(33),
  /** José de 1971: comprou hoje para aplicar na hora e ainda não pagou. */
  joseNow: centerId(34),
  /** José de 2001: horário hoje. */
  joseBooked: centerId(35),
  /** Nome comprido: retorno atrasado. */
  late: centerId(36),
  /** Bia, menor de idade: amanhã. */
  bia1: centerId(37),
  /** Clara: data esperando validação. */
  review: centerId(38),
  /** Clara: pacote sem pagamento, bloqueado. */
  unpaidPackage: centerId(39),
  /** Ana, vendida em outra unidade do mesmo CNPJ. */
  sister: centerId(40),
  /** Ana, vendida por outro CNPJ. */
  otherCompany: centerId(41),

  // A sala cheia (`room: true`, ADR-0074).
  davi: centerId(7),
  heitor: centerId(8),
  rita: centerId(9),
  /** Ana: a segunda vacina da mesma visita. */
  anaFlu: centerId(141),
  longThird: centerId(147),
  heitorFlu: centerId(149),
  heitorHexa: centerId(150),
  anaVisit: centerId(61),
  joseVisit: centerId(62),
  biaVisit: centerId(164),
  daviVisit: centerId(165),
  longVisit: centerId(166),
  /** Com outra pessoa da equipe. */
  claraVisit: centerId(167),
  /** Com quem está na sessão. */
  heitorVisit: centerId(168),
  ritaVisit: centerId(169),
  /** A outra enfermeira. */
  colleague: centerId(91),
} as const;

const VACCINES = [
  { id: CENTER.hexa, name: "Hexavalente de demonstração", route: "intramuscular", cardGroup: "hexa_penta" },
  { id: CENTER.flu, name: "Influenza de demonstração", route: "intramuscular", cardGroup: "influenza" },
  { id: CENTER.zoster, name: "Herpes-zóster de demonstração", route: "intramuscular", cardGroup: "zoster" },
] as const satisfies readonly { id: string; name: string; route: C.VaccineRoute; cardGroup: C.VaccineCardGroup }[];

export const plusDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * `many`: mais doses em aberto, para a fila com páginas. `empty`: nenhuma dose, nenhum registro. `room`: a sala com gente em
 * cada etapa. `queue`: mais pessoas esperando, depois das outras. `pending`: mais doses de pacote, com e sem data, para a
 * fila das pendentes.
 */
export function createCenterStore({
  many = 0,
  empty = false,
  room = false,
  queue = 0,
  pending = 0,
}: { many?: number; empty?: boolean; room?: boolean; queue?: number; pending?: number } = {}) {
  const now = () => new Date();
  const today = C.localDateTimeOf(now(), HERE.timezone).date;
  /** Um horário de hoje que não muda de dia perto da meia-noite. */
  const at = (day: string, time: string) => C.instantOf(day, time, HERE.timezone).toISOString();
  const person = (n: number, name: string, birthDate: string | null): MockPerson => ({
    personId: centerId(n),
    name,
    birthDate,
    cpf: generatedCpf(8200 + n),
    isMinor: false,
    guardians: [],
  });
  const people = [
    person(1, "Ana Exemplo", "1990-03-12"),
    {
      ...person(2, "Bia Menor Exemplo", plusDays(today, -365 * 6)),
      isMinor: true,
      guardians: [{ id: centerId(12), displayName: "Responsável Exemplo" }],
    },
    person(3, "José Exemplo Homônimo", "1971-05-06"),
    person(4, "José Exemplo Homônimo", "2001-05-06"),
    person(5, "Maria Aparecida Fictícia dos Prazeres Albuquerque de Vasconcelos Montenegro", "1949-04-30"),
    person(6, "Clara Modelo", "1982-11-20"),
  ];
  const lot = (n: number, vaccineId: string, lotNumber: string, days: number, availableDoses: number): MockLot => ({
    vaccineId,
    unitId: HERE.id,
    lotId: centerId(n),
    lotNumber,
    expiresOn: plusDays(today, days),
    productId: centerId(vaccineId === CENTER.hexa ? 71 : vaccineId === CENTER.flu ? 72 : 73),
    tradeName: "Apresentação sintética",
    manufacturer: "Fabricante de teste",
    availableDoses,
    reserved: false,
    openVial: null,
  });
  const lots = [
    lot(51, CENTER.hexa, "HEXA-A1", 90, 5),
    lot(52, CENTER.hexa, "HEXA-B2", 400, 8),
    lot(53, CENTER.flu, "GRIPE-A1", 60, 4),
    lot(54, CENTER.zoster, "ZOSTER-A1", 200, 1),
    // Com a fila cheia, um lote de número comprido: a etiqueta tem de caber na linha.
    ...(many ? [lot(55, CENTER.flu, "GRIPE-NUMERO-COMPRIDO-26A", 300, 1)] : []),
  ];
  const dose = (
    entitlementId: string,
    personId: string,
    vaccineId: string,
    more: Partial<MockDose> = {},
  ): MockDose => ({
    entitlementId,
    personId,
    vaccineId,
    number: 1,
    count: 1,
    packageName: null,
    soldUnitId: HERE.id,
    saleNumber: 200 + Number(entitlementId.slice(-3)),
    immediate: false,
    payment: "paid",
    appointment: null,
    appointmentUnitId: null,
    reservedLotId: null,
    intervalDay: null,
    usableUntil: null,
    status: "open",
    ...more,
  });
  const booked = (n: number, day: string, time: string, status: NonNullable<MockDose["appointment"]>["status"]) => ({
    appointment: { id: centerId(n), startsAt: at(day, time), status },
    appointmentUnitId: HERE.id,
  });
  const pack = (number: number) => ({
    packageName: "Pacote Exemplo de 3 doses",
    saleNumber: 231,
    number,
    count: 3,
    usableUntil: plusDays(today, 300),
  });
  const doses: MockDose[] = empty
    ? []
    : [
        dose(CENTER.anaFirst, CENTER.ana, CENTER.hexa, {
          ...pack(1),
          ...booked(61, today, "09:00", "arrived"),
          reservedLotId: centerId(51),
        }),
        dose(CENTER.anaSecond, CENTER.ana, CENTER.hexa, pack(2)),
        dose(CENTER.anaThird, CENTER.ana, CENTER.hexa, pack(3)),
        dose(CENTER.joseNow, CENTER.jose71, CENTER.flu, { immediate: true, payment: "unpaid" }),
        dose(CENTER.joseBooked, CENTER.jose01, CENTER.flu, booked(62, today, "10:30", "confirmed")),
        dose(CENTER.late, CENTER.longName, CENTER.zoster, { number: 2, count: 2 }),
        dose(CENTER.bia1, CENTER.bia, CENTER.flu, booked(63, plusDays(today, 1), "15:00", "scheduled")),
        dose(CENTER.review, CENTER.clara, CENTER.zoster),
        dose(CENTER.unpaidPackage, CENTER.clara, CENTER.hexa, {
          packageName: "Pacote Exemplo sem pagamento",
          payment: "unpaid",
        }),
        dose(CENTER.sister, CENTER.ana, CENTER.flu, { soldUnitId: SISTER.id }),
        dose(CENTER.otherCompany, CENTER.ana, CENTER.zoster, { soldUnitId: OTHER_COMPANY.id }),
      ];
  for (let i = 0; i < many; i++) {
    const p = person(1000 + i, `Pessoa Fictícia ${String.fromCharCode(65 + (i % 26))} Exemplo`, "1988-08-08");
    people.push(p);
    doses.push(
      dose(centerId(2000 + i), p.personId, CENTER.flu, {
        ...booked(3000 + i, today, "10:00", "scheduled"),
        saleNumber: 5000 + i,
        reservedLotId: i === 0 ? centerId(55) : null,
      }),
    );
  }
  const stamp = (userId: string, name: string, when: string) => ({ at: when, userId, name });
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const attendances: MockAttendance[] = [];
  /** Quem chegou há `waited` minutos e, se já começou, há `inRoom` minutos na sala. */
  const visit = (
    id: string,
    personId: string,
    entitlementIds: string[],
    { waited, inRoom, by, ...more }: { waited?: number; inRoom?: number; by?: C.PersonStamp } & Partial<MockAttendance>,
  ) => {
    const status =
      inRoom !== undefined ? "in_service" : waited !== undefined ? "arrived" : (more.status ?? "scheduled");
    const startsAt = more.startsAt ?? ago((waited ?? 0) + 1);
    for (const d of doses)
      if (entitlementIds.includes(d.entitlementId))
        Object.assign(d, {
          immediate: false,
          appointment: { id, startsAt, status: status as "arrived" },
          appointmentUnitId: more.unitId ?? HERE.id,
        });
    attendances.push({
      id,
      personId,
      unitId: HERE.id,
      kind: "scheduled",
      slotted: true,
      version: inRoom !== undefined ? 3 : waited !== undefined ? 2 : 1,
      startsAt,
      arrived: waited === undefined ? null : stamp(centerId(92), "Recepção Exemplo", ago(waited)),
      started: inRoom === undefined ? null : { ...by!, at: ago(inRoom) },
      finishedAt: null,
      transfers: [],
      items: entitlementIds.map((entitlementId) => ({ entitlementId, status: "open", applicationId: null })),
      ...more,
      status,
    });
  };
  if (room && !empty) {
    people.push(
      { ...person(7, "Davi Menor Exemplo", plusDays(today, -365 * 4)), isMinor: true, guardians: people[1]!.guardians },
      person(8, "Heitor Exemplo", "1995-07-14"),
      person(9, "Rita Convênio Exemplo", "1979-09-02"),
    );
    doses.push(
      dose(CENTER.anaFlu, CENTER.ana, CENTER.flu),
      dose(centerId(143), CENTER.bia, CENTER.hexa),
      dose(centerId(144), CENTER.davi, CENTER.hexa),
      dose(centerId(145), CENTER.longName, CENTER.hexa),
      dose(centerId(146), CENTER.longName, CENTER.flu),
      dose(centerId(148), CENTER.clara, CENTER.flu),
      dose(CENTER.heitorFlu, CENTER.heitor, CENTER.flu),
      dose(CENTER.heitorHexa, CENTER.heitor, CENTER.hexa),
      dose(centerId(151), CENTER.rita, CENTER.flu, { company: true, payment: "partial" }),
    );
    visit(CENTER.anaVisit, CENTER.ana, [CENTER.anaFirst, CENTER.anaFlu], { waited: 19 });
    visit(CENTER.biaVisit, CENTER.bia, [centerId(143)], { waited: 14 });
    visit(CENTER.daviVisit, CENTER.davi, [centerId(144)], { waited: 13 });
    visit(CENTER.longVisit, CENTER.longName, [CENTER.late, centerId(145), centerId(146)], {
      waited: 9,
      kind: "walk_in",
      slotted: false,
    });
    visit(CENTER.claraVisit, CENTER.clara, [centerId(148)], {
      waited: 25,
      inRoom: 6,
      by: stamp(CENTER.colleague, "Enfermagem Exemplo", ""),
    });
    visit(CENTER.heitorVisit, CENTER.heitor, [CENTER.heitorFlu, CENTER.heitorHexa], {
      waited: 30,
      inRoom: 3,
      by: stamp(session.user.id, session.user.name, ""),
    });
    visit(CENTER.ritaVisit, CENTER.rita, [centerId(151)], { startsAt: at(today, "16:00") });
    // A mesma pessoa com dois horários no dia: só o código do atendimento os separa.
    visit(centerId(170), CENTER.ana, [CENTER.anaSecond], { startsAt: at(today, "17:00") });
    visit(centerId(171), CENTER.ana, [CENTER.anaThird], { startsAt: at(today, "17:30") });
  }
  for (let i = 0; i < queue; i++) {
    const p = person(4000 + i, `Pessoa na Fila ${String(i + 1).padStart(2, "0")} Exemplo`, "1992-02-02");
    people.push(p);
    doses.push(dose(centerId(5000 + i), p.personId, CENTER.flu, { saleNumber: 7000 + i }));
    visit(centerId(6000 + i), p.personId, [centerId(5000 + i)], {
      waited: 5 - i / 60,
      kind: "walk_in",
      slotted: false,
    });
  }
  for (let i = 0; i < pending; i++) {
    const names = ["Lia", "Caio", "Noemi", "Otto", "Íris", "Tomé", "Zuleica", "Ravi"];
    const p = person(
      7000 + i,
      `${names[i % 8]!} ${i % 3 ? "Exemplo" : "Fictício"} ${i + 1}`,
      `19${60 + (i % 39)}-04-09`,
    );
    people.push(p);
    // Uma atrasada, uma para hoje, três com data adiante, uma com horário e duas sem data, e recomeça.
    const day = [-3 - i, 0, 2 + i, 9 + i, 30 + i][i % 8];
    const vaccineId = i % 2 ? CENTER.hexa : CENTER.zoster;
    const packed = i % 4 !== 3;
    const sold: Partial<MockDose> = {
      saleNumber: 8000 + i,
      payment: i % 9 === 4 ? "partial" : "paid",
      usableUntil: plusDays(today, 200 + i),
      ...(packed ? { packageName: "Pacote Exemplo de 2 doses", number: 2, count: 2 } : {}),
    };
    if (packed) doses.push(dose(centerId(9500 + i), p.personId, vaccineId, { ...sold, number: 1, status: "applied" }));
    doses.push(
      dose(centerId(8000 + i), p.personId, vaccineId, {
        ...sold,
        intervalDay: day === undefined ? null : plusDays(today, day),
        ...(i % 8 === 5 ? booked(9000 + i, plusDays(today, 1 + (i % 4)), "14:20", "confirmed") : {}),
      }),
    );
  }
  // Os horários que a massa já tinha viram atendimentos com as mesmas doses.
  for (const d of doses)
    if (d.appointment && !attendances.some((a) => a.id === d.appointment!.id))
      visit(d.appointment.id, d.personId, [d.entitlementId], {
        startsAt: d.appointment.startsAt,
        ...(d.appointment.status === "arrived" ? { waited: 19 } : { status: d.appointment.status }),
      });
  const registry = { council: "COREN", number: "123456", uf: "AL" } as const;
  const forecasts: Forecast[] = empty
    ? []
    : [
        {
          id: centerId(81),
          personId: CENTER.longName,
          unit: { id: HERE.id, name: HERE.name },
          vaccine: { id: CENTER.zoster, name: VACCINES[2].name },
          entitlementId: CENTER.late,
          dose: "D2",
          dueOn: plusDays(today, -10),
          basis: "manual",
          ruleVersion: null,
          status: "confirmed",
          note: null,
          created: stamp(centerId(91), "Enfermagem Exemplo", at(plusDays(today, -70), "10:00")),
          confirmed: { ...stamp(centerId(91), "Enfermagem Exemplo", at(plusDays(today, -70), "10:00")), ...registry },
          ended: null,
        },
        {
          id: centerId(82),
          personId: CENTER.clara,
          unit: { id: HERE.id, name: HERE.name },
          vaccine: { id: CENTER.zoster, name: VACCINES[2].name },
          entitlementId: CENTER.review,
          dose: "D1",
          dueOn: null,
          basis: "manual",
          ruleVersion: null,
          status: "review",
          note: null,
          created: stamp(centerId(91), "Enfermagem Exemplo", at(plusDays(today, -2), "10:00")),
          confirmed: null,
          ended: null,
        },
      ];
  const past: StoredApplication[] = empty
    ? []
    : [
        {
          application: C.VaccineApplicationSchema.parse({
            id: centerId(101),
            patient: { personId: CENTER.longName, name: people[4]!.name },
            guardian: null,
            unit: { id: HERE.id, name: HERE.name },
            vaccine: { id: CENTER.zoster, name: VACCINES[2].name, cardGroup: "zoster" },
            product: { id: centerId(73), tradeName: "Apresentação sintética", manufacturer: "Fabricante de teste" },
            lot: { id: centerId(54), number: "ZOSTER-A1", expiresOn: plusDays(today, 200) },
            dose: "D1",
            route: "intramuscular",
            site: "left_deltoid",
            applied: stamp(centerId(91), "Enfermagem Exemplo", at(plusDays(today, -70), "10:00")),
            vaccinatorRegistry: registry,
            entitlementId: centerId(30),
            saleNumber: 236,
            screeningVersion: 1,
            alerts: [],
            reversed: null,
            productDiscarded: false,
            origin: { kind: "single", packageName: null },
            officialRecord: null,
          }),
          recordedAt: at(plusDays(today, -70), "10:01"),
          backdateReason: null,
          notes: null,
          guidance: null,
          correctsId: null,
        },
      ];
  return {
    now,
    nextId: 10_000,
    people,
    vaccines: VACCINES,
    lots,
    doses,
    attendances,
    forecasts,
    records: past,
    reactions: [] as Reaction[],
    /** Leituras auditadas pela API real. */
    reads: [] as string[],
    /** O que já foi gravado com cada chave: repetir o pedido devolve o mesmo resultado. */
    done: new Map<string, unknown>(),
    registries: { [session.user.id]: registry } as { [userId: string]: C.ProfessionalRegistry | null },
    rules: { version: "Calendário de demonstração 2026", approved: false },
    /** O que cada dose vale na receita reconhecida, por vacina. */
    price: "150.00",
    screening: C.ScreeningQuestionnaireSchema.parse({
      version: 1,
      questions: [
        {
          id: centerId(111),
          text: "Há impedimento identificado na triagem?",
          riskAnswer: "yes",
          blocking: true,
          position: 1,
        },
        {
          id: centerId(112),
          text: "Há condição que exige avaliação do profissional?",
          riskAnswer: "yes",
          blocking: false,
          position: 2,
        },
      ],
    }),
  };
}
export type CenterStore = ReturnType<typeof createCenterStore>;
