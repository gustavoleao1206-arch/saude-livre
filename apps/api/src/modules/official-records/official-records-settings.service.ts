import { Inject, Injectable } from '@nestjs/common';
import {
  OFFICIAL_RECORD_CHANNEL_MESSAGES,
  type OfficialRecordCheck,
  type OfficialRecordConnectionTest,
  type OfficialRecordSettings,
  type OfficialRecordSettingsUpdateSchema,
  type OfficialRecordUnitSettings,
  RNDS_IMMUNOBIOLOGICALS,
  RNDS_TERMINOLOGY,
} from '@sl/contracts';
import type { z } from 'zod';
import { actorOf } from '../../core/audit/actor.js';
import { AuditService } from '../../core/audit/audit.service.js';
import type { RequestAuth } from '../../core/auth/request-auth.js';
import { ClockService } from '../../core/clock/clock.service.js';
import { ProblemException } from '../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../core/http/client-info.js';
import { TenantDb } from '../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';
import { officialRecordsSql } from './official-records-query.js';
import { RndsChannelService, type RndsChannelView } from './rnds-channel.service.js';
import { RNDS_ACCESS_CODES, rndsIssue } from './rnds-errors.js';
import { RNDS_PROVIDER, type RndsProvider } from './rnds-provider.js';

type UpdateInput = z.output<typeof OfficialRecordSettingsUpdateSchema>;

const DAY_MS = 86_400_000;
/** Avisa a renovação com um mês de folga. */
const WARN_DAYS = 30;
/** Tolerância entre o relógio de quem salva e o do servidor. */
const START_TOLERANCE_MS = 5 * 60_000;
const ACTIVE_VACCINES = RNDS_IMMUNOBIOLOGICALS.filter((i) => !i.inactive).map((i) => i.code);

const daysUntil = (date: Date, now: Date): number => Math.ceil((date.getTime() - now.getTime()) / DAY_MS);
const plural = (n: number, one: string, many: string): string => `${String(n)} ${n === 1 ? one : many}`;

/**
 * A configuração do envio de cada unidade (ADR-0066), só para quem administra unidades. Nenhum segredo passa por aqui: o
 * certificado é o A1 do CNPJ, já guardado no cofre do servidor, e a tela só vê a validade dele.
 */
@Injectable()
export class OfficialRecordsSettingsService {
  constructor(
    private readonly db: TenantDb,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
    private readonly channels: RndsChannelService,
    @Inject(RNDS_PROVIDER) private readonly provider: RndsProvider,
  ) {}

  async read(auth: RequestAuth): Promise<OfficialRecordSettings> {
    return this.db.run(async (tx) => {
      const views = await this.channels.views(
        tx,
        auth.units.map((u) => u.id),
      );
      const units: OfficialRecordUnitSettings[] = [];
      for (const view of views) units.push(await this.unit(tx, view));
      const now = this.clock.now();
      const due = new Date(Date.parse(RNDS_TERMINOLOGY.reviewedOn) + RNDS_TERMINOLOGY.reviewEveryDays * DAY_MS);
      return {
        provider: this.provider.name,
        environment: this.provider.environment ?? this.channels.environment,
        units,
        terminology: {
          profile: `${RNDS_TERMINOLOGY.profile.name} ${RNDS_TERMINOLOGY.profile.version}`,
          profileDate: RNDS_TERMINOLOGY.profile.publishedOn,
          doses: `${RNDS_TERMINOLOGY.privateDoses.name}, versão ${RNDS_TERMINOLOGY.privateDoses.version}`,
          dosesDate: RNDS_TERMINOLOGY.privateDoses.publishedOn,
          reviewedOn: RNDS_TERMINOLOGY.reviewedOn,
          reviewDueOn: due.toISOString().slice(0, 10),
          overdue: now.getTime() >= due.getTime() + DAY_MS,
        },
      };
    });
  }

