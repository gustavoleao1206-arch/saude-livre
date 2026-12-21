import { readFileSync } from 'node:fs';
import { Inject, Injectable } from '@nestjs/common';
import {
  canonicalDpsSeries,
  FISCAL_NATIONAL_TEST_AMOUNT,
  FISCAL_NATIONAL_TEST_PREFIX,
  type FiscalNationalTest,
  fiscalMunicipalityBlocked,
} from '@sl/contracts';
import { actorOf } from '../../../core/audit/actor.js';
import { AuditService } from '../../../core/audit/audit.service.js';
import type { RequestAuth } from '../../../core/auth/request-auth.js';
import { ClockService } from '../../../core/clock/clock.service.js';
import { APP_ENV } from '../../../core/config/config.module.js';
import type { Env } from '../../../core/config/env.js';
import { ProblemException, type ProblemFieldError } from '../../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../../core/http/client-info.js';
import { TenantInactiveError, tenantStillActive } from '../../../core/tenancy/tenant-active.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { todayIn } from '../../patients/patient-rules.js';
import { FiscalCertificatesService } from '../fiscal-certificates.service.js';
import { reserveDpsNumber } from '../fiscal-dps-sequence.js';
import { approximateRatesFor, IBPT_TIMEZONE } from '../ibpt/ibpt-rates.js';
import { buildDps, DpsInputError } from './dps.js';
import { NFSE_APP_VERSION } from './national-fiscal-provider.js';
import { gzipBase64, SEFIN_FIELDS, SEFIN_PATHS, sefinString, sefinTestErrors } from './sefin-api.js';
import { SefinClient, SefinTransportError, type SefinResponse, type SefinTls } from './sefin-client.js';
import { signXml } from './xml-signer.js';

/** Folga de relógio: dhEmi não pode passar do processamento na Sefin (E0008). */
const CLOCK_MARGIN_MS = 60_000;

interface PreparedTest {
  readonly cnpj: string;
  readonly corporateName: string;
  readonly dpsId: string;
  readonly series: string;
  readonly number: bigint;
  readonly approximateSource: string;
  readonly signedXml: string;
  readonly tls: SefinTls;
}

type Answer = Pick<FiscalNationalTest, 'outcome' | 'accessKey' | 'nfseNumber' | 'errors'>;

/**
 * Teste do XML na Produção Restrita, por CNPJ (ADR-0049 §4.11): a DPS sai com a configuração gravada do CNPJ e o A1 dele,
 * sem tomador (nenhum dado de paciente), de R$ 1,00, na numeração de homologação. Não passa pela fila, não cria nota e não
 * muda o ambiente nem a emissão automática: vale mesmo com o emissor nacional desligado. O número é gasto antes do envio,
 * como nas notas: um teste sem resposta não reusa o número.
 */
@Injectable()
export class FiscalNationalTestService {
  constructor(
    private readonly db: TenantDb,
    private readonly certificates: FiscalCertificatesService,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    @Inject(APP_ENV)
    private readonly env: Pick<Env, 'NFSE_SEFIN_URL_HOMOLOGATION' | 'NFSE_SEFIN_CA_FILE' | 'NFSE_SIGNATURE_ALGORITHM'>,
  ) {}

  async send(auth: RequestAuth, client: ClientInfo, legalEntityId: string): Promise<FiscalNationalTest> {
    const now = this.clock.now();
    const prepared = await this.db.run((tx) => this.prepare(tx, auth.session.tenantId, legalEntityId, now));
    const answer = await this.post(prepared);
    const result: FiscalNationalTest = {
      legalEntityId,
      environment: 'homologation',
      sentAt: now.toISOString(),
      dpsId: prepared.dpsId,
      series: prepared.series,
      number: prepared.number.toString(),
      ...answer,
      municipalityBlocked: answer.outcome === 'rejected' && fiscalMunicipalityBlocked(answer.errors),
      approximateSource: prepared.approximateSource,
      dpsXml: prepared.signedXml,
    };
    await this.db.run((tx) =>
      this.audit.record(
        {
          ...actorOf(auth, client),
          action: 'fiscal.national_test_sent',
          entityType: 'fiscal_settings',
          entityId: legalEntityId,
          entityLabel: prepared.corporateName,
          changes: {
            result: answer.outcome,
            dpsId: prepared.dpsId,
            errorCodes: answer.errors.map((e) => e.code),
          },
        },
        tx,
      ),
    );
    return result;
  }

