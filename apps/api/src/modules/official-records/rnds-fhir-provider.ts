import { isValidCns } from '@sl/contracts';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { ClockService } from '../../core/clock/clock.service.js';
import type { RiaAssembler } from './ria-assembler.js';
import { buildRiaBundle, type RiaMissing } from './ria-bundle.js';
import type { RndsProvider, RndsResult, RndsSubmission } from './rnds-provider.js';

/**
 * Envio à RNDS, F2 (`.ai/architecture/M08-datasus.md`): o transmissor FHIR do RIA-R, pelo guia do conector da RNDS
 * (https://fhir.saude.gov.br/ria/pt-BR/integracao.html):
 * 1. token no serviço de autenticação, com o certificado do estabelecimento (TLS mútuo), reaproveitado por 30 min;
 * 2. `POST {ehr}/api/fhir/r4/Bundle` com `X-Authorization-Server: Bearer <token>` e `Authorization: <CNS do
 *    vacinador>`; o identificador da RNDS volta no cabeçalho `Location`.
 *
 * Ainda NÃO ligado à configuração: o ambiente real só entra com a credencial e o OK do proprietário. Os testes usam um
 * servidor falso local; `http://` só é aceito em endereço local (127.0.0.1, ::1, localhost).
 */
export interface RndsFhirConfig {
  readonly environment: 'homologation' | 'production';
  /** Identificador do solicitante, dado pela RNDS no credenciamento. */
  readonly requesterId: string;
  /** Serviço de autenticação (devolve o token). */
  readonly authUrl: string;
  /** Endereço do `Bundle` (…/api/fhir/r4/Bundle). */
  readonly bundleUrl: string;
  /** Autorização específica da unidade e do ambiente. Nenhum padrão é herdado de outra unidade. */
  readonly approval?: {
    readonly tenantId: string;
    readonly unitId: string;
    readonly cnes: string;
    readonly environment: 'homologation' | 'production';
    readonly requesterId: string;
    readonly soleTransmitter: boolean;
    readonly from: Date;
    readonly until: Date;
    readonly credentialUntil: Date;
    /** Combinações de rotina privada expressamente homologadas, por vigência. */
    readonly combinations: readonly { vaccine: string; dose: string; manufacturer: string }[];
  };
  /** Certificado A1 do estabelecimento (PFX e senha), só em memória. */
  readonly tls?: { readonly pfx: Buffer; readonly passphrase: string };
}

interface HttpResponse {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

const TOKEN_REUSE_MS = 29 * 60_000;
const TIMEOUT_MS = 20_000;
const MISSING_LABELS: Record<RiaMissing, string> = {
  requester_id: 'identificador do solicitante da RNDS',
  patient_identifier: 'CPF ou CNS da pessoa',
  unit_cnes: 'CNES da unidade',
  professional_cns: 'CNS do vacinador',
  sipni_code: 'código do SI-PNI da vacina',
  manufacturer_code: 'código do fabricante da apresentação',
  context: 'grupo de atendimento e condição maternal',
  clinical_data: 'dados clínicos da aplicação',
};

const review = (retryable = false): RndsResult => ({
  ok: false,
  retryable,
  code: 'RNDS-CONFERIR',
  message: 'Sem comprovação do recebimento. Consulte o registro pelo identificador local antes de qualquer novo envio.',
});
const reject = (code: string, message: string): RndsResult => ({ ok: false, retryable: false, code, message });
const idPattern = /^[a-zA-Z0-9.-]{1,64}$/;

/** Nunca usa o número de versão de _history, o nome do recurso ou um cabeçalho diferente como ID. */
export function rndsLocationId(location: string | string[] | undefined): string | null {
  if (!location || typeof location !== 'string') return null;
  try {
    const url = new URL(location, 'https://local.invalid/');
    if (url.search || url.hash || url.username || url.password || !['http:', 'https:'].includes(url.protocol))
      return null;
    return (
      /\/(?:Bundle|Composition)\/([a-zA-Z0-9.-]{1,64})(?:\/_history\/[a-zA-Z0-9.-]{1,64})?\/?$/.exec(
        url.pathname,
      )?.[1] ?? null
    );
  } catch {
    return null;
  }
}

/** OperationOutcome pode trazer documentos, nomes e informações de saúde em texto livre. Nunca copie esses campos. */
function outcomeMessage(status: number, body: string): string {
  if (status === 401 || status === 403)
    return 'Acesso recusado. Confira a autorização do estabelecimento e do profissional.';
  if (status === 429) return 'Limite temporário de requisições da RNDS. Tente novamente mais tarde.';
  try {
    const data = JSON.parse(body) as { issue?: { code?: string; diagnostics?: string }[] };
    if (Array.isArray(data.issue)) {
      if (data.issue.some((i) => /CADSUS/i.test(i.diagnostics ?? '')))
        return 'Confira a identificação do paciente no CadSUS.';
      if (data.issue.some((i) => i.code === 'required'))
        return 'A RNDS aponta dados obrigatórios ausentes. Confira a aplicação.';
      if (data.issue.some((i) => i.code === 'code-invalid'))
        return 'Código inválido. Confira a combinação de vacina, dose, estratégia e fabricante.';
    }
  } catch {
    /* resposta fora do padrão, sem expor o texto */
  }
  return `A RNDS recusou o registro (HTTP ${String(status)}). Confira os dados da aplicação.`;
}

function assertAllowedUrl(raw: string): URL {
  const url = new URL(raw);
  const local = ['127.0.0.1', '::1', '[::1]', 'localhost'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('O envio à RNDS só usa https (http só em endereço local, nos testes)');
  }
  if (url.username || url.password || url.hash || url.search || (!local && !url.hostname.endsWith('.saude.gov.br'))) {
    throw new Error('Endereço RNDS inválido');
  }
  return url;
}

export class FhirRndsProvider implements RndsProvider {
  readonly name = 'fhir' as const;
  get environment() {
    return this.config.environment;
  }
  private token: { value: string; until: number } | undefined;

