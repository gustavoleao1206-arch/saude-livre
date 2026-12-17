import { packageAllowed, packageDeadline } from "@/mocks/packages/reads";
import * as C from "@sl/contracts";
import { getPatientStore } from "@/mocks/patients/store";
import { getStockState } from "@/mocks/supplies/stock-state";
import { getSuppliesStore } from "@/mocks/supplies/store";
import { z } from "zod";
import type { ApplicationsData } from "@/features/applications/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { applicationId, applicationsStore, type ApplicationsStore } from "./store";
const fail = (code: C.ProblemCode): never => {
  throw new ProblemError(problemFromCode(code));
};
const field = (path: string, message: string): never => {
  throw new ProblemError(problemFromCode("validation_failed", { detail: message, errors: [{ path, message }] }));
};
function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new ProblemError(
      problemFromCode("validation_failed", {
        errors: result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      }),
    );
  return result.data;
}
type MockPatient = ApplicationsStore["patients"][number];
const activeGuardians = (patient: MockPatient): C.ApplicationGuardianOption[] =>
  patient.guardians.filter((g) => g.active).map((g) => ({ id: g.personId, displayName: g.name }));
/**
 * A dose vale na unidade (M09 Q1 e M10-2, sem a chave entre CNPJs): vendida nela; a avulsa em outra unidade do mesmo
 * CNPJ; a de pacote nas unidades que a versão autoriza.
 */
