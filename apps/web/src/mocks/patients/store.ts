import * as C from "@sl/contracts";
import { createAdminStore } from "@/mocks/admin/store";

/** Apenas massa sintética. Identificadores calculados localmente, nunca obtidos de pessoas. */
export const patientId = (n: number) => `50000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export function generatedCpf(n: number): string {
  let value = String(830000000 + n);
  for (const size of [9, 10]) {
    const sum = [...value].reduce((total, digit, i) => total + Number(digit) * (size + 1 - i), 0);
    value += String(((sum * 10) % 11) % 10);
  }
  if (!C.isValidCpf(value)) throw new Error("CPF sintético inválido");
  return value;
}
export function generatedCns(n: number): string {
  const base = `7${String(n).padStart(12, "0")}`;
  for (let tail = 0; tail < 100; tail++) {
    const value = base + String(tail).padStart(2, "0");
    if (C.isValidCns(value)) return value;
  }
  throw new Error("CNS sintético inválido");
}
export type Person = {
  id: string;
  fullName: string;
  socialName: string | null;
  birthDate: string | null;
  sex: C.PatientSex | null;
  motherName: string | null;
  motherUndeclared: boolean;
  isPatient: boolean;
  cpf: string | null;
  cpfPending: boolean;
  cns: string | null;
  foreignDocument: C.ForeignDocumentInput | null;
  phones: C.Phone[];
  email: string | null;
  address: C.Address | null;
  notes: string | null;
  status: C.PatientStatus;
  registeredUnitName: string;
  inactivation: C.PatientInactivation | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  createdBy: C.Patient["createdBy"];
  updatedBy: C.Patient["updatedBy"];
};
export type Link = Omit<C.GuardianLink, "guardian" | "legalEffective"> & { patientId: string; guardianId: string };
export type Usage = {
  searches: number[];
  misses: number[];
  views: { id: string; at: number }[];
  reveals: number[];
  recent: string[];
};
export type PatientStore = {
  people: Person[];
  links: Link[];
  events: { patientId: string; event: C.ConsentEvent }[];
  terms: C.ConsentTerm[];
  controllers: C.ConsentTermController[];
  entityCnpjs: Record<string, string>;
  usage: Record<string, Usage>;
};
export const defaultPatientLimits = {
  searchesPerHour: 300,
  missesPerDay: 30,
  viewsPerDay: 300,
  revealsPerHour: 30,
  revealsPerDay: 100,
};
/** Reduza nos testes; a latência continua representativa no uso normal. */
export const patientMockControls = { limits: { ...defaultPatientLimits }, latencyMs: null as number | null };
export function emptyPerson(input: C.NewPersonInput, unitName = "Ponta Verde", id = crypto.randomUUID()): Person {
  const values = C.NewPersonInputSchema.parse(input);
  const now = new Date().toISOString();
  return {
    id,
    fullName: values.fullName,
    socialName: values.socialName ?? null,
    birthDate: values.birthDate ?? null,
    sex: values.sex ?? null,
    motherName: values.motherName ?? null,
    motherUndeclared: values.motherUndeclared ?? false,
    isPatient: values.isPatient ?? false,
    cpf: values.cpf ?? null,
    cpfPending: values.cpfPending ?? false,
    cns: values.cns ?? null,
    foreignDocument: values.foreignDocument ?? null,
    phones: (values.phones ?? []).map((p) => ({
      number: C.normalizePhone(p.number) ?? p.number,
      whatsapp: p.whatsapp ?? false,
    })),
    email: values.email ?? null,
    address: values.address
      ? {
          postalCode: values.address.postalCode ?? null,
          street: values.address.street ?? null,
          number: values.address.number ?? null,
          complement: values.address.complement ?? null,
          district: values.address.district ?? null,
          city: values.address.city ?? null,
          uf: values.address.uf ?? null,
        }
      : null,
    notes: values.notes ?? null,
    status: "active",
    registeredUnitName: unitName,
    inactivation: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: null,
    updatedBy: null,
  };
}
function seed(): PatientStore {
  const names = [
    "Ana",
    "Bruno",
    "Clara",
    "Davi",
    "Eva",
    "Felipe",
    "Gabi",
    "Helena",
    "Igor",
    "Joana",
    "Caio",
    "Lia",
    "Mauro",
    "Nina",
    "Otávio",
    "Paula",
    "Rui",
    "Sara",
    "Téo",
    "Vera",
  ];
  const people = Array.from({ length: 40 }, (_, i) =>
    emptyPerson(
      {
        fullName: `${names[i % names.length]} ${i < 20 ? "Exemplo" : "Modelo"}`,
        isPatient: true,
        birthDate: `${1980 + (i % 20)}-${i < 20 ? "03" : "08"}-12`,
        sex: i % 2 ? "male" : "female",
        cpf: generatedCpf(i + 1),
        cns: generatedCns(i + 1),
        phones: [{ number: `8299000${String(i).padStart(4, "0")}`, whatsapp: true }],
        motherName: "Mãe Demonstração",
        email: `pessoa${i + 1}@example.test`,
      },
      i % 2 ? "Arapiraca" : "Ponta Verde",
      patientId(i + 1),
    ),
  );
  people[0]!.fullName = "Ana Família Exemplo";
  people[1]!.fullName = "Bruno Família Exemplo";
  people[2]!.fullName = "Clara Família Exemplo";
  people[3]!.fullName = "Davi Família Exemplo";
  for (const i of [2, 3]) {
    people[i]!.birthDate = `${new Date().getUTCFullYear() - 8 + (i % 2)}-04-10`;
    people[i]!.phones = [];
    people[i]!.motherName = people[0]!.fullName;
  }
  people[3]!.cpf = null;
  people[3]!.cpfPending = true;
  people[4]!.fullName = "Eva Avó Exemplo";
  people[4]!.birthDate = "1960-01-10";
  people[4]!.isPatient = false;
  people[5]!.cpf = null;
  people[5]!.foreignDocument = { type: "passport", country: "PT", number: "DEMOEX123" };
  people[6]!.socialName = "Alex Exemplo";
  people[9]!.cpf = null;
  people[9]!.birthDate = null;
  people[9]!.sex = null;
  people[9]!.phones = [];
  const now = new Date().toISOString();
  const link = (
    n: number,
    child: number,
    guardian: number,
    relationship: C.GuardianRelationship,
    isLegal: boolean,
  ): Link => ({
    id: patientId(100 + n),
    patientId: patientId(child),
    guardianId: patientId(guardian),
    relationship,
    isLegal,
    isFinancial: true,
    createdAt: now,
    endedAt: null,
    endReason: null,
  });
  const links = [
    link(1, 3, 1, "mother", true),
    link(2, 4, 1, "mother", true),
    link(3, 3, 2, "father", true),
    link(4, 3, 5, "grandparent", false),
    link(5, 8, 9, "curator", true),
  ];
  for (const [index, reason] of [
    [10, "duplicate"],
    [11, "deceased"],
  ] as const) {
    people[index]!.status = "inactive";
    people[index]!.inactivation = {
      reason,
      note: null,
      deceasedOn: reason === "deceased" ? "2025-01-01" : null,
      duplicateOfId: reason === "duplicate" ? patientId(1) : null,
      inactivatedAt: now,
      inactivatedBy: null,
    };
  }
  const controllers = createAdminStore()
    .entities.filter((e) => e.status === "active")
    .map(({ cnpj, corporateName }) => ({ cnpj, corporateName }));
  const terms: C.ConsentTerm[] = C.CONSENT_PURPOSES.map((purpose, i) => ({
    id: patientId(200 + i),
    purpose,
    version: 1,
    status: "published",
    body: `Termo fictício de demonstração: ${C.CONSENT_PURPOSE_LABELS[purpose]}.`,
    controllers: structuredClone(controllers),
    controllersOutdated: false,
    createdAt: now,
    publishedAt: now,
    publishedBy: null,
  }));
  return {
    people,
    links,
    terms,
    controllers,
    entityCnpjs: Object.fromEntries(createAdminStore().entities.map((e) => [e.id, e.cnpj])),
    usage: {},
    events: [1, 2, 3].map((n) => ({
      patientId: patientId(n),
      event: {
        id: patientId(300 + n),
        purpose: "vaccination_reminders",
        channels: ["whatsapp"],
        term: { id: terms[0]!.id, version: 1 },
        givenBy: n === 3 ? "guardian" : "self",
        givenByGuardian: n === 3 ? { id: people[0]!.id, displayName: people[0]!.fullName } : null,
        method: "verbal_in_person",
        origin: "recorded",
        recordedBy: null,
        unitName: "Ponta Verde",
        recordedAt: now,
      },
    })),
  };
}
const stores = new Map<string, PatientStore>();
export function getPatientStore(tenantId = "10000000-0000-4000-8000-000000000002"): PatientStore {
  if (!stores.has(tenantId)) stores.set(tenantId, seed());
  return stores.get(tenantId)!;
}
export function resetPatientsStore() {
  stores.clear();
  patientMockControls.limits = { ...defaultPatientLimits };
  patientMockControls.latencyMs = null;
}
