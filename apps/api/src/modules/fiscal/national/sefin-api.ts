import { gunzipSync, gzipSync } from 'node:zlib';

/*
 * TUDO o que depende dos nomes da API da Sefin Nacional fica aqui (ADR-0020, C-21c). O manual do Emissor Público
 * (v1.0) dá os caminhos; os nomes dos campos JSON vêm da Swagger, que só abre com certificado ICP-Brasil. Por isso,
 * os nomes abaixo são os de uso corrente da API e o PRIMEIRO ENVIO À PRODUÇÃO RESTRITA confirma cada um. Se algum
 * divergir, corrija só este arquivo (o servidor falso dos testes usa as mesmas constantes).
 */

/** Caminhos, relativos à URL base do ambiente (`NFSE_SEFIN_URL_*`). */
export const SEFIN_PATHS = {
  /** POST: recepção síncrona da DPS; devolve a NFS-e ou a rejeição. */
  emit: () => '/nfse',
  /** GET: a NFS-e pela chave de acesso. */
  nfse: (accessKey: string) => `/nfse/${encodeURIComponent(accessKey)}`,
  /** GET: a chave de acesso da NFS-e gerada a partir da DPS (só para os atores da nota). */
  dps: (dpsId: string) => `/dps/${encodeURIComponent(dpsId)}`,
  /** POST: pedido de registro de evento (o cancelamento). */
  events: (accessKey: string) => `/nfse/${encodeURIComponent(accessKey)}/eventos`,
} as const;

/**
 * ADN (Ambiente de Dados Nacional), relativo a `NFSE_ADN_URL_*`. O guia das APIs do ADN (v1.1) não traz o DANFSe: o
 * caminho abaixo é o de uso corrente e o primeiro uso real confirma.
 */
export const ADN_PATHS = {
  /** GET: o PDF do DANFSe pela chave de acesso. */
  danfse: (accessKey: string) => `/danfse/${encodeURIComponent(accessKey)}`,
} as const;

/** Campos JSON (a confirmar no primeiro envio). */
export const SEFIN_FIELDS = {
  /** Pedido do POST /nfse: a DPS assinada, em GZip e Base64. */
  dpsRequest: 'dpsXmlGZipB64',
  /** Pedido do POST de evento: o pedido assinado, em GZip e Base64. */
  eventRequest: 'pedidoRegistroEventoXmlGZipB64',
  /** Respostas. */
  accessKey: 'chaveAcesso',
  nfseXml: 'nfseXmlGZipB64',
  eventXml: 'eventoXmlGZipB64',
  processedAt: 'dataHoraProcessamento',
  /** Lista de erros da rejeição (aceita também o singular). */
  errors: ['erros', 'erro'],
  errorCode: ['codigo', 'Codigo'],
  errorMessage: ['descricao', 'Descricao'],
  errorDetail: ['complemento', 'Complemento'],
} as const;

/**
 * A chave de acesso da NFS-e (50 posições): município (7), ambiente (1), tipo de inscrição (1), inscrição (14), número da
 * nota (13), ano e mês (4) e o fim. Até a v1.01, o fim eram 9 números sorteados; na v1.02 (NT 009, item 2.17), a série da
 * DPS (5) e 4 caracteres sorteados com letras. Depois, o dígito verificador. Aceita as duas.
 */
export const NFSE_ACCESS_KEY = /^\d{9}[0-9A-Z]{14}\d{22}[0-9A-Z]{4}\d$/;

/** Compacta (GZip) e codifica em Base64, como a Sefin espera o XML. */
export const gzipBase64 = (xml: string): string => gzipSync(Buffer.from(xml, 'utf8')).toString('base64');
export const gunzipBase64 = (b64: string): string =>
  gunzipSync(Buffer.from(b64, 'base64'), { maxOutputLength: 8 * 1024 * 1024 }).toString('utf8');

/** O primeiro dos nomes com texto (ou número) na resposta. */
const pick = (obj: Record<string, unknown>, names: readonly string[]): string | undefined =>
  names
    .map((n) => obj[n])
    .map((v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined))
    .find((v) => v !== undefined && v !== '');