  private async prepare(
    tx: TenantTransactionClient,
    tenantId: string,
    legalEntityId: string,
    now: Date,
  ): Promise<PreparedTest> {
    // A mesma trava da emissão: a numeração e a configuração do CNPJ não mudam no meio.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`fiscal_settings:${legalEntityId}`}))`;
    if (!(await tenantStillActive(tx, tenantId))) throw new TenantInactiveError();
    const entity = await tx.legalEntity.findUnique({
      where: { id: legalEntityId },
      select: { cnpj: true, corporateName: true },
    });
    if (!entity) throw new ProblemException('resource.not_found');
    const a1 = await this.certificates.openActive(tx, tenantId, legalEntityId);
    if (!a1 || a1.notAfter.getTime() <= now.getTime()) {
      throw new ProblemException('fiscal.national_test_certificate');
    }
    const settings = await tx.fiscalSettings.findFirst({ where: { legalEntityId } });
    const approximate = settings ? await approximateRatesFor(tx, settings, todayIn(IBPT_TIMEZONE, now)) : null;
    const missing: ProblemFieldError[] = [];
    const need = (ok: unknown, path: string, message: string) => {
      if (!ok) missing.push({ path, message });
    };
    need(settings?.municipalityCode, 'municipalityCode', 'Código IBGE do município');
    need(settings?.serviceCode, 'serviceCode', 'Código de tributação nacional do serviço');
    need(settings?.serviceDescription?.trim(), 'serviceDescription', 'Descrição do serviço');
    need(settings?.nbsCode, 'national.nbsCode', 'Código NBS');
    need(settings?.dpsSeries, 'national.dpsSeries', 'Série da DPS');
    need(settings?.ibsCbsCst, 'national.ibsCbs.cst', 'CST do IBS e da CBS');
    need(settings?.ibsCbsClassCode, 'national.ibsCbs.classCode', 'Classificação tributária');
    // Percentual inventado ou zerado não entra em DPS, nem na de teste (ADR-0049 §4.9).
    need(approximate, 'national.approximateTaxes', 'Tributos aproximados: tabela do IBPT ou os percentuais digitados');
    if (!settings || missing.length > 0)
      throw new ProblemException('fiscal.national_test_incomplete', { errors: missing });

    const series = canonicalDpsSeries(settings.dpsSeries!);
    const number = await reserveDpsNumber(tx, {
      tenantId,
      legalEntityId,
      environment: 'homologation',
      series,
      floor: 1n,
      now,
    });
    let built: ReturnType<typeof buildDps>;
    try {
      built = buildDps({
        environment: 'homologation',
        issuedAt: new Date(now.getTime() - CLOCK_MARGIN_MS),
        competenceAt: now,
        appVersion: NFSE_APP_VERSION,
        series,
        number,
        municipalityCode: settings.municipalityCode!,
        provider: {
          cnpj: entity.cnpj,
          municipalRegistration: settings.municipalRegistration,
          specialTaxRegime: settings.specialTaxRegime,
        },
        taker: null,
        service: {
          nationalCode: settings.serviceCode!,
          municipalCode: settings.municipalTaxCode,
          nbsCode: settings.nbsCode!,
          description: `${FISCAL_NATIONAL_TEST_PREFIX} ${settings.serviceDescription!.trim()}`,
        },
        additionalInfo: `Teste do XML na Produção Restrita. Tributos aproximados: ${approximate!.source}.`,
        amount: FISCAL_NATIONAL_TEST_AMOUNT,
        issRate: settings.sendIssRate ? settings.issRate.toFixed(2) : null,
        approximateTaxes: {
          federal: approximate!.federal,
          state: approximate!.state,
          municipal: approximate!.municipal,
        },
        ibsCbs: {
          cst: settings.ibsCbsCst!,
          classCode: settings.ibsCbsClassCode!,
          operationIndicator: settings.ibsCbsOperationIndicator,
        },
      });
    } catch (error) {
      // A configuração não forma uma DPS válida: o mesmo motivo que recusaria a nota.
      if (error instanceof DpsInputError) {
        throw new ProblemException('fiscal.national_test_incomplete', {
          errors: [{ path: error.field, message: error.message }],
        });
      }
      throw error;
    }
    return {
      cnpj: entity.cnpj,
      corporateName: entity.corporateName,
      dpsId: built.id,
      series,
      number,
      approximateSource: approximate!.version
        ? `${approximate!.source} (${approximate!.version})`
        : approximate!.source,
      signedXml: signXml(built.xml, 'infDPS', a1, this.env.NFSE_SIGNATURE_ALGORITHM),
      tls: {
        privateKeyPem: a1.privateKeyPem,
        certificatePem: a1.certificatePem,
        chainPem: a1.chainPem,
        extraCaPem: this.env.NFSE_SEFIN_CA_FILE ? readFileSync(this.env.NFSE_SEFIN_CA_FILE, 'utf8') : null,
      },
    };
  }

  /** Sempre a Produção Restrita: a URL de produção nem é lida aqui. */
  private async post(prepared: PreparedTest): Promise<Answer> {
    const client = new SefinClient(this.env.NFSE_SEFIN_URL_HOMOLOGATION, prepared.tls);
    let res: SefinResponse;
    try {
      res = await client.post(SEFIN_PATHS.emit(), { [SEFIN_FIELDS.dpsRequest]: gzipBase64(prepared.signedXml) });
    } catch (error) {
      if (!(error instanceof SefinTransportError)) throw error;
      return unavailable('sem_resposta', 'A Produção Restrita não respondeu. O número deste teste não será reusado.');
    } finally {
      client.close();
    }
    if (res.status === 200 || res.status === 201) {
      const accessKey = sefinString(res.body, SEFIN_FIELDS.accessKey);
      // A chave traz o município e o CNPJ do prestador: só aceita a deste CNPJ.
      if (
        !accessKey ||
        !/^[0-9]{9}[A-Z0-9]{12}[0-9]{29}$/.test(accessKey) ||
        accessKey.slice(0, 7) !== prepared.dpsId.slice(3, 10) ||
        accessKey.slice(9, 23) !== prepared.cnpj
      ) {
        return unavailable('sem_chave', 'A Sefin respondeu, mas sem uma chave de acesso deste CNPJ.');
      }
      return {
        outcome: 'accepted',
        accessKey,
        nfseNumber: String(BigInt(accessKey.slice(23, 36))),
        errors: [],
      };
    }
    if (res.status >= 500 || res.status === 408 || res.status === 429) {
      return unavailable(
        `http_${res.status}`,
        'A Produção Restrita está fora do ar ou sobrecarregada. Tente mais tarde.',
      );
    }
    return { outcome: 'rejected', accessKey: null, nfseNumber: null, errors: sefinTestErrors(res.body, res.status) };
  }
}

function unavailable(code: string, message: string): Answer {
  return { outcome: 'unavailable', accessKey: null, nfseNumber: null, errors: [{ code, message, detail: null }] };
}
