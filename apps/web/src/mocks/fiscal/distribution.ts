import * as C from "@sl/contracts";
import { adminStore } from "@/mocks/admin/store";
import type { FiscalDistributionData, FiscalFile } from "@/features/fiscal/data";
import { clone, fail, find, id, now, page, parse, version } from "@/mocks/commerce/store";

/*
 * A busca das notas no Ambiente Nacional (ADR-0050) na API fictícia, com as regras da API: ligar exige o certificado A1;
 * a busca roda em segundo plano (`runFiscalDistributionMock` faz o papel da rotina). Notas, CNPJs e CPFs fictícios.
 */

type Entity = { legalEntityId: string; cnpj: string; corporateName: string };
export interface FiscalDistributionMockNote extends C.FiscalDistributionNoteDetail {
  /** A descrição como está no XML (a tela nunca a recebe quando a outra parte é pessoa). */
  readonly xmlDescription: string;
}
export interface FiscalDistributionStore {
  settings: readonly Entity[];
  certificates: Record<string, C.FiscalCertificate>;
  distribution: {
    syncs: Record<string, { enabled: boolean; version: number; lastRunAt: string | null; upToDateAt: string | null }>;
    notes: FiscalDistributionMockNote[];
    /** Controle de teste por CNPJ: a falha da próxima busca. */
    problems: Record<string, { status: "retrying" | "blocked"; code: string; message: string }>;
    /** Controle de teste por CNPJ: a busca pedida que ainda não rodou. */
    pending: Record<string, boolean>;
  };
}
export const emptyDistribution = (): FiscalDistributionStore["distribution"] => ({
  syncs: {},
  notes: [],
  problems: {},
  pending: {},
});

const SUPPLIER = "11222333000181";
const key = (cnpj: string, n: number) =>
  `270430222${cnpj}${String(n).padStart(13, "0")}2612${String(n).padStart(9, "0")}7`;

function sampleNotes(entity: Entity): FiscalDistributionMockNote[] {
  const note = (
    n: number,
    role: C.FiscalDistributionRole,
    issuedAt: string,
    amount: string,
    counterparty: C.FiscalDistributionNote["counterparty"],
    extra: Partial<C.FiscalDistributionNoteDetail> & { description?: string } = {},
  ): FiscalDistributionMockNote => {
    const { description = "Serviço fictício de teste", ...rest } = extra;
    const hidden = counterparty.kind === "person";
    const issCents = (C.moneyToCents(amount) * 2n) / 100n;
    return {
      id: id(),
      legalEntityId: entity.legalEntityId,
      role,
      status: "active",
      number: String(n),
      accessKey: key(role === "received" ? SUPPLIER : entity.cnpj, n),
      issuedAt,
      competence: issuedAt.slice(0, 10),
      counterparty,
      serviceCode: "040303",
      amount,
      issAmount: C.centsToMoney(issCents),
      issWithheld: false,
      netAmount: amount,
      fiscalDocumentId: null,
      serviceDescription: hidden ? null : description,
      serviceDescriptionHidden: hidden,
      events: [],
      receivedAt: now(),
      xmlDescription: description,
      ...rest,
    };
  };
  const at = (days: number) => new Date(Date.parse(now()) - days * 86_400_000).toISOString();
  const person = (name: string, end: string) => ({ kind: "person" as const, name, document: `•••.•••.•••-${end}` });
  return [
    note(101, "issued", at(1), "320.00", person("Cliente Fictícia Um", "09")),
    note(
      880,
      "received",
      at(2),
      "1500.00",
      { kind: "company", name: "Limpeza Fictícia Ltda.", document: SUPPLIER },
      { description: "Limpeza e conservação", issWithheld: true, netAmount: "1470.00", serviceCode: "071001" },
    ),
    note(100, "issued", at(3), "180.00", person("Cliente Fictício Dois", "25"), {
      status: "cancelled",
      events: [{ code: "101101", label: C.FISCAL_DISTRIBUTION_EVENT_LABELS["101101"]!, at: at(2) }],
    }),
    note(99, "issued", at(4), "2400.00", {
      kind: "company",
      name: "Empresa Cliente Fictícia S.A.",
      document: "99888777000100",
    }),
  ];
}

/** O papel da rotina da API: busca os CNPJs ligados e traz as notas fictícias uma vez. */
export function runFiscalDistributionMock(db: FiscalDistributionStore): void {
  for (const entity of db.settings) {
    const sync = db.distribution.syncs[entity.legalEntityId];
    if (!sync?.enabled) continue;
    sync.lastRunAt = now();
    delete db.distribution.pending[entity.legalEntityId];
    if (db.distribution.problems[entity.legalEntityId]) continue;
    sync.upToDateAt = now();
    if (!db.distribution.notes.some((n) => n.legalEntityId === entity.legalEntityId))
      db.distribution.notes.push(...sampleNotes(entity));
  }
}

