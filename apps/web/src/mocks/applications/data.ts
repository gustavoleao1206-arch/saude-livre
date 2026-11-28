import * as C from "@sl/contracts";
import { getPatientStore } from "@/mocks/patients/store";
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
    if (
      !entitlement ||
      !["pending", "scheduled", "reserved"].includes(entitlement.status) ||
      entitlement.soldUnitId !== query.unitId ||
      !entitlement.beneficiary
    )
      return fail("application.entitlement_unavailable");
    const patient = db.patients.find((p) => p.personId === entitlement.beneficiary!.personId);
    if (!patient) return fail("resource.not_found");
    return { entitlement, patient };
  }
  function options(query: C.ApplicationOptionsQuery) {
    const { entitlement, patient } = openEntitlement(query);
    const reservedLotId = entitlement.status === "reserved" ? db.reservations[entitlement.id] : undefined;
    return C.ApplicationOptionsSchema.parse({
      entitlementId: entitlement.id,
      patient,
      vaccine: db.vaccines.find((v) => v.id === entitlement.vaccineId) ?? fail("resource.not_found"),
      lots: db.lots
        .map((lot) => ({
          ...lot,
          reserved: lot.lotId === reservedLotId,
          availableDoses: lot.availableDoses + (lot.lotId === reservedLotId ? 1 : 0),
        }))
        .filter((l) => l.availableDoses > 0 && l.expiresOn >= db.now.slice(0, 10) && !db.blockedLots.includes(l.lotId))
        .sort((a, b) => Number(b.reserved) - Number(a.reserved) || a.expiresOn.localeCompare(b.expiresOn)),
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
      const lot = o.lots.find((l) => l.lotId === v.lotId);
      if (!lot) return fail("application.lot_unavailable");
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
        // (0.19.3) Sem a fila do envio oficial no mock: as telas do envio chegam com a T-0036.
        officialRecord: null,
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
      db.registries[userId] = v.registry;
      return C.ProfessionalRegistryViewSchema.parse(v);
    },
    // T-0036: o Codex implementa com as regras da API (por ora, "não implementado").
    byLot: async () => fail("resource.not_found"),
    retryOfficialRecord: async () => fail("resource.not_found"),
  };
}
/** Adaptador da operação já existente na fachada de vendas; compartilha o consumo do mock M08. */
export async function entitlements(
  query: C.DoseEntitlementListQuery,
  db = applicationsStore,
): Promise<C.DoseEntitlementPage> {
  const v = parse(C.DoseEntitlementListQuerySchema, query);
  const rows = db.entitlements.filter(
    (e) =>
      e.soldUnitId === v.unitId &&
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
