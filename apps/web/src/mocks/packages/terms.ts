// (ADR-0065) A contratação e o termo do pacote na API fictícia. A montagem, as pendências e quem assina são as mesmas
// funções da API (`@sl/contracts`); aqui só muda de onde vêm os dados. Nenhum convite sai daqui: o provedor é simulado.
import * as C from "@sl/contracts";
import type { PackageTermData } from "@/features/packages/term-data";
import { getPatientStore, type Person } from "@/mocks/patients/store";
import { getMockSession } from "@/mocks/session";
import {
  atomic,
  authorize,
  cents,
  clone,
  day,
  fail,
  find,
  getCommerceStore,
  id,
  now,
  parse,
  stamp,
  unit,
  type CommerceStore,
  type StoredSale,
} from "@/mocks/commerce/store";

/** O provedor fictício desta execução e a gravação das assinaturas, como o provedor faria. */
export const packageTermControls = { signature: "simulated" as C.PackageTermView["signature"] };

export type StoredTermDocument = {
  id: string;
  saleItemId: string;
  status: C.PackageTermDocumentStatus;
  sent: C.PersonStamp;
  signedAt: string | null;
  cancelled: C.PackageTermDocument["cancelled"];
  signers: C.PackageTermSigner[];
  document: C.PackageTermContent;
  screen: C.PackageTermContent;
  sha256: string;
  review: Record<string, string>;
};
export type StoredTermSettings = {
  representative: { userId: string; name: string; role: string; email: string } | null;
  contactPhone: string | null;
  contactEmail: string | null;
  version: number;
};
const NONE: C.PackagePartiesInput = {
  contractorPersonId: null,
  legalRepresentativePersonId: null,
  debtAssumedByPersonId: null,
};
const LIVE: C.PackageTermDocumentStatus[] = ["sent", "signed"];

/** Resumo só para os testes (não é criptográfico): 64 dígitos em hexadecimal, como o SHA-256 da API. */
export function fakeDigest(text: string) {
  let out = "";
  for (let seed = 0; seed < 8; seed++) {
    let hash = 0x811c9dc5 ^ seed;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    out += (hash >>> 0).toString(16).padStart(8, "0");
  }
  return out;
}

const nameOf = (p: Person) => p.socialName ?? p.fullName;
/** O cadastro que vale hoje: o unificado, quando o escolhido virou duplicado. */
function currentPerson(s: C.SessionContext, personId: string): Person | undefined {
  const { people } = getPatientStore(s.tenant.id);
  let row = people.find((p) => p.id === personId);
  const seen = new Set<string>();
  while (row?.inactivation?.reason === "duplicate" && row.inactivation.duplicateOfId && !seen.has(row.id)) {
    seen.add(row.id);
    const next = row.inactivation.duplicateOfId;
    row = people.find((p) => p.id === next);
  }
  return row;
}
function partyPerson(p: Person, today: string): C.PartyPerson {
  const cpf = p.cpf ? C.onlyDigits(p.cpf) : null;
  const whatsapp = p.phones.find((phone) => phone.whatsapp)?.number;
  return {
    id: p.id,
    documentName: p.socialName ? `${p.socialName} (nome civil: ${p.fullName})` : p.fullName,
    displayName: nameOf(p),
    birthDate: p.birthDate,
    isMinor: !!p.birthDate && C.isMinorOn(p.birthDate, today),
    active: p.status === "active",
    document: cpf
      ? { open: C.formatCpf(cpf), masked: C.maskCpf(cpf) }
      : p.foreignDocument
        ? {
            open: `${p.foreignDocument.number} (${p.foreignDocument.country})`,
            masked: C.maskForeignDocument(p.foreignDocument.number),
          }
        : null,
    contact: whatsapp
      ? { channel: "whatsapp", value: whatsapp, hint: C.maskPhone(whatsapp) }
      : p.email
        ? { channel: "email", value: p.email, hint: C.maskEmail(p.email) }
        : null,
  };
}
function peopleOf(s: C.SessionContext, ids: (string | null | undefined)[], today: string) {
  const out = new Map<string, C.PartyPerson>();
  for (const key of ids) {
    const row = key ? currentPerson(s, key) : undefined;
    if (key && row) out.set(key, partyPerson(row, today));
  }
  return out;
}
function legalLinks(s: C.SessionContext, beneficiary: C.PartyPerson) {
  return new Map(
    getPatientStore(s.tenant.id)
      .links.filter(
        (l) =>
          l.patientId === beneficiary.id &&
          !l.endedAt &&
          l.isLegal &&
          currentPerson(s, l.guardianId)?.status === "active" &&
          C.isLegalRelationshipValidFor(l.relationship, beneficiary.isMinor),
      )
      .map((l) => [l.guardianId, l.relationship]),
  );
}
const idsOf = (p?: C.PackageParties): C.PackagePartiesInput =>
  p
    ? {
        contractorPersonId: p.contractor?.personId ?? null,
        legalRepresentativePersonId: p.legalRepresentative?.personId ?? null,
        debtAssumedByPersonId: p.debtAssumedBy?.personId ?? null,
      }
    : NONE;
