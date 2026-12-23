import { isNetworkProfile } from "@/mocks/session";
import * as C from "@sl/contracts";
import type { z } from "zod";
import type { PatientsData } from "@/features/patients/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { emptyPerson, getPatientStore, patientMockControls, type Link, type Person } from "./store";

function fail(code: C.ProblemCode, extra: Partial<C.Problem> = {}): never {
  throw new ProblemError(problemFromCode(code, extra));
}
const fieldFail = (code: C.ProblemCode, path: string, message: string = C.problemCodeInfo(code).message): never =>
  fail(code, { errors: [{ path, message }] });
function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success)
    fail("validation_failed", {
      errors: result.error.issues.map((i) => ({
        path: i.path.join("."),
        message:
          Object.is(schema, C.PatientUpdateRequestSchema) && !i.path.length && i.message === "Informe ao menos um campo"
            ? "Nenhuma alteração para salvar"
            : i.message,
      })),
    });
  return result.data;
}
const sameDocument = (a: C.ForeignDocumentInput | null | undefined, b: C.ForeignDocumentInput | null | undefined) =>
  !!a && !!b && a.type === b.type && a.country === b.country && a.number === b.number;
const hour = 3_600_000;
const day = 24 * hour;

export function createPatientsMock(session: C.SessionContext): PatientsData {
  const db = getPatientStore(session.tenant.id);
  const unit = session.units.find((u) => u.id === session.activeUnitId)!;
  const today = () =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: unit.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  const minor = (p: { birthDate?: string | null }) => !!p.birthDate && C.isMinorOn(p.birthDate, today());
  const actor = { userId: session.user.id, name: session.user.name };
  // Mantido para as operações de administração dos termos; reativação usa networkPermissions.
  const network = isNetworkProfile(session);
  async function authorize(permission: C.PermissionCode) {
    await new Promise((resolve) =>
      setTimeout(resolve, patientMockControls.latencyMs ?? 200 + Math.floor(Math.random() * 201)),
    );
    if (!session.permissions.includes(permission)) fail("access.forbidden");
  }
  function transaction<T>(work: () => T): T {
    const snapshot = structuredClone(db);
    try {
      return work();
    } catch (error) {
      Object.assign(db, snapshot);
      throw error;
    }
  }
  const person = (id: string) => db.people.find((p) => p.id === id) ?? fail("resource.not_found");
  const active = (p: Person) => {
    if (p.status === "inactive") fail("patient.inactive");
  };
  const version = (p: Person, v: number) => {
    if (p.version !== v) fail("resource.version_conflict");
  };
  const touch = (p: Person) => {
    p.version++;
    p.updatedAt = new Date().toISOString();
    p.updatedBy = actor;
  };
  const activeLinks = (id: string) => db.links.filter((l) => l.patientId === id && !l.endedAt);
  const effective = (l: Link, p = person(l.patientId)) =>
    !l.endedAt &&
    l.isLegal &&
    C.isLegalRelationshipValidFor(l.relationship, minor(p)) &&
    person(l.guardianId).status === "active";
  const hasLegal = (p: Person) => activeLinks(p.id).some((l) => effective(l, p));
  function pending(p: Person): C.PatientPendingIssue[] {
    const codes: C.PatientPendingIssueCode[] = [];
    if (!p.cpf && !p.foreignDocument && !p.cpfPending) codes.push("cpf_missing");
    if (p.cpfPending) codes.push("cpf_pending_minor");
    if (!minor(p) && !p.phones.length) codes.push("phone_missing");
    if (p.isPatient && !p.birthDate) codes.push("birth_date_missing");
    if (p.isPatient && !p.sex) codes.push("sex_missing");
    if (minor(p) && p.status === "active" && !hasLegal(p)) codes.push("legal_guardian_missing");
    return codes.map((code) => ({ code, label: C.PATIENT_PENDING_ISSUE_LABELS[code] }));
  }
  function list(p: Person): C.PatientListItem {
    return {
      id: p.id,
      displayName: p.socialName || p.fullName,
      birthDate: p.birthDate,
      age: p.birthDate ? C.ageOn(p.birthDate, today()) : null,
      isMinor: minor(p),
      isPatient: p.isPatient,
      cpfHint: p.cpf ? C.maskCpf(p.cpf) : null,
      registeredUnitName: p.registeredUnitName,
      status: p.status,
      hasPendingIssues: pending(p).length > 0,
    };
  }
  function ref(p: Person): C.PatientRef {
    return C.PatientRefSchema.parse({ ...list(p), phones: p.phones });
  }
  function linkView(l: Link): C.GuardianLink {
    return C.GuardianLinkSchema.parse({ ...l, guardian: ref(person(l.guardianId)), legalEffective: effective(l) });
  }
  /** (ADR-0040) A procura da mãe pelo nome, pela regra única dos contratos (a mesma da API). */
  function motherVerdict(
    p: Person,
  ): { outcome: C.MotherMatchOutcome; motherId: string | null } | "has_legal" | "no_name" | null {
    if (p.status !== "active" || !p.birthDate || !minor(p)) return null;
    if (hasLegal(p)) return "has_legal";
    if (p.motherUndeclared || !p.motherName) return "no_name";
    const key = C.normalizePersonName(p.motherName);
    const candidates = db.people
      .filter((o) => C.normalizePersonName(o.fullName) === key)
      .map((o) => ({ id: o.id, status: o.status, sex: o.sex, birthDate: o.birthDate }));
    return C.motherMatch(
      {
        id: p.id,
        birthDate: p.birthDate,
        guardianIds: activeLinks(p.id).map((l) => l.guardianId),
        dependentIds: db.links.filter((l) => l.guardianId === p.id && !l.endedAt).map((l) => l.patientId),
      },
      candidates,
      today(),
    );
  }
  function motherSuggestion(p: Person): C.MotherSuggestion | null {
    const verdict = motherVerdict(p);
    if (verdict === null || typeof verdict === "string") return null;
    return { outcome: verdict.outcome, mother: verdict.motherId ? ref(person(verdict.motherId)) : null };
  }
  function motherPreview(): { preview: C.MotherLinkPreview; plan: { childId: string; motherId: string }[] } {
    const preview: C.MotherLinkPreview = {
      minorsWithoutLegalGuardian: 0,
      withoutMotherName: 0,
      linkable: 0,
      motherNotFound: 0,
      ambiguous: 0,
      motherMissingBirthDate: 0,
      notEligible: 0,
      checkedAt: new Date().toISOString(),
    };
    const field: Record<C.MotherMatchOutcome, keyof C.MotherLinkPreview> = {
      linkable: "linkable",
      mother_not_found: "motherNotFound",
      ambiguous: "ambiguous",
      mother_missing_birth_date: "motherMissingBirthDate",
      not_eligible: "notEligible",
    };
    const plan: { childId: string; motherId: string }[] = [];
    for (const p of [...db.people].sort((a, b) => a.id.localeCompare(b.id))) {
      const verdict = motherVerdict(p);
      if (verdict === null || verdict === "has_legal") continue;
      preview.minorsWithoutLegalGuardian += 1;
      if (verdict === "no_name") {
        preview.withoutMotherName += 1;
        continue;
      }
      (preview[field[verdict.outcome]] as number) += 1;
      if (verdict.outcome === "linkable") plan.push({ childId: p.id, motherId: verdict.motherId! });
    }
    return { preview, plan };
  }
  /** (ADR-0040) `admin.data.import` de rede e `patients.write` na unidade ativa, como a API. */
  /**
   * (ADR-0069) Prévia do sexo pelo primeiro nome. O dicionário de verdade mora na API
   * (`apps/api/src/modules/patients/first-name-sex.ts`); aqui vai só o punhado de nomes das fixtures, o bastante
   * para a tela ter o que mostrar.
   */
  const MOCK_FEMALE = new Set(["ana", "maria", "mariana", "helena", "carla", "beatriz", "elisa", "gabriela"]);
  const MOCK_MALE = new Set(["joao", "jose", "bruno", "caio", "davi", "thiago", "heitor", "daniel", "gael"]);
  function sexPreview(): { preview: C.SexBackfillPreview; plan: { id: string; sex: "female" | "male" }[] } {
    const preview: C.SexBackfillPreview = {
      withoutSex: 0,
      fillable: 0,
      female: 0,
      male: 0,
      ambiguousName: 0,
      checkedAt: new Date().toISOString(),
    };
    const plan: { id: string; sex: "female" | "male" }[] = [];
    for (const p of db.people) {
      if (p.status !== "active" || !p.isPatient || p.sex) continue;
      preview.withoutSex += 1;
      const first = C.normalizePersonName(p.fullName).split(" ")[0] ?? "";
      const sex = MOCK_FEMALE.has(first) ? "female" : MOCK_MALE.has(first) ? "male" : null;
      if (!sex) {
        preview.ambiguousName += 1;
        continue;
      }
      preview.fillable += 1;
      preview[sex] += 1;
      plan.push({ id: p.id, sex });
    }
    return { preview, plan };
  }

  async function authorizeMotherLinks() {
    await authorize("patients.write");
    if (!session.networkPermissions.includes("admin.data.import")) fail("access.forbidden");
  }
  function view(p: Person): C.Patient {
    return C.PatientSchema.parse({
      ...p,
      ...list(p),
      cnsHint: p.cns ? C.maskCns(p.cns) : null,
      foreignDocument: p.foreignDocument
        ? {
            type: p.foreignDocument.type,
            country: p.foreignDocument.country,
            hint: C.maskForeignDocument(p.foreignDocument.number),
          }
        : null,
      guardians: activeLinks(p.id).map(linkView),
      endedGuardians: db.links.filter((l) => l.patientId === p.id && l.endedAt).map(linkView),
      dependents: db.links
        .filter((l) => l.guardianId === p.id && !l.endedAt)
        .map((l) => ({ ...l, dependent: ref(person(l.patientId)), legalEffective: effective(l) })),
      pendingIssues: pending(p),
      motherSuggestion: motherSuggestion(p),
    });
  }
  function usage() {
    return (db.usage[session.user.id] ??= {
      cpfLookups: [],
      searches: [],
      misses: [],
      views: [],
      reveals: [],
      recent: [],
    });
  }
  function limit(timestamps: number[], max: number, window: number) {
    const times = timestamps.filter((t) => t > Date.now() - window);
    if (times.length >= max)
      fail("patient.usage_limit_reached", {
        retryAfterSeconds: Math.max(1, Math.ceil(((times[0] ?? Date.now()) + window - Date.now()) / 1000)),
      });
  }
  function candidates(input: C.PatientDuplicateCheckRequest): C.PatientDuplicateCheckResult {
    let exact: C.PatientDuplicateCandidate | null = null;
    const possible: C.PatientDuplicateCandidate[] = [];
    for (const p of db.people) {
      if (p.id === input.excludeId) continue;
      let reason: C.DuplicateReason | undefined;
      if (input.cpf && input.cpf === p.cpf) reason = "cpf";
      else if (input.cns && input.cns === p.cns) reason = "cns";
      else if (sameDocument(input.foreignDocument, p.foreignDocument)) reason = "foreign_document";
      else if (p.inactivation?.reason !== "duplicate" && input.birthDate && input.birthDate === p.birthDate) {
        const name = C.normalizePersonName(input.fullName),
          other = C.normalizePersonName(p.fullName);
        if (name === other) reason = "name_and_birth_date";
        else if (
          input.motherName &&
          p.motherName &&
          C.normalizePersonName(String(input.motherName)) === C.normalizePersonName(p.motherName) &&
          name.split(" ").some((w) => w.length >= 3 && other.split(" ").includes(w))
        )
          reason = "birth_date_and_mother";
      }
      if (!reason) continue;
      const candidate = C.PatientDuplicateCandidateSchema.parse({ ...list(p), reason });
      if (["cpf", "cns", "foreign_document"].includes(reason)) exact ??= candidate;
      else possible.push(candidate);
    }
    return { exact, possible: possible.slice(0, 50) };
  }
  function exactCheck(input: C.PatientDuplicateCheckRequest, prefix = "") {
    const match = candidates(input).exact;
    if (match) {
      const code =
        match.reason === "cpf"
          ? "patient.cpf_duplicate"
          : match.reason === "cns"
            ? "patient.cns_duplicate"
            : "patient.foreign_document_duplicate";
      fail(code, {
        existingId: match.id,
        errors: [
          {
            path: prefix + (match.reason === "foreign_document" ? "foreignDocument.number" : match.reason),
            message: C.problemCodeInfo(code).message,
          },
        ],
      });
    }
  }
  function possibleCheck(inputs: C.PatientDuplicateCheckRequest[], acknowledged: string[] = []) {
    const found = new Map<string, C.PatientDuplicateCandidate>();
    for (const input of inputs)
      for (const p of candidates(input).possible) if (!acknowledged.includes(p.id)) found.set(p.id, p);
    if (found.size) fail("patient.possible_duplicate", { duplicates: [...found.values()].slice(0, 50) });
  }
  function fields(p: Person, prefix = "", sent?: Set<string>, legal = false) {
    const changed = (...keys: string[]) => !sent || keys.some((k) => sent.has(k));
    const invalid = (path: string, message: string) => fieldFail("validation_failed", prefix + path, message);
    if (changed("birthDate", "isPatient") && (p.isPatient || legal) && !p.birthDate)
      invalid("birthDate", "Informe a data de nascimento");
    if (changed("sex", "isPatient") && p.isPatient && !p.sex) invalid("sex", "Informe o sexo");
    if (changed("cpf", "cpfPending") && p.cpf && p.cpfPending)
      invalid("cpfPending", 'Desmarque "ainda sem CPF" ao informar o CPF');
    if (changed("cpfPending", "birthDate") && p.cpfPending && !minor(p))
      invalid("cpfPending", '"Ainda sem CPF" vale só para menor de idade');
    if (changed("phones", "birthDate") && !minor(p) && !p.phones.length)
      invalid("phones", "Informe ao menos um telefone com DDD");
    if (changed("birthDate") && p.birthDate && p.birthDate > today())
      invalid("birthDate", "A data de nascimento não pode ser futura");
    if (changed("cpf", "foreignDocument", "cpfPending") && !p.cpf && !p.foreignDocument && !p.cpfPending)
      invalid("cpf", "Informe o CPF ou o documento estrangeiro");
    if (changed("motherName", "motherUndeclared") && p.motherName && p.motherUndeclared)
      invalid("motherUndeclared", 'Desmarque "mãe não declarada" ao informar o nome da mãe');
  }
  function build(input: C.NewPersonInput) {
    const p = emptyPerson(input, unit.name);
    p.createdBy = actor;
    p.updatedBy = actor;
    return p;
  }
  // Grafo completo: impede também ciclos indiretos, além do vínculo recíproco.
  function reaches(from: string, to: string, seen = new Set<string>()): boolean {
    if (from === to) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return activeLinks(from).some((l) => reaches(l.guardianId, to, seen));
  }
  function validateLink(p: Person, g: C.GuardianInput, prefix: string) {
    const path = prefix + "guardianId";
    if (g.isLegal && !C.isLegalRelationshipValidFor(g.relationship, minor(p)))
      fieldFail("patient.guardian_invalid", prefix + "relationship");
    if (activeLinks(p.id).length >= C.PATIENT_GUARDIANS_MAX) fieldFail("patient.guardian_invalid", path);
    if (g.guardianId) {
      const guardian = db.people.find((v) => v.id === g.guardianId);
      if (!guardian) return fieldFail("patient.guardian_invalid", path);
      if (
        guardian.status !== "active" ||
        reaches(guardian.id, p.id) ||
        activeLinks(p.id).some((l) => l.guardianId === guardian.id)
      )
        fieldFail("patient.guardian_invalid", path);
      if (g.isLegal && !guardian.birthDate)
        fieldFail("patient.guardian_invalid", path, "Informe antes a data de nascimento deste responsável legal");
    }
  }
  function addLink(p: Person, input: C.GuardianInput): Link {
    let guardianId = input.guardianId;
    if (input.newGuardian) {
      const g = build(input.newGuardian);
      db.people.push(g);
      guardianId = g.id;
    }
    const link: Link = {
      id: crypto.randomUUID(),
      patientId: p.id,
      guardianId: guardianId!,
      relationship: input.relationship,
      isLegal: input.isLegal,
      isFinancial: input.isFinancial,
      createdAt: new Date().toISOString(),
      endedAt: null,
      endReason: null,
    };
    db.links.push(link);
    return link;
  }
  function prepareGuardians(
    p: Person,
    guardians: C.GuardianInput[],
    acknowledged: string[],
    main?: C.PatientDuplicateCheckRequest,
    checkPossibleMain = true,
    requireLegal = true,
  ) {
    guardians.forEach((g, i) => {
      if (g.newGuardian) fields(build(g.newGuardian), `guardians.${i}.newGuardian.`, undefined, g.isLegal);
    });
    if (main) exactCheck(main);
    guardians.forEach((g, i) => {
      if (g.newGuardian) exactCheck(g.newGuardian, `guardians.${i}.newGuardian.`);
    });
    const newLegal = guardians.some(
      (g) =>
        g.isLegal &&
        C.isLegalRelationshipValidFor(g.relationship, minor(p)) &&
        (g.newGuardian || db.people.some((v) => v.id === g.guardianId && v.status === "active")),
    );
    if (requireLegal && minor(p) && !hasLegal(p) && !newLegal) fieldFail("patient.guardian_required", "guardians");
    guardians.forEach((g, i) => validateLink(p, g, `guardians.${i}.`));
    if (guardians.length > 0 && activeLinks(p.id).length + guardians.length > 4)
      fieldFail("patient.guardian_invalid", "guardians");
    possibleCheck(
      [
        ...(main && checkPossibleMain ? [main] : []),
        ...guardians.flatMap((g) => (g.newGuardian ? [g.newGuardian] : [])),
      ],
      acknowledged,
    );
    // Segunda conferência após inserir cada novo responsável: cobre repetidos no mesmo corpo.
    return guardians.map((g, i) => {
      if (g.newGuardian) exactCheck(g.newGuardian, `guardians.${i}.newGuardian.`);
      validateLink(p, g, `guardians.${i}.`);
      return addLink(p, g);
    });
  }
  function ownedLink(id: string, linkId: string) {
    person(id);
    return db.links.find((l) => l.id === linkId && l.patientId === id) ?? fail("resource.not_found");
  }
  function protectMinor(p: Person, hadLegal: boolean) {
    if (hadLegal && p.status === "active" && minor(p) && !hasLegal(p)) fail("patient.last_legal_guardian");
  }
  const history = (id: string) =>
    db.events
      .filter((e) => e.patientId === id)
      .map((e) => e.event)
      .reverse();
  const controllers = () =>
    structuredClone(db.controllers).sort(
      (a, b) => a.corporateName.localeCompare(b.corporateName) || a.cnpj.localeCompare(b.cnpj),
    );
  const termView = (t: C.ConsentTerm): C.ConsentTerm => ({
    ...structuredClone(t),
    controllers:
      t.status === "draft"
        ? controllers()
        : structuredClone(t.controllers).sort(
            (a, b) => a.corporateName.localeCompare(b.corporateName) || a.cnpj.localeCompare(b.cnpj),
          ),
    controllersOutdated:
      t.status === "published" && db.controllers.some((c) => !t.controllers.some((saved) => saved.cnpj === c.cnpj)),
  });
  const latest = (id: string, purpose: C.ConsentPurpose) => history(id).find((e) => e.purpose === purpose);
  /** Molde do titular para as revogações gravadas pelo sistema numa finalidade sem registro (ADR-0043). */
  function selfEvent(purpose: C.ConsentPurpose): C.ConsentEvent {
    return {
      id: "",
      purpose,
      channels: [],
      term: null,
      givenBy: "self",
      givenByGuardian: null,
      method: "verbal_in_person",
      origin: "duplicate_merge",
      recordedBy: null,
      unitName: null,
      recordedAt: new Date().toISOString(),
    };
  }
  function consent(p: Person, input: C.ConsentRecordRequest, base = ""): C.ConsentEvent {
    const c = parse(C.ConsentRecordRequestSchema, input);
    const previous = latest(p.id, c.purpose);
    const total = c.channels.length === 0;
    const partial =
      !total &&
      !!previous &&
      c.channels.every((ch) => previous.channels.includes(ch)) &&
      c.givenBy === previous.givenBy &&
      (c.givenByGuardianId ?? null) === (previous.givenByGuardian?.id ?? null);
    if (!total && !partial && p.status === "inactive") fail("patient.inactive");
    const term = !total && c.termId ? db.terms.find((t) => t.id === c.termId) : undefined;
    if (
      !total &&
      (partial ? c.termId !== previous?.term?.id : !term || term.status !== "published" || term.purpose !== c.purpose)
    )
      fieldFail("consent.term_invalid", `${base}termId`);
    if (!total && !partial && c.givenBy === "self" && !p.birthDate)
      fieldFail(
        "validation_failed",
        `${base}givenBy`,
        "Informe a data de nascimento no cadastro antes de registrar a autorização do próprio titular",
      );
    const cnpj = unit.legalEntityCnpj;
    if (!total && !partial && (!cnpj || !term?.controllers.some((controller) => controller.cnpj === cnpj)))
      fieldFail(
        "consent.term_invalid",
        `${base}termId`,
        "Esta versão do termo não nomeia o CNPJ desta unidade. Publique uma nova versão em Configurações",
      );
    const legal = activeLinks(p.id).some((l) => l.guardianId === c.givenByGuardianId && effective(l));
    const knownGuardian = db.links.some((l) => l.patientId === p.id && l.guardianId === c.givenByGuardianId);
    if (
      (total && c.givenBy === "guardian" && !knownGuardian) ||
      (!total && !partial && ((c.givenBy === "guardian" && !legal) || (minor(p) && c.givenBy === "self")))
    )
      fieldFail("consent.guardian_required", `${base}${base ? "givenByGuardianIndex" : "givenByGuardianId"}`);
    const giver = c.givenByGuardianId ? db.people.find((g) => g.id === c.givenByGuardianId) : undefined;
    const event: C.ConsentEvent = {
      id: crypto.randomUUID(),
      purpose: c.purpose,
      channels: C.CONSENT_CHANNELS.filter((channel) => c.channels.includes(channel)),
      term: term ? { id: term.id, version: term.version } : null,
      givenBy: c.givenBy,
      givenByGuardian: giver ? { id: giver.id, displayName: giver.socialName || giver.fullName } : null,
      method: c.method,
      origin: "recorded",
      recordedBy: actor,
      unitName: unit.name,
      recordedAt: new Date().toISOString(),
    };
    db.events.push({ patientId: p.id, event });
    return structuredClone(event);
  }
  return {
    async search(input) {
      await authorize("patients.read");
      const q = parse(C.PatientSearchRequestSchema, input),
        u = usage();
      const kind = q.foreignDocument ? null : C.classifyPatientQuery(q.query!);
      limit(u.searches, patientMockControls.limits.searchesPerHour, hour);
      if (kind?.kind !== "name") limit(u.misses, patientMockControls.limits.missesPerDay, day);
      u.searches.push(Date.now());
      const items = db.people
        .filter((p) => {
          if ((!q.includeInactive && p.status === "inactive") || (q.birthDate && p.birthDate !== q.birthDate))
            return false;
          if (q.foreignDocument) return sameDocument(q.foreignDocument, p.foreignDocument);
          switch (kind?.kind) {
            case "name": {
              const name = C.normalizePersonName(`${p.fullName} ${p.socialName ?? ""}`);
              return kind.terms.every((w) => name.includes(w));
            }
            case "cpf_or_phone":
              return p.cpf === kind.cpf || p.phones.some((ph) => ph.number === kind.phone);
            case "cns":
              return p.cns === kind.cns;
            case "phone":
              return p.phones.some((ph) => C.onlyDigits(ph.number) === C.onlyDigits(kind.phone));
            default:
              return false;
          }
        })
        .map(list);
      if (!items.length && kind?.kind !== "name") u.misses.push(Date.now());
      const prefix = kind?.kind === "name" ? kind.terms.join(" ") : "";
      items.sort(
        (a, b) =>
          Number(C.normalizePersonName(b.displayName).startsWith(prefix)) -
            Number(C.normalizePersonName(a.displayName).startsWith(prefix)) ||
          a.displayName.localeCompare(b.displayName, "pt-BR"),
      );
      return { items: items.slice(0, 50), truncated: items.length > 50 };
    },
    async recent() {
      await authorize("patients.read");
      return { items: usage().recent.map((id) => list(person(id))) };
    },
    async list(input) {
      // ADR-0036: como a API, a permissão primeiro, depois a query, a unidade e o limite de buscas.
      await authorize("patients.list");
      const q = parse(C.PatientListQuerySchema, input);
      const unitName = q.registeredUnitId
        ? (
            session.units.find((u) => u.id === q.registeredUnitId) ??
            fieldFail("validation_failed", "registeredUnitId", "Unidade não encontrada")
          ).name
        : null;
      const u = usage();
      limit(u.searches, patientMockControls.limits.searchesPerHour, hour);
      u.searches.push(Date.now());
      const key = (p: Person) => C.normalizePersonName(p.socialName || p.fullName);
      const found = db.people
        .filter(
          (p) =>
            (q.status === "all" || p.status === q.status) &&
            (unitName === null || p.registeredUnitName === unitName) &&
            (!q.initial || key(p).startsWith(q.initial.toLowerCase())),
        )
        .sort((a, b) => (key(a) === key(b) ? (a.id < b.id ? -1 : 1) : key(a) < key(b) ? -1 : 1));
      const start = (q.page - 1) * q.pageSize;
      return {
        items: found.slice(start, start + q.pageSize).map((p) => list(p)),
        total: found.length,
        page: q.page,
        pageSize: q.pageSize,
      };
    },
    async directory(input) {
      // ADR-0073: a lista com a busca junto, com as regras da API (permissão, termo, unidade, limite e ordem).
      await authorize("patients.read");
      const q = parse(C.PatientDirectoryRequestSchema, input);
      const full = session.permissions.includes("patients.list");
      const term = q.query ? C.classifyPatientQuery(q.query) : null;
      if (!term && !full) fieldFail("validation_failed", "query", C.PATIENT_QUERY_HINT);
      if (!full && q.page > 1)
        fieldFail("validation_failed", "page", "A busca não tem página seguinte. Refine o termo.");
      const unitName = q.registeredUnitId
        ? (
            session.units.find((u) => u.id === q.registeredUnitId) ??
            fieldFail("validation_failed", "registeredUnitId", "Unidade não encontrada")
          ).name
        : null;
      const u = usage();
      const byIdentifier = term !== null && term.kind !== "name";
      limit(u.searches, patientMockControls.limits.searchesPerHour, hour);
      if (byIdentifier) limit(u.misses, patientMockControls.limits.missesPerDay, day);
      u.searches.push(Date.now());
      const key = (p: Person) => C.normalizePersonName(p.socialName || p.fullName);
      const matches = (p: Person) => {
        switch (term?.kind) {
          case "name": {
            const name = C.normalizePersonName(`${p.fullName} ${p.socialName ?? ""}`);
            return term.terms.every((w) => name.includes(w));
          }
          case "cpf_or_phone":
            return p.cpf === term.cpf || p.phones.some((ph) => ph.number === term.phone);
          case "cns":
            return p.cns === term.cns;
          case "phone":
            return p.phones.some((ph) => ph.number === term.phone);
          default:
            return false;
        }
      };
      const through = (p: Person): C.PatientGuardianMatch | null => {
        const link = activeLinks(p.id)
          .filter((l) => matches(person(l.guardianId)))
          .sort((a, b) => Number(b.isLegal) - Number(a.isLegal))[0];
        if (link) {
          const guardian = person(link.guardianId);
          return {
            source: "guardian",
            displayName: guardian.socialName || guardian.fullName,
            relationship: link.relationship,
            isLegal: link.isLegal,
          };
        }
        const mother = p.motherName && p.birthDate && minor(p) ? C.normalizePersonName(p.motherName) : null;
        return mother && term?.kind === "name" && term.terms.every((w) => mother.includes(w))
          ? { source: "mother_on_record", displayName: p.motherName! }
          : null;
      };
      const prefix = term?.kind === "name" ? term.terms.join(" ") : null;
      const starts = (p: Person) => prefix !== null && key(p).startsWith(prefix);
      const found = db.people
        .filter(
          (p) =>
            (q.status === "all" || p.status === q.status) &&
            (unitName === null || p.registeredUnitName === unitName) &&
            (!q.initial || key(p).startsWith(q.initial.toLowerCase())),
        )
        .map((p) => {
          const own = !term || matches(p);
          return { p, own, match: own ? null : through(p) };
        })
        .filter(({ own, match }) => own || match)
        .sort(
          (a, b) =>
            Number(b.own) - Number(a.own) ||
            Number(starts(b.p)) - Number(starts(a.p)) ||
            (key(a.p) === key(b.p) ? (a.p.id < b.p.id ? -1 : 1) : key(a.p) < key(b.p) ? -1 : 1),
        );
      if (byIdentifier && !found.length) u.misses.push(Date.now());
      const start = (q.page - 1) * q.pageSize;
      const page = found.slice(start, start + (full ? q.pageSize : 50));
      const truncated = !full && found.length > page.length;
      return {
        items: page.map(({ p, match }) => ({
          ...list(p),
          pendingIssues: pending(p),
          pendingIssuesChecked: p.status === "active" || !minor(p),
          guardianMatch: match,
        })),
        total: truncated ? page.length : found.length,
        page: q.page,
        pageSize: q.pageSize,
        truncated,
      };
    },
    async duplicateCheck(input) {
      await authorize("patients.write");
      return candidates(parse(C.PatientDuplicateCheckRequestSchema, input));
    },
    async cpfLookup(input) {
      await authorize("patients.write");
      // (ADR-0046) Só o CPF importa: a data de nascimento, se vier, é validada e ignorada, como na API.
      const { cpf } = parse(C.PatientCpfLookupRequestSchema, input);
      const u = usage();
      u.cpfLookups = u.cpfLookups.filter((at) => at > Date.now() - day);
      limit(u.cpfLookups, patientMockControls.limits.cpfLookupsPerHour, hour);
      limit(u.cpfLookups, patientMockControls.limits.cpfLookupsPerDay, day);
      u.cpfLookups.push(Date.now());
      if (cpf.startsWith("999")) fail("patient.cpf_lookup_unavailable");
      const matched = !cpf.startsWith("000");
      const firstNames = ["Ana", "Bruno", "Carla", "Daniel", "Elisa", "Fábio", "Gabriela", "Heitor"];
      const lastNames = ["Teste Simulado", "Fictício da Silva", "Exemplo Souza", "Demonstração Lima"];
      const sum = [...cpf].reduce((total, digit) => total + Number(digit), 0);
      // A mesma data fictícia da API: ano 1950 a 2009, mês 1 a 12 e dia 1 a 28, fixos para o mesmo CPF.
      const pad = (n: number) => String(n).padStart(2, "0");
      const birthDate = `${String(1950 + (Number(cpf.slice(2, 5)) % 60))}-${pad(1 + (Number(cpf.slice(5, 7)) % 12))}-${pad(1 + (Number(cpf.slice(7, 9)) % 28))}`;
      // (ADR-0047 e ADR-0048) Os mesmos contatos fictícios da API: a mãe, o telefone (82) 3333-XXXX, o WhatsApp
      // (82) 99999-XXXX, o e-mail pessoa.XXXX@exemplo.test (os 4 últimos dígitos do CPF) e um endereço em Maceió. O CPF
      // iniciado em 001 vem sem os contatos. O sexo acompanha o primeiro nome (Ana, Bruno, Carla… alternam).
      const contacts = matched && !cpf.startsWith("001");
      const motherNames = ["Marta", "Helena", "Rosa", "Lúcia"];
      const last4 = cpf.slice(7, 11);
      return C.PatientCpfLookupResultSchema.parse({
        matched,
        fullName: matched
          ? `${firstNames[sum % firstNames.length]} ${lastNames[Math.floor(sum / 8) % lastNames.length]}`
          : null,
        socialName: null,
        birthDate: matched ? birthDate : null,
        situation: null,
        sex: matched ? ((sum % firstNames.length) % 2 === 0 ? "female" : "male") : null,
        motherName: contacts
          ? `${motherNames[sum % motherNames.length]} ${lastNames[(sum + 1) % lastNames.length]}`
          : null,
        phones: contacts
          ? [
              { number: `+55823333${last4}`, whatsapp: false },
              { number: `+558299999${last4}`, whatsapp: true },
            ]
          : [],
        email: contacts ? `pessoa.${last4}@exemplo.test` : null,
        address: contacts
          ? {
              postalCode: "57000000",
              street: "Rua Fictícia do Teste",
              number: String(1 + (Number(cpf.slice(0, 3)) % 500)),
              complement: null,
              district: "Bairro Simulado",
              city: "Maceió",
              uf: "AL",
            }
          : null,
        source: "simulated",
      });
    },
    async get(id) {
      await authorize("patients.read");
      const p = person(id),
        u = usage();
      u.views = u.views.filter((v) => v.at > Date.now() - day);
      if (!u.views.some((v) => v.id === id)) {
        limit(
          u.views.map((v) => v.at),
          patientMockControls.limits.viewsPerDay,
          day,
        );
        u.views.push({ id, at: Date.now() });
      }
      u.recent = [id, ...u.recent.filter((i) => i !== id)].slice(0, 20);
      return view(p);
    },
    async create(input) {
      await authorize("patients.write");
      const v = parse(C.PatientCreateRequestSchema, input);
      return transaction(() => {
        const p = build(v);
        fields(p);
        db.people.push(p);
        const links = prepareGuardians(p, v.guardians, v.acknowledgedDuplicateIds, { ...v, excludeId: p.id });
        v.initialConsents.forEach((c, i) =>
          consent(
            p,
            {
              ...c,
              givenByGuardianId: c.givenBy === "guardian" ? links[c.givenByGuardianIndex!]!.guardianId : undefined,
            },
            `initialConsents.${i}.`,
          ),
        );
        return view(p);
      });
    },
    async update(id, input) {
      await authorize("patients.write");
      const v = parse(C.PatientUpdateRequestSchema, input);
      return transaction(() => {
        const p = person(id);
        version(p, v.version);
        active(p);
        const { guardians, acknowledgedDuplicateIds, ...changes } = v;
        if (!Object.keys(changes).some((key) => key !== "version") && !guardians?.length)
          fieldFail("validation_failed", "", "Nenhuma alteração para salvar");
        if (v.birthDate === null && hasLegal(p))
          fieldFail(
            "validation_failed",
            "birthDate",
            "Não é possível apagar a data de nascimento de quem tem responsável legal ativo",
          );
        const merged = {
          ...p,
          ...changes,
          address:
            changes.address === undefined
              ? p.address
              : changes.address
                ? emptyPerson({ fullName: p.fullName, address: changes.address }).address
                : null,
        } as Person;
        if (v.cpf) merged.cpfPending = false;
        fields(
          merged,
          "",
          new Set(Object.keys(changes)),
          db.links.some((l) => l.guardianId === id && effective(l)),
        );
        Object.assign(p, merged);
        prepareGuardians(
          p,
          guardians ?? [],
          acknowledgedDuplicateIds ?? [],
          { ...p, excludeId: id },
          false,
          v.birthDate !== undefined,
        );
        touch(p);
        return view(p);
      });
    },
    async revealIdentifiers(id) {
      await authorize("patients.identifiers.reveal");
      const p = person(id),
        u = usage();
      limit(u.reveals, patientMockControls.limits.revealsPerHour, hour);
      limit(u.reveals, patientMockControls.limits.revealsPerDay, day);
      u.reveals.push(Date.now());
      return structuredClone({ cpf: p.cpf, cns: p.cns, foreignDocument: p.foreignDocument });
    },
    async linkGuardian(id, input) {
      await authorize("patients.write");
      const v = parse(C.GuardianLinkRequestSchema, input);
      return transaction(() => {
        const p = person(id);
        active(p);
        if (v.newGuardian) {
          fields(build(v.newGuardian), "newGuardian.", undefined, v.isLegal);
          exactCheck(v.newGuardian, "newGuardian.");
        }
        validateLink(p, v, "");
        if (v.newGuardian) possibleCheck([v.newGuardian], v.acknowledgedDuplicateIds);
        const l = addLink(p, v);
        touch(p);
        return linkView(l);
      });
    },
    async updateGuardian(id, linkId, input) {
      await authorize("patients.write");
      const v = parse(C.GuardianLinkUpdateRequestSchema, input);
      return transaction(() => {
        const p = person(id),
          l = ownedLink(id, linkId);
        active(p);
        if (l.endedAt) fail("patient.guardian_invalid");
        const hadLegal = hasLegal(p);
        Object.assign(l, v);
        if (!l.isLegal && !l.isFinancial)
          fieldFail("validation_failed", "isLegal", "Marque responsável legal, financeiro ou os dois");
        if (l.isLegal && !C.isLegalRelationshipValidFor(l.relationship, minor(p)))
          fieldFail("patient.guardian_invalid", "relationship");
        if (l.isLegal && !person(l.guardianId).birthDate)
          fieldFail(
            "patient.guardian_invalid",
            "guardianId",
            "Informe antes a data de nascimento deste responsável legal",
          );
        protectMinor(p, hadLegal);
        touch(p);
        return linkView(l);
      });
    },
    async endGuardian(id, linkId, input) {
      await authorize("patients.write");
      const v = parse(C.GuardianLinkEndRequestSchema, input);
      return transaction(() => {
        const p = person(id),
          l = ownedLink(id, linkId);
        active(p);
        if (l.endedAt) fail("patient.guardian_invalid");
        const hadLegal = hasLegal(p);
        l.endedAt = new Date().toISOString();
        l.endReason = v.reason;
        protectMinor(p, hadLegal);
        touch(p);
        return linkView(l);
      });
    },
    async inactivate(id, input) {
      await authorize("patients.write");
      const v = parse(C.PatientInactivateRequestSchema, input);
      return transaction(() => {
        const p = person(id);
        version(p, v.version);
        active(p);
        const legalBefore = new Set(db.people.filter(hasLegal).map((person) => person.id));
        if (v.reason === "duplicate") {
          const target = db.people.find((t) => t.id === v.duplicateOfId);
          if (
            !target ||
            target.id === id ||
            target.status !== "active" ||
            reaches(id, target.id) ||
            reaches(target.id, id)
          )
            fail("patient.invalid_duplicate_target");
          for (const key of ["cpf", "cns", "foreignDocument"] as const) {
            if (!target[key] && p[key]) {
              Object.assign(target, { [key]: p[key] });
              Object.assign(p, { [key]: null });
            }
          }
          if (target.cpf) target.cpfPending = false;
          for (const l of db.links.filter((l) => !l.endedAt && (l.patientId === id || l.guardianId === id))) {
            const childId = l.patientId === id ? target.id : l.patientId,
              guardianId = l.guardianId === id ? target.id : l.guardianId;
            const existing = activeLinks(childId).find((other) => other.id !== l.id && other.guardianId === guardianId);
            if (existing) {
              existing.isLegal ||= l.isLegal;
              existing.isFinancial ||= l.isFinancial;
              l.endedAt = new Date().toISOString();
              l.endReason = "Unificação de cadastro duplicado";
            } else {
              l.patientId = childId;
              l.guardianId = guardianId;
            }
          }
          // ADR-0043: o cadastro sem registro vale por todos os canais; o correto fica com os comuns.
          for (const purpose of C.CONSENT_PURPOSES) {
            const a = latest(id, purpose),
              b = latest(target.id, purpose);
            if (!a) continue;
            const current = b?.channels ?? [...C.CONSENT_CHANNELS];
            const channels = current.filter((ch) => a.channels.includes(ch));
            if (channels.length === current.length) continue;
            const template = b ?? (channels.length > 0 ? a : selfEvent(purpose));
            const giver =
              template.givenByGuardian?.id === target.id
                ? { givenBy: "self" as const, givenByGuardian: null }
                : { givenBy: template.givenBy, givenByGuardian: template.givenByGuardian };
            db.events.push({
              patientId: target.id,
              event: {
                ...structuredClone(template),
                ...giver,
                id: crypto.randomUUID(),
                purpose,
                channels,
                term: channels.length > 0 ? template.term : null,
                origin: "duplicate_merge",
                recordedBy: actor,
                unitName: unit.name,
                recordedAt: new Date().toISOString(),
              },
            });
          }
          touch(target);
        }
        p.status = "inactive";
        if (v.reason !== "deceased")
          for (const dependent of db.people) protectMinor(dependent, legalBefore.has(dependent.id));
        p.inactivation = {
          reason: v.reason,
          note: v.note ?? null,
          deceasedOn: v.deceasedOn ?? null,
          duplicateOfId: v.duplicateOfId ?? null,
          inactivatedAt: new Date().toISOString(),
          inactivatedBy: actor,
        };
        touch(p);
        return view(p);
      });
    },
    async reactivate(id, input) {
      await authorize("patients.write");
      const v = parse(C.PatientReactivateRequestSchema, input),
        p = person(id);
      version(p, v.version);
      if (p.status === "active") fieldFail("validation_failed", "", "O cadastro já está ativo");
      if (
        ["deceased", "duplicate"].includes(p.inactivation?.reason ?? "") &&
        !session.networkPermissions.includes("patients.write")
      )
        fail("access.forbidden");
      if (p.inactivation?.reason === "duplicate") {
        // ADR-0043: revoga também as finalidades que valiam só pelo cadastro.
        for (const purpose of C.CONSENT_PURPOSES) {
          const previous = latest(p.id, purpose) ?? selfEvent(purpose);
          if (previous.id && !previous.channels.length) continue;
          db.events.push({
            patientId: p.id,
            event: {
              ...structuredClone(previous),
              origin: "duplicate_merge",
              id: crypto.randomUUID(),
              channels: [],
              term: null,
              recordedAt: new Date().toISOString(),
              recordedBy: actor,
              unitName: unit.name,
            },
          });
        }
      }
      p.status = "active";
      p.inactivation = null;
      touch(p);
      return view(p);
    },
    async recordConsent(id, input) {
      await authorize("patients.write");
      const v = parse(C.ConsentRecordRequestSchema, input);
      return transaction(() => consent(person(id), v));
    },
    async consents(id) {
      await authorize("patients.read");
      const p = person(id);
      return {
        history: structuredClone(history(id)),
        current: C.CONSENT_PURPOSES.flatMap((purpose) =>
          C.CONSENT_CHANNELS.map((channel) => {
            // ADR-0043: o cadastro autoriza todos os canais; o registro vazio (pediu para não receber) tira
            // tudo, e o registro com canais de quem ainda vale limita. Sem ele, vale o cadastro.
            const event = latest(id, purpose);
            const contacts = minor(p)
              ? [
                  p,
                  ...activeLinks(id)
                    .filter((l) => effective(l))
                    .map((l) => person(l.guardianId)),
                ]
              : [p];
            const contact = contacts.some((c) =>
              channel === "email" ? !!c.email : c.phones.some((ph) => channel !== "whatsapp" || ph.whatsapp),
            );
            const giverValid =
              !event || event.givenBy === "self"
                ? !minor(p)
                : activeLinks(id).some((l) => l.guardianId === event.givenByGuardian?.id && effective(l));
            const applies = !!event && (event.channels.length === 0 || giverValid);
            const authorized = applies ? event.channels.includes(channel) : true;
            const blockedBy: C.ContactBlockReason | null =
              p.status === "inactive" ? "inactive" : !authorized ? "not_authorized" : !contact ? "no_contact" : null;
            return {
              purpose,
              channel,
              authorized,
              canContact: !blockedBy,
              blockedBy,
              since: event?.recordedAt ?? null,
            };
          }),
        ),
      };
    },
    async consentTerms() {
      await authorize("patients.read");
      return {
        items: structuredClone(
          db.terms
            .filter(
              (t) => t.status === "published" || (network && session.permissions.includes("admin.settings.manage")),
            )
            .map(termView)
            .sort((a, b) => a.purpose.localeCompare(b.purpose) || b.version - a.version),
        ),
      };
    },
    async draftConsentTerm(input) {
      await authorize("admin.settings.manage");
      const v = parse(C.ConsentTermDraftRequestSchema, input);
      if (!network) fail("access.forbidden");
      const term: C.ConsentTerm = {
        ...v,
        id: crypto.randomUUID(),
        version: Math.max(0, ...db.terms.filter((t) => t.purpose === v.purpose).map((t) => t.version)) + 1,
        status: "draft",
        controllers: controllers(),
        controllersOutdated: false,
        createdAt: new Date().toISOString(),
        publishedAt: null,
        publishedBy: null,
      };
      db.terms.push(term);
      return structuredClone(term);
    },
    async publishConsentTerm(id) {
      await authorize("admin.settings.manage");
      if (!network) fail("access.forbidden");
      const term = db.terms.find((t) => t.id === id) ?? fail("resource.not_found");
      if (term.status === "published") return termView(term);
      term.controllers = controllers();
      term.controllersOutdated = false;
      term.status = "published";
      term.publishedAt = new Date().toISOString();
      term.publishedBy = actor;
      return structuredClone(term);
    },

    // --- (ADR-0040) As mães já cadastradas como responsáveis ---
    async motherLinksPreview() {
      await authorizeMotherLinks();
      return motherPreview().preview;
    },
    async applyMotherLinks(input, key) {
      await authorizeMotherLinks();
      const v = parse(C.MotherLinkApplyRequestSchema, input);
      if (key !== undefined && !/^[!-~]{8,255}$/.test(key))
        fieldFail("validation_failed", "Idempotency-Key", "Chave inválida");
      return transaction(() => {
        const { plan } = motherPreview();
        if (plan.length !== v.expectedLinkable) fail("patient.mother_links_changed");
        for (const { childId, motherId } of plan.slice(0, C.MOTHER_LINKS_PER_REQUEST)) {
          addLink(person(childId), {
            guardianId: motherId,
            relationship: "mother",
            isLegal: true,
            isFinancial: true,
          } as C.GuardianInput);
          touch(person(childId));
        }
        const linked = Math.min(plan.length, C.MOTHER_LINKS_PER_REQUEST);
        return C.MotherLinkResultSchema.parse({ linked, skipped: 0, preview: motherPreview().preview });
      });
    },

    // --- (ADR-0069) O sexo pelo primeiro nome ---
    async sexBackfillPreview() {
      await authorizeMotherLinks();
      return sexPreview().preview;
    },
    async applySexBackfill(input, key) {
      await authorizeMotherLinks();
      const v = parse(C.SexBackfillApplyRequestSchema, input);
      if (key !== undefined && !/^[!-~]{8,255}$/.test(key))
        fieldFail("validation_failed", "Idempotency-Key", "Chave inválida");
      return transaction(() => {
        const { plan } = sexPreview();
        if (plan.length !== v.expectedFillable) fail("patient.sex_backfill_changed");
        for (const { id, sex } of plan.slice(0, C.SEX_BACKFILL_PER_REQUEST)) {
          const p = person(id);
          p.sex = sex;
          touch(p);
        }
        const filled = Math.min(plan.length, C.SEX_BACKFILL_PER_REQUEST);
        return C.SexBackfillResultSchema.parse({ filled, skipped: 0, preview: sexPreview().preview });
      });
    },
  };
}