export function createFiscalDistributionMock(
  session: C.SessionContext,
  db: () => FiscalDistributionStore,
): FiscalDistributionData {
  const allow = (permission: C.PermissionCode) => {
    if (!session.networkPermissions.includes(permission)) fail("access.forbidden");
  };
  const entityOf = (legalEntityId: string) =>
    db().settings.find((s) => s.legalEntityId === legalEntityId) ?? fail("resource.not_found");
  const view = (entity: Entity): C.FiscalDistributionSync => {
    const { syncs, notes, problems, pending } = db().distribution;
    const sync = syncs[entity.legalEntityId];
    const problem = problems[entity.legalEntityId];
    const own = notes.filter((n) => n.legalEntityId === entity.legalEntityId);
    const count = (...roles: C.FiscalDistributionRole[]) => own.filter((n) => roles.includes(n.role)).length;
    const status: C.FiscalDistributionSyncStatus = !sync?.enabled
      ? "off"
      : pending[entity.legalEntityId] && sync.lastRunAt
        ? "running"
        : !sync.lastRunAt
          ? "waiting"
          : (problem?.status ?? "up_to_date");
    const nextRunAt = new Date(Date.parse(sync?.lastRunAt ?? now()) + 3_600_000).toISOString();
    return parse(C.FiscalDistributionSyncSchema, {
      legalEntity: {
        id: entity.legalEntityId,
        cnpj: entity.cnpj,
        corporateName: entity.corporateName,
        tradeName: adminStore.entities.find((e) => e.id === entity.legalEntityId)?.tradeName ?? null,
        units: session.units.filter((u) => u.legalEntityId === entity.legalEntityId).map((u) => u.name),
      },
      environment: "homologation",
      enabled: sync?.enabled ?? false,
      status,
      certificateExpiresAt: db().certificates[entity.legalEntityId]?.notAfter ?? null,
      lastRunAt: sync?.lastRunAt ?? null,
      upToDateAt: sync?.upToDateAt ?? null,
      nextRunAt: sync?.enabled ? nextRunAt : null,
      problem: sync?.enabled && problem ? { code: problem.code, message: problem.message } : null,
      counts: {
        issued: count("issued"),
        received: count("received"),
        other: count("intermediary", "other"),
        unreadable: 0,
      },
      version: sync?.version ?? 0,
    });
  };
  // A API lê as datas no horário de Brasília.
  const inPeriod = (n: C.FiscalDistributionNote, q: { from?: string; to?: string }) => {
    const day = new Date(Date.parse(n.issuedAt) - 3 * 3_600_000).toISOString().slice(0, 10);
    return (!q.from || day >= q.from) && (!q.to || day <= q.to);
  };
  const note = (noteId: string) => {
    allow("fiscal.read");
    return find(db().distribution.notes, noteId);
  };
  const listed = (n: FiscalDistributionMockNote) => parse(C.FiscalDistributionNoteSchema, clone(n));

  return {
    distribution: async () => {
      allow("fiscal.read");
      return parse(C.FiscalDistributionSyncListSchema, { items: db().settings.map(view) });
    },
    updateDistribution: async (legalEntityId, input) => {
      allow("fiscal.settings.manage");
      const entity = entityOf(legalEntityId);
      const value = parse(C.FiscalDistributionUpdateRequestSchema, input);
      const { syncs } = db().distribution;
      const current = syncs[legalEntityId];
      version(current ?? { version: 0 }, value);
      const certificate = db().certificates[legalEntityId];
      if (value.enabled && (!certificate || Date.parse(certificate.notAfter) <= Date.now()))
        fail("fiscal.distribution_certificate_required");
      if ((current?.enabled ?? false) !== value.enabled) {
        syncs[legalEntityId] = {
          lastRunAt: null,
          upToDateAt: null,
          ...current,
          enabled: value.enabled,
          version: (current?.version ?? 0) + 1,
        };
        if (value.enabled) db().distribution.pending[legalEntityId] = true;
      }
      return view(entity);
    },
    requestDistribution: async (legalEntityId) => {
      allow("fiscal.read");
      const entity = entityOf(legalEntityId);
      if (!db().distribution.syncs[legalEntityId]?.enabled) fail("fiscal.distribution_disabled");
      db().distribution.pending[legalEntityId] = true;
      return view(entity);
    },
    distributionNotes: async (query) => {
      allow("fiscal.read");
      const q = parse(C.FiscalDistributionNoteListQuerySchema, query);
      entityOf(q.legalEntityId);
      const rows = db()
        .distribution.notes.filter(
          (n) =>
            n.legalEntityId === q.legalEntityId &&
            (!q.role || n.role === q.role) &&
            (!q.status || n.status === q.status) &&
            (!q.number || n.number === q.number) &&
            inPeriod(n, q),
        )
        .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt) || b.id.localeCompare(a.id));
      const { items, nextCursor } = page(rows, q);
      return { items: items.map(listed), nextCursor };
    },
    distributionSummary: async (query) => {
      allow("fiscal.read");
      const q = parse(C.FiscalDistributionSummaryQuerySchema, query);
      entityOf(q.legalEntityId);
      const side = (role: C.FiscalDistributionRole) => {
        const rows = db().distribution.notes.filter(
          (n) => n.legalEntityId === q.legalEntityId && n.role === role && inPeriod(n, q),
        );
        const active = rows.filter((n) => n.status === "active");
        const total = (pick: (n: C.FiscalDistributionNote) => string | null) =>
          C.centsToMoney(active.reduce((sum, n) => sum + C.moneyToCents(pick(n) ?? "0.00"), 0n));
        return {
          count: active.length,
          amount: total((n) => n.amount),
          issAmount: total((n) => n.issAmount),
          cancelled: rows.length - active.length,
        };
      };
      return parse(C.FiscalDistributionSummarySchema, { issued: side("issued"), received: side("received") });
    },
    distributionNote: async (noteId) => parse(C.FiscalDistributionNoteDetailSchema, clone(note(noteId))),
    downloadDistributionXml: async (noteId): Promise<FiscalFile> => {
      const n = note(noteId);
      const body = `<?xml version="1.0" encoding="UTF-8"?><NFSe><!-- Documento fictício --><nNFSe>${n.number}</nNFSe></NFSe>`;
      return { fileName: `NFSe-${n.number}.xml`, blob: new Blob([body], { type: "application/xml" }) };
    },
  };
}
