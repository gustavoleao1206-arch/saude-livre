import { canonicalDpsSeries } from '@sl/contracts';
import { TenantInactiveError, tenantStillActive } from '../../../core/tenancy/tenant-active.js';
import { readFileSync } from 'node:fs';
import { Inject, Injectable } from '@nestjs/common';
import { ClockService } from '../../../core/clock/clock.service.js';
import { APP_ENV } from '../../../core/config/config.module.js';
import type { Env } from '../../../core/config/env.js';
import { PiiCipher } from '../../../core/crypto/pii.js';
import { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import { FiscalCertificatesService } from '../fiscal-certificates.service.js';
import { reserveDpsNumber } from '../fiscal-dps-sequence.js';
import { snapshotText } from '../fiscal-snapshot.js';
import { FiscalDocumentCipher } from '../../../core/crypto/fiscal-document.js';
import type { FiscalProvider, NfseCancel, NfseCancelResult, NfseEmission, NfseResult } from '../fiscal-provider.js';
import { buildDps, DpsInputError, dpsId, type DpsEnvironment, type DpsInput } from './dps.js';
import { buildCancelEvent } from './event.js';
import {
  ADN_PATHS,
  gunzipBase64,
  gzipBase64,
  NFSE_ACCESS_KEY,
  nfseSummary,
  SEFIN_FIELDS,
  SEFIN_PATHS,
  sefinErrors,
  sefinString,
} from './sefin-api.js';
import { SefinClient, type SefinResponse, SefinTransportError, type SefinTls } from './sefin-client.js';
import { signXml } from './xml-signer.js';

/** verAplic da DPS e do evento (até 20 caracteres). */
export const NFSE_APP_VERSION = 'SaudeLivreCRM-1.0';
/** Folga de relógio: dhEmi e dhEvento não podem passar do processamento na Sefin (E0008). */
/** Os percentuais aproximados gravados no retrato da nota (ADR-0049). */
interface SnapshotApprox {
  readonly federalRate: string;
  readonly stateRate: string;
  readonly municipalRate: string;
}

const CLOCK_MARGIN_MS = 60_000;
/** Duplicidade de DPS: a nota já existe (um envio anterior chegou, mas a resposta se perdeu). */
const DUPLICATE_DPS = 'E0014';

/** A configuração do CNPJ não deixa emitir: a nota é rejeitada com o motivo, sem chamar a Sefin. */
class NotReady extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface Prepared {
  readonly environment: DpsEnvironment;
  readonly dpsId: string;
  /** A DPS já tinha Id: pode ter chegado à Sefin antes, então consulta antes de enviar de novo. */
  readonly resend: boolean;
  readonly signedXml: string | null;
  readonly tls: SefinTls;
}

const retry = (code: string, message: string) => ({ ok: false, retryable: true, code, message }) as const;
const reject = (code: string, message: string) => ({ ok: false, retryable: false, code, message }) as const;

/**
 * Emissor nacional (ADR-0020, C-21c): monta e assina a DPS com o A1 do CNPJ, envia à Sefin Nacional com TLS mútuo
 * e cancela por evento. Ambiente por CNPJ (Produção Restrita ou produção), nunca para o CNPJ desligado. O número e
 * o Id da DPS ficam reservados na nota antes do envio: o reenvio consulta `/dps/{id}` e não gera nota duplicada.
 */
@Injectable()
export class NationalFiscalProvider implements FiscalProvider {
  readonly name = 'national' as const;
  readonly environment = null;
  private extraCa: string | null | undefined;

  constructor(
    private readonly db: TenantDb,
    private readonly certificates: FiscalCertificatesService,
    private readonly cipher: PiiCipher,
    private readonly clock: ClockService,
    private readonly textCipher: FiscalDocumentCipher,
    @Inject(APP_ENV)
    private readonly env: Pick<
      Env,
      | 'NFSE_PRODUCTION_ENABLED'
      | 'NFSE_SIGNATURE_ALGORITHM'
      | 'NFSE_SEFIN_URL_HOMOLOGATION'
      | 'NFSE_SEFIN_URL_PRODUCTION'
      | 'NFSE_SEFIN_CA_FILE'
      | 'NFSE_ADN_URL_HOMOLOGATION'
      | 'NFSE_ADN_URL_PRODUCTION'
    >,
  ) {}

  async emit(doc: NfseEmission, now: Date): Promise<NfseResult> {
    let prepared: Prepared;
    try {
      prepared = await this.db.runAs({ tenantId: doc.tenantId, userId: null }, (tx) => this.prepare(tx, doc, now));
    } catch (error) {
      if (error instanceof NotReady) return reject(error.code, error.message);
      if (error instanceof DpsInputError) return reject('dps_invalid', error.message.slice(0, 500));
      throw error;
    }
    const client = this.client(prepared.environment, prepared.tls);
    try {
      if (prepared.resend) {
        const found = await this.findIssued(client, prepared);
        if (found) return found;
        if (doc.consultOnly)
          return reject(
            'NFSE-CONFERIR',
            'A consulta não localizou a DPS. Concilie no emissor antes de qualquer nova emissão.',
          );
      }
      if (!prepared.signedXml) return reject('NFSE-CONFERIR', 'Somente consulta disponível para esta DPS.');
      const res = await client.post(SEFIN_PATHS.emit(), { [SEFIN_FIELDS.dpsRequest]: gzipBase64(prepared.signedXml) });
      // `return await`: a falha de rede ao buscar o XML ainda cai no `catch` abaixo.
      if (res.status === 200 || res.status === 201) return await this.authorized(client, prepared, res.body);
      if (res.status >= 500 || res.status === 408 || res.status === 429) {
        return retry(`http_${res.status}`, 'A Sefin Nacional não respondeu agora; nova tentativa em seguida.');
      }
      const errors = sefinErrors(res.body, res.status);
      if (errors.some((e) => e.code === DUPLICATE_DPS)) {
        return (await this.findIssued(client, prepared)) ?? retry(DUPLICATE_DPS, errors[0]!.message);
      }
      return reject(
        errors[0]!.code,
        errors
          .map((e) => `${e.code}: ${e.message}`)
          .join(' | ')
          .slice(0, 1000),
      );
    } catch (error) {
      if (error instanceof SefinTransportError)
        return retry('sefin_unreachable', 'A comunicação com a Sefin foi interrompida. Consulte a situação da nota.');
      throw error;
    } finally {
      client.close();
    }
  }

  async cancel(input: NfseCancel): Promise<NfseCancelResult> {
    if (input.environment !== 'homologation' && input.environment !== 'production') {
      return reject('not_national', 'A nota não foi emitida pelo emissor nacional.');
    }
    const environment = input.environment;
    let signed: { xml: string; tls: SefinTls };
    try {
      signed = await this.db.runAs({ tenantId: input.tenantId, userId: null }, async (tx) => {
        const entity = await tx.legalEntity.findUniqueOrThrow({
          where: { id: input.legalEntityId },
          select: { cnpj: true },
        });
        const a1 = await this.openCertificate(tx, input.tenantId, input.legalEntityId);
        const event = buildCancelEvent({
          environment,
          at: new Date(this.clock.now().getTime() - CLOCK_MARGIN_MS),
          appVersion: NFSE_APP_VERSION,
          cnpj: entity.cnpj,
          accessKey: input.accessKey,
          reasonCode: input.reasonCode,
          reason: input.reason,
        });
        return { xml: signXml(event.xml, 'infPedReg', a1, this.env.NFSE_SIGNATURE_ALGORITHM), tls: this.tls(a1) };
      });
    } catch (error) {
      if (error instanceof NotReady) return reject(error.code, error.message);
      if (error instanceof DpsInputError) return reject('event_invalid', error.message);
      throw error;
    }
    const client = this.client(environment, signed.tls);
    try {
      const res = await client.post(SEFIN_PATHS.events(input.accessKey), {
        [SEFIN_FIELDS.eventRequest]: gzipBase64(signed.xml),
      });
      if (res.status === 200 || res.status === 201) return { ok: true };
      if (res.status >= 500 || res.status === 408 || res.status === 429) {
        return retry(`http_${res.status}`, 'A Sefin Nacional não respondeu agora.');
      }
      const errors = sefinErrors(res.body, res.status);
      return reject(
        errors[0]!.code,
        errors
          .map((e) => `${e.code}: ${e.message}`)
          .join(' | ')
          .slice(0, 1000),
      );
    } catch (error) {
      if (error instanceof SefinTransportError)
        return retry('sefin_unreachable', 'A comunicação com a Sefin foi interrompida. Consulte a situação da nota.');
      throw error;
    } finally {
      client.close();
    }
  }

  // ---------------------------------------------------------------- apoio

  /** Monta e assina a DPS; reserva série, número e Id na primeira vez (na mesma transação, que confirma antes do envio). */
  private async prepare(tx: TenantTransactionClient, doc: NfseEmission, now: Date): Promise<Prepared> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`fiscal_settings:${doc.legalEntityId}`}))`;
    // Na mesma transação que reserva o número da DPS: a rede suspensa não consome número nem vai à Sefin.
    if (!(await tenantStillActive(tx, doc.tenantId))) throw new TenantInactiveError();
    const settings = await tx.fiscalSettings.findUnique({
      where: { tenantId_legalEntityId: { tenantId: doc.tenantId, legalEntityId: doc.legalEntityId } },
    });
    if (!settings?.enabled || settings.nationalEnvironment === 'disabled') {
      throw new NotReady('national_disabled', 'O emissor nacional está desligado para este CNPJ.');
    }
    const environment = settings.nationalEnvironment as DpsEnvironment;
    if (environment === 'production' && !this.env.NFSE_PRODUCTION_ENABLED) {
      throw new NotReady('national_production_locked', 'A produção do emissor nacional ainda não foi liberada.');
    }
    const row = await tx.fiscalDocument.findUniqueOrThrow({
      where: { id: doc.documentId },
      select: {
        status: true,
        attempts: true,
        channelReviewedAt: true,
        dpsEnvironment: true,
        dpsSeries: true,
        dpsNumber: true,
        dpsId: true,
        takerKind: true,
        takerPersonId: true,
        takerCompanyId: true,
        takerName: true,
        amount: true,
        issRate: true,
        serviceCode: true,
        createdAt: true,
        competenceAt: true,
        snapshotId: true,
      },
    });
    if (doc.claimAttempt !== undefined && (row.status !== 'processing' || doc.claimAttempt !== row.attempts)) {
      throw new NotReady('claim_expired', 'A reserva de processamento expirou. Consulte o documento.');
    }
    if (doc.consultOnly && !row.dpsId)
      throw new NotReady(
        'NFSE-CONFERIR',
        'Não há DPS reservada para consulta. Verifique a obrigação com o setor fiscal.',
      );
    if (
      !row.dpsId &&
      settings.channelEnabledAt &&
      (row.channelReviewedAt ?? row.createdAt) < settings.channelEnabledAt
    ) {
      throw new NotReady(
        'NFSE-FILA-ANTIGA',
        'Confira a competência e a existência de uma nota já emitida antes de liberar a obrigação anterior à ativação.',
      );
    }
    // A configuração pode mudar até depois de um pedido de reenvio. Confira sob a trava do CNPJ,
    // antes de abrir o certificado ou consultar a Sefin. O Id da DPS não distingue os ambientes.
    if (row.dpsId !== null) {
      if (row.dpsEnvironment === null) {
        throw new NotReady(
          'dps_environment_unknown',
          'A DPS foi reservada sem registro do ambiente. Solicite a conferência da reserva antes de reenviar.',
        );
      }
      if (row.dpsEnvironment !== environment) {
        throw new NotReady(
          'dps_environment_mismatch',
          'O ambiente atual difere do ambiente da reserva da DPS. Confira a configuração do CNPJ antes de reenviar.',
        );
      }
    }
    const a1 = await this.openCertificate(tx, doc.tenantId, doc.legalEntityId);
    // Uma consulta nunca reconstrói a DPS, nunca consome número e não depende de dados cadastrais atuais do tomador.
    if (doc.consultOnly && row.dpsId) {
      return { environment, dpsId: row.dpsId, resend: true, signedXml: null, tls: this.tls(a1) };
    }
    // ADR-0049: a descrição e os tributos aproximados vêm do retrato gravado pela fila (o mesmo no reenvio).
    const snapshotRow = row.snapshotId
      ? await tx.fiscalDocumentSnapshot.findUniqueOrThrow({
          where: { id: row.snapshotId },
          select: { documentId: true, description: true, additionalInfo: true, sealedText: true, taxes: true },
        })
      : null;
    const snapshot = snapshotRow && {
      ...snapshotText(snapshotRow, this.textCipher, { tenantId: doc.tenantId, legalEntityId: doc.legalEntityId }),
      taxes: snapshotRow.taxes,
    };
    const frozenApprox = (snapshot?.taxes as { approximate?: SnapshotApprox | null } | null)?.approximate ?? null;
    const entity = await tx.legalEntity.findUniqueOrThrow({ where: { id: doc.legalEntityId }, select: { cnpj: true } });
    const missing = !settings.dpsSeries || !settings.nbsCode || !settings.ibsCbsCst || !settings.ibsCbsClassCode;
    const description = snapshot?.description ?? settings.serviceDescription;
    if (
      missing ||
      (frozenApprox === null && settings.approxTaxFederal === null) ||
      !settings.municipalityCode ||
      !description
    ) {
      throw new NotReady('national_incomplete', 'Configuração do emissor nacional incompleta para este CNPJ.');
    }
    // ADR-0049: a DPS v1 é de serviço tributável, no município do CNPJ, pela API nacional.
    if (
      settings.issuerChannel !== 'national_api' ||
      settings.operationNature !== 'taxable' ||
      (settings.incidenceMunicipalityCode !== null && settings.incidenceMunicipalityCode !== settings.municipalityCode)
    ) {
      throw new NotReady(
        'national_unsupported',
        'O canal de emissão, a natureza da operação ou o município de incidência deste CNPJ não são atendidos pela emissão automática.',
      );
    }

    let series = row.dpsSeries;
    let number = row.dpsNumber;
    let id = row.dpsId;
    const resend = id !== null;
    if (id === null || series === null || number === null) {
      series = canonicalDpsSeries(settings.dpsSeries!);
      number = await reserveDpsNumber(tx, {
        tenantId: doc.tenantId,
        legalEntityId: doc.legalEntityId,
        environment,
        series,
        floor: settings.dpsNextNumber,
        now,
      });
      id = dpsId(settings.municipalityCode, entity.cnpj, series, number);
      // O próximo número da configuração acompanha a série em uso (a tela mostra; nunca volta).
      await tx.fiscalSettings.update({
        where: { tenantId_legalEntityId: { tenantId: doc.tenantId, legalEntityId: doc.legalEntityId } },
        data: { dpsNextNumber: number + 1n > settings.dpsNextNumber ? number + 1n : settings.dpsNextNumber },
      });
      await tx.fiscalDocument.update({
        where: { id: doc.documentId },
        data: { dpsSeries: series, dpsNumber: number, dpsId: id, dpsEnvironment: environment },
      });
    }

    const input: DpsInput = {
      environment,
      issuedAt: new Date(now.getTime() - CLOCK_MARGIN_MS),
      competenceAt: row.competenceAt ?? row.createdAt,
      appVersion: NFSE_APP_VERSION,
      series,
      number,
      municipalityCode: settings.municipalityCode,
      provider: {
        cnpj: entity.cnpj,
        municipalRegistration: settings.municipalRegistration,
        specialTaxRegime: settings.specialTaxRegime,
      },
      taker: await this.taker(tx, doc.tenantId, row),
      service: {
        nationalCode: row.serviceCode,
        municipalCode: settings.municipalTaxCode,
        nbsCode: settings.nbsCode!,
        description: description,
      },
      additionalInfo: snapshot?.additionalInfo ?? null,
      // Retenção só com a configuração mandando e tomador empresa (o retrato guarda a decisão).
      issWithheld:
        (snapshot?.taxes as { iss?: { withheld?: boolean } } | null)?.iss?.withheld === true &&
        row.takerKind === 'company',
      amount: row.amount.toFixed(2),
      issRate: settings.sendIssRate ? row.issRate.toFixed(2) : null,
      approximateTaxes: frozenApprox
        ? { federal: frozenApprox.federalRate, state: frozenApprox.stateRate, municipal: frozenApprox.municipalRate }
        : {
            federal: settings.approxTaxFederal!.toFixed(2),
            state: (settings.approxTaxState ?? 0).toFixed(2),
            municipal: (settings.approxTaxMunicipal ?? 0).toFixed(2),
          },
      ibsCbs: {
        cst: settings.ibsCbsCst!,
        classCode: settings.ibsCbsClassCode!,
        operationIndicator: settings.ibsCbsOperationIndicator,
      },
    };
    const built = buildDps(input);
    if (built.id !== id) throw new DpsInputError('dpsId', 'O Id da DPS reservado não confere com a montagem');
    return {
      environment,
      dpsId: id,
      resend,
      signedXml: signXml(built.xml, 'infDPS', a1, this.env.NFSE_SIGNATURE_ALGORITHM),
      tls: this.tls(a1),
    };
  }

  /** O tomador: a pessoa pelo CPF do cadastro cifrado (sem CPF, não identificado) ou a empresa pelo CNPJ. */
  private async taker(
    tx: TenantTransactionClient,
    tenantId: string,
    row: { takerKind: string; takerPersonId: string | null; takerCompanyId: string | null; takerName: string },
  ): Promise<DpsInput['taker']> {
    if (row.takerKind === 'company' && row.takerCompanyId) {
      const company = await tx.clientCompany.findUniqueOrThrow({
        where: { id: row.takerCompanyId },
        select: { cnpj: true, corporateName: true },
      });
      return { kind: 'company', cnpj: company.cnpj, name: company.corporateName };
    }
    if (row.takerPersonId) {
      const person = await tx.patient.findUniqueOrThrow({
        where: { id: row.takerPersonId },
        select: { cpfCiphertext: true },
      });
      if (!person.cpfCiphertext) return null;
      const cpf = this.cipher.open({ tenantId, patientId: row.takerPersonId }, 'cpf', person.cpfCiphertext);
      return { kind: 'person', cpf, name: row.takerName };
    }
    return null;
  }

  private async openCertificate(tx: TenantTransactionClient, tenantId: string, legalEntityId: string) {
    const a1 = await this.certificates.openActive(tx, tenantId, legalEntityId);
    if (!a1) {
      throw new NotReady(
        'certificate_missing',
        'Sem certificado A1 ativo para este CNPJ: envie o certificado e reenvie a nota.',
      );
    }
    if (a1.notAfter.getTime() <= this.clock.now().getTime()) {
      throw new NotReady('certificate_expired', 'O certificado A1 deste CNPJ venceu: envie o novo e reenvie a nota.');
    }
    return a1;
  }

  private tls(a1: { privateKeyPem: string; certificatePem: string; chainPem: readonly string[] }): SefinTls {
    return {
      privateKeyPem: a1.privateKeyPem,
      certificatePem: a1.certificatePem,
      chainPem: a1.chainPem,
      extraCaPem: this.caPem(),
    };
  }

  private caPem(): string | null {
    if (this.extraCa === undefined) {
      this.extraCa = this.env.NFSE_SEFIN_CA_FILE ? readFileSync(this.env.NFSE_SEFIN_CA_FILE, 'utf8') : null;
    }
    return this.extraCa;
  }

  private client(environment: DpsEnvironment, tls: SefinTls): SefinClient {
    const base =
      environment === 'production' ? this.env.NFSE_SEFIN_URL_PRODUCTION : this.env.NFSE_SEFIN_URL_HOMOLOGATION;
    return new SefinClient(base, tls);
  }

  /** A DPS já virou nota? Pela chave, busca a NFS-e para o número. `null`: ainda não existe. */
  private async findIssued(client: SefinClient, prepared: Prepared): Promise<NfseResult | null> {
    const res = await client.get(SEFIN_PATHS.dps(prepared.dpsId));
    if (res.status === 404) return null;
    if (res.status !== 200) {
      return retry(`http_${res.status}`, 'Não foi possível consultar a DPS na Sefin; nova tentativa em seguida.');
    }
    return await this.authorized(client, prepared, res.body);
  }

  /** Resposta com a chave: o número e a data vêm do XML da NFS-e (da resposta ou consultado pela chave). */
  private async authorized(client: SefinClient, prepared: Prepared, body: unknown): Promise<NfseResult> {
    const responseDps = sefinString(body, 'idDps');
    if (responseDps && responseDps !== prepared.dpsId)
      return retry('sefin_wrong_key', 'A resposta se refere a outra DPS. Verifique o documento.');
    const accessKey = sefinString(body, SEFIN_FIELDS.accessKey);
    if (!accessKey) return retry('sefin_no_key', 'A Sefin respondeu sem a chave de acesso; nova consulta em seguida.');
    // A chave de 50 posições identifica o município e o prestador. Não atribua a resposta a outro CNPJ.
    if (
      !NFSE_ACCESS_KEY.test(accessKey) ||
      accessKey.slice(0, 7) !== prepared.dpsId.slice(3, 10) ||
      accessKey.slice(9, 23) !== prepared.dpsId.slice(11, 25)
    ) {
      return retry('sefin_wrong_key', 'A chave recebida não confere com o prestador da DPS.');
    }
    let xmlB64 = sefinString(body, SEFIN_FIELDS.nfseXml);
    if (!xmlB64) {
      const nfse: SefinResponse = await client.get(SEFIN_PATHS.nfse(accessKey));
      xmlB64 = nfse.status === 200 ? sefinString(nfse.body, SEFIN_FIELDS.nfseXml) : null;
    }
    let summary: ReturnType<typeof nfseSummary> = { number: null, processedAt: null };
    let xml: string | null = null;
    if (xmlB64) {
      try {
        const decoded = gunzipBase64(xmlB64);
        if (!nfseBelongsTo(decoded, accessKey))
          return retry('sefin_wrong_xml', 'O XML não corresponde à chave recebida. Consulte a DPS.');
        summary = nfseSummary(decoded);
        // Só guarda o XML que é desta nota (o Id da NFS-e traz a chave de acesso).
        xml = nfseBelongsTo(decoded, accessKey) ? decoded : null;
      } catch {
        summary = { number: null, processedAt: null };
      }
    }
    // Sem o XML, o número sai da chave: IBGE (7) + ambiente (1) + tipo (1) + inscrição (14) + nNFSe (13).
    const fromKey = /^\d{6}[0-9A-Z]{17}(\d{13})/.exec(accessKey)?.[1];
    const number = summary.number ?? (fromKey ? String(BigInt(fromKey)) : null);
    return {
      ok: true,
      environment: prepared.environment,
      number: number ?? accessKey.slice(-13),
      accessKey,
      issuedAt: summary.processedAt ?? this.clock.now(),
      xml,
    };
  }

  // ---------------------------------------------------------------- XML e DANFSe sob demanda (ADR-0020 §5)

  /** O XML autorizado pela chave, na Sefin. `null`: a Sefin não o devolveu (ou não é desta nota). */
  async fetchXml(input: NfseDocumentRef): Promise<string | null> {
    return this.withClient(input, 'sefin', async (client) => {
      const res = await client.get(SEFIN_PATHS.nfse(input.accessKey));
      if (res.status === 404) return null;
      if (res.status !== 200) throw new SefinTransportError(`HTTP ${res.status}`);
      const b64 = sefinString(res.body, SEFIN_FIELDS.nfseXml);
      if (!b64) return null;
      const xml = gunzipBase64(b64);
      return nfseBelongsTo(xml, input.accessKey) ? xml : null;
    });
  }

  /** O PDF do DANFSe pela chave, no ADN (não é guardado). `null`: o ADN não tem a nota. */
  async fetchDanfse(input: NfseDocumentRef): Promise<Buffer | null> {
    return this.withClient(input, 'adn', async (client) => {
      const res = await client.getBinary(ADN_PATHS.danfse(input.accessKey), 'application/pdf');
      if (res.status === 404) return null;
      if (res.status !== 200 || !res.bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
        throw new SefinTransportError(`HTTP ${res.status}`);
      }
      return res.bytes;
    });
  }

  /**
   * ADR-0050: a distribuição do ADN, com o A1 do CNPJ numa conexão para a busca inteira (vários lotes). Só leitura: não
   * depende de `NFSE_PRODUCTION_ENABLED`, que trava a emissão.
   */
  withDistribution<T>(
    input: Omit<NfseDocumentRef, 'accessKey'>,
    call: (get: (path: string) => Promise<SefinResponse>) => Promise<T>,
  ): Promise<T> {
    return this.withClient(input, 'adn', (client) => call((path) => client.get(path)));
  }

  /** Abre o A1 do CNPJ e chama a Sefin ou o ADN do ambiente da nota, com TLS mútuo. */
  private async withClient<T>(
    input: Omit<NfseDocumentRef, 'accessKey'>,
    service: 'sefin' | 'adn',
    call: (client: SefinClient) => Promise<T>,
  ): Promise<T> {
    const tls = await this.db.runAs({ tenantId: input.tenantId, userId: null }, async (tx) =>
      this.tls(await this.openCertificate(tx, input.tenantId, input.legalEntityId)),
    );
    const production = input.environment === 'production';
    const base =
      service === 'adn'
        ? production
          ? this.env.NFSE_ADN_URL_PRODUCTION
          : this.env.NFSE_ADN_URL_HOMOLOGATION
        : production
          ? this.env.NFSE_SEFIN_URL_PRODUCTION
          : this.env.NFSE_SEFIN_URL_HOMOLOGATION;
    const client = new SefinClient(base, tls);
    try {
      return await call(client);
    } finally {
      client.close();
    }
  }
}

/** Nota do emissor nacional a consultar (XML ou DANFSe). */
export interface NfseDocumentRef {
  readonly tenantId: string;
  readonly legalEntityId: string;
  readonly environment: DpsEnvironment;
  readonly accessKey: string;
}

/** O XML é da nota desta chave (o Id de `infNFSe` é "NFS" + chave)? */
export function nfseBelongsTo(xml: string, accessKey: string): boolean {
  return xml.includes(`Id="NFS${accessKey}"`);
}

/** Erro de certificado ao buscar o XML ou o DANFSe (sem A1 ativo ou vencido). */
export { NotReady as NationalNotReady };