export interface SefinError {
  readonly code: string;
  readonly message: string;
}

/** Os erros de uma resposta de rejeição; nunca vazio (sem lista, um erro genérico com o status HTTP). */
export function sefinErrors(body: unknown, status: number): SefinError[] {
  const obj = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const raw = SEFIN_FIELDS.errors.map((n) => obj[n]).find((v) => v !== undefined && v !== null);
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  const errors = list
    .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object')
    .map((e) => {
      // A recusa pode trazer CPF, nomes e o conteúdo do XML. A fila e os logs só devem receber códigos e
      // orientações locais, inclusive para mensagens de cancelamento.
      const rawCode = pick(e, SEFIN_FIELDS.errorCode) ?? '';
      const code = /^[A-Za-z]{1,5}[-_]?[0-9]{1,6}$/.test(rawCode) ? rawCode : `http_${status}`;
      const help: Record<string, string> = {
        E0010: 'Confira a série configurada para emissão por aplicativo próprio.',
        E0014: 'A DPS já foi convertida. Consulte o documento antes de reenviar.',
        E0037: 'O município ainda não aderiu ao convênio do emissor nacional. Fale com a prefeitura.',
        E0038: 'O convênio do município com o emissor nacional não está ativo. Fale com a prefeitura.',
        E0039: 'Confira a autorização desta competência e o canal de emissão do município.',
        E0310: 'Confira o código nacional de tributação do serviço.',
        E0855: 'Confira os dados de IBS e CBS vigentes na competência.',
      };
      return { code, message: help[code] ?? `A Sefin recusou o pedido (HTTP ${status}). Confira o código no emissor.` };
    });
  return errors.length > 0 ? errors : [{ code: `http_${status}`, message: `Recusa da Sefin (HTTP ${status})` }];
}

/** Texto da Sefin para a tela: uma linha, sem controles, sem sequência de 11 dígitos (CPF) e com limite. */
const sefinLine = (value: string | undefined): string | null => {
  const text = (value ?? '')
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/(?<!\d)\d{11}(?!\d)/g, '***********')
    .replace(/\s+/g, ' ')
    .trim();
  return text ? text.slice(0, 500) : null;
};

/**
 * Os erros da DPS de TESTE, com a descrição da Sefin (ADR-0049 §4.11). Só para ela: a DPS de teste não tem tomador nem
 * dado de paciente. Nas notas de verdade, `sefinErrors` guarda só o código e uma orientação local.
 */
export function sefinTestErrors(
  body: unknown,
  status: number,
): { code: string; message: string; detail: string | null }[] {
  const obj = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const raw = SEFIN_FIELDS.errors.map((n) => obj[n]).find((v) => v !== undefined && v !== null);
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  const errors = list
    .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object')
    .slice(0, 20)
    .map((e) => ({
      code: sefinLine(pick(e, SEFIN_FIELDS.errorCode))?.slice(0, 20) ?? `http_${status}`,
      message: sefinLine(pick(e, SEFIN_FIELDS.errorMessage)) ?? 'A Sefin recusou sem descrição.',
      detail: sefinLine(pick(e, SEFIN_FIELDS.errorDetail)),
    }));
  return errors.length > 0
    ? errors
    : [
        {
          code: `http_${status}`,
          message: `A Sefin recusou o envio sem listar os erros (HTTP ${status}).`,
          detail: null,
        },
      ];
}

/** Lê um campo de texto da resposta. */
export function sefinString(body: unknown, field: string): string | null {
  const value = body && typeof body === 'object' ? (body as Record<string, unknown>)[field] : undefined;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** O número (nNFSe) e a data de processamento (dhProc) do XML da NFS-e autorizada. */
export function nfseSummary(xml: string): { number: string | null; processedAt: Date | null } {
  const number = /<nNFSe>(\d{1,13})<\/nNFSe>/.exec(xml)?.[1] ?? null;
  const processed = /<dhProc>([^<]+)<\/dhProc>/.exec(xml)?.[1];
  const at = processed ? new Date(processed) : null;
  return { number, processedAt: at && !Number.isNaN(at.getTime()) ? at : null };
}