  constructor(
    private readonly config: RndsFhirConfig,
    private readonly assembler: RiaAssembler,
    private readonly clock: ClockService,
  ) {
    assertAllowedUrl(config.authUrl);
    assertAllowedUrl(config.bundleUrl);
  }

  async submit(input: RndsSubmission): Promise<RndsResult> {
    const now = this.clock.now();
    const record = await this.assembler.load({ tenantId: input.tenantId, applicationId: input.applicationId });
    const approval = this.config.approval;
    const bundleUrl = assertAllowedUrl(this.config.bundleUrl);
    const authUrl = assertAllowedUrl(this.config.authUrl);
    const local = (url: URL) => ['127.0.0.1', '::1', '[::1]', 'localhost'].includes(url.hostname);
    const hasTls = !!this.config.tls?.pfx.length && !!this.config.tls.passphrase;
    const cannotSend = reject(
      'RNDS-CREDENCIAMENTO',
      'Confira credenciamento, certificado, ambiente, responsável único e vigência da unidade aplicadora.',
    );
    if (
      !approval ||
      !approval.soleTransmitter ||
      input.tenantId !== approval.tenantId ||
      record.unitId !== approval.unitId ||
      this.environment !== approval.environment ||
      this.config.requesterId !== approval.requesterId ||
      !(
        now < approval.credentialUntil &&
        now < approval.until &&
        record.appliedAt >= approval.from &&
        record.appliedAt <= now
      ) ||
      (!hasTls && !(local(authUrl) && local(bundleUrl) && this.environment === 'homologation')) ||
      local(authUrl) !== local(bundleUrl)
    )
      return cannotSend;

    const cancel = input.kind === 'cancel';
    if (
      cancel &&
      (!input.registeredId ||
        !idPattern.test(input.registeredId) ||
        !record.reversed ||
        input.registeredId !== record.original?.externalId ||
        record.original.environment !== this.environment)
    ) {
      return reject('RNDS-SEM-REGISTRO', 'Confira o estorno clínico e a confirmação original no mesmo ambiente.');
    }
    if (!cancel && !input.reconcileOnly && (record.reversed || record.original?.externalId)) return review();
    const built =
      cancel || input.reconcileOnly
        ? null
        : buildRiaBundle({ ...record, requesterId: this.config.requesterId, generatedAt: now });
    if (built && !built.ok) {
      return reject(
        'RNDS-FALTA',
        `Falta no cadastro: ${built.missing.map((m) => MISSING_LABELS[m]).join(', ')}. Complete e reprocesse.`,
      );
    }
    if (record.cnes !== approval.cnes || !record.professionalCns || !isValidCns(record.professionalCns))
      return cannotSend;
    if (
      built &&
      !approval.combinations.some(
        (c) => c.vaccine === record.sipniCode && c.dose === record.dose && c.manufacturer === record.manufacturerCode,
      )
    ) {
      return reject(
        'RNDS-COMBINACAO',
        'Valide vacina, dose e fabricante para a estratégia de rotina do serviço privado.',
      );
    }
    let token: string;
    try {
      token = await this.accessToken();
    } catch {
      return input.reconcileOnly
        ? review(true)
        : {
            ok: false,
            retryable: true,
            code: 'RNDS-TOKEN',
            message: 'Não foi possível autenticar na RNDS. Confira a credencial do estabelecimento.',
          };
    }
    const headers = {
      'Content-Type': 'application/fhir+json',
      'X-Authorization-Server': `Bearer ${token}`,
      Authorization: record.professionalCns,
    };
    const reconcile = () => this.reconcile(input, headers, record.patient.cns);
    if (input.reconcileOnly) return reconcile();
    let res: HttpResponse;
    try {
      res = cancel
        ? await this.send(`${this.config.bundleUrl}/${input.registeredId!}`, 'DELETE', undefined, headers)
        : await this.send(this.config.bundleUrl, 'POST', JSON.stringify(built!.bundle), headers);
    } catch {
      return reconcile();
    }
    if (cancel && res.status === 204)
      return { ok: true, environment: this.environment, externalId: input.registeredId! };
    if (!cancel && res.status === 201) {
      const id = rndsLocationId(res.headers.location);
      const other = res.headers['content-location'];
      if (id && (!other || id === rndsLocationId(other)))
        return { ok: true, environment: this.environment, externalId: id };
    }
    if (res.status < 400 || res.status >= 500 || [408, 409].includes(res.status) || (cancel && res.status === 404))
      return reconcile();
    if (res.status === 401 || res.status === 403) this.token = undefined;
    return {
      ok: false,
      retryable: res.status === 401 || res.status === 429,
      code: `RNDS-HTTP-${String(res.status)}`,
      message: outcomeMessage(res.status, res.body),
    };
  }