export function usableAt(session: C.SessionContext, dose: C.DoseEntitlement, unitId: string): boolean {
  if (dose.soldUnitId === unitId) return true;
  if (dose.package) return packageAllowed(session, dose, unitId);
  const sold = session.units.find((u) => u.id === dose.soldUnitId);
  const here = session.units.find((u) => u.id === unitId);
  return !!sold && !!here && sold.legalEntityId === here.legalEntityId;
}
export function createApplicationsData(
  session: C.SessionContext,
  db: ApplicationsStore = applicationsStore,
): ApplicationsData {
  const can = (permission: C.PermissionCode, unitId = session.activeUnitId) => {
    if (!(
      session.networkPermissions.includes(permission) ||
      (unitId === session.activeUnitId && session.permissions.includes(permission))
    ))
      fail("access.forbidden");
  };
  function openEntitlement(query: C.ApplicationOptionsQuery) {
    can("applications.write", query.unitId);
    const entitlement = db.entitlements.find((e) => e.id === query.entitlementId);
    if (!entitlement || !["pending", "scheduled", "reserved"].includes(entitlement.status) || !entitlement.beneficiary)
      return fail("application.entitlement_unavailable");
    if (entitlement.package) {
      if (!packageAllowed(session, entitlement, query.unitId)) return fail("package.unit_not_allowed");
      const until = packageDeadline(session, entitlement) ?? entitlement.package.usableUntil;
      const today = C.localDateTimeOf(
        new Date(db.now),
        session.units.find((u) => u.id === entitlement.soldUnitId)?.timezone ?? "America/Maceio",
      ).date;
      if (entitlement.package.expired || (until && today > until)) return fail("package.expired");
    } else if (!usableAt(session, entitlement, query.unitId)) return fail("dose.other_entity");
    const patient = db.patients.find((p) => p.personId === entitlement.beneficiary!.personId);
    if (!patient) return fail("resource.not_found");
    return { entitlement, patient };
  }
  function options(query: C.ApplicationOptionsQuery) {
    const { entitlement, patient } = openEntitlement(query);
    const reservedLotId = entitlement.status === "reserved" ? db.reservations[entitlement.id] : undefined;
    return C.ApplicationOptionsSchema.parse({
      entitlementId: entitlement.id,
      // (0.37.0) Só os responsáveis ativos do menor, com o id da pessoa e o nome (como a API).
      patient: {
        personId: patient.personId,
        name: patient.name,
        isMinor: patient.isMinor,
        guardians: patient.isMinor ? activeGuardians(patient) : [],
      },
      vaccine: db.vaccines.find((v) => v.id === entitlement.vaccineId) ?? fail("resource.not_found"),
      lots: db.lots
        .map((lot) => ({
          ...lot,
          reserved: lot.lotId === reservedLotId,
          availableDoses: lot.availableDoses + (lot.lotId === reservedLotId ? 1 : 0),
        }))
        .filter((l) => l.availableDoses > 0 && l.expiresOn >= db.now.slice(0, 10) && !db.blockedLots.includes(l.lotId))
        .sort(
          (a, b) =>
            // ADR-0038: o lote com frasco multidose aberto vem primeiro (é o que vence antes); depois o reservado.
            (a.openVial?.expiresAt ?? "~").localeCompare(b.openVial?.expiresAt ?? "~") ||
            Number(b.reserved) - Number(a.reserved) ||
            a.expiresOn.localeCompare(b.expiresOn),
        ),
      screening: db.screening,
      previousDoses: db.applications
        .filter((a) => a.patient.personId === patient.personId && a.vaccine.id === entitlement.vaccineId && !a.reversed)
        .map((a) => ({ dose: a.dose, appliedAt: a.applied.at })),
    });
  }
  return {
    async screening() {
      can("applications.write");
      return C.ScreeningQuestionnaireSchema.parse(db.screening);
    },
    async options(query) {
      return options(parse(C.ApplicationOptionsQuerySchema, query));
    },
    async apply(input) {
      const v = parse(C.ApplicationCreateRequestSchema, input);
      const { entitlement, patient } = openEntitlement(v);
      const registry = db.registries[session.user.id];
      if (!registry) return fail("application.registry_required");
      const o = options(v);
      if (v.screeningVersion !== o.screening.version) return fail("application.screening_outdated");
      const answers = new Map(v.screening.map((a) => [a.questionId, a.answer]));
      if (answers.size !== v.screening.length || o.screening.questions.some((q) => !answers.has(q.id)))
        return field("screening", "Responda todas as perguntas da triagem");
      if (answers.size !== o.screening.questions.length) return fail("application.screening_outdated");
      const risks = o.screening.questions.filter((q) => answers.get(q.id) === q.riskAnswer);
      if (risks.some((q) => q.blocking)) return fail("application.screening_blocked");
      if (risks.length && !v.riskConfirmation)
        return field("riskConfirmation", "Confirme a aplicação apesar da resposta de risco, com o motivo");
      const guardian = patient.guardians.find((g) => g.personId === v.guardianId && g.active);
      if (patient.isMinor && !guardian) return fail("application.guardian_required");
      if (v.guardianId && !guardian)
        return field("guardianId", "Escolha um responsável com vínculo ativo com a pessoa");
      const lot = o.lots.find((l) => l.lotId === v.lotId);
      if (
        !lot ||
        (v.verifiedLot && (v.verifiedLot.lotNumber !== lot.lotNumber || v.verifiedLot.expiresOn !== lot.expiresOn))
      )
        return fail("application.lot_unavailable");
      const outside = lot.lotId !== o.lots[0]?.lotId;
      if (outside && !v.lotReason) return field("lotReason", "Informe o motivo para usar outro lote");
      const application = C.VaccineApplicationSchema.parse({
        id: applicationId(100 + db.applications.length),
        patient,
        guardian: guardian ?? null,
        unit: { id: v.unitId, name: session.units.find((u) => u.id === v.unitId)?.name ?? "Unidade de teste" },
        vaccine: {
          ...o.vaccine,
          cardGroup: db.vaccines.find((vaccine) => vaccine.id === o.vaccine.id)?.cardGroup ?? null,
        },
        product: { id: lot.productId, tradeName: lot.tradeName, manufacturer: lot.manufacturer },
        lot: { id: lot.lotId, number: lot.lotNumber, expiresOn: lot.expiresOn },
        dose: v.dose,
        route: v.route,
        site: v.site,
        applied: { at: db.now, userId: session.user.id, name: session.user.name },
        vaccinatorRegistry: registry,
        entitlementId: entitlement.id,
        saleNumber: entitlement.saleNumber,
        screeningVersion: v.screeningVersion,
        alerts: [...(risks.length ? ["screening_risk"] : []), ...(outside ? ["lot_outside_fefo"] : [])],
        reversed: null,
        // (0.19.1) Campos novos do contrato: sem descarte e a origem pela dose (pacote ou avulsa).
        productDiscarded: false,
        origin: entitlement.package
          ? { kind: "package", packageName: entitlement.package.packageName }
          : { kind: "single", packageName: null },
        officialRecord: { ...pendingOfficialRecord(db.now), contextPending: !v.ria },
      });
      // Mutações só após todas as guardas, como a transação da API.
      db.applications.unshift(application);
      const reservedLotId = entitlement.status === "reserved" ? db.reservations[entitlement.id] : undefined;
      if (reservedLotId) {
        db.lots.find((l) => l.lotId === reservedLotId)!.availableDoses += 1;
        delete db.reservations[entitlement.id];
      }
      db.lots.find((l) => l.lotId === lot.lotId)!.availableDoses -= 1;
      entitlement.status = "applied";
      entitlement.applicationUnitId = v.unitId;
      return C.VaccineApplicationSchema.parse(application);
    },
    async reverse(id, input) {
      const v = parse(C.ApplicationReversalRequestSchema, input);
      const a = db.applications.find((item) => item.id === id);
      if (!a) return fail("resource.not_found");
      can("applications.reverse", a.unit.id);
      if (a.reversed) return fail("application.already_reversed");
      if (a.applied.userId === session.user.id) return fail("application.self_reversal");
      a.reversed = { at: db.now, userId: session.user.id, name: session.user.name, reason: v.reason };
      // (0.19.1) Produto descartado: a dose não volta ao lote (a perda fica no estoque da API).
      a.productDiscarded = v.lossReason !== undefined;
      if (a.officialRecord) {
        if (["pending", "error"].includes(a.officialRecord.status) && !a.officialRecord.externalId)
          a.officialRecord.status = "skipped";
        else a.officialRecord.cancellation = pendingOfficialRecord(db.now);
        a.officialRecord.updatedAt = db.now;
      }
      if (!a.productDiscarded) db.lots.find((l) => l.lotId === a.lot.id)!.availableDoses += 1;
      const entitlement = db.entitlements.find((e) => e.id === a.entitlementId)!;
      entitlement.status = "pending";
      entitlement.applicationUnitId = null;
      return C.VaccineApplicationSchema.parse(a);
    },
    async history(patientId) {
      can("applications.read");
      db.historyReads.push(patientId);
      return C.VaccineApplicationListSchema.parse({
        items: db.applications
          .filter((a) => a.patient.personId === patientId)
          .sort((a, b) => b.applied.at.localeCompare(a.applied.at)),
      });
    },
    async record(patientId) {
      can("applications.read");
      db.recordReads.push(patientId);
      const applications = db.applications.filter((a) => a.patient.personId === patientId);
      const externalDoses = db.externalDoses.filter((d) => d.patientId === patientId);
      const birthDate =
        db.patients.find((p) => p.personId === patientId)?.birthDate ??
        getPatientStore(session.tenant.id).people.find((p) => p.id === patientId)?.birthDate ??
        null;
      const doses: C.ScheduleDose[] = applications
        .filter((a) => !a.reversed)
        .map((a) => {
          const vaccine =
            db.vaccines.find((v) => v.id === a.vaccine.id) ??
            getSuppliesStore(session).vaccines.find((v) => v.id === a.vaccine.id);
          const timezone = session.units.find((u) => u.id === a.unit.id)?.timezone ?? "America/Maceio";
          return {
            groups: [...(a.vaccine.cardGroup ? [a.vaccine.cardGroup] : []), ...(vaccine?.alsoCovers ?? [])],
            dose: a.dose,
            on: new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date(a.applied.at)),
          };
        });
      doses.push(
        ...externalDoses
          .filter((d) => !d.voided)
          .map((d) => ({
            groups: [...(d.cardGroup ? [d.cardGroup] : []), ...d.alsoCovers],
            dose: d.dose,
            on: d.appliedOn,
          })),
      );
      return C.VaccinationRecordSchema.parse({
        applications,
        externalDoses,
        status: C.vaccinationStatus({ birthDate, today: db.now.slice(0, 10), doses }),
      });
    },
    async recordExternalDose(patientId, input) {
      can("applications.write");
      const v = parse(C.ExternalDoseCreateRequestSchema, input);
      const patient =
        db.patients.find((p) => p.personId === patientId) ??
        getPatientStore(session.tenant.id).people.find((p) => p.id === patientId);
      if (!patient) return fail("resource.not_found");
      if (v.appliedOn > db.now.slice(0, 10) || (patient.birthDate && v.appliedOn < patient.birthDate))
        return field("appliedOn", "A data não pode ser futura nem anterior ao nascimento.");
      const vaccine = v.vaccineId
        ? (db.vaccines.find((item) => item.id === v.vaccineId) ??
          getSuppliesStore(session).vaccines.find((item) => item.id === v.vaccineId))
        : undefined;
      if (v.vaccineId && !vaccine) return field("vaccineId", "Selecione uma vacina do catálogo.");
      const dose = C.ExternalDoseSchema.parse({
        ...v,
        id: applicationId(1000 + db.externalDoses.length),
        patientId,
        vaccine: { id: vaccine?.id ?? null, name: vaccine?.name ?? v.vaccineName },
        cardGroup: vaccine ? vaccine.cardGroup : v.cardGroup,
        alsoCovers: vaccine?.alsoCovers ?? [],
        recorded: { at: db.now, userId: session.user.id, name: session.user.name },
        recordedUnit: {
          id: session.activeUnitId,
          name: session.units.find((u) => u.id === session.activeUnitId)?.name ?? "Unidade de teste",
        },
        voided: null,
      });
      db.externalDoses.unshift(dose);
      return C.ExternalDoseSchema.parse(dose);
    },
    async voidExternalDose(id, input) {
      can("applications.write");
      const v = parse(C.ExternalDoseVoidRequestSchema, input);
      const dose = db.externalDoses.find((d) => d.id === id);
      if (!dose) return fail("resource.not_found");
      if (dose.voided) return fail("external_dose.already_voided");
      dose.voided = { at: db.now, userId: session.user.id, name: session.user.name, reason: v.reason };
      return C.ExternalDoseSchema.parse(dose);
    },
    async professionalRegistry(userId) {
      can("admin.users.manage");
      return C.ProfessionalRegistryViewSchema.parse({ registry: db.registries[userId] ?? null });
    },
    async setProfessionalRegistry(userId, input) {
      can("admin.users.manage");
      const v = parse(C.ProfessionalRegistryUpdateRequestSchema, input);
      if (!v.registry) db.registries[userId] = null;
      else {
        // Como a API (0.22.0): o CNS ausente mantém o atual, `null` remove; só a dica volta.
        const { cns, ...registry } = v.registry;
        const cnsHint =
          cns === undefined ? (db.registries[userId]?.cnsHint ?? null) : cns === null ? null : C.maskCns(cns);
        db.registries[userId] = C.ProfessionalRegistryDetailSchema.parse({ ...registry, cnsHint });
      }
      return C.ProfessionalRegistryViewSchema.parse({ registry: db.registries[userId] });
    },
    async byLot(lotId) {
      can("applications.read");
      parse(C.UuidSchema, lotId);
      const own = db.lots.find((l) => l.lotId === lotId);
      const stock = own ? undefined : getStockState(session).lots.find((l) => l.id === lotId);
      const lot =
        own ??
        (stock
          ? {
              lotId: stock.id,
              lotNumber: stock.lotNumber,
              expiresOn: stock.expiresOn,
              tradeName: stock.product.tradeName,
              manufacturer: stock.product.manufacturer,
            }
          : fail("resource.not_found"));
      db.lotReads.push(lotId);
      return C.ApplicationLotPatientListSchema.parse({
        lot: {
          id: lot.lotId,
          number: lot.lotNumber,
          expiresOn: lot.expiresOn,
          productName: lot.tradeName,
          manufacturer: lot.manufacturer,
        },
        items: db.applications
          .filter(
            (a) =>
              a.lot.id === lotId &&
              (session.networkPermissions.includes("applications.read") || a.unit.id === session.activeUnitId),
          )
          .map((a) => ({
            applicationId: a.id,
            patient: a.patient,
            unit: a.unit,
            vaccineName: a.vaccine.name,
            dose: a.dose,
            appliedAt: a.applied.at,
            reversed: !!a.reversed,
            origin: a.origin,
          })),
      });
    },
    async completeRiaContext(id, input) {
      const parsed = parse(C.RiaContextCompletionSchema, input);
      const a =
        db.applications.find(
          (a) => a.id === id && a.applied.userId === session.user.id && a.unit.id === parsed.unitId && !a.reversed,
        ) ?? fail("resource.not_found");
      can("applications.write", a.unit.id);
      const r = a.officialRecord;
      if (
        !r?.contextPending ||
        !["pending", "error"].includes(r.status) ||
        C.officialRecordNeedsReview(r) ||
        r.externalId
      )
        return fail("application.official_record_not_retryable");
      r.status = "pending";
      r.contextPending = false;
      r.error = null;
      r.updatedAt = db.now;
      return C.VaccineApplicationSchema.parse(a);
    },
    async retryOfficialRecord(id) {
      const a = db.applications.find((a) => a.id === id) ?? fail("resource.not_found");
      can("applications.write", a.unit.id);
      if (a.officialRecord?.status !== "error") return fail("application.official_record_not_retryable");
      a.officialRecord.status = "pending";
      a.officialRecord.updatedAt = db.now;
      return C.VaccineApplicationSchema.parse(a);
    },
    // Painel por unidade: registros e cancelamentos, com paginação e datas no fuso local.
    async officialRecords(query = {}) {
      can("applications.read");
      const v = parse(C.OfficialRecordListQuerySchema, { ...query, unitId: session.activeUnitId });
      const timezone = session.units.find((u) => u.id === session.activeUnitId)?.timezone ?? "America/Maceio";
      const localDay = (at: string) =>
        new Intl.DateTimeFormat("en-CA", {
          timeZone: timezone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date(at));
      const items = officialItems()
        .filter((i) => (!v.status || i.status === v.status) && (!v.kind || i.kind === v.kind))
        .filter((i) => v.late !== "true" || i.late)
        .filter((i) => (!v.from || localDay(i.appliedAt) >= v.from) && (!v.to || localDay(i.appliedAt) <= v.to));
      const start = v.cursor ? Math.max(0, items.findIndex((i) => i.outboxId === v.cursor) + 1) : 0;
      const page = items.slice(start, start + v.limit);
      return C.OfficialRecordPageSchema.parse({
        items: page,
        nextCursor: start + v.limit < items.length ? (page.at(-1)?.outboxId ?? null) : null,
      });
    },
    async officialRecordSummary() {
      can("applications.read");
      const items = officialItems();
      const count = (s: C.OfficialRecordStatus) => items.filter((i) => i.status === s).length;
      const open = items.filter((i) => ["pending", "processing", "error"].includes(i.status));
      return C.OfficialRecordSummarySchema.parse({
        pending: count("pending"),
        processing: count("processing"),
        error: count("error"),
        confirmed: count("confirmed"),
        skipped: count("skipped"),
        late: items.filter((i) => i.late).length,
        oldestUnconfirmedAt: open.map((i) => i.appliedAt).sort()[0] ?? null,
      });
    },
    async retryOfficialRecords(outboxIds) {
      can("applications.write");
      const v = parse(C.OfficialRecordRetryRequestSchema, { unitId: session.activeUnitId, outboxIds });
      const ids = [...new Set(v.outboxIds)];
      const items = officialItems();
      const rows = ids.map((id) => items.find((i) => i.outboxId === id));
      if (rows.some((row) => !row)) return fail("resource.not_found");
      let retried = 0;
      for (const row of rows) {
        const application = db.applications.find((a) => a.id === row!.applicationId)!;
        const send = row!.kind === "cancel" ? application.officialRecord?.cancellation : application.officialRecord;
        if (send?.status !== "error") continue;
        send.status = "pending";
        send.updatedAt = db.now;
        retried += 1;
      }
      return C.OfficialRecordRetryResponseSchema.parse({ retried, skipped: ids.length - retried });
    },
  };

  function officialItems(): C.OfficialRecordItem[] {
    const deadline = Date.parse(db.now) - C.OFFICIAL_RECORD_DEADLINE_HOURS * 3_600_000;
    return db.applications
      .filter((a) => a.officialRecord && a.unit.id === session.activeUnitId)
      .flatMap((a) => {
        const record = a.officialRecord!;
        // Identificador sintético estável, distinto do registro, também válido como UUID.
        const cancelId = `${((parseInt(a.id[0]!, 16) + 8) % 16).toString(16)}${a.id.slice(1)}`;
        const sends = [
          { kind: "register" as const, id: a.id, send: record },
          ...(record.cancellation ? [{ kind: "cancel" as const, id: cancelId, send: record.cancellation }] : []),
        ];
        return sends.map(({ kind, id, send: r }) => ({
          outboxId: id,
          kind,
          status: r.status,
          environment: r.environment,
          externalId: r.externalId,
          attempts: r.attempts,
          error: r.error,
          late: ["pending", "processing", "error"].includes(r.status) && Date.parse(a.applied.at) < deadline,
          applicationId: a.id,
          appliedAt: a.applied.at,
          patient: a.patient,
          vaccine: { id: a.vaccine.id, name: a.vaccine.name },
          vaccinator: { id: a.applied.userId ?? session.user.id, name: a.applied.name },
          confirmedAt: r.confirmedAt,
          updatedAt: r.updatedAt,
        }));
      })
      .sort((x, y) => y.appliedAt.localeCompare(x.appliedAt) || y.outboxId.localeCompare(x.outboxId));
  }
}
/** Adaptador da operação já existente na fachada de vendas; compartilha o consumo do mock M08. */
export async function entitlements(
  query: C.DoseEntitlementListQuery,
  db = applicationsStore,
  session?: C.SessionContext,
): Promise<C.DoseEntitlementPage> {
  const v = parse(C.DoseEntitlementListQuerySchema, query);
  const rows = db.entitlements.filter(
    (e) =>
      // (0.37.0) Só a dose pedida, se ela vale na unidade (também a vendida em outra unidade, como a API).
      (v.entitlementId
        ? e.id === v.entitlementId && (e.soldUnitId === v.unitId || (!!session && usableAt(session, e, v.unitId)))
        : e.soldUnitId === v.unitId) &&
      (!v.status || e.status === v.status) &&
      (!v.personId || e.beneficiary?.personId === v.personId) &&
      (!v.saleId || e.saleId === v.saleId),
  );
  const start = v.cursor ? Math.max(0, rows.findIndex((e) => e.id === v.cursor) + 1) : 0;
  const items = rows.slice(start, start + v.limit);
  return C.DoseEntitlementPageSchema.parse({
    items,
    nextCursor: start + v.limit < rows.length ? items.at(-1)!.id : null,
  });
}