const same = (a: C.PackagePartiesInput, b: C.PackagePartiesInput) =>
  (Object.keys(NONE) as (keyof typeof NONE)[]).every((k) => a[k] === b[k]);

function assertParties(
  s: C.SessionContext,
  input: C.PackagePartiesInput,
  beneficiaryId: string,
  today: string,
  base: string,
) {
  const chosen = C.normalizePackageParties(input);
  const people = peopleOf(s, [beneficiaryId, ...Object.values(chosen)], today);
  const adult = (key: string | null, field: string, who: string) => {
    if (!key) return;
    const p = people.get(key);
    if (!p?.active) fail("validation_failed", base + field, `Escolha ${who} com cadastro ativo`);
    if (p.isMinor) fail("validation_failed", base + field, `Escolha ${who} maior de idade`);
  };
  adult(chosen.contractorPersonId, "contractorPersonId", "um contratante");
  adult(chosen.debtAssumedByPersonId, "debtAssumedByPersonId", "um responsável financeiro");
  if (chosen.legalRepresentativePersonId) {
    const representative = people.get(chosen.legalRepresentativePersonId);
    if (!representative || !legalLinks(s, people.get(beneficiaryId)!).has(representative.id))
      fail(
        "validation_failed",
        base + "legalRepresentativePersonId",
        "Escolha um representante com vínculo legal que vale hoje para este beneficiário",
      );
  }
  return chosen;
}
function withNames(s: C.SessionContext, ids: C.PackagePartiesInput, version: number): C.PackageParties {
  const ref = (key: string | null) => {
    const row = key ? currentPerson(s, key) : undefined;
    return key && row ? { personId: key, name: nameOf(row) } : null;
  };
  return {
    contractor: ref(ids.contractorPersonId),
    legalRepresentative: ref(ids.legalRepresentativePersonId),
    debtAssumedBy: ref(ids.debtAssumedByPersonId),
    version,
  };
}
/** Os nomes de hoje, como a visão da venda da API. */
export function freshParties(s: C.SessionContext, item: C.SaleItem): C.SaleItem {
  const parties = item.package?.parties;
  if (!item.package || !parties) return item;
  return { ...item, package: { ...item.package, parties: withNames(s, idsOf(parties), parties.version) } };
}

/** O rascunho é regravado inteiro: sem `parties` no pedido, ficam as do mesmo pacote e beneficiário. */
/** O pacote cancelado por inteiro derruba os convites que ainda esperavam assinatura. */
export function cancelSentTerms(db: CommerceStore, s: C.SessionContext, sale: StoredSale) {
  for (const item of sale.items) {
    if (!item.package || item.cancelledQuantity < item.quantity) continue;
    for (const document of db.packageTermDocuments) {
      if (document.saleItemId !== item.id || document.status !== "sent") continue;
      document.status = "cancelled";
      document.cancelled = { ...stamp(s), reason: "O pacote foi cancelado na venda" };
      delete item.package.term;
    }
  }
}
export function draftParties(
  db: CommerceStore,
  s: C.SessionContext,
  unitId: string,
  previous: C.SaleItem[],
  input: C.SaleItemRequest[],
  items: C.SaleItem[],
) {
  const pool = previous.filter((i) => i.package?.parties);
  items.forEach((item, index) => {
    if (!item.package || !item.beneficiary) return;
    const at = pool.findIndex(
      (i) => i.itemId === item.itemId && i.beneficiary?.personId === item.beneficiary!.personId,
    );
    const kept = at >= 0 ? pool.splice(at, 1)[0]! : null;
    const asked = input[index]!.parties;
    const wanted = asked ? C.normalizePackageParties({ ...NONE, ...asked }) : NONE;
    if (kept && (asked === undefined || same(wanted, idsOf(kept.package!.parties)))) {
      item.package.parties = kept.package!.parties;
      db.packageReviews[item.id] = db.packageReviews[kept.id] ?? {};
      return;
    }
    if (same(wanted, NONE)) return;
    const today = day(s, unitId);
    const chosen = assertParties(s, wanted, item.beneficiary.personId, today, `items.${index}.parties.`);
    item.package.parties = withNames(s, chosen, (kept?.package?.parties?.version ?? 0) + 1);
    db.packageReviews[item.id] = reviewOf(s, chosen, item.beneficiary.personId, today);
  });
}
const reviewOf = (s: C.SessionContext, parties: C.PackagePartiesInput, beneficiaryPersonId: string, today: string) =>
  C.reviewValues({
    parties,
    beneficiaryPersonId,
    people: peopleOf(s, [beneficiaryPersonId, ...Object.values(parties)], today),
  });

