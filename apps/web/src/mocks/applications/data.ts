import * as C from "@sl/contracts";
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
  function pending(query: C.ApplicationOptionsQuery) {
    can("applications.write", query.unitId);
    const entitlement = db.entitlements.find((e) => e.id === query.entitlementId);
    if (
      !entitlement ||
      entitlement.status !== "pending" ||
      entitlement.soldUnitId !== query.unitId ||
      !entitlement.beneficiary
    )
      return fail("application.entitlement_unavailable");
    const patient = db.patients.find((p) => p.personId === entitlement.beneficiary!.personId);
    if (!patient) return fail("resource.not_found");
    return { entitlement, patient };
  }
  function options(query: C.ApplicationOptionsQuery) {
    const { entitlement, patient } = pending(query);
    return C.ApplicationOptionsSchema.parse({
      entitlementId: entitlement.id,
      patient,
      vaccine: db.vaccines.find((v) => v.id === entitlement.vaccineId) ?? fail("resource.not_found"),
      lots: db.lots
        .filter((l) => l.availableDoses > 0 && l.expiresOn >= db.now.slice(0, 10) && !db.blockedLots.includes(l.lotId))
        .sort((a, b) => a.expiresOn.localeCompare(b.expiresOn)),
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
      const { entitlement, patient } = pending(v);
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
      if (outside && !v.lotReason) return field("lotReason", "Informe o motivo de não usar o lote que vence primeiro");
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
      });
      // Mutações só após todas as guardas, como a transação da API.
      db.applications.unshift(application);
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
      db.lots.find((l) => l.lotId === a.lot.id)!.availableDoses += 1;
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
