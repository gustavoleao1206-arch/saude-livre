import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { ClockService } from '../../core/clock/clock.service.js';
import type { RiaAssembler } from './ria-assembler.js';
import { buildRiaBundle, type RiaMissing } from './ria-bundle.js';
import type { RndsProvider, RndsResult, RndsSubmission } from './rnds-provider.js';

/**
 * Envio à RNDS, F2 (`.ai/architecture/M08-datasus.md`): o transmissor FHIR do RIA-R, pelo guia do conector da RNDS
 * (https://rnds-guia.saude.gov.br/docs/conector/):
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
};

/** Retorno da RNDS sem números longos (CPF, CNS ou outro documento nunca vão para a fila). */
const sanitize = (text: string): string =>
  text
    .replace(/\d[\d.\-\s]{9,}\d/g, '•••')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);

function assertAllowedUrl(raw: string): URL {
  const url = new URL(raw);
  const local = ['127.0.0.1', '::1', '[::1]', 'localhost'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('O envio à RNDS só usa https (http só em endereço local, nos testes)');
  }
  return url;
}

export class FhirRndsProvider implements RndsProvider {
  readonly name = 'fhir' as const;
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
    if (input.kind === 'cancel' && !input.registeredId) {
      return {
        ok: false,
        retryable: false,
        code: 'RNDS-SEM-REGISTRO',
        message: 'O registro ainda não foi confirmado.',
      };
    }
    const record = await this.assembler.load({ tenantId: input.tenantId, applicationId: input.applicationId });
    const built = buildRiaBundle({
      ...record,
      requesterId: this.config.requesterId,
      generatedAt: this.clock.now(),
      ...(input.kind === 'cancel' ? { cancels: { rndsId: input.registeredId! } } : {}),
    });
    if (!built.ok) {
      return {
        ok: false,
        retryable: false,
        code: 'RNDS-FALTA',
        message: `Falta no cadastro: ${built.missing.map((m) => MISSING_LABELS[m]).join(', ')}. Complete e reprocesse.`,
      };
    }
    let token: string;
    try {
      token = await this.accessToken();
    } catch (error) {
      return { ok: false, retryable: true, code: 'RNDS-TOKEN', message: sanitize(String(error)) };
    }
    let res: HttpResponse;
    try {
      res = await this.send(this.config.bundleUrl, 'POST', JSON.stringify(built.bundle), {
        'Content-Type': 'application/json',
        'X-Authorization-Server': `Bearer ${token}`,
        Authorization: built.professionalCns,
      });
    } catch (error) {
      return { ok: false, retryable: true, code: 'RNDS-REDE', message: sanitize(String(error)) };
    }
    if (res.status >= 200 && res.status < 300) {
      const location = [res.headers.location, res.headers['content-location']].flat().find(Boolean);
      const externalId = location?.split('/').filter(Boolean).pop();
      if (!externalId) {
        return {
          ok: false,
          retryable: false,
          code: 'RNDS-SEM-ID',
          message: 'A RNDS aceitou sem devolver o identificador.',
        };
      }
      return { ok: true, environment: this.config.environment, externalId };
    }
    if (res.status === 401 || res.status === 403) this.token = undefined;
    return {
      ok: false,
      retryable: res.status >= 500 || res.status === 401 || res.status === 429,
      code: `RNDS-HTTP-${String(res.status)}`,
      message: sanitize(this.outcome(res.body)) || `A RNDS respondeu ${String(res.status)}.`,
    };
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

  /** Mensagem do OperationOutcome da RNDS (os `diagnostics`), ou o corpo como veio. */
  private outcome(body: string): string {
    try {
      const parsed = JSON.parse(body) as { issue?: { diagnostics?: string; details?: { text?: string } }[] };
      const parts = (parsed.issue ?? []).map((i) => i.diagnostics ?? i.details?.text).filter(Boolean);
      if (parts.length > 0) return parts.join('; ');
    } catch {
      // não era JSON
    }
    return body;
  }

  private send(
    raw: string,
    method: 'GET' | 'POST',
    body?: string,
    headers: Record<string, string> = {},
  ): Promise<HttpResponse> {
    const url = assertAllowedUrl(raw);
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
          res.on('data', (c: Buffer) => chunks.push(c));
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