export function createPackageTermMock(s: C.SessionContext): PackageTermData {
  const db = () => getCommerceStore(s);
  const load = (saleId: string, itemId: string, permission: C.PermissionCode = "sales.read") => {
    const sale = find(db().sales, saleId);
    unit(s, sale.unitId, permission, false);
    const item = sale.items.find((i) => i.id === itemId && i.package);
    if (!item?.beneficiary || sale.status === "discarded") fail("resource.not_found");
    return { sale, item };
  };
  const canWrite = (unitId: string) =>
    s.permissions.includes("sales.write") &&
    (unitId === s.activeUnitId || s.networkPermissions.includes("sales.write"));
  const documentsOf = (itemId: string) =>
    db()
      .packageTermDocuments.filter((d) => d.saleItemId === itemId)
      .sort((a, b) => b.sent.at.localeCompare(a.sent.at));

  function factsOf(sale: StoredSale, item: C.SaleItem): C.TermFacts {
    const chosen = idsOf(item.package!.parties);
    const saleDate = sale.confirmed ? day(s, sale.unitId, sale.confirmed.at) : null;
    const today = day(s, sale.unitId);
    const people = peopleOf(s, [item.beneficiary!.personId, sale.payer?.personId, ...Object.values(chosen)], today);
    const parties = C.currentParties(chosen, people);
    const u = s.units.find((row) => row.id === sale.unitId)!;
    const setting = db().packageTermSettings[sale.unitId];
    const pack = find(db().packages, item.itemId);
    const version = pack.versions.find((v) => v.id === item.package!.versionId)!;
    const term = db().packageTerms.find((t) => t.version === item.package!.termVersion)!;
    // As doses contratadas, inclusive as canceladas depois: o termo é do que foi vendido.
    const doses = db().entitlements.filter((d) => d.saleItemId === item.id && d.package);
    const out = doses.filter((d) => d.status === "cancelled").length;
    const contracted = out ? doses.reduce((sum, d) => sum + cents(d.package!.allocatedAmount), 0n) : cents(item.total);
    const lines = new Map<string, { vaccineName: string; doses: number; unitCents: bigint }>();
    const add = (position: number, vaccineId: string, vaccineName: string, unitCents: bigint) => {
      const key = `${position}:${vaccineId}:${unitCents}`;
      const line = lines.get(key);
      if (line) line.doses += 1;
      else lines.set(key, { vaccineName, doses: 1, unitCents });
    };
    if (sale.confirmed)
      doses.forEach((d) => add(d.package!.position, d.vaccineId, d.vaccineName, cents(d.package!.allocatedAmount)));
    else {
      const rows = version.items.flatMap((i) => Array.from({ length: i.doses }, () => i));
      const parts = C.packageAllocationCents(cents(item.total), (db().packageSnapshots[item.id] ?? []).map(cents));
      rows.forEach((i, n) => add(i.position, i.vaccineId, i.vaccineName, parts[n]!));
    }
    const paid = cents(sale.paidTotal) - cents(sale.refundedTotal) - cents(sale.refundPendingTotal);
    const beneficiary = people.get(item.beneficiary!.personId)!;
    return {
      saleNumber: sale.number,
      saleStatus: sale.status,
      saleDate,
      unit: {
        name: u.name,
        corporateName: u.legalEntityName,
        cnpj: u.legalEntityCnpj,
        address: `Rua de Exemplo, 100 · ${u.city}/${u.uf}`,
        phone: setting?.contactPhone ?? null,
        email: setting?.contactEmail ?? null,
      },
      clinic: setting?.representative ?? null,
      parties,
      people,
      beneficiaryPersonId: item.beneficiary!.personId,
      payerPersonId: sale.payer?.personId ?? null,
      legalLinks: legalLinks(s, beneficiary),
      packageName: pack.name,
      units: [u.name, ...version.units.filter((v) => v.id !== u.id).map((v) => v.name)],
      usageMonths: version.usageMonths,
      endsOn: saleDate ? C.packageUsableUntil(saleDate, version.usageMonths) : null,
      lines: [...lines.values()],
      total: C.centsToMoney(contracted),
      cancelledDoses: !out ? "none" : out === doses.length ? "all" : "some",
      saleTotal: C.centsToMoney(cents(sale.total) - cents(item.total) + contracted),
      otherItems: sale.items.length > 1,
      openCents: cents(sale.total) - paid,
      payments: sale.payments
        .filter((p) => !p.corrected)
        .map((p) => ({
          method: p.method,
          amount: p.amount,
          installments: p.installments ?? 1,
          paidOn: day(s, sale.unitId, p.received.at),
        })),
      term: { version: term.version, body: term.body },
    };
  }
  const fingerprint = (facts: C.TermFacts) =>
    fakeDigest(
      JSON.stringify([
        C.termContent(facts, true),
        C.termSigners(facts).map((x) => [x.role, x.personId, x.userId, x.contact?.value]),
      ]),
    );
  const documentView = (d: StoredTermDocument, review: Record<string, string> | null): C.PackageTermDocument => ({
    id: d.id,
    status: d.status,
    sent: d.sent,
    signedAt: d.signedAt,
    cancelled: d.cancelled,
    signers: d.signers,
    sha256: d.sha256,
    changedSince: review ? C.reviewChanges(d.review, review) : [],
  });
  function viewOf(sale: StoredSale, item: C.SaleItem): C.PackageTermView {
    const facts = factsOf(sale, item);
    const parties = item.package!.parties;
    const documents = documentsOf(item.id);
    const live = documents.find((d) => LIVE.includes(d.status));
    const review = parties
      ? reviewOf(s, facts.parties, facts.beneficiaryPersonId, day(s, sale.unitId))
      : ({} as Record<string, string>);
    const payer = facts.payerPersonId ? facts.people.get(facts.payerPersonId) : undefined;
    return parse(C.PackageTermViewSchema, {
      saleId: sale.id,
      saleItemId: item.id,
      saleStatus: sale.status,
      saleVersion: sale.version,
      unitId: sale.unitId,
      payer: payer ? { personId: payer.id, name: payer.displayName } : null,
      partiesVersion: parties?.version ?? 0,
      parties: facts.parties,
      content: live ? live.screen : C.termContent(facts, false),
      pendencies: live ? C.cancellationPendencies(facts) : C.termPendencies(facts),
      changedSinceReview: live || !parties ? [] : C.reviewChanges(db().packageReviews[item.id], review),
      signers: live ? live.signers : C.termSigners(facts).map(C.signerView),
      fingerprint: fingerprint(facts),
      document: live ? documentView(live, review) : null,
      history: documents.filter((d) => d !== live).map((d) => documentView(d, null)),
      signature: packageTermControls.signature,
      canWrite: canWrite(sale.unitId),
    });
  }
  const settingsOf = (unitId: string): C.PackageTermUnitSettings => {
    const u = s.units.find((row) => row.id === unitId) ?? fail("resource.not_found");
    const setting = db().packageTermSettings[unitId];
    const r = setting?.representative;
    return {
      unitId: u.id,
      unitName: u.name,
      corporateName: u.legalEntityName,
      cnpj: u.legalEntityCnpj,
      address: `Rua de Exemplo, 100 · ${u.city}/${u.uf}`,
      representative: r ? { userId: r.userId, name: r.name, role: r.role, active: true } : null,
      contactPhone: setting?.contactPhone ?? null,
      contactEmail: setting?.contactEmail ?? null,
      version: setting?.version ?? 0,
      candidates: termCandidates().map(({ userId, name }) => ({ userId, name })),
    };
  };
  return {
    async view(saleId, itemId) {
      await authorize(s, "sales.read");
      const { sale, item } = load(saleId, itemId);
      return clone(viewOf(sale, item));
    },
    async parties(saleId, itemId, input) {
      await authorize(s, "sales.write");
      const v = parse(C.PackagePartiesUpdateRequestSchema, input);
      return atomic(db(), () => {
        const { sale, item } = load(saleId, itemId, "sales.write");
        if (!["draft", "awaiting_approval", "confirmed"].includes(sale.status)) fail("sale.invalid_transition");
        if (documentsOf(itemId).some((d) => C.partiesLocked(d.status))) fail("package_term.locked");
        const before = item.package!.parties;
        if ((before?.version ?? 0) !== v.version) fail("resource.version_conflict");
        const today = day(s, sale.unitId);
        const chosen = assertParties(s, v.parties, item.beneficiary!.personId, today, "parties.");
        item.package!.parties = withNames(s, chosen, (before?.version ?? 0) + 1);
        db().packageReviews[item.id] = reviewOf(s, chosen, item.beneficiary!.personId, today);
        // O rascunho aberto em outra tela traz as escolhas antigas: com a versão nova, ele avisa.
        if (sale.status === "draft") sale.version += 1;
        return viewOf(sale, item);
      });
    },
    async print(saleId, itemId, input = {}) {
      await authorize(s, "sales.write");
      const { documentId } = parse(C.PackageTermPrintRequestSchema, input);
      const { sale, item } = load(saleId, itemId);
      if (!canWrite(sale.unitId)) fail("access.forbidden");
      const documents = documentsOf(itemId);
      const saved = documents.find((d) => (documentId ? d.id === documentId : LIVE.includes(d.status)));
      if (documentId && !saved) fail("resource.not_found");
      if (saved)
        return clone({
          content: saved.document,
          kind: "original" as const,
          status: saved.status,
          sha256: saved.sha256,
          signers: saved.signers,
        });
      const facts = factsOf(sale, item);
      const confirmed = sale.number !== null;
      const complete = C.termPendencies(facts).every((p) => p.blocks !== "print");
      return clone({
        content: C.termContent(facts, confirmed),
        kind: !confirmed ? ("draft" as const) : complete ? ("original" as const) : ("incomplete" as const),
        status: null,
        sha256: null,
        signers: C.termSigners(facts).map(C.signerView),
      });
    },
    async send(saleId, itemId, input) {
      await authorize(s, "sales.write");
      const v = parse(C.PackageTermSendRequestSchema, input);
      return atomic(db(), () => {
        const { sale, item } = load(saleId, itemId, "sales.write");
        if (packageTermControls.signature === "unavailable") fail("package_term.signature_unavailable");
        if (documentsOf(itemId).some((d) => LIVE.includes(d.status))) fail("package_term.locked");
        const facts = factsOf(sale, item);
        if (C.termPendencies(facts).length) fail("package_term.incomplete");
        if (fingerprint(facts) !== v.fingerprint) fail("package_term.changed");
        const document = C.termContent(facts, true);
        db().packageTermDocuments.push({
          id: id(),
          saleItemId: item.id,
          status: "sent",
          sent: stamp(s),
          signedAt: null,
          cancelled: null,
          signers: C.termSigners(facts).map(C.signerView),
          document,
          screen: C.termContent(facts, false),
          sha256: fakeDigest(JSON.stringify(document)),
          review: reviewOf(s, facts.parties, facts.beneficiaryPersonId, day(s, sale.unitId)),
        });
        item.package!.term = "sent";
        return viewOf(sale, item);
      });
    },
    async cancel(saleId, itemId, input) {
      await authorize(s, "sales.write");
      const v = parse(C.PackageTermCancelRequestSchema, input);
      return atomic(db(), () => {
        const { sale, item } = load(saleId, itemId, "sales.write");
        const document = find(documentsOf(itemId), v.documentId);
        if (document.status !== "sent") fail("package_term.not_cancellable");
        document.status = "cancelled";
        document.cancelled = { ...stamp(s), reason: v.reason };
        delete item.package!.term;
        return viewOf(sale, item);
      });
    },
    async contracts(personId) {
      await authorize(s, "sales.read");
      if (!currentPerson(s, personId)) fail("resource.not_found");
      const network = s.networkPermissions.includes("sales.read");
      const rows = db()
        .sales.filter(
          (sale) =>
            sale.status !== "discarded" &&
            s.units.some((u) => u.id === sale.unitId) &&
            (network || sale.unitId === s.activeUnitId),
        )
        .flatMap((sale) =>
          sale.items.flatMap((item): C.PackageContractRow[] => {
            if (!item.package) return [];
            const parties = idsOf(item.package.parties);
            const roles: C.PackageContractRow["roles"] = [];
            if (item.beneficiary?.personId === personId) roles.push("beneficiary");
            if (parties.contractorPersonId === personId) roles.push("contractor");
            if (sale.payer?.personId === personId) roles.push("payer");
            if (parties.debtAssumedByPersonId === personId) roles.push("financial_guardian");
            if (!roles.length) return [];
            return [
              {
                saleId: sale.id,
                saleItemId: item.id,
                saleNumber: sale.number,
                saleStatus: sale.status,
                unitId: sale.unitId,
                unitName: sale.unitName,
                packageName: item.itemName,
                beneficiaryName: item.beneficiary?.name ?? "",
                roles,
                date: day(s, sale.unitId, (sale.confirmed ?? sale.created).at),
                total: item.total,
                term: item.package.term ?? null,
              },
            ];
          }),
        )
        .sort((a, b) => b.date.localeCompare(a.date));
      return parse(C.PackageContractListSchema, {
        items: rows.slice(0, C.PACKAGE_CONTRACTS_MAX),
        truncated: rows.length > C.PACKAGE_CONTRACTS_MAX,
      });
    },
    async settings() {
      await authorize(s, "packages.manage", true);
      return parse(C.PackageTermSettingsSchema, { units: s.units.map((u) => settingsOf(u.id)) });
    },
    async saveSettings(unitId, input) {
      await authorize(s, "packages.manage", true);
      const v = parse(C.PackageTermUnitSettingsRequestSchema, input);
      return atomic(db(), () => {
        const before = settingsOf(unitId);
        if (before.version !== v.version) fail("resource.version_conflict");
        const person = termCandidates().find((c) => c.userId === v.representativeUserId);
        if (v.representativeUserId && !person)
          fail("validation_failed", "representativeUserId", "Escolha uma pessoa ativa com acesso a esta unidade");
        db().packageTermSettings[unitId] = {
          representative: person ? { ...person, role: v.representativeRole! } : null,
          contactPhone: v.contactPhone,
          contactEmail: v.contactEmail,
          version: before.version + 1,
        };
        return settingsOf(unitId);
      });
    },
  };
}