  /** Pesquisa apenas pelo UUID local e solicitante. Uma consulta ambígua não autoriza repetir POST ou DELETE. */
  private async reconcile(
    input: RndsSubmission,
    headers: Record<string, string>,
    patientCns: string | null,
  ): Promise<RndsResult> {
    const url = new URL('/api/identifier', this.config.bundleUrl);
    url.searchParams.set('system', `http://www.saude.gov.br/fhir/r4/NamingSystem/BRRNDS-${this.config.requesterId}`);
    url.searchParams.set('value', input.applicationId);
    url.searchParams.set('docType', 'RIA');
    try {
      const res = await this.send(url.toString(), 'GET', undefined, headers);
      if (res.status === 401) this.token = undefined;
      if (res.status !== 200) return review(res.status >= 500 || [401, 429].includes(res.status));
      const rows: unknown = JSON.parse(res.body);
      if (!Array.isArray(rows) || rows.length !== 1) return review();
      const row = rows[0] as { status?: string; id?: string; cns?: string; relatesTo?: unknown[] };
      if (
        typeof row.id !== 'string' ||
        !idPattern.test(row.id) ||
        row.relatesTo?.length ||
        (patientCns && patientCns !== row.cns)
      )
        return review();
      const matched =
        input.kind === 'cancel'
          ? row.status === 'entered-in-error' && row.id === input.registeredId
          : row.status === 'final';
      return matched ? { ok: true, environment: this.environment, externalId: row.id } : review();
    } catch {
      return review(true);
    }
  }

  private async accessToken(): Promise<string> {
    const now = this.clock.now().getTime();
    if (this.token && this.token.until > now) return this.token.value;
    const res = await this.send(this.config.authUrl, 'GET');
    if (res.status !== 200) throw new Error(`autenticação respondeu ${String(res.status)}`);
    const value = (JSON.parse(res.body) as { access_token?: unknown }).access_token;
    if (typeof value !== 'string' || value.length === 0) throw new Error('autenticação sem access_token');
    this.token = { value, until: now + TOKEN_REUSE_MS };
    return value;
  }

  private send(
    raw: string,
    method: 'GET' | 'POST' | 'DELETE',
    body?: string,
    headers: Record<string, string> = {},
  ): Promise<HttpResponse> {
    const url = new URL(raw);
    assertAllowedUrl(url.origin + url.pathname);
    if (url.search && !(method === 'GET' && url.pathname === '/api/identifier')) throw new Error('URL inesperada');
    const https = url.protocol === 'https:';
    const doRequest = https ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
      const req = doRequest(
        url,
        {
          method,
          headers: { Accept: 'application/json', ...headers },
          timeout: TIMEOUT_MS,
          ...(https && this.config.tls ? { pfx: this.config.tls.pfx, passphrase: this.config.tls.passphrase } : {}),
        },
        (res) => {
          const chunks: Buffer[] = [];
          let length = 0;
          res.on('error', reject);
          res.on('data', (c: Buffer) => {
            length += c.length;
            if (length > 1024 * 1024) {
              res.destroy(new Error('Resposta RNDS muito grande'));
              return;
            }
            chunks.push(c);
          });
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        },
      );
      req.on('timeout', () => req.destroy(new Error('tempo esgotado')));
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  }
}
