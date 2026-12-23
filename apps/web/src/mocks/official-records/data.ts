// API fictícia do Envio ao DATASUS (contratos 0.88.0, ADR-0066): uma dose em cada situação, com datas relativas a agora,
// e o bastante das regras para a tela andar (filtros, totais, decisões e configuração). Nomes, documentos, lotes, CNES e
// identificadores são inventados. As regras de verdade têm teste na API, em `apps/api/test/applications/rnds-*`.
import * as C from "@sl/contracts";
import type { OfficialRecordsData } from "@/features/official-records/data";
import { getMockSession } from "@/mocks/session";
import { fail, parse } from "@/mocks/supplies/store";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const id = (kind: number, n: number) => `9${kind}000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const sendId = (n: number) => id(1, n);

export type SendRow = {
  detail: C.OfficialRecordDetail;
  /** As ações de quem tem todas as permissões; a leitura filtra por perfil. */
  actions: C.OfficialRecordAction[];
};
export type SendStore = {
  rows: SendRow[];
  settings: C.OfficialRecordUnitSettings[];
  environment: C.OfficialRecordEnvironment | null;
  provider: C.OfficialRecordSettings["provider"];
  revision: number;
};
export const officialRecordsMockControls = { latencyMs: 0, now: null as string | null };
const stores = new Map<string, SendStore>();
/** Outra massa no lugar da de sempre, por rede fictícia (a tela da matriz, ADR-0075). */
export const officialRecordsWorlds = new Map<string, () => SendStore>();
const now = () => (officialRecordsMockControls.now ? new Date(officialRecordsMockControls.now) : new Date());
const iso = (ms: number) => new Date(ms).toISOString();

const VACCINES = [
  "Hexavalente acelular",
  "Pneumocócica 20-valente",
  "Meningocócica B",
  "Rotavírus pentavalente",
  "Influenza trivalente",
  "Febre amarela",
].map((name, i) => ({ id: id(2, i + 1), name }));
const PEOPLE = ["Felipe Teste", "Bruno Modelo"].map((name, i) => ({ id: id(3, i + 1), name }));

/** Como na API: retificar só aparece no painel da dose, nunca em cada linha. */
const rowAction = (state: C.OfficialRecordState, actions: readonly C.OfficialRecordAction[]) =>
  // Quem espera o registro anterior se resolve nele, não aqui.
  state === "previous_record" ? null : (actions.find((a) => a !== "replace" && a !== "keep_record") ?? null);

interface Seed {
  state: C.OfficialRecordState;
  name: string;
  document?: string | null;
  vaccine: number;
  dose?: C.ApplicationDose;
  /** Horas desde a aplicação. */
  ago: number;
  who?: number;
  unit?: number;
  issue?: Pick<C.OfficialRecordIssue, "code" | "message" | "target">;
  actions?: C.OfficialRecordAction[];
  next?: number;
  attempts?: number;
  events?: [hoursAgo: number, kind: C.OfficialRecordEvent["kind"], title: string, detail?: string, actor?: string][];
  replaced?: boolean;
  /** Há um registro aceito na RNDS (a retificação recusada não o apaga). */
  accepted?: boolean;
  changes?: string[];
}
const SEEDS: Seed[] = [
  {
    state: "missing_data",
    name: "Alice Exemplo",
    vaccine: 0,
    ago: 27,
    issue: {
      code: "professional.cns",
      message: "Falta o CNS do aplicador. Abra o cadastro do profissional para completar o registro.",
      target: "professional",
    },
    actions: ["fix"],
    events: [[27, "blocked", "Faltam dados para enviar"]],
  },
  {
    state: "missing_data",
    name: "Bento Modelo",
    document: null,
    vaccine: 1,
    dose: "D2",
    ago: 21,
    who: 1,
    issue: {
      code: "patient.document",
      message: "Falta o CPF ou o CNS do paciente. Abra o cadastro para completar o registro.",
      target: "patient",
    },
    actions: ["fix"],
    events: [[21, "blocked", "Faltam dados para enviar"]],
  },
  {
    state: "rejected",
    name: "Cecília Teste",
    vaccine: 2,
    ago: 9,
    attempts: 1,
    issue: {
      code: "ERR500",
      message: "A RNDS recusou o código do fabricante desta apresentação. Abra o catálogo e confira.",
      target: "product",
    },
    actions: ["fix", "retry"],
    events: [
      [8.9, "attempt", "Tentativa de envio"],
      [8.9, "rejected", "A RNDS recusou o registro", "Fabricante não aceito."],
    ],
  },
  {
    state: "exhausted",
    name: "Davi Exemplo",
    vaccine: 3,
    ago: 30,
    attempts: 10,
    issue: { code: "exhausted", message: "A RNDS não respondeu às tentativas automáticas.", target: null },
    actions: ["retry"],
    events: [
      [29, "attempt", "Tentativa de envio"],
      [4, "postponed", "Tentativas automáticas encerradas"],
    ],
  },
  {
    state: "exclusion_decision",
    name: "Elisa Modelo",
    vaccine: 4,
    dose: "DA",
    ago: 60,
    attempts: 1,
    issue: {
      code: "reversed",
      message: "A aplicação foi estornada, mas o registro continua na RNDS. Decida o que fazer.",
      target: null,
    },
    actions: ["decide_exclusion"],
    events: [
      [59, "confirmed", "Registro aceito"],
      [40, "reversed", "Aplicação estornada", undefined, "Marina Exemplo"],
    ],
  },
  {
    state: "duplicate",
    name: "Heitor Teste",
    vaccine: 0,
    dose: "D3",
    ago: 14,
    attempts: 1,
    issue: {
      code: "ERR535",
      message: "A RNDS já tem um registro igual desta dose. Confira se foi enviado por outro sistema.",
      target: "responsible",
    },
    actions: ["mark_external", "check"],
    events: [[13, "uncertain", "Registro igual encontrado na RNDS"]],
  },
  {
    state: "uncertain",
    name: "Iara Exemplo",
    vaccine: 5,
    ago: 3,
    attempts: 1,
    next: 0.2,
    issue: {
      code: "uncertain",
      message: "A conexão caiu depois do envio. O sistema consulta a RNDS antes de enviar de novo.",
      target: null,
    },
    actions: ["check"],
    events: [
      [2.9, "attempt", "Tentativa de envio"],
      [2.9, "uncertain", "Sem resposta da RNDS", "A dose não é enviada de novo antes da consulta."],
    ],
  },
  ...["João Modelo", "Karina Teste"].map((name, i): Seed => ({
    state: "before_start",
    name,
    vaccine: 1 + i,
    ago: 24 * 20 + i * 5,
    issue: {
      code: "before_start",
      message: "Aplicada antes do início do envio por aqui. Confira se já foi registrada por outra via.",
      target: "responsible",
    },
    actions: ["mark_external", "release"],
  })),
  { state: "queued", name: "Lucas Exemplo", vaccine: 2, ago: 0.4, next: 0.01 },
  {
    state: "retrying",
    name: "Manuela Modelo",
    vaccine: 3,
    dose: "D2",
    ago: 6,
    attempts: 3,
    next: 0.5,
    issue: { code: "unavailable", message: "A RNDS está indisponível. O envio continua sozinho.", target: null },
    actions: ["retry"],
    events: [[1, "postponed", "Nova tentativa programada", "A RNDS não respondeu."]],
  },
  {
    state: "waiting_channel",
    name: "Nicolas Teste",
    vaccine: 4,
    dose: "DA",
    ago: 2,
    unit: 1,
    actions: ["open_settings"],
  },
  ...["Olívia Exemplo", "Pedro Modelo", "Rafaela Teste"].map((name, i): Seed => ({
    state: "homologated",
    name,
    vaccine: i,
    ago: 48 + i * 9,
    attempts: 1,
    actions: i === 1 ? [] : ["replace"],
    changes: i === 0 ? ["Código do fabricante"] : [],
    replaced: i === 1,
    events: [
      [47 + i * 9, "attempt", "Tentativa de envio"],
      [47 + i * 9, "confirmed", "Registro aceito em homologação"],
    ],
  })),
  { state: "external", name: "Samuel Exemplo", vaccine: 5, ago: 24 * 25 },
  {
    state: "rejected",
    name: "Tereza Modelo",
    vaccine: 2,
    ago: 24 * 4,
    attempts: 2,
    accepted: true,
    issue: {
      code: "ERR930",
      message: "A RNDS recusou a retificação. O registro aceito antes continua valendo lá.",
      target: null,
    },
    actions: ["retry", "keep_record"],
    events: [
      [24 * 4 - 1, "confirmed", "Registro aceito em homologação"],
      [30, "decision", "Retificação autorizada", undefined, "Marina Exemplo"],
      [29, "rejected", "A RNDS recusou o registro"],
    ],
  },
  {
    // A mesma dose da Elisa, aplicada de novo depois do estorno.
    state: "previous_record",
    name: "Elisa Modelo",
    vaccine: 4,
    dose: "DA",
    ago: 20,
    issue: {
      code: "previous_record",
      message:
        "Esta dose foi estornada e aplicada de novo, e a RNDS ainda pode ter o registro anterior. Se ele espera uma decisão, comece por ele: excluído de lá, este sai sozinho.",
      target: null,
    },
    actions: ["mark_external", "release"],
  },
];

function seedRow(units: C.SessionContext["units"], s: Seed, i: number): SendRow {
  const base = now().getTime();
  const unit = units[s.unit ?? 0]!;
  const vaccine = VACCINES[s.vaccine]!;
  const vaccinator = PEOPLE[s.who ?? 0]!;
  const applied = base - s.ago * HOUR;
  const group = C.OFFICIAL_RECORD_STATE_GROUP[s.state];
  const running =
    !s.accepted && !["confirmed", null].includes(group) && !["before_start", "exclusion_decision"].includes(s.state);
  const left = applied + DAY - base;
  const personId = id(4, i + 1);
  const target = s.issue?.target ?? null;
  const accepted = !!s.accepted || ["homologated", "exclusion_decision"].includes(s.state);
  const issue: C.OfficialRecordIssue | null = s.issue
    ? {
        ...s.issue,
        targetId:
          target === "patient"
            ? personId
            : target === "professional"
              ? vaccinator.id
              : target === "product"
                ? id(5, s.vaccine + 1)
                : null,
      }
    : null;
  const externalId = accepted ? `HMG-${String(1000 + i)}` : null;
  const actions = s.actions ?? [];
  const version = (number: number, of: Partial<C.OfficialRecordVersion>): C.OfficialRecordVersion => ({
    number,
    externalId: externalId!,
    replacesExternalId: null,
    environment: "homologation",
    confirmedAt: iso(applied + number * HOUR),
    reason: null,
    status: "current",
    ...of,
  });
  return {
    actions,
    detail: C.OfficialRecordDetailSchema.parse({
      item: {
        applicationId: sendId(i + 1),
        state: s.state,
        group,
        appliedAt: iso(applied),
        timezone: unit.timezone,
        deadlineAt: running ? iso(applied + DAY) : null,
        late: running && left <= 0,
        dueSoon: running && left > 0 && left <= 6 * HOUR,
        patient: {
          personId,
          name: s.name,
          document: s.document === undefined ? `CPF ***.${String(120 + i)}.***-**` : s.document,
        },
        vaccine,
        dose: s.dose ?? "D1",
        lotNumber: `LOTE-${String(100 + i)}`,
        unit: { id: unit.id, name: unit.name },
        vaccinator,
        nextAttemptAt: s.next === undefined ? null : iso(base + s.next * HOUR),
        issue,
        action: rowAction(s.state, actions),
      },
      recordedAt: iso(applied + 60_000),
      route: "intramuscular",
      site: "left_deltoid",
      lotExpiresOn: iso(base + 200 * DAY).slice(0, 10),
      manufacturer: "Laboratório Exemplo",
      environment: "homologation",
      channel: s.state === "waiting_channel" ? "not_configured" : "ready",
      attempts: s.attempts ?? 0,
      lastAttemptAt: s.attempts ? iso(applied + HOUR) : null,
      localId: sendId(i + 1),
      externalId,
      issues: issue ? [issue] : [],
      canCompleteContext: false,
      needsLeprosyContact: false,
      events: [
        { at: iso(applied), kind: "applied", title: "Dose aplicada", detail: null, actor: vaccinator.name },
        ...(s.events ?? []).map(([h, kind, title, detail, actor]) => ({
          at: iso(base - h * HOUR),
          kind,
          title,
          detail: detail ?? null,
          actor: actor ?? null,
        })),
      ],
      versions: !accepted
        ? []
        : s.replaced
          ? [
              version(2, { replacesExternalId: `${externalId}-A`, reason: "Fabricante corrigido no catálogo" }),
              version(1, { externalId: `${externalId}-A`, status: "replaced" }),
            ]
          : [version(1, {})],
      actions,
      changes: s.changes ?? [],
      previousApplicationId:
        s.state === "previous_record" ? sendId(SEEDS.findIndex((x) => x.state === "exclusion_decision") + 1) : null,
      correctedById: null,
    }),
  };
}

function seedSettings(units: C.SessionContext["units"]): C.OfficialRecordUnitSettings[] {
  const base = now().getTime();
  return units.slice(0, 2).map((unit, i) => {
    const ready = i === 0;
    const check = (
      key: C.OfficialRecordCheck["key"],
      label: string,
      status: C.OfficialRecordCheck["status"],
      message: string,
    ) => ({ key, label, status, message });
    return C.OfficialRecordUnitSettingsSchema.parse({
      unit: { id: unit.id, name: unit.name, uf: unit.uf, cnes: ready ? "0000001" : null, timezone: unit.timezone },
      channel: ready ? "ready" : "not_configured",
      credential: ready
        ? {
            requesterId: "DEMO-0001",
            authorizedCnes: "0000001",
            validUntil: iso(base + 300 * DAY).slice(0, 10),
            sendsFrom: iso(base - 10 * DAY),
            enabled: true,
            version: 3,
            updated: { at: iso(base - 10 * DAY), name: "Marina Exemplo" },
          }
        : null,
      certificate: ready ? { validUntil: iso(base + 200 * DAY), expired: false, daysLeft: 200 } : null,
      connection: ready ? { at: iso(base - 2 * HOUR), ok: true, message: "A RNDS aceitou a credencial." } : null,
      checks: ready
        ? [
            check("cnes", "CNES da unidade", "ok", "Igual ao autorizado na credencial."),
            check("credential", "Credencial", "ok", "Cadastrada e dentro da validade."),
            check("certificate", "Certificado digital", "ok", "Vence em 200 dias."),
            check("environment", "Ambiente", "ok", "Homologação."),
            check("connection", "Conexão", "ok", "Testada há 2 horas."),
            check("professionals", "Profissionais", "warning", "Falta o CNS de 1 pessoa que aplica vacinas."),
            check("vaccines", "Catálogo", "ok", "Todas as vacinas com código oficial."),
            check("queue", "Fila", "ok", "Processando normalmente."),
          ]
        : [
            check("cnes", "CNES da unidade", "pending", "Falta o CNES no cadastro da unidade."),
            check("credential", "Credencial", "pending", "Ainda não cadastrada."),
            check("certificate", "Certificado digital", "pending", "Falta o certificado A1 do CNPJ da unidade."),
            check("environment", "Ambiente", "ok", "Homologação."),
            check("connection", "Conexão", "pending", "Ainda não testada."),
          ],
      readyToEnable: ready,
    });
  });
}

export const seedOfficialRecords = (units: C.SessionContext["units"]): SendStore => ({
  rows: SEEDS.map((s, i) => seedRow(units, s, i)),
  settings: seedSettings(units),
  environment: "homologation",
  provider: "fhir",
  revision: 1,
});

function store(session: C.SessionContext): SendStore {
  const found = stores.get(session.tenant.id);
  if (found) return found;
  const world = officialRecordsWorlds.get(session.tenant.id);
  if (world) {
    const own = world();
    stores.set(session.tenant.id, own);
    return own;
  }
  // As unidades da rede, e não as de quem abre primeiro: os dados são os mesmos para todos os perfis.
  const created = seedOfficialRecords(getMockSession("admin").units);
  stores.set(session.tenant.id, created);
  return created;
}
export const resetOfficialRecordsStore = () => stores.clear();
export const officialRecordsStore = store;

const NEEDS: Partial<Record<C.OfficialRecordAction, C.PermissionCode>> = {
  retry: "applications.write",
  check: "applications.write",
  complete_context: "applications.write",
  decide_exclusion: "applications.reverse",
  keep_record: "applications.reverse",
  mark_external: "applications.reverse",
  release: "applications.reverse",
  replace: "applications.reverse",
};
const PRIORITY = ["action", "review", "processing", "confirmed", null];

export function createOfficialRecordsMock(session: C.SessionContext): OfficialRecordsData {
  const db = store(session);
  const wait = () => new Promise((r) => setTimeout(r, officialRecordsMockControls.latencyMs));
  const need = (permission: C.PermissionCode, network = false) => {
    if (!(network ? session.networkPermissions : session.permissions).includes(permission)) fail("access.forbidden");
  };
  const actionsOf = (row: SendRow) =>
    row.actions.filter((a) =>
      a === "open_settings"
        ? session.networkPermissions.includes("admin.units.manage")
        : !NEEDS[a] || session.permissions.includes(NEEDS[a]),
    );
  const itemOf = (row: SendRow) => ({ ...row.detail.item, action: rowAction(row.detail.item.state, actionsOf(row)) });
  const view = (row: SendRow) =>
    C.OfficialRecordDetailSchema.parse({ ...row.detail, item: itemOf(row), actions: actionsOf(row) });
  const find = (applicationId: string) =>
    db.rows.find(
      (r) => r.detail.item.applicationId === applicationId && session.units.some((u) => u.id === r.detail.item.unit.id),
    ) ?? fail("resource.not_found");

  function select(filter: C.OfficialRecordOverviewRequest) {
    const f = parse(C.OfficialRecordOverviewRequestSchema, filter);
    if (f.unitId && !session.units.some((u) => u.id === f.unitId)) fail("validation_failed", "unitId");
    const day = (i: C.OfficialRecordApplicationItem) =>
      new Intl.DateTimeFormat("en-CA", { timeZone: i.timezone }).format(new Date(i.appliedAt));
    return db.rows.filter(({ detail: { item: i } }) => {
      const text = [i.patient.name, i.vaccine.name, i.lotNumber, i.vaccinator.name].join(" ").toLowerCase();
      return (
        (f.unitId ? i.unit.id === f.unitId : session.units.some((u) => u.id === i.unit.id)) &&
        (!f.search || text.includes(f.search.toLowerCase())) &&
        (!f.vaccineId || i.vaccine.id === f.vaccineId) &&
        (!f.vaccinatorId || i.vaccinator.id === f.vaccinatorId) &&
        (!f.from || day(i) >= f.from) &&
        (!f.to || day(i) <= f.to)
      );
    });
  }
  function move(row: SendRow, state: C.OfficialRecordState, title: string, kind: C.OfficialRecordEvent["kind"]) {
    const item = row.detail.item;
    row.actions = [];
    row.detail = {
      ...row.detail,
      item: { ...item, state, group: C.OFFICIAL_RECORD_STATE_GROUP[state], issue: null, late: false, dueSoon: false },
      issues: [],
      changes: [],
      previousApplicationId: null,
      correctedById: null,
      events: [...row.detail.events, { at: now().toISOString(), kind, title, detail: null, actor: session.user.name }],
    };
    db.revision++;
  }

  return {
    async overview(filter) {
      await wait();
      need("applications.read");
      const rows = select(filter).map((r) => r.detail.item);
      const of = (group: C.OfficialRecordGroup | null) => rows.filter((i) => i.group === group).length;
      const units = filter.unitId ? session.units.filter((u) => u.id === filter.unitId) : session.units;
      const unique = <T extends { id: string }>(list: T[]) => [...new Map(list.map((v) => [v.id, v])).values()];
      const last = rows.filter((i) => i.group === "confirmed").map((i) => i.appliedAt);
      return C.OfficialRecordOverviewSchema.parse({
        refreshedAt: now().toISOString(),
        revision: String(db.revision),
        environment: db.environment,
        units: units.map((u) => ({
          id: u.id,
          name: u.name,
          timezone: u.timezone,
          channel: db.settings.find((s) => s.unit.id === u.id)?.channel ?? "not_configured",
        })),
        counts: {
          action: of("action"),
          processing: of("processing"),
          review: of("review"),
          confirmed: of("confirmed"),
          closed: of(null),
          total: rows.length,
        },
        late: rows.filter((i) => i.late).length,
        dueSoon: rows.filter((i) => i.dueSoon).length,
        lastConfirmedAt: last.sort().at(-1) ?? null,
        vaccines: unique(rows.map((i) => i.vaccine)),
        vaccinators: unique(rows.map((i) => i.vaccinator)),
        canConfigure: session.networkPermissions.includes("admin.units.manage"),
      });
    },
    async search(filter) {
      await wait();
      need("applications.read");
      const f = parse(C.OfficialRecordSearchRequestSchema, filter);
      const { group, state, deadline, limit, cursor, ...rest } = f;
      const rows = select(rest)
        .map(itemOf)
        .filter(
          (i) =>
            (state ? i.state === state : !group || i.group === group) &&
            (!deadline || (deadline === "late" ? i.late : i.dueSoon)),
        )
        .sort(
          (a, b) =>
            Number(b.late) - Number(a.late) ||
            Number(b.dueSoon) - Number(a.dueSoon) ||
            PRIORITY.indexOf(a.group) - PRIORITY.indexOf(b.group) ||
            (a.group === "confirmed" || a.group === null
              ? b.appliedAt.localeCompare(a.appliedAt)
              : a.appliedAt.localeCompare(b.appliedAt)),
        );
      const start = cursor ? rows.findIndex((r) => r.applicationId === cursor) + 1 : 0;
      const items = rows.slice(start, start + limit);
      return C.OfficialRecordApplicationPageSchema.parse({
        items,
        nextCursor: start + items.length < rows.length ? items.at(-1)!.applicationId : null,
      });
    },
    async detail(applicationId) {
      await wait();
      need("applications.read");
      return view(find(applicationId));
    },
    async resume(applicationId, mode) {
      await wait();
      need("applications.write");
      const row = find(applicationId);
      if (!row.actions.includes(mode)) fail("application.official_record_not_retryable");
      if (mode === "retry") move(row, "queued", "Devolvida à fila", "resumed");
      else move(row, "homologated", "Registro encontrado na RNDS", "confirmed");
      return view(row);
    },
    async resumeBatch(input) {
      await wait();
      need("applications.write");
      const v = parse(C.OfficialRecordResumeBatchRequestSchema, input);
      const rows = db.rows.filter(
        (r) =>
          v.applicationIds.includes(r.detail.item.applicationId) &&
          r.detail.item.unit.id === v.unitId &&
          r.actions.includes("retry"),
      );
      for (const row of rows) move(row, "queued", "Devolvida à fila", "resumed");
      return { resumed: rows.length, skipped: v.applicationIds.length - rows.length };
    },
    async decide(applicationId, input) {
      await wait();
      need("applications.reverse");
      const v = parse(C.OfficialRecordDecisionRequestSchema, input);
      const row = find(applicationId);
      const action = { replace: "replace", exclude: "decide_exclusion", keep: "decide_exclusion" } as const;
      const wanted =
        v.decision === "external" ? "mark_external" : v.decision === "release" ? "release" : action[v.decision];
      const giveUp = v.decision === "keep" && row.actions.includes("keep_record");
      if (!giveUp && !row.actions.includes(wanted)) fail("official_record.not_allowed");
      const reversed = row.detail.events.some((e) => e.kind === "reversed");
      const [state, title] = {
        replace: ["replacing", "Retificação pedida"],
        exclude: ["excluding", "Exclusão pedida"],
        // Desistir da retificação devolve a dose ao estado aceito.
        keep: [giveUp && !reversed ? "homologated" : "kept", "Registro mantido na RNDS"],
        external: ["external", "Registrada por outra via"],
        release: ["queued", "Liberada para envio"],
      }[v.decision] as [C.OfficialRecordState, string];
      move(row, state, title, "decision");
      return view(row);
    },
    async markExternal(input) {
      await wait();
      need("applications.reverse");
      const v = parse(C.OfficialRecordExternalBatchRequestSchema, input);
      const rows = db.rows.filter(
        (r) =>
          v.applicationIds.includes(r.detail.item.applicationId) &&
          r.detail.item.unit.id === v.unitId &&
          r.detail.item.state === "before_start",
      );
      for (const row of rows) move(row, "external", "Registrada por outra via", "decision");
      return { marked: rows.length, skipped: v.applicationIds.length - rows.length };
    },
    async settings() {
      await wait();
      need("admin.units.manage", true);
      return C.OfficialRecordSettingsSchema.parse({
        provider: db.provider,
        environment: db.environment,
        units: db.settings,
        terminology: {
          profile: "RIA 1.0.0",
          profileDate: "2026-12-15",
          doses: "Regras de entrada, atualização 5",
          dosesDate: "2026-11-27",
          reviewedOn: "2026-12-22",
          reviewDueOn: "2027-03-22",
          overdue: false,
        },
      });
    },
    async saveSettings(unitId, input) {
      await wait();
      need("admin.units.manage", true);
      const v = parse(C.OfficialRecordSettingsUpdateSchema, input);
      const unit = db.settings.find((s) => s.unit.id === unitId) ?? fail("resource.not_found");
      if (unit.credential && v.version !== unit.credential.version) fail("resource.version_conflict");
      const same =
        unit.credential?.requesterId === v.requesterId && unit.credential.authorizedCnes === v.authorizedCnes;
      if (v.enabled && !(same && (unit.readyToEnable || unit.credential?.enabled)))
        fail("official_record.channel_not_ready");
      unit.credential = {
        requesterId: v.requesterId,
        authorizedCnes: v.authorizedCnes,
        validUntil: v.validUntil,
        sendsFrom: v.sendsFrom,
        enabled: v.enabled,
        version: (unit.credential?.version ?? 0) + 1,
        updated: { at: now().toISOString(), name: session.user.name },
      };
      if (!same) {
        unit.connection = null;
        unit.readyToEnable = false;
      }
      unit.channel = v.enabled ? "ready" : "off";
      db.revision++;
      return structuredClone(unit);
    },
    async testConnection(unitId) {
      await wait();
      need("admin.units.manage", true);
      const unit = db.settings.find((s) => s.unit.id === unitId) ?? fail("resource.not_found");
      if (!unit.credential) fail("resource.not_found");
      const ok = !!unit.certificate;
      const message = ok ? "A RNDS aceitou a credencial." : "Falta o certificado digital A1 do CNPJ da unidade.";
      unit.connection = { at: now().toISOString(), ok, message };
      if (ok) unit.readyToEnable = true;
      return { ok, message, settings: structuredClone(unit) };
    },
  };
}