export function pendingOfficialRecord(at: string): C.ApplicationOfficialRecord {
  return {
    status: "pending",
    environment: null,
    externalId: null,
    attempts: 0,
    error: null,
    confirmedAt: null,
    updatedAt: at,
    cancellation: null,
  };
}
/** Deterministic simulated worker for component tests; never represents a real RNDS confirmation. */
export function processOfficialRecords(db: ApplicationsStore = applicationsStore, outcome?: "confirmed" | "error") {
  for (const a of db.applications) {
    const r = a.officialRecord;
    if (!r) continue;
    const process = (send: Omit<C.ApplicationOfficialRecord, "cancellation">, kind: string) => {
      if (send.status !== "pending") return;
      send.attempts++;
      send.environment = "simulated";
      send.updatedAt = db.now;
      if (
        outcome === "error" ||
        (!outcome && kind === "register" && a.lot.number.startsWith("RNDSFALHA") && send.attempts === 1)
      ) {
        send.status = "error";
        send.error = {
          code: "simulated.failure",
          message: "Falha simulada no envio. Reprocesse para tentar novamente.",
        };
      } else {
        send.status = "confirmed";
        send.externalId = `SIM-RNDS-${kind}-${a.id}`;
        send.confirmedAt = db.now;
        send.error = null;
      }
    };
    process(r, "register");
    if (r.status === "confirmed" && r.cancellation) process(r.cancellation, "cancel");
  }
}
