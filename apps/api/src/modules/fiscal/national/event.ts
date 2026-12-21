import { brasiliaDateTime, DpsInputError, type DpsEnvironment } from './dps.js';
import { NFSE_ACCESS_KEY } from './sefin-api.js';
import { cleanText, group, leaf, NFSE_NAMESPACE, XML_DECLARATION } from './xml.js';

/*
 * Pedido de registro de evento de cancelamento (evento 101101), leiaute v1.02 (`pedRegEvento_v1.02.xsd` e Anexo II,
 * ADR-0020, C-21c). Assinado sobre `infPedReg` e enviado em `POST /nfse/{chave}/eventos`. O autor é o CNPJ do
 * prestador, o mesmo do certificado da assinatura (E0812).
 */

export const EVENT_VERSION = '1.02';
export const CANCEL_EVENT_CODE = '101101';

export interface CancelEventInput {
  readonly environment: DpsEnvironment;
  readonly at: Date;
  readonly appVersion: string;
  readonly cnpj: string;
  /** Chave de acesso da NFS-e (50 posições). */
  readonly accessKey: string;
  /** cMotivo: 1 erro na emissão, 2 serviço não prestado, 9 outros. */
  readonly reasonCode: '1' | '2' | '9';
  /** xMotivo: 15 a 255 caracteres. */
  readonly reason: string;
}

/**
 * O TSString do leiaute só aceita do "!" ao "ÿ" (Latin-1) e o espaço: aspas e travessões tipográficos viram os
 * equivalentes simples, e o que sobrar fora da faixa sai.
 */
export function latin1Text(value: string, max: number): string {
  const plain = value
    .normalize('NFC')
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...');
  return cleanText(
    Array.from(plain)
      .map((ch) => ((ch.codePointAt(0) ?? 0) > 0xff ? ' ' : ch))
      .join(''),
    max,
  );
}

/** "PRE" + chave de acesso (50) + código do evento (6). */
export function cancelEventId(accessKey: string): string {
  return `PRE${accessKey}${CANCEL_EVENT_CODE}`;
}

export function buildCancelEvent(input: CancelEventInput): { id: string; xml: string } {
  if (!NFSE_ACCESS_KEY.test(input.accessKey)) {
    throw new DpsInputError('accessKey', 'Chave de acesso da NFS-e inválida');
  }
  if (!/^[0-9A-Z]{14}$/.test(input.cnpj)) throw new DpsInputError('cnpj', 'CNPJ do autor inválido');
  const reason = latin1Text(input.reason, 255);
  if (reason.length < 15) throw new DpsInputError('reason', 'O motivo do cancelamento precisa de 15 caracteres');
  const appVersion = cleanText(input.appVersion, 20);
  const id = cancelEventId(input.accessKey);
  const inf = group(
    'infPedReg',
    [
      leaf('tpAmb', input.environment === 'production' ? '1' : '2'),
      leaf('verAplic', appVersion),
      leaf('dhEvento', brasiliaDateTime(input.at)),
      leaf('CNPJAutor', input.cnpj),
      leaf('chNFSe', input.accessKey),
      group('e101101', [
        leaf('xDesc', 'Cancelamento de NFS-e'),
        leaf('cMotivo', input.reasonCode),
        leaf('xMotivo', reason),
      ]),
    ],
    { Id: id },
  );
  const xml = `${XML_DECLARATION}${group('pedRegEvento', [inf], { xmlns: NFSE_NAMESPACE, versao: EVENT_VERSION }) ?? ''}`;
  return { id, xml };
}
