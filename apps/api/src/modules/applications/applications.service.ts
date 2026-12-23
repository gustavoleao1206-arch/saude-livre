import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  ApplicationCreateRequestSchema,
  ApplicationDose,
  ApplicationGuardianOption,
  ApplicationLotOption,
  ApplicationLotPatientList,
  OfficialRecordEnvironment,
  RiaContextCompletion,
  OfficialRecordStatus,
  ApplicationOptions,
  ApplicationOptionsQuerySchema,
  ApplicationReversalRequestSchema,
  ApplicationSite,
  ScreeningQuestionnaire,
  VaccineApplication,
  VaccineApplicationList,
  VaccineCardGroup,
  VaccineRoute,
} from '@sl/contracts';
import {
  APPLICATION_BACKDATE_MAX_DAYS,
  APPLICATION_TIME_TOLERANCE_MINUTES,
  isBackdated,
  OFFICIAL_RECORD_REVIEW_CODES,
  RNDS_LEPROSY_CONTACT_CODE,
  type ScheduleDose,
  type VaccinationRecord,
  vaccinationStatus,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { PiiCipher } from '../../core/crypto/pii.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import { displayNameOf, isoDateOf, todayIn } from '../patients/patient-rules.js';
import { hasAt } from '../purchases/purchase-rules.js';
import {
  closeItemByApplication,
  consumeReservation,
  releaseReservation,
  reservationOfEntitlement,
} from '../appointments/reservations.js';
import { doseUseAt, pastUsableUntil } from '../sales/sale-packages.js';
import { activeRecallOf, holdForRecall, lockLotNumber, lockStockCosts, postStock } from '../stock/stock-ledger.js';
import { expiredVialDoses, lotUnderRecall } from '../stock/lot-eligibility.js';
import { returnDoseToVial, useOpenVial } from '../stock/open-vials.js';
import { postDoseRepasse, reverseDoseRepasse } from '../finance/intercompany-ledger.js';
import { requireUnit } from '../stock/stock-reads.service.js';
import { sql } from '../../core/tenancy/sql.js';
import { reopenForecasts } from './center/forecasts-sql.js';
import { DEFAULT_SCREENING_QUESTIONS } from './default-screening.js';
import { externalScheduleDose, ExternalDosesService } from './external-doses.service.js';

export type ApplicationCreateInput = z.output<typeof ApplicationCreateRequestSchema>;
export type ApplicationOptionsInput = z.output<typeof ApplicationOptionsQuerySchema>;
export type ApplicationReversalInput = z.output<typeof ApplicationReversalRequestSchema>;

const field = (path: string, message: string) =>
  new ProblemException('validation_failed', { errors: [{ path, message }] });

type EntitlementRow = {
  id: string;
  status: string;
  beneficiaryPersonId: string | null;
  vaccineId: string;
  soldUnitId: string;
  saleId: string;
  /** M09 (P2): a dose de pacote só é aplicada com a venda paga. */
  itemKind: string;
  paymentStatus: string;
};

type ApplicationRow = {
  id: string;
  unit_id: string;
  unit_name: string;
  patient_person_id: string;
  patient_name: string;
  guardian_person_id: string | null;
  guardian_name: string | null;
  vaccine_id: string;
  vaccine_name: string;
  vaccine_card_group: string | null;
  product_id: string;
  trade_name: string;
  manufacturer: string;
  lot_id: string;
  lot_number: string;
  expires_on: Date;
  dose: string;
  route: string;
  site: string;
  applied_at: Date;
  applied_by: string;
  applier_name: string;
  vaccinator_council: string;
  vaccinator_number: string;
  vaccinator_uf: string;
  entitlement_id: string;
  sale_number: number;
  screening_version: number;
  alerts: string[];
  reversed_at: Date | null;
  reversed_by: string | null;
  reverser_name: string | null;
  reversal_reason: Uint8Array | null;
  /** M09 (C-26): o estorno com o produto descartado aponta a perda. */
  reversal_loss_movement_id: string | null;
  /** M09: o pacote da dose (nulo = venda avulsa). */
  package_name: string | null;
};

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

const DAY_MS = 86_400_000;
const FUTURE_TOLERANCE_MS = 5 * 60_000;

/**
 * (ADR-0068) A hora de uma aplicação: não é futura (nem posterior a `latest`), não é anterior à venda da dose (no mesmo
 * minuto vale) nem ao nascimento.
 */
export async function assertPossibleTime(
  tx: TenantTransactionClient,
  input: { at: Date; latest: Date; saleId: string; birthDate: Date | null; timezone: string },
): Promise<void> {
  if (input.at.getTime() > input.latest.getTime() + FUTURE_TOLERANCE_MS) {
    throw field('appliedAt', 'A hora da aplicação não pode ser depois do registro');
  }
  const sale = await tx.sale.findUniqueOrThrow({ where: { id: input.saleId }, select: { confirmedAt: true } });
  if (sale.confirmedAt && input.at.getTime() < Math.floor(sale.confirmedAt.getTime() / 60_000) * 60_000) {
    throw field('appliedAt', 'A hora da aplicação não pode ser anterior à venda da dose');
  }
  const birth = isoDateOf(input.birthDate);
  if (birth && todayIn(input.timezone, input.at) < birth) {
    throw field('appliedAt', 'A hora da aplicação não pode ser anterior ao nascimento');
  }
}

/** Id fixo da pergunta inicial `position` da rede (formato UUID, a partir de um hash). */
function defaultQuestionId(tenantId: string, position: number): string {
  const h = createHash('sha256').update(`sl:screening:${tenantId}:1:${position}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${h.slice(18, 20)}-${h.slice(20, 32)}`;
}

/**
 * ADR-0055: trava a venda da dose antes do estoque e do direito, na mesma ordem do cancelamento. A receita da dose é
 * lançada no fim desta transação, sobre a venda já travada.
 */
export async function lockSaleOfDose(tx: TenantTransactionClient, entitlementId: string): Promise<void> {
  await tx.$queryRaw`
    SELECT s.id FROM sales s JOIN dose_entitlements e ON e.tenant_id = s.tenant_id AND e.sale_id = s.id
     WHERE e.id = ${entitlementId}::uuid FOR UPDATE OF s`;
}

/**
 * M08 — Registro de aplicações (ADR-0013). Uma transação por aplicação: direito de dose travado,
 * triagem conferida, dose consumida pelo `stock_post`, aplicação e respostas gravadas e o direito
 * marcado como aplicado. O estorno é por outra pessoa e devolve a dose ao lote.
 */
@Injectable()
export class ApplicationsService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly pii: PiiCipher,
    private readonly externalDoses: ExternalDosesService,
  ) {}

  // ================================================================ triagem

  /**
   * A versão em vigor da triagem. Sem versão gravada, a lista inicial (D2) aparece como versão 1, com
   * ids fixos por rede e posição, SEM gravar (leitura sem efeito); a primeira aplicação a grava.
   */
  async screening(auth: RequestAuth): Promise<ScreeningQuestionnaire> {
    return this.db.run((tx) => this.currentScreening(tx, auth, false));
  }

  private async currentScreening(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    persist: boolean,
  ): Promise<ScreeningQuestionnaire> {
    const current = await tx.screeningQuestionnaire.findFirst({
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    if (!current) {
      const questions = DEFAULT_SCREENING_QUESTIONS.map((q, i) => ({
        id: defaultQuestionId(auth.session.tenantId, i + 1),
        text: q.text,
        riskAnswer: q.riskAnswer,
        blocking: q.blocking,
        position: i + 1,
      }));
      if (persist) {
        // Duas primeiras aplicações ao mesmo tempo: a trava faz a segunda ver a versão já gravada.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sl:screening:${auth.session.tenantId}`}))`;
        const again = await tx.screeningQuestionnaire.findFirst({ select: { version: true } });
        if (!again) {
          await tx.screeningQuestionnaire.create({
            data: { tenantId: auth.session.tenantId, version: 1, createdBy: auth.user.id },
          });
          await tx.screeningQuestion.createMany({
            data: questions.map((q) => ({ tenantId: auth.session.tenantId, version: 1, ...q })),
          });
        }
      }
      return { version: 1, questions };
    }
    const questions = await tx.screeningQuestion.findMany({
      where: { version: current.version },
      orderBy: { position: 'asc' },
      select: { id: true, text: true, riskAnswer: true, blocking: true, position: true },
    });
    return {
      version: current.version,
      questions: questions.map((q) => ({ ...q, riskAnswer: q.riskAnswer as 'yes' | 'no' })),
    };
  }

  // ================================================================ opções

  async options(auth: RequestAuth, input: ApplicationOptionsInput): Promise<ApplicationOptions> {
    const unit = requireUnit(auth, input.unitId, 'applications.write', 'aplicar vacinas');
    return this.db.run(async (tx) => {
      const entitlement = await this.entitlement(tx, input.entitlementId, unit, false);
      const personId = entitlement.beneficiaryPersonId!;
      const patient = await tx.patient.findUniqueOrThrow({
        where: { id: personId },
        select: { id: true, fullName: true, socialName: true, birthDate: true, sex: true },
      });
      const vaccine = await tx.vaccine.findUniqueOrThrow({
        where: { id: entitlement.vaccineId },
        select: { id: true, name: true, route: true, sipniCode: true, products: { select: { sipniCode: true } } },
      });
      // Apenas a existência dos dados. A conferência da sala não precisa exibir documentos de paciente e profissional.
      const [preflight] = await tx.$queryRaw<{ missing: string[] }[]>`
        SELECT array_remove(ARRAY[
          CASE WHEN p.cpf_ciphertext IS NULL AND p.cns_ciphertext IS NULL THEN 'CPF ou CNS do paciente' END,
          CASE WHEN u.cnes IS NULL THEN 'CNES da unidade' END,
          CASE WHEN pr.cns_ciphertext IS NULL THEN 'CNS do vacinador' END
        ],NULL) AS missing
        FROM patients p JOIN units u ON u.tenant_id = p.tenant_id AND u.id = ${unit.id}::uuid
        LEFT JOIN professional_registries pr ON pr.tenant_id = p.tenant_id AND pr.user_id = ${auth.user.id}::uuid
        WHERE p.id = ${personId}::uuid`;
      const previous = await tx.vaccineApplication.findMany({
        where: { patientPersonId: personId, vaccineId: vaccine.id, reversedAt: null },
        orderBy: { appliedAt: 'asc' },
        select: { dose: true, appliedAt: true },
      });
      const isMinor = this.isMinor(patient.birthDate, unit.timezone);
      const reservation = await reservationOfEntitlement(tx, entitlement.id);
      const lots = await this.lots(tx, unit.id, unit.timezone, vaccine.id, reservation);
      const lateLots = await this.lateLots(tx, unit, vaccine.id, reservation, { since: this.lateSince(auth, unit.id) });
      return {
        entitlementId: entitlement.id,
        rndsMissing: preflight?.missing ?? [],
        ria: {
          maternalNotApplicable: patient.sex === 'male' || this.youngerThan(10, patient.birthDate, unit.timezone),
          leprosyContact: [vaccine.sipniCode, ...vaccine.products.map((p) => p.sipniCode)].includes(
            RNDS_LEPROSY_CONTACT_CODE,
          ),
        },
        patient: {
          personId,
          name: patient.socialName ?? patient.fullName,
          isMinor,
          // (0.37.0) Quem aplica escolhe o responsável presente sem ler a ficha do paciente (`patients.read`).
          guardians: isMinor ? await this.activeGuardians(tx, personId) : [],
        },
        vaccine: { id: vaccine.id, name: vaccine.name, route: vaccine.route as VaccineRoute },
        lots,
        ...(lateLots.length ? { lateLots } : {}),
        ...(lots.length
          ? {}
          : { lotUnavailability: await this.unavailableLots(tx, unit.id, unit.timezone, vaccine.id) }),
        screening: await this.currentScreening(tx, auth, false),
        previousDoses: previous.map((p) => ({ dose: p.dose as ApplicationDose, appliedAt: p.appliedAt.toISOString() })),
      };
    });
  }

  // ================================================================ aplicar

  async apply(auth: RequestAuth, client: ClientInfo, input: ApplicationCreateInput): Promise<VaccineApplication> {
    const unit = requireUnit(auth, input.unitId, 'applications.write', 'aplicar vacinas');
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      await lockSaleOfDose(tx, input.entitlementId);
      await lockStockCosts(tx, [unit.id]);
      const registry = await tx.professionalRegistry.findUnique({
        where: { tenantId_userId: { tenantId, userId: auth.user.id } },
      });
      if (!registry) throw new ProblemException('application.registry_required');
      const entitlement = await this.entitlement(tx, input.entitlementId, unit, true);
      const personId = entitlement.beneficiaryPersonId!;

      // Triagem: a versão em vigor, uma resposta por pergunta.
      const screening = await this.currentScreening(tx, auth, true);
      if (screening.version !== input.screeningVersion) throw new ProblemException('application.screening_outdated');
      const answers = new Map(input.screening.map((a) => [a.questionId, a.answer]));
      if (answers.size !== input.screening.length || screening.questions.some((q) => !answers.has(q.id))) {
        throw field('screening', 'Responda todas as perguntas da triagem');
      }
      if (answers.size !== screening.questions.length) throw new ProblemException('application.screening_outdated');
      const risky = screening.questions.filter((q) => answers.get(q.id) === q.riskAnswer);
      if (risky.some((q) => q.blocking)) throw new ProblemException('application.screening_blocked');
      const alerts: ('screening_risk' | 'lot_outside_fefo')[] = [];
      if (risky.length > 0) {
        if (!input.riskConfirmation) {
          throw field('riskConfirmation', 'Confirme a aplicação apesar da resposta de risco, com o motivo');
        }
        alerts.push('screening_risk');
      }

      // Menor de idade: o responsável presente, um dos responsáveis ativos (os mesmos das opções). (0.37.0) Informado
      // para o adulto, também precisa ser um deles: nada de gravar outra pessoa como responsável.
      const patient = await tx.patient.findUniqueOrThrow({ where: { id: personId }, select: { birthDate: true } });
      const minor = this.isMinor(patient.birthDate, unit.timezone);
      if (minor || input.guardianId) {
        const guardians = input.guardianId ? await this.activeGuardians(tx, personId) : [];
        if (!guardians.some((g) => g.id === input.guardianId)) {
          if (minor) throw new ProblemException('application.guardian_required');
          throw field('guardianId', 'Escolha um responsável com vínculo ativo com a pessoa');
        }
      }

      const now = this.clock.now();
      const moment = await this.effectiveTime(tx, auth, unit, entitlement.saleId, patient.birthDate, input, now);

      // Lote: disponível na unidade, desta vacina; o reservado pelo agendamento vem primeiro (ADR-0018); fora do
      // primeiro (o reservado ou o do FEFO), com motivo.
      const reservation = await reservationOfEntitlement(tx, entitlement.id);
      const lots = await this.lots(tx, unit.id, unit.timezone, entitlement.vaccineId, reservation);
      const listed = lots.find((l) => l.lotId === input.lotId);
      // ADR-0068: a dose aplicada antes de o frasco vencer pode ser a última que restava boa no lote.
      const lot =
        listed ??
        (moment
          ? (await this.lateLots(tx, unit, entitlement.vaccineId, reservation, { at: moment.at })).find(
              (l) => l.lotId === input.lotId,
            )
          : undefined);
      if (
        !lot ||
        (input.verifiedLot &&
          (input.verifiedLot.lotNumber !== lot.lotNumber || input.verifiedLot.expiresOn !== lot.expiresOn))
      ) {
        throw new ProblemException('application.lot_unavailable');
      }
      if (listed && lots[0] !== listed) {
        if (!input.lotReason) throw field('lotReason', 'Informe o motivo de não usar o lote que vence primeiro');
        alerts.push('lot_outside_fefo');
      }
      const fromReservation = reservation !== null && reservation.lotId === lot.lotId && reservation.unitId === unit.id;
      // Aplicar em outro lote devolve a dose reservada ao livre antes do consumo.
      if (reservation && !fromReservation) {
        await releaseReservation(tx, reservation.itemId, 'lot_changed', auth.user.id, now);
      }

      let movementId: string;
      try {
        movementId = await postStock(tx, {
          unitId: unit.id,
          lotId: lot.lotId,
          kind: 'consume',
          onHand: -1,
          reserved: fromReservation ? -1 : 0,
          recordedBy: auth.user.id,
        });
      } catch (error) {
        if (error instanceof ProblemException) throw new ProblemException('application.lot_unavailable');
        throw error;
      }
      if (fromReservation) await consumeReservation(tx, reservation.reservationId, movementId, now);
      // ADR-0038: na apresentação multidose, a dose sai do frasco aberto do lote (ou abre um), depois da baixa.
      const openVialId = await useOpenVial(tx, {
        tenantId,
        unitId: unit.id,
        lotId: lot.lotId,
        productId: lot.productId,
        userId: auth.user.id,
        now,
        ...(moment ? { at: moment.at } : {}),
      });

      const owner = { tenantId, patientId: personId };
      const application = await tx.vaccineApplication.create({
        data: {
          tenantId,
          unitId: unit.id,
          patientPersonId: personId,
          guardianPersonId: input.guardianId,
          entitlementId: entitlement.id,
          vaccineId: entitlement.vaccineId,
          productId: lot.productId,
          lotId: lot.lotId,
          dose: input.dose,
          route: input.route,
          site: input.site,
          appliedBy: auth.user.id,
          vaccinatorCouncil: registry.council,
          vaccinatorNumber: registry.number,
          vaccinatorUf: registry.uf,
          // Envio à RNDS (0.22.0): a cópia do CNS cifrado do registro em vigor (a guarda do banco confere).
          vaccinatorCnsCiphertext: registry.cnsCiphertext,
          screeningVersion: screening.version,
          alerts,
          riskConfirmation: alerts.includes('screening_risk')
            ? this.pii.sealNote(owner, 'application_note', input.riskConfirmation!)
            : null,
          lotReason: alerts.includes('lot_outside_fefo')
            ? this.pii.sealNote(owner, 'application_note', input.lotReason!)
            : null,
          stockMovementId: movementId,
          openVialId,
          // ADR-0068: a hora em que a dose foi aplicada; a da gravação fica em `created_at`.
          ...(moment ? { appliedAt: moment.at } : {}),
          backdateReason: moment?.backdated
            ? this.pii.sealNote(owner, 'application_note', input.backdateReason!)
            : null,
          notes: input.notes ? this.pii.sealNote(owner, 'application_note', input.notes) : null,
          guidance: input.guidance ? this.pii.sealNote(owner, 'application_note', input.guidance) : null,
        },
        select: { id: true },
      });
      // M09 C-27b (ADR-0013): o registro oficial nasce na fila, na mesma transação (um por aplicação).
      // Na BCG, o contexto sem a resposta sobre hanseníase fica para quem aplicou completar (ADR-0066).
      const contextComplete =
        input.ria?.leprosyContact !== undefined || !(await this.asksLeprosyContact(tx, lot.productId));
      await tx.rndsOutbox.create({
        data: {
          tenantId,
          applicationId: application.id,
          unitId: unit.id,
          kind: 'register',
          contextSealed:
            input.ria && contextComplete
              ? this.pii.sealNote(
                  owner,
                  'application_note',
                  JSON.stringify({ applicationId: application.id, ...input.ria }),
                )
              : null,
        },
      });
      await tx.applicationScreeningAnswer.createMany({
        data: screening.questions.map((q) => ({
          tenantId,
          applicationId: application.id,
          questionId: q.id,
          answer: answers.get(q.id)!,
        })),
      });
      await tx.doseEntitlement.update({
        where: { id: entitlement.id },
        data: { status: 'applied', applicationUnitId: unit.id },
      });
      // A dose do agendamento vira aplicada (e o horário, atendido, quando não sobra dose em aberto).
      await closeItemByApplication(tx, entitlement.id, application.id, now);
      // M10c (ADR-0030): aplicada numa unidade de outro CNPJ, o CNPJ da venda deve o repasse a este (custo + taxa).
      await postDoseRepasse(tx, { tenantId, applicationId: application.id, now, recordedBy: auth.user.id });
      const view = await this.view(tx, tenantId, application.id);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: unit.id,
          unitName: unit.name,
          action: 'application.created',
          entityType: 'vaccine_application',
          entityId: application.id,
          entityLabel: view.vaccine.name,
          changes: {
            dose: input.dose,
            route: input.route,
            site: input.site,
            alerts,
            screeningVersion: screening.version,
            ...(moment?.backdated ? { backdated: true } : {}),
          },
        },
        tx,
      );
      return view;
    });
  }

  /**
   * (ADR-0068) A hora informada por quem aplica, distinta da hora da venda e da gravação. Até 15 minutos de diferença é
   * ajuste normal; mais que isso pede motivo e `applications.reverse`, até 7 dias. Nulo: vale a hora do servidor.
   */
  private async effectiveTime(
    tx: TenantTransactionClient,
    auth: RequestAuth,
    unit: { id: string; timezone: string },
    saleId: string,
    birthDate: Date | null,
    input: ApplicationCreateInput,
    now: Date,
  ): Promise<{ at: Date; backdated: boolean } | null> {
    if (!input.appliedAt) return null;
    const at = new Date(input.appliedAt);
    await assertPossibleTime(tx, { at, latest: now, saleId, birthDate, timezone: unit.timezone });
    if (!isBackdated(at, now)) return { at, backdated: false };
    if (!hasAt(auth.grants, unit.id, 'applications.reverse')) {
      throw new ProblemException('application.backdate_not_allowed');
    }
    if (now.getTime() - at.getTime() > APPLICATION_BACKDATE_MAX_DAYS * DAY_MS) {
      throw field(
        'appliedAt',
        `O registro pode ser feito até ${APPLICATION_BACKDATE_MAX_DAYS} dias depois da aplicação`,
      );
    }
    if (!input.backdateReason) throw field('backdateReason', 'Informe por que o registro está sendo feito depois');
    return { at, backdated: true };
  }

  // ================================================================ estorno

  async reverse(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: ApplicationReversalInput,
  ): Promise<VaccineApplication> {
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      const [row] = await tx.$queryRaw<
        {
          id: string;
          unit_id: string;
          lot_id: string;
          patient_person_id: string;
          entitlement_id: string;
          applied_by: string;
          stock_movement_id: string;
          reversed_at: Date | null;
          open_vial_id: string | null;
        }[]
      >`SELECT id, unit_id, lot_id, patient_person_id, entitlement_id, applied_by, stock_movement_id, reversed_at,
               open_vial_id
          FROM vaccine_applications WHERE id = ${id}::uuid`;
      if (!row || !hasAt(auth.grants, row.unit_id, 'applications.reverse')) {
        throw new ProblemException('resource.not_found');
      }
      if (row.reversed_at) throw new ProblemException('application.already_reversed');
      if (row.applied_by === auth.user.id) throw new ProblemException('application.self_reversal');
      // ADR-0055: a venda antes da aplicação, na ordem do cancelamento (que lança a receita da aplicação com a venda
      // travada). Com a trava, confere de novo se outro estorno não chegou antes.
      await lockSaleOfDose(tx, row.entitlement_id);
      const [locked] = await tx.$queryRaw<{ reversed_at: Date | null }[]>`
        SELECT reversed_at FROM vaccine_applications WHERE id = ${id}::uuid FOR UPDATE`;
      if (!locked || locked.reversed_at) throw new ProblemException('application.already_reversed');
      await lockStockCosts(tx, [row.unit_id]);
      await tx.$queryRaw`SELECT id FROM dose_entitlements WHERE id = ${row.entitlement_id}::uuid FOR UPDATE`;
      // ADR-0045 (erro 2): serializa com o recolhimento do mesmo número de lote, como as outras entradas do lote; sem
      // isso, um recolhimento criado durante o estorno não veria a dose devolvida.
      const lot = await tx.stockLot.findUniqueOrThrow({ where: { id: row.lot_id }, select: { lotNumber: true } });
      await lockLotNumber(tx, tenantId, lot.lotNumber);
      const reversalMovementId = await postStock(tx, {
        unitId: row.unit_id,
        lotId: row.lot_id,
        kind: 'application_reversal',
        onHand: 1,
        reversesId: row.stock_movement_id,
        recordedBy: auth.user.id,
      });
      // M09 (C-26): produto descartado sem aplicação — a dose devolvida sai do lote como perda física, na mesma
      // transação (sem passar pelo disponível). É parte da correção feita por outra pessoa; não entra no limite
      // diário de perdas da unidade, que vale para a perda lançada no estoque.
      const reversalLossMovementId = input.lossReason
        ? await postStock(tx, {
            unitId: row.unit_id,
            lotId: row.lot_id,
            kind: 'loss',
            onHand: -1,
            reason: input.lossReason,
            note: 'Estorno da aplicação: produto descartado',
            recordedBy: auth.user.id,
          })
        : null;
      const doseOutcome = input.doseOutcome ?? (input.lossReason ? 'discarded' : 'returned');
      // ADR-0045 (erro 2): sem descarte, num lote em recolhimento a dose devolvida fica no bloqueio do recolhimento
      // (nunca volta ao disponível nem ao frasco aberto), como a perda rejeitada e a sobra do inventário.
      const recall = input.lossReason ? null : await activeRecallOf(tx, row.lot_id);
      if (recall) {
        await holdForRecall(tx, {
          tenantId,
          unitId: row.unit_id,
          lotId: row.lot_id,
          doses: 1,
          recall,
          recordedBy: auth.user.id,
        });
      }
      // ADR-0068: usada em outra pessoa ou em dúvida, a dose não volta ao disponível. Fica em quarentena, e só a avaliação
      // do Estoque decide o destino dela.
      if (doseOutcome === 'quarantine' && !recall) {
        await this.quarantineDose(tx, { tenantId, unitId: row.unit_id, lotId: row.lot_id, by: auth.user.id });
      }
      // ADR-0038: sem descarte, a dose volta ao frasco aberto (se ainda aberto e não vencido).
      if (row.open_vial_id && doseOutcome === 'returned' && !recall) {
        await returnDoseToVial(tx, row.open_vial_id, this.clock.now());
      }
      await tx.vaccineApplication.update({
        where: { id: row.id },
        data: {
          reversedAt: this.clock.now(),
          reversedBy: auth.user.id,
          reversalReason: this.pii.sealNote(
            { tenantId, patientId: row.patient_person_id },
            'application_note',
            input.reason,
          ),
          reversalMovementId,
          reversalLossMovementId,
        },
      });
      await tx.doseEntitlement.update({
        where: { id: row.entitlement_id },
        data: { status: 'pending', applicationUnitId: null },
      });
      // ADR-0068: a previsão que esta aplicação tinha cumprido volta para revisão.
      const reopenedForecasts = await reopenForecasts(tx, { applicationId: row.id, userId: auth.user.id });
      // M10c (ADR-0030): o repasse da dose aplicada em outro CNPJ volta pela linha contrária, no mês do estorno.
      await reverseDoseRepasse(tx, {
        tenantId,
        applicationId: row.id,
        now: this.clock.now(),
        recordedBy: auth.user.id,
      });
      // M09 C-27b: estornada antes do envio, nada sai; já enviada (ou em envio), o cancelamento entra na fila.
      // Nem o estorno nem a fila excluem nada na RNDS sozinhos: o cancelamento espera a decisão de uma pessoa (ADR-0066).
      const sends = await tx.$queryRaw<{ id: string; kind: string; status: string; last_error_code: string | null }[]>`
        SELECT id, kind, status, last_error_code FROM rnds_outbox
         WHERE application_id = ${row.id}::uuid ORDER BY id FOR UPDATE`;
      const unsent = (o: (typeof sends)[number]) =>
        ['pending', 'error'].includes(o.status) && !OFFICIAL_RECORD_REVIEW_CODES.includes(o.last_error_code ?? '');
      for (const o of sends.filter((x) => x.kind !== 'cancel' && unsent(x)))
        await tx.rndsOutbox.update({ where: { id: o.id }, data: { status: 'skipped', updatedAt: this.clock.now() } });
      // A registrada por outra via (`skipped`) não tem o que cancelar por aqui.
      const register = sends.find((o) => o.kind === 'register');
      if (register && !unsent(register) && register.status !== 'skipped')
        await tx.rndsOutbox.create({
          data: { tenantId, applicationId: row.id, unitId: row.unit_id, kind: 'cancel' },
        });
      const view = await this.view(tx, tenantId, row.id);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: row.unit_id,
          unitName: view.unit.name,
          action: 'application.reversed',
          entityType: 'vaccine_application',
          entityId: row.id,
          entityLabel: view.vaccine.name,
          changes: {
            ...(input.lossReason
              ? { productDiscarded: true, lossReason: input.lossReason, lossMovementId: reversalLossMovementId }
              : {
                  productDiscarded: false,
                  ...(recall ? { recallId: recall.id } : {}),
                  ...(input.doseOutcome ? { doseOutcome } : {}),
                }),
            ...(reopenedForecasts ? { reopenedForecasts } : {}),
          },
        },
        tx,
      );
      return view;
    });
  }

  /** (ADR-0068) A dose devolvida pelo estorno fica bloqueada em quarentena, para a avaliação técnica (ADR-0045). */
  private async quarantineDose(
    tx: TenantTransactionClient,
    input: { tenantId: string; unitId: string; lotId: string; by: string },
  ): Promise<void> {
    const reason = 'Estorno de aplicação: dose usada em outra pessoa ou em dúvida';
    const block = await tx.stockBlock.create({
      data: {
        tenantId: input.tenantId,
        scope: 'unit',
        unitId: input.unitId,
        lotId: input.lotId,
        origin: 'quarantine',
        reason,
        dosesInitial: 1,
        quarantineReason: 'suspected_compromise',
        createdBy: input.by,
      },
      select: { id: true },
    });
    await postStock(tx, {
      unitId: input.unitId,
      lotId: input.lotId,
      kind: 'block',
      blocked: 1,
      blockId: block.id,
      reason: 'quarantine',
      note: reason,
      recordedBy: input.by,
    });
  }

  // ================================================================ pacientes por lote (M09, C-26)

  /**
   * As pessoas vacinadas com o lote nas unidades em que quem lê tem `applications.read`, da mais recente à mais antiga,
   * com as estornadas e a origem. Leitura auditada (o lote, sem a lista de pessoas).
   */
  async byLot(auth: RequestAuth, client: ClientInfo, lotId: string): Promise<ApplicationLotPatientList> {
    return this.db.run(async (tx) => {
      const lot = await tx.stockLot.findUnique({
        where: { id: lotId },
        select: {
          id: true,
          lotNumber: true,
          expiresOn: true,
          product: { select: { tradeName: true, manufacturer: true } },
        },
      });
      if (!lot) throw new ProblemException('resource.not_found');
      const units = auth.units.filter((u) => hasAt(auth.grants, u.id, 'applications.read')).map((u) => u.id);
      const rows = await tx.$queryRaw<
        {
          id: string;
          person_id: string;
          person_name: string;
          unit_id: string;
          unit_name: string;
          vaccine_name: string;
          dose: string;
          applied_at: Date;
          reversed: boolean;
          package_name: string | null;
        }[]
      >`
        SELECT a.id, a.patient_person_id AS person_id, coalesce(pt.social_name, pt.full_name) AS person_name,
               a.unit_id, u.name AS unit_name, v.name AS vaccine_name, a.dose, a.applied_at,
               (a.reversed_at IS NOT NULL) AS reversed, vp.name AS package_name
          FROM vaccine_applications a
          JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
          JOIN patients pt ON pt.tenant_id = a.tenant_id AND pt.id = a.patient_person_id
          JOIN vaccines v ON v.tenant_id = a.tenant_id AND v.id = a.vaccine_id
          JOIN dose_entitlements e ON e.tenant_id = a.tenant_id AND e.id = a.entitlement_id
          JOIN sale_items si ON si.tenant_id = e.tenant_id AND si.id = e.sale_item_id
          LEFT JOIN vaccine_packages vp ON vp.tenant_id = si.tenant_id AND vp.id = si.package_id
         WHERE a.lot_id = ${lot.id}::uuid AND a.unit_id = ANY (${units}::uuid[])
         ORDER BY a.applied_at DESC, a.id DESC
         LIMIT 2000`;
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'application.lot_patients_viewed',
          entityType: 'stock_lot',
          entityId: lot.id,
          entityLabel: lot.lotNumber,
          changes: { results: rows.length },
        },
        tx,
      );
      return {
        lot: {
          id: lot.id,
          number: lot.lotNumber,
          expiresOn: isoDate(lot.expiresOn),
          productName: lot.product.tradeName,
          manufacturer: lot.product.manufacturer,
        },
        items: rows.map((r) => ({
          applicationId: r.id,
          patient: { personId: r.person_id, name: r.person_name },
          unit: { id: r.unit_id, name: r.unit_name },
          vaccineName: r.vaccine_name,
          dose: r.dose as ApplicationDose,
          appliedAt: r.applied_at.toISOString(),
          reversed: r.reversed,
          origin: { kind: r.package_name === null ? 'single' : 'package', packageName: r.package_name },
        })),
      };
    });
  }

  // ================================================================ histórico

  /** Histórico da pessoa nas unidades em que quem lê tem `applications.read`; leitura auditada. */
  async history(auth: RequestAuth, client: ClientInfo, patientId: string): Promise<VaccineApplicationList> {
    return this.db.run(async (tx) => {
      const patient = await tx.patient.findUnique({ where: { id: patientId }, select: { id: true } });
      if (!patient) throw new ProblemException('resource.not_found');
      const units = auth.units.filter((u) => hasAt(auth.grants, u.id, 'applications.read')).map((u) => u.id);
      const ids = await tx.vaccineApplication.findMany({
        where: { patientPersonId: patientId, unitId: { in: units } },
        orderBy: { appliedAt: 'desc' },
        select: { id: true },
        take: 500,
      });
      const items = [];
      for (const { id } of ids) items.push(await this.view(tx, auth.session.tenantId, id));
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'application.history_viewed',
          entityType: 'patient',
          entityId: patientId,
          entityLabel: null,
          changes: { results: items.length },
        },
        tx,
      );
      return { items };
    });
  }

  /**
   * O cartão inteiro numa leitura auditada (ADR-0014): as aplicações da rede (como no histórico), as doses de
   * outro local (da pessoa, na rede toda) e a situação vacinal no dia da unidade da requisição.
   */
  async record(auth: RequestAuth, client: ClientInfo, patientId: string): Promise<VaccinationRecord> {
    return this.db.run(async (tx) => {
      const patient = await tx.patient.findUnique({ where: { id: patientId }, select: { id: true, birthDate: true } });
      if (!patient) throw new ProblemException('resource.not_found');
      const units = auth.units.filter((u) => hasAt(auth.grants, u.id, 'applications.read')).map((u) => u.id);
      const ids = await tx.vaccineApplication.findMany({
        where: { patientPersonId: patientId, unitId: { in: units } },
        orderBy: { appliedAt: 'desc' },
        select: { id: true },
        take: 500,
      });
      const applications: VaccineApplication[] = [];
      for (const { id } of ids) applications.push(await this.view(tx, auth.session.tenantId, id));
      const externalDoses = await this.externalDoses.list(tx, auth.session.tenantId, patientId);
      // Linhas cobertas pelas vacinas aplicadas (a do cartão e as das combinadas), pelo catálogo atual.
      const covers = new Map(
        (
          await tx.vaccine.findMany({
            where: { id: { in: [...new Set(applications.map((a) => a.vaccine.id))] } },
            select: { id: true, cardGroup: true, alsoCovers: true },
          })
        ).map((v) => [v.id, [...(v.cardGroup ? [v.cardGroup] : []), ...v.alsoCovers] as VaccineCardGroup[]]),
      );
      const zone = (unitId: string) => auth.units.find((u) => u.id === unitId)?.timezone ?? 'America/Sao_Paulo';
      const doses: ScheduleDose[] = [
        ...applications
          .filter((a) => !a.reversed)
          .map((a) => ({
            groups: covers.get(a.vaccine.id) ?? [],
            dose: a.dose,
            on: todayIn(zone(a.unit.id), new Date(a.applied.at)),
          })),
        ...externalDoses.map(externalScheduleDose).filter((d): d is ScheduleDose => d !== null),
      ];
      const unitId = (auth.requestUnitId ?? auth.activeUnitId)!;
      const status = vaccinationStatus({
        birthDate: isoDateOf(patient.birthDate),
        today: todayIn(zone(unitId), this.clock.now()),
        doses,
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'application.history_viewed',
          entityType: 'patient',
          entityId: patientId,
          entityLabel: null,
          changes: { results: applications.length, externalDoses: externalDoses.length },
        },
        tx,
      );
      return { applications, externalDoses, status };
    });
  }

  // ================================================================ apoio

  /**
   * Direito de dose a aplicar na unidade, pendente, agendado ou reservado: vendido nesta unidade ou (M09, Q1) dose de
   * pacote cuja versão autoriza esta unidade, do mesmo CNPJ da venda (entre CNPJs, só na Etapa 7). A dose de pacote
   * com o prazo de uso vencido (Q2) não é aplicada. Havendo uma aplicação ativa vinculada à baixa,
   * o direito já foi consumido mesmo se um registro legado tiver mantido o estado pendente.
   */
  private async entitlement(
    tx: TenantTransactionClient,
    id: string,
    unit: { id: string; timezone: string },
    lock: boolean,
  ): Promise<EntitlementRow> {
    const unitId = unit.id;
    const rows = lock
      ? await tx.$queryRaw<EntitlementRow[]>`
          SELECT e.id, e.status, e.beneficiary_person_id AS "beneficiaryPersonId", e.vaccine_id AS "vaccineId",
                 e.sold_unit_id AS "soldUnitId", e.sale_id AS "saleId", i.item_kind AS "itemKind",
                 s.payment_status AS "paymentStatus"
            FROM dose_entitlements e
            JOIN sale_items i ON i.tenant_id = e.tenant_id AND i.id = e.sale_item_id
            JOIN sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
           WHERE e.id = ${id}::uuid
             AND NOT EXISTS (SELECT 1 FROM vaccine_applications a
                              WHERE a.tenant_id = e.tenant_id AND a.entitlement_id = e.id AND a.reversed_at IS NULL)
           FOR UPDATE OF e`
      : await tx.$queryRaw<EntitlementRow[]>`
          SELECT e.id, e.status, e.beneficiary_person_id AS "beneficiaryPersonId", e.vaccine_id AS "vaccineId",
                 e.sold_unit_id AS "soldUnitId", e.sale_id AS "saleId", i.item_kind AS "itemKind",
                 s.payment_status AS "paymentStatus"
            FROM dose_entitlements e
            JOIN sale_items i ON i.tenant_id = e.tenant_id AND i.id = e.sale_item_id
            JOIN sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
           WHERE e.id = ${id}::uuid
             AND NOT EXISTS (SELECT 1 FROM vaccine_applications a
                              WHERE a.tenant_id = e.tenant_id AND a.entitlement_id = e.id AND a.reversed_at IS NULL)`;
    const row = rows[0];
    if (!row || !row.beneficiaryPersonId || !['pending', 'scheduled', 'reserved'].includes(row.status)) {
      throw new ProblemException('application.entitlement_unavailable');
    }
    // A dose vendida em outra unidade vale nesta se for do mesmo CNPJ: a avulsa em qualquer unidade (M10-2), a de
    // pacote nas autorizadas pela versão (M09, Q1). O lote baixa aqui; a venda continua da unidade de origem.
    if (row.soldUnitId !== unitId || row.itemKind === 'package') {
      const use = (await doseUseAt(tx, [row.id], unitId)).get(row.id)!;
      if (!use.allowedHere) {
        throw new ProblemException(row.itemKind === 'package' ? 'package.unit_not_allowed' : 'dose.other_entity');
      }
      if (row.itemKind === 'package' && pastUsableUntil(use.usableUntil, todayIn(unit.timezone, this.clock.now()))) {
        throw new ProblemException('package.expired');
      }
    }
    // P2 (ADR-0016): a dose de pacote só é aplicada com o pacote pago (ou pago e devolvido em parte).
    if (row.itemKind === 'package' && !['paid', 'partially_refunded'].includes(row.paymentStatus)) {
      throw new ProblemException('application.package_not_paid');
    }
    return row;
  }

  /** Só consultado sem lote apto. A pessoa autorizada a aplicar vê as causas, sem dados das reservas. */
  async unavailableLots(tx: TenantTransactionClient, unitId: string, timezone: string, vaccineId: string) {
    const now = this.clock.now();
    const [status] = await tx.$queryRaw<
      {
        expired: boolean;
        expired_vial: boolean;
        blocked: boolean;
        reserved: boolean;
        recalled: boolean;
        pending: boolean;
      }[]
    >`
      SELECT bool_or(l.expires_on < ${todayIn(timezone, now)}::date) AS expired,
             bool_or(vencido.doses > 0) AS expired_vial,
             bool_or(b.blocked > 0) AS blocked, bool_or(b.reserved > 0) AS reserved,
             bool_or(${lotUnderRecall}) AS recalled,
             EXISTS (SELECT 1 FROM stock_pending_items i WHERE i.unit_id = ${unitId}::uuid
                      AND i.vaccine_id = ${vaccineId}::uuid AND i.doses_remaining > 0) AS pending
        FROM stock_balances b
        JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
        JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
        ${expiredVialDoses(now)}
       WHERE b.unit_id = ${unitId}::uuid AND p.vaccine_id = ${vaccineId}::uuid AND b.on_hand > 0`;
    const causes: NonNullable<ApplicationOptions['lotUnavailability']> = (
      ['expired', 'expired_vial', 'recalled', 'blocked', 'reserved', 'pending'] as const
    ).filter((cause) => status?.[cause]);
    if (!causes.length) causes.push('empty');
    return causes;
  }

  /**
   * Lotes da vacina com dose disponível na unidade, não vencidos no fuso dela, na ordem FEFO. O lote com frasco
   * multidose aberto e não vencido vem primeiro (ADR-0038: é o que vence antes). Com a reserva do agendamento
   * (ADR-0018), o lote reservado vem em seguida e conta a dose reservada para esta pessoa.
   */
  async lots(
    tx: TenantTransactionClient,
    unitId: string,
    timezone: string,
    vaccineId: string,
    reservation: { lotId: string; unitId: string } | null = null,
  ): Promise<ApplicationLotOption[]> {
    const today = todayIn(timezone, this.clock.now());
    const reservedLot = reservation && reservation.unitId === unitId ? reservation.lotId : null;
    const rows = await tx.$queryRaw<
      {
        lot_id: string;
        lot_number: string;
        expires_on: Date;
        product_id: string;
        trade_name: string;
        manufacturer: string;
        available: number;
        vial_left: number | null;
        vial_expires_at: Date | null;
      }[]
    >`SELECT l.id AS lot_id, l.lot_number, l.expires_on, p.id AS product_id, p.trade_name, p.manufacturer,
             greatest(b.on_hand - b.reserved - b.blocked - vencido.doses, 0)::int AS available,
             v.vial_left, v.vial_expires_at
        FROM stock_balances b
        JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
        JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
        ${expiredVialDoses(this.clock.now())}
        LEFT JOIN LATERAL (
          SELECT (o.doses_per_vial - o.doses_used)::int AS vial_left, o.expires_at AS vial_expires_at
            FROM stock_open_vials o
           WHERE o.tenant_id = b.tenant_id AND o.unit_id = b.unit_id AND o.lot_id = b.lot_id AND o.status = 'open'
             AND o.expires_at > ${this.clock.now()}
           ORDER BY o.opened_at, o.id
           LIMIT 1) v ON true
       WHERE b.unit_id = ${unitId}::uuid AND p.vaccine_id = ${vaccineId}::uuid
         AND NOT ${lotUnderRecall}
         AND (b.on_hand - b.reserved - b.blocked > vencido.doses OR
             (b.lot_id = ${reservedLot}::uuid AND b.reserved > 0 AND b.on_hand - b.blocked > vencido.doses))
         AND l.expires_on >= ${today}::date
       ORDER BY v.vial_expires_at ASC NULLS LAST, (b.lot_id = ${reservedLot}::uuid) IS TRUE DESC, l.expires_on ASC,
                l.lot_number ASC, l.id ASC`;
    return rows.map((r) => {
      const reserved = r.lot_id === reservedLot;
      const availableDoses = r.available + (reserved ? 1 : 0);
      // ADR-0038: o frasco aberto e não vencido vem primeiro (é o que vence antes); as doses dele, até o disponível.
      const vialLeft = r.vial_left === null ? 0 : Math.min(r.vial_left, availableDoses);
      return {
        lotId: r.lot_id,
        lotNumber: r.lot_number,
        expiresOn: isoDate(r.expires_on),
        productId: r.product_id,
        tradeName: r.trade_name,
        manufacturer: r.manufacturer,
        availableDoses,
        reserved,
        openVial:
          vialLeft > 0 && r.vial_expires_at
            ? { remainingDoses: vialLeft, expiresAt: r.vial_expires_at.toISOString() }
            : null,
      };
    });
  }

  /**
   * (ADR-0068) Os lotes que `lots` não oferece porque o que resta deles está num frasco aberto já vencido. Agora não servem;
   * a dose aplicada antes do vencimento, porém, saiu de lá, e o registro dela não pode ser recusado. `at`: a hora da
   * aplicação, com as mesmas condições de `useOpenVial`. `since`: os que venceram depois desse instante, para a tela oferecer.
   */
  async lateLots(
    tx: TenantTransactionClient,
    unit: { id: string; timezone: string },
    vaccineId: string,
    reservation: { lotId: string; unitId: string } | null,
    when: { at: Date } | { since: Date },
  ): Promise<ApplicationLotOption[]> {
    const now = this.clock.now();
    const reservedLot = reservation && reservation.unitId === unit.id ? reservation.lotId : null;
    const mine = sql`(CASE WHEN b.lot_id = ${reservedLot}::uuid AND b.reserved > 0 THEN 1 ELSE 0 END)`;
    const open =
      'at' in when
        ? sql`o.expires_at > ${when.at} AND o.opened_at < ${when.at}::timestamptz + make_interval(hours => o.open_vial_hours)`
        : sql`o.expires_at > ${when.since}`;
    const rows = await tx.$queryRaw<
      {
        lot_id: string;
        lot_number: string;
        expires_on: Date;
        product_id: string;
        trade_name: string;
        manufacturer: string;
        reserved: boolean;
        left: number;
        vial_expires_at: Date;
      }[]
    >`SELECT l.id AS lot_id, l.lot_number, l.expires_on, p.id AS product_id, p.trade_name, p.manufacturer,
             ${mine} = 1 AS reserved, least(v.vial_left, b.on_hand - b.blocked - b.reserved + ${mine})::int AS left,
             v.vial_expires_at
        FROM stock_balances b
        JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
        JOIN vaccine_products p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
        ${expiredVialDoses(now)}
        JOIN LATERAL (
          SELECT (o.doses_per_vial - o.doses_used)::int AS vial_left, o.expires_at AS vial_expires_at
            FROM stock_open_vials o
           WHERE o.tenant_id = b.tenant_id AND o.unit_id = b.unit_id AND o.lot_id = b.lot_id AND o.status = 'open'
             AND o.expires_at <= ${now} AND ${open}
           ORDER BY o.expires_at DESC, o.id
           LIMIT 1) v ON true
       WHERE b.unit_id = ${unit.id}::uuid AND p.vaccine_id = ${vaccineId}::uuid
         AND NOT ${lotUnderRecall}
         AND b.on_hand - b.blocked - b.reserved + ${mine} > 0
         AND b.on_hand - b.blocked - b.reserved + ${mine} <= vencido.doses
         AND l.expires_on >= ${todayIn(unit.timezone, now)}::date
       ORDER BY v.vial_expires_at DESC, l.lot_number, l.id`;
    return rows.map((r) => ({
      lotId: r.lot_id,
      lotNumber: r.lot_number,
      expiresOn: isoDate(r.expires_on),
      productId: r.product_id,
      tradeName: r.trade_name,
      manufacturer: r.manufacturer,
      availableDoses: r.left,
      reserved: r.reserved,
      openVial: { remainingDoses: r.left, expiresAt: r.vial_expires_at.toISOString() },
    }));
  }

  /** Até quando a pessoa pode registrar uma dose já aplicada nesta unidade (a regra de `effectiveTime`). */
  lateSince(auth: RequestAuth, unitId: string): Date {
    const back = hasAt(auth.grants, unitId, 'applications.reverse')
      ? APPLICATION_BACKDATE_MAX_DAYS * DAY_MS
      : APPLICATION_TIME_TOLERANCE_MINUTES * 60_000;
    return new Date(this.clock.now().getTime() - back);
  }

  /**
   * (0.37.0) Os responsáveis que podem acompanhar a pessoa na aplicação: o vínculo ativo e a pessoa responsável ativa,
   * na ordem do cadastro. Só o id e o nome de exibição (LGPD: quem aplica não lê a ficha).
   */
  async activeGuardians(tx: TenantTransactionClient, personId: string): Promise<ApplicationGuardianOption[]> {
    const links = await tx.patientGuardian.findMany({
      where: { patientId: personId, endedAt: null, guardian: { status: 'active' } },
      select: { guardian: { select: { id: true, fullName: true, socialName: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return links.map((l) => ({ id: l.guardian.id, displayName: displayNameOf(l.guardian) }));
  }

  private isMinor(birthDate: Date | null, timezone: string): boolean {
    return this.youngerThan(18, birthDate, timezone);
  }

  private youngerThan(years: number, birthDate: Date | null, timezone: string): boolean {
    if (!birthDate) return false;
    const today = todayIn(timezone, this.clock.now());
    const [y, m, d] = today.split('-').map(Number) as [number, number, number];
    return birthDate.getTime() > Date.UTC(y - years, m - 1, d);
  }

  async view(tx: TenantTransactionClient, tenantId: string, id: string): Promise<VaccineApplication> {
    const [r] = await tx.$queryRaw<ApplicationRow[]>`
      SELECT a.id, a.unit_id, u.name AS unit_name, a.patient_person_id,
             coalesce(pt.social_name, pt.full_name) AS patient_name, a.guardian_person_id,
             coalesce(g.social_name, g.full_name) AS guardian_name, a.vaccine_id, v.name AS vaccine_name,
             v.card_group AS vaccine_card_group, a.product_id, p.trade_name, p.manufacturer, a.lot_id, l.lot_number, l.expires_on, a.dose, a.route,
             a.site, a.applied_at, a.applied_by, ua.name AS applier_name, a.vaccinator_council,
             a.vaccinator_number, a.vaccinator_uf, a.entitlement_id, s.number AS sale_number,
             a.screening_version, a.alerts, a.reversed_at, a.reversed_by, ur.name AS reverser_name,
             a.reversal_reason, a.reversal_loss_movement_id, vp.name AS package_name
        FROM vaccine_applications a
        JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
        JOIN patients pt ON pt.tenant_id = a.tenant_id AND pt.id = a.patient_person_id
        LEFT JOIN patients g ON g.tenant_id = a.tenant_id AND g.id = a.guardian_person_id
        JOIN vaccines v ON v.tenant_id = a.tenant_id AND v.id = a.vaccine_id
        JOIN vaccine_products p ON p.tenant_id = a.tenant_id AND p.id = a.product_id
        JOIN stock_lots l ON l.tenant_id = a.tenant_id AND l.id = a.lot_id
        JOIN users ua ON ua.tenant_id = a.tenant_id AND ua.id = a.applied_by
        LEFT JOIN users ur ON ur.tenant_id = a.tenant_id AND ur.id = a.reversed_by
        JOIN dose_entitlements e ON e.tenant_id = a.tenant_id AND e.id = a.entitlement_id
        JOIN sales s ON s.tenant_id = e.tenant_id AND s.id = e.sale_id
        JOIN sale_items si ON si.tenant_id = e.tenant_id AND si.id = e.sale_item_id
        LEFT JOIN vaccine_packages vp ON vp.tenant_id = si.tenant_id AND vp.id = si.package_id
       WHERE a.id = ${id}::uuid`;
    if (!r) throw new ProblemException('resource.not_found');
    const owner = { tenantId, patientId: r.patient_person_id };
    return {
      id: r.id,
      patient: { personId: r.patient_person_id, name: r.patient_name },
      guardian: r.guardian_person_id ? { personId: r.guardian_person_id, name: r.guardian_name ?? '' } : null,
      unit: { id: r.unit_id, name: r.unit_name },
      vaccine: {
        id: r.vaccine_id,
        name: r.vaccine_name,
        cardGroup: r.vaccine_card_group as VaccineCardGroup | null,
      },
      product: { id: r.product_id, tradeName: r.trade_name, manufacturer: r.manufacturer },
      lot: { id: r.lot_id, number: r.lot_number, expiresOn: isoDate(r.expires_on) },
      dose: r.dose as ApplicationDose,
      route: r.route as VaccineRoute,
      site: r.site as ApplicationSite,
      applied: { at: r.applied_at.toISOString(), userId: r.applied_by, name: r.applier_name },
      vaccinatorRegistry: {
        council: r.vaccinator_council as 'COREN' | 'CRM' | 'CRF',
        number: r.vaccinator_number,
        uf: r.vaccinator_uf,
      },
      entitlementId: r.entitlement_id,
      saleNumber: r.sale_number,
      screeningVersion: r.screening_version,
      alerts: r.alerts as ('screening_risk' | 'lot_outside_fefo')[],
      reversed:
        r.reversed_at && r.reversed_by && r.reversal_reason
          ? {
              at: r.reversed_at.toISOString(),
              userId: r.reversed_by,
              name: r.reverser_name ?? '',
              reason: this.pii.openNote(owner, 'application_note', r.reversal_reason),
            }
          : null,
      productDiscarded: r.reversal_loss_movement_id !== null,
      origin: { kind: r.package_name === null ? 'single' : 'package', packageName: r.package_name },
      officialRecord: await this.officialRecord(tx, r.id),
    };
  }

  /** M09 C-27b: o envio do registro à RNDS e, depois do estorno, o do cancelamento. */
  private async officialRecord(
    tx: TenantTransactionClient,
    applicationId: string,
  ): Promise<VaccineApplication['officialRecord']> {
    const rows = await tx.rndsOutbox.findMany({ where: { applicationId } });
    const register = rows.find((o) => o.kind === 'register');
    if (!register) return null;
    const send = (o: (typeof rows)[number]) => ({
      status: o.status as OfficialRecordStatus,
      environment: o.environment as OfficialRecordEnvironment | null,
      externalId: o.externalId,
      attempts: o.attempts,
      error: o.lastErrorCode ? { code: o.lastErrorCode, message: o.lastErrorMessage ?? '' } : null,
      confirmedAt: o.confirmedAt?.toISOString() ?? null,
      updatedAt: o.updatedAt.toISOString(),
      // (0.88.0, ADR-0066) Por que a linha não segue, e o estorno que espera a decisão de uma pessoa.
      resolution:
        o.status !== 'skipped'
          ? null
          : o.decision === 'external'
            ? ('external' as const)
            : o.decision === 'keep'
              ? ('kept' as const)
              : null,
      awaitingDecision:
        o.kind === 'cancel' && o.status === 'pending' && o.decision === null && register.status === 'confirmed',
    });
    const cancel = rows.find((o) => o.kind === 'cancel');
    const replacement = rows.find((o) => o.kind === 'replace');
    return {
      ...send(register),
      contextPending: !cancel && canCompleteRia(register),
      cancellation: cancel ? send(cancel) : null,
      replacement: replacement ? send(replacement) : null,
    };
  }

  /** A apresentação é uma BCG (código 15 do SI-PNI)? O perfil oficial pede o contato com hanseníase só nela. */
  private async asksLeprosyContact(tx: TenantTransactionClient, productId: string): Promise<boolean> {
    const product = await tx.vaccineProduct.findUniqueOrThrow({
      where: { id: productId },
      select: { sipniCode: true, vaccine: { select: { sipniCode: true } } },
    });
    return (product.sipniCode ?? product.vaccine.sipniCode) === RNDS_LEPROSY_CONTACT_CODE;
  }

  /** Só o vacinador da aplicação pode complementar, uma vez, o contexto ausente. Segue a ordem de travas do estorno. */
  async completeRiaContext(
    auth: RequestAuth,
    client: ClientInfo,
    id: string,
    input: RiaContextCompletion,
  ): Promise<VaccineApplication> {
    const tenantId = auth.session.tenantId;
    if (!hasAt(auth.grants, input.unitId, 'applications.write')) throw new ProblemException('resource.not_found');
    return this.db.run(async (tx) => {
      const [application] = await tx.$queryRaw<{ patient_id: string; product_id: string }[]>`
        SELECT a.patient_person_id AS patient_id, a.product_id
          FROM vaccine_applications a
          JOIN professional_registries r ON r.tenant_id=a.tenant_id AND r.user_id=a.applied_by
            AND (r.council,r.number,r.uf)=(a.vaccinator_council,a.vaccinator_number,a.vaccinator_uf)
         WHERE a.tenant_id=${tenantId}::uuid AND a.id=${id}::uuid AND a.unit_id=${input.unitId}::uuid
           AND a.applied_by=${auth.user.id}::uuid AND a.reversed_at IS NULL
         FOR UPDATE OF a FOR SHARE OF r`;
      if (!application) throw new ProblemException('resource.not_found');
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM rnds_outbox WHERE application_id=${id}::uuid AND unit_id=${input.unitId}::uuid
            AND kind='register' FOR UPDATE`;
      if (!locked) throw new ProblemException('resource.not_found');
      const target = await tx.rndsOutbox.findUniqueOrThrow({ where: { id: locked.id } });
      if (!canCompleteRia(target)) throw new ProblemException('application.official_record_not_retryable');
      if (input.ria.leprosyContact === undefined && (await this.asksLeprosyContact(tx, application.product_id)))
        throw new ProblemException('validation_failed', {
          errors: [{ path: 'ria.leprosyContact', message: 'Na BCG, informe se a pessoa tem contato com hanseníase' }],
        });
      const contextSealed = this.pii.sealNote(
        { tenantId, patientId: application.patient_id },
        'application_note',
        JSON.stringify({ applicationId: target.applicationId, ...input.ria, reason: input.reason }),
      );
      const now = this.clock.now();
      await tx.rndsOutbox.update({
        where: { id: locked.id },
        data: {
          contextSealed,
          status: 'pending',
          nextAttemptAt: now,
          updatedAt: now,
          lastErrorCode: null,
          lastErrorMessage: null,
        },
      });
      await tx.rndsEvent.create({
        data: {
          tenantId,
          applicationId: id,
          outboxId: locked.id,
          kind: 'resumed',
          occurredAt: now,
          actorUserId: auth.user.id,
          code: 'CONTEXTO',
        },
      });
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: input.unitId,
          action: 'application.official_context_completed',
          entityType: 'vaccine_application',
          entityId: id,
          changes: { kind: 'register', attempts: target.attempts },
        },
        tx,
      );
      return this.view(tx, tenantId, id);
    });
  }

  // ================================================================ reprocessar o envio oficial (M09 C-27b)

  /**
   * Reprocessa o envio com erro (o registro ou o cancelamento): volta à fila na mesma linha, sem nova aplicação nem
   * novo envio. Quem aplica na unidade da aplicação; auditado.
   */
  async retryOfficialRecord(auth: RequestAuth, client: ClientInfo, id: string): Promise<VaccineApplication> {
    const tenantId = auth.session.tenantId;
    return this.db.run(async (tx) => {
      const app = await tx.vaccineApplication.findUnique({ where: { id }, select: { id: true, unitId: true } });
      if (!app || !hasAt(auth.grants, app.unitId, 'applications.write')) {
        throw new ProblemException('resource.not_found');
      }
      const failed = await tx.$queryRaw<{ id: string; kind: string; attempts: number }[]>`
        SELECT id, kind, attempts FROM rnds_outbox
         WHERE application_id = ${app.id}::uuid AND status = 'error' AND NOT (last_error_code = ANY(${OFFICIAL_RECORD_REVIEW_CODES}::text[]))
         ORDER BY kind DESC FOR UPDATE`;
      const target = failed[0];
      if (!target) throw new ProblemException('application.official_record_not_retryable');
      const now = this.clock.now();
      await tx.rndsOutbox.update({
        where: { id: target.id },
        data: { status: 'pending', nextAttemptAt: now, updatedAt: now, failures: 0 },
      });
      const view = await this.view(tx, tenantId, app.id);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId: app.unitId,
          unitName: view.unit.name,
          action: 'application.official_record_retried',
          entityType: 'vaccine_application',
          entityId: app.id,
          entityLabel: view.vaccine.name,
          changes: { kind: target.kind, attempts: target.attempts },
        },
        tx,
      );
      return view;
    });
  }
}

function canCompleteRia(row: {
  status: string;
  attempts: number;
  contextSealed: unknown;
  externalId: string | null;
  lastErrorCode: string | null;
}): boolean {
  return (
    // A BCG informada sem o contato com hanseníase volta para completar (`RNDS-CONTEXTO`).
    (!row.contextSealed || row.lastErrorCode === 'RNDS-CONTEXTO') &&
    !row.externalId &&
    ['pending', 'error'].includes(row.status) &&
    ((row.status === 'pending' && row.attempts === 0 && !row.lastErrorCode) ||
      ['RNDS-FALTA', 'RNDS-CONTEXTO', 'RNDS-CREDENCIAMENTO'].includes(row.lastErrorCode ?? ''))
  );
}