  async update(
    auth: RequestAuth,
    client: ClientInfo,
    unitId: string,
    input: UpdateInput,
  ): Promise<OfficialRecordUnitSettings> {
    return this.db.run(async (tx) => {
      const now = this.clock.now();
      const before = await this.locked(tx, auth, unitId);
      const current = before.settings;
      if ((current?.version ?? null) !== (input.version ?? null))
        throw new ProblemException('resource.version_conflict');

      const validUntil = input.validUntil ? new Date(`${input.validUntil}T00:00:00.000Z`) : null;
      // A validade renovada não muda o acesso: só o número do solicitante e o CNES pedem outro teste.
      const credentialChanged =
        !current || current.requesterId !== input.requesterId || current.authorizedCnes !== input.authorizedCnes;
      const sendsFrom = input.sendsFrom ? new Date(input.sendsFrom) : (current?.sendsFrom ?? null);
      const startChanged = (current?.sendsFrom?.getTime() ?? null) !== (sendsFrom?.getTime() ?? null);
      if (startChanged && sendsFrom && sendsFrom.getTime() < now.getTime() - START_TOLERANCE_MS)
        throw new ProblemException('official_record.start_in_past');
      // A credencial nova precisa do teste antes de ligar; o CNES, o certificado e a conexão precisam estar em ordem. A
      // unidade já ligada continua ligada mesmo com a RNDS fora do ar: salvar outro campo não pausa o envio.
      const staysOn = current?.enabled === true && !startChanged;
      if (input.enabled && (credentialChanged || !(staysOn || this.ready(before))))
        throw new ProblemException('official_record.channel_not_ready');

      const confirmSole = input.enabled && (!current?.soleSenderAt || startChanged);
      const data = {
        requesterId: input.requesterId,
        authorizedCnes: input.authorizedCnes,
        validUntil,
        sendsFrom,
        enabled: input.enabled,
        updatedAt: now,
        updatedBy: auth.user.id,
        ...(confirmSole ? { soleSenderAt: now, soleSenderBy: auth.user.id } : {}),
        ...(credentialChanged ? { connectionAt: null, connectionOk: null, connectionCode: null } : {}),
      };
      if (current)
        await tx.rndsUnitSettings.update({ where: { id: current.id }, data: { ...data, version: { increment: 1 } } });
      else
        await tx.rndsUnitSettings.create({
          data: {
            ...data,
            tenantId: auth.session.tenantId,
            unitId,
            environment: this.channels.environment,
            createdAt: now,
          },
        });
      // O que parou por falta de acesso volta à fila; o resto espera a própria correção.
      if (input.enabled) await this.releaseAccess(tx, unitId, now);
      const [view] = await this.channels.views(tx, [unitId]);
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId,
          unitName: view!.name,
          action: 'official_records.settings_changed',
          entityType: 'unit',
          entityId: unitId,
          entityLabel: view!.name,
          changes: {
            environment: this.channels.environment,
            sending: input.enabled,
            sendingBefore: current?.enabled ?? null,
            sendsFrom: sendsFrom?.toISOString() ?? null,
            credentialChanged,
          },
        },
        tx,
      );
      return this.unit(tx, view!);
    });
  }

  /** Entra na RNDS e lê a descrição do serviço. Não cria registro nem dose. */
  async test(auth: RequestAuth, client: ClientInfo, unitId: string): Promise<OfficialRecordConnectionTest> {
    const name = auth.units.find((u) => u.id === unitId)?.name;
    if (!name) throw new ProblemException('resource.not_found');
    const result = await this.provider
      .test(auth.session.tenantId, unitId)
      .catch(() => ({ ok: false, code: 'RNDS-ACESSO' }));
    if (!result) throw new ProblemException('official_record.channel_not_ready');
    return this.db.run(async (tx) => {
      const [view] = await this.channels.views(tx, [unitId]);
      if (result.ok && view?.settings?.enabled) await this.releaseAccess(tx, unitId, this.clock.now());
      await this.audit.record(
        {
          ...actorOf(auth, client),
          unitId,
          unitName: name,
          action: 'official_records.connection_tested',
          entityType: 'unit',
          entityId: unitId,
          entityLabel: name,
          outcome: result.ok ? 'success' : 'failure',
          changes: { environment: this.channels.environment, code: result.code },
        },
        tx,
      );
      return {
        ok: result.ok,
        message: result.ok ? 'Conexão confirmada. Nenhum registro foi criado.' : rndsIssue(result.code).message,
        settings: await this.unit(tx, view!),
      };
    });
  }

  // ---------------------------------------------------------------- apoio

  /** O acesso voltou: o que parou ou esperava por ele sai agora. */
  private async releaseAccess(tx: TenantTransactionClient, unitId: string, now: Date): Promise<void> {
    await tx.rndsOutbox.updateMany({
      where: {
        unitId,
        status: { in: ['error', 'pending'] },
        lastErrorCode: { in: RNDS_ACCESS_CODES },
        OR: [{ environment: null }, { environment: this.channels.environment }],
      },
      data: { status: 'pending', nextAttemptAt: now, updatedAt: now, failures: 0 },
    });
  }

  private async locked(tx: TenantTransactionClient, auth: RequestAuth, unitId: string): Promise<RndsChannelView> {
    if (!auth.units.some((u) => u.id === unitId)) throw new ProblemException('resource.not_found');
    await tx.$queryRaw`SELECT id FROM units WHERE id = ${unitId}::uuid FOR UPDATE`;
    const [view] = await this.channels.views(tx, [unitId]);
    if (!view) throw new ProblemException('resource.not_found');
    return view;
  }

  /** Tudo em ordem, com o teste feito: só falta ligar. */
  private ready(view: RndsChannelView): boolean {
    return ['off', 'ready'].includes(view.state) && view.settings?.connectionOk === true;
  }

  private async unit(tx: TenantTransactionClient, view: RndsChannelView): Promise<OfficialRecordUnitSettings> {
    const now = this.clock.now();
    const { settings, certificate } = view;
    const author = settings
      ? await tx.user.findUnique({ where: { id: settings.updatedBy }, select: { name: true } })
      : null;
    return {
      unit: { id: view.unitId, name: view.name, uf: view.uf, cnes: view.cnes, timezone: view.timezone },
      channel: view.state,
      credential: settings
        ? {
            requesterId: settings.requesterId,
            authorizedCnes: settings.authorizedCnes,
            validUntil: settings.validUntil?.toISOString().slice(0, 10) ?? null,
            sendsFrom: settings.sendsFrom?.toISOString() ?? null,
            enabled: settings.enabled,
            version: settings.version,
            updated: { at: settings.updatedAt.toISOString(), name: author?.name ?? 'Usuário removido' },
          }
        : null,
      certificate: certificate
        ? {
            validUntil: certificate.notAfter.toISOString(),
            expired: certificate.notAfter <= now,
            daysLeft: Math.max(0, daysUntil(certificate.notAfter, now)),
          }
        : null,
      connection:
        settings?.connectionAt && settings.connectionOk !== null
          ? {
              at: settings.connectionAt.toISOString(),
              ok: settings.connectionOk,
              message: settings.connectionOk ? 'Conexão confirmada.' : rndsIssue(settings.connectionCode ?? '').message,
            }
          : null,
      checks: await this.checks(tx, view, now),
      readyToEnable: this.ready(view),
    };
  }

  private async checks(tx: TenantTransactionClient, view: RndsChannelView, now: Date): Promise<OfficialRecordCheck[]> {
    const { settings, certificate, cnes, unitId } = view;
    const check = (
      key: OfficialRecordCheck['key'],
      label: string,
      status: OfficialRecordCheck['status'],
      message: string,
    ): OfficialRecordCheck => ({ key, label, status, message });

    const credential = (): OfficialRecordCheck => {
      const label = 'Credencial da RNDS';
      if (!settings)
        return check('credential', label, 'pending', OFFICIAL_RECORD_CHANNEL_MESSAGES.not_configured.message);
      if (cnes && cnes !== settings.authorizedCnes)
        return check('credential', label, 'pending', OFFICIAL_RECORD_CHANNEL_MESSAGES.cnes_mismatch.message);
      if (!settings.validUntil) return check('credential', label, 'ok', 'Cadastrada para o CNES desta unidade.');
      const left = daysUntil(settings.validUntil, now) + 1;
      if (left <= 0)
        return check('credential', label, 'pending', OFFICIAL_RECORD_CHANNEL_MESSAGES.credential_expired.message);
      return left <= WARN_DAYS
        ? check('credential', label, 'warning', `Vence em ${plural(left, 'dia', 'dias')}. Peça a renovação.`)
        : check('credential', label, 'ok', 'Cadastrada para o CNES desta unidade.');
    };
    const certificateCheck = (): OfficialRecordCheck => {
      const label = 'Certificado digital';
      if (!certificate)
        return check('certificate', label, 'pending', OFFICIAL_RECORD_CHANNEL_MESSAGES.certificate_missing.message);
      const left = daysUntil(certificate.notAfter, now);
      if (left <= 0)
        return check('certificate', label, 'pending', OFFICIAL_RECORD_CHANNEL_MESSAGES.certificate_expired.message);
      return left <= WARN_DAYS
        ? check('certificate', label, 'warning', `Vence em ${plural(left, 'dia', 'dias')}. Providencie o novo.`)
        : check('certificate', label, 'ok', 'O A1 do CNPJ da unidade está válido.');
    };
    const environment = (): OfficialRecordCheck => {
      const label = 'Ambiente';
      if (this.provider.name === 'disabled')
        return check('environment', label, 'pending', 'O envio oficial ainda não foi liberado no servidor.');
      if (this.provider.name === 'simulated')
        return check('environment', label, 'warning', 'Demonstração: nenhum registro sai para a RNDS.');
      return this.channels.environment === 'production'
        ? check('environment', label, 'ok', 'Produção: os registros têm valor oficial.')
        : check('environment', label, 'warning', 'Homologação: os registros são de teste, sem valor oficial.');
    };
    const connection = (): OfficialRecordCheck => {
      const label = 'Conexão';
      if (!settings?.connectionAt)
        return check('connection', label, 'pending', 'Ainda não testada com esta credencial.');
      return settings.connectionOk
        ? check('connection', label, 'ok', 'A RNDS aceitou a credencial.')
        : check('connection', label, 'pending', rndsIssue(settings.connectionCode ?? '').message);
    };

    const since = new Date(now.getTime() - 90 * DAY_MS);
    const [people] = await tx.$queryRaw<{ total: number }[]>`
      SELECT count(DISTINCT a.applied_by)::int AS total
        FROM vaccine_applications a
        JOIN professional_registries r ON r.tenant_id = a.tenant_id AND r.user_id = a.applied_by
       WHERE a.unit_id = ${unitId}::uuid AND a.applied_at >= ${since} AND r.cns_ciphertext IS NULL`;
    const [products] = await tx.$queryRaw<{ total: number }[]>`
      SELECT count(DISTINCT vp.id)::int AS total
        FROM stock_balances b
        JOIN stock_lots l ON l.tenant_id = b.tenant_id AND l.id = b.lot_id
        JOIN vaccine_products vp ON vp.tenant_id = l.tenant_id AND vp.id = l.product_id
        JOIN vaccines v ON v.tenant_id = vp.tenant_id AND v.id = vp.vaccine_id
       WHERE b.unit_id = ${unitId}::uuid AND b.on_hand > 0
         AND (vp.rnds_manufacturer_code IS NULL
              OR NOT coalesce(coalesce(vp.sipni_code, v.sipni_code) = ANY(${ACTIVE_VACCINES}::text[]), false))`;
    const query = officialRecordsSql(
      { unitIds: [unitId] },
      [view],
      { provider: this.provider.name, environment: this.provider.environment, now },
      { vaccines: [], users: [] },
    );
    const [queue] = await tx.$queryRaw<{ action: number; before: number }[]>`
      SELECT count(*) FILTER (WHERE x.bucket = 1 OR (x.bucket = 0 AND x.state IN
                 ('missing_data', 'rejected', 'exhausted', 'exclusion_decision')))::int AS action,
             count(*) FILTER (WHERE x.state = 'before_start')::int AS before
        FROM (${query}) x`;
    const action = queue?.action ?? 0;
    const old = queue?.before ?? 0;
    return [
      cnes
        ? check('cnes', 'CNES da unidade', 'ok', 'Preenchido no cadastro da unidade.')
        : check('cnes', 'CNES da unidade', 'pending', OFFICIAL_RECORD_CHANNEL_MESSAGES.cnes_missing.message),
      credential(),
      certificateCheck(),
      environment(),
      connection(),
      people?.total
        ? check(
            'professionals',
            'CNS de quem aplica',
            'warning',
            `Falta o CNS de ${plural(people.total, 'profissional que aplicou', 'profissionais que aplicaram')} nos últimos 90 dias.`,
          )
        : check('professionals', 'CNS de quem aplica', 'ok', 'Quem aplicou nos últimos 90 dias tem o CNS no cadastro.'),
      products?.total
        ? check(
            'vaccines',
            'Códigos das vacinas',
            'warning',
            `${plural(products.total, 'apresentação em estoque está', 'apresentações em estoque estão')} sem o código oficial da vacina ou do fabricante.`,
          )
        : check('vaccines', 'Códigos das vacinas', 'ok', 'As vacinas em estoque têm os códigos oficiais.'),
      action || old
        ? check(
            'queue',
            'Fila',
            'warning',
            [
              action ? `${plural(action, 'dose exige', 'doses exigem')} ação.` : '',
              old ? `${plural(old, 'dose anterior', 'doses anteriores')} ao início para conferir.` : '',
            ]
              .filter(Boolean)
              .join(' '),
          )
        : check('queue', 'Fila', 'ok', 'Nada parado nesta unidade.'),
    ];
  }
}