/** A equipe fictícia que pode representar a clínica. */
function termCandidates() {
  return (["admin", "gerente"] as const).map((profile) => {
    const { user } = getMockSession(profile);
    return { userId: user.id, name: user.name, email: user.email };
  });
}
/** Representante e contato fictícios em todas as unidades, para os testes que partem do termo já configurado. */
export function configureTermUnits(s: C.SessionContext) {
  const [representative] = termCandidates();
  for (const [index, u] of s.units.entries())
    getCommerceStore(s).packageTermSettings[u.id] = {
      representative: { ...representative!, role: "Administração" },
      contactPhone: `+55823300${String(1000 + index)}`,
      contactEmail: null,
      version: 1,
    };
}
/** A assinatura confirmada pelo provedor. A API não tem rota para isto, e a fictícia também não. */
export function signTermMock(s: C.SessionContext, documentId: string, role: C.PackageTermSignerRole) {
  const db = getCommerceStore(s);
  const document = find(db.packageTermDocuments, documentId);
  const signer = document.signers.find((x) => x.role === role);
  if (!signer || signer.signedAt || document.status !== "sent") return false;
  signer.signedAt = now();
  if (document.signers.some((x) => !x.signedAt)) return false;
  document.status = "signed";
  document.signedAt = now();
  const item = db.sales.flatMap((sale) => sale.items).find((i) => i.id === document.saleItemId);
  if (item?.package) item.package.term = "signed";
  return true;
}
