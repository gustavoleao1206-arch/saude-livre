import { randomBytes } from 'node:crypto';
import { nfeAccessKeyCheckDigit } from '@sl/contracts';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import { cnpjFrom } from './admin.js';
import type { TestBrowser } from './auth-app.js';
import type { TenantFixture } from './fixtures.js';
import type { IntercompanyFixture } from './intercompany.js';

/*
 * NF-e SINTÉTICAS (ADR-0054), no leiaute 4.00 com o grupo do IBS e da CBS. Nenhum CNPJ, nome ou produto é real, e a
 * assinatura é só um enfeite: quem confere a assinatura é a SEFAZ, o CRM confere o conteúdo.
 */

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function nfeKey(issuerCnpj: string, number: number, series = 1, code = '12345678'): string {
  const first43 = `272612${issuerCnpj}55${String(series).padStart(3, '0')}${String(number).padStart(9, '0')}1${code}`;
  return first43 + String(nfeAccessKeyCheckDigit(first43));
}

export interface FakeNfeItem {
  readonly number?: number;
  readonly code?: string;
  readonly gtin?: string;
  readonly description?: string;
  readonly ncm?: string;
  readonly cfop?: string;
  readonly unit?: string;
  readonly quantity?: string;
  readonly unitPrice?: string;
  readonly value?: string;
  readonly lots?: readonly { lot: string; quantity: string; made?: string; expires?: string }[];
  /** Conteúdo de `<imposto>`; padrão, o de uma vacina com alíquota zero. */
  readonly taxes?: string;
}

export interface FakeNfe {
  readonly issuer: string;
  /** CRT do emitente; padrão 3 (regime normal). */
  readonly taxRegime?: string;
  readonly recipient: string;
  readonly number: number;
  readonly series?: number;
  readonly code?: string;
  readonly issuedOn?: string;
  readonly operation?: string;
  readonly items?: readonly FakeNfeItem[];
  readonly total?: string;
  /** Duplicatas (`cobr/dup`). */
  readonly installments?: readonly { number: string; dueOn?: string; amount: string }[];
  /** Nulo: sem protocolo. */
  readonly status?: string | null;
  readonly environment?: '1' | '2';
  readonly model?: string;
  readonly accessKey?: string;
}

export const ZERO_RATE_TAXES =
  '<ICMS><ICMS40><orig>0</orig><CST>40</CST></ICMS40></ICMS>' +
  '<PIS><PISNT><CST>06</CST></PISNT></PIS><COFINS><COFINSNT><CST>06</CST></COFINSNT></COFINS>';

export const FULL_TAXES =
  '<ICMS><ICMS10><orig>0</orig><CST>10</CST><modBC>3</modBC><vBC>100.00</vBC><pICMS>19.0000</pICMS><vICMS>19.00</vICMS>' +
  '<vBCST>150.00</vBCST><pICMSST>19.0000</pICMSST><vICMSST>9.50</vICMSST></ICMS10></ICMS>' +
  '<IPI><cEnq>999</cEnq><IPITrib><CST>50</CST><vBC>100.00</vBC><pIPI>5.0000</pIPI><vIPI>5.00</vIPI></IPITrib></IPI>' +
  '<PIS><PISAliq><CST>01</CST><vBC>100.00</vBC><pPIS>1.6500</pPIS><vPIS>1.65</vPIS></PISAliq></PIS>' +
  '<COFINS><COFINSAliq><CST>01</CST><vBC>100.00</vBC><pCOFINS>7.6000</pCOFINS><vCOFINS>7.60</vCOFINS></COFINSAliq></COFINS>' +
  '<IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib><gIBSCBS><vBC>100.00</vBC>' +
  '<gIBSUF><pIBSUF>0.1000</pIBSUF><vIBSUF>0.10</vIBSUF></gIBSUF><gIBSMun><pIBSMun>0.0000</pIBSMun><vIBSMun>0.00</vIBSMun></gIBSMun>' +
  '<vIBS>0.10</vIBS><gCBS><pCBS>0.9000</pCBS><vCBS>0.90</vCBS></gCBS></gIBSCBS></IBSCBS>';

/** Um item tributado só pela CBS e pelo IBS, com estes valores destacados. */
export const creditTaxes = (cbs: string, ibs: string): string =>
  '<ICMS><ICMS40><orig>0</orig><CST>40</CST></ICMS40></ICMS>' +
  '<IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib><gIBSCBS><vBC>100.00</vBC>' +
  `<gIBSUF><pIBSUF>0.0000</pIBSUF><vIBSUF>${ibs}</vIBSUF></gIBSUF><gIBSMun><pIBSMun>0.0000</pIBSMun><vIBSMun>0.00</vIBSMun></gIBSMun>` +
  `<vIBS>${ibs}</vIBS><gCBS><pCBS>0.0000</pCBS><vCBS>${cbs}</vCBS></gCBS></gIBSCBS></IBSCBS>`;

export function nfeXml(n: FakeNfe): string {
  const series = n.series ?? 1;
  const key = n.accessKey ?? nfeKey(n.issuer, n.number, series, n.code);
  const items = n.items ?? [{}];
  const total = n.total ?? items.reduce((sum, i) => sum + Number(i.value ?? '100.00'), 0).toFixed(2);
  const det = items
    .map((i, index) => {
      const lots = (i.lots ?? [])
        .map(
          (l) =>
            `<rastro><nLote>${l.lot}</nLote><qLote>${l.quantity}</qLote><dFab>${l.made ?? '2026-01-10'}</dFab>` +
            `<dVal>${l.expires ?? '2099-01-31'}</dVal></rastro>`,
        )
        .join('');
      return (
        `<det nItem="${String(i.number ?? index + 1)}"><prod><cProd>${i.code ?? 'P-1'}</cProd>` +
        `<cEAN>${i.gtin ?? 'SEM GTIN'}</cEAN><xProd>${escape(i.description ?? 'VACINA SINTÉTICA 0,5 ML')}</xProd>` +
        `<NCM>${i.ncm ?? '30024120'}</NCM><CFOP>${i.cfop ?? '5102'}</CFOP><uCom>${i.unit ?? 'CX'}</uCom>` +
        `<qCom>${i.quantity ?? '1.0000'}</qCom><vUnCom>${i.unitPrice ?? '100.0000000000'}</vUnCom>` +
        `<vProd>${i.value ?? '100.00'}</vProd>${lots}</prod><imposto>${i.taxes ?? ZERO_RATE_TAXES}</imposto></det>`
      );
    })
    .join('');
  const billing = n.installments
    ? `<cobr><fat><nFat>${String(n.number)}</nFat></fat>${n.installments
        .map(
          (d) =>
            `<dup><nDup>${d.number}</nDup>${d.dueOn ? `<dVenc>${d.dueOn}</dVenc>` : ''}<vDup>${d.amount}</vDup></dup>`,
        )
        .join('')}</cobr>`
    : '';
  const protocol =
    n.status === null
      ? ''
      : `<protNFe versao="4.00"><infProt><tpAmb>${n.environment ?? '1'}</tpAmb><chNFe>${key}</chNFe>` +
        `<dhRecbto>2026-12-01T10:05:00-03:00</dhRecbto><nProt>127260000000001</nProt>` +
        `<cStat>${n.status ?? '100'}</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo></infProt></protNFe>`;
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe${key}" versao="4.00">` +
    `<ide><cUF>27</cUF><natOp>${n.operation ?? 'Venda de mercadoria'}</natOp><mod>${n.model ?? '55'}</mod>` +
    `<serie>${String(series)}</serie><nNF>${String(n.number)}</nNF><dhEmi>${n.issuedOn ?? '2026-12-01'}T10:00:00-03:00</dhEmi>` +
    `<tpAmb>${n.environment ?? '1'}</tpAmb></ide>` +
    `<emit><CNPJ>${n.issuer}</CNPJ><xNome>Emitente Sintético Ltda</xNome><enderEmit><UF>AL</UF></enderEmit>` +
    `<IE>240000000</IE><CRT>${n.taxRegime ?? '3'}</CRT></emit><dest><CNPJ>${n.recipient}</CNPJ><xNome>Destinatário Sintético</xNome></dest>` +
    `${det}<total><ICMSTot><vBC>0.00</vBC><vICMS>0.00</vICMS><vProd>${total}</vProd><vFrete>0.00</vFrete>` +
    `<vDesc>0.00</vDesc><vNF>${total}</vNF></ICMSTot></total>${billing}</infNFe></NFe>${protocol}</nfeProc>`
  );
}

/** Uma nota de compra guardada pela API na unidade (alvo do isolamento entre redes). */
export async function semearNota(nav: TestBrowser, unitId: string, recipient: string, issuer: string): Promise<string> {
  const xml = Buffer.from(nfeXml({ issuer, recipient, number: 777 }), 'utf8');
  const res = await nav.post(`/fiscal/nfe-documents?unitId=${unitId}`, xml, {
    headers: { 'Content-Type': 'application/xml' },
  });
  if (res.status !== 201) throw new Error(`nota em XML: ${String(res.status)} ${JSON.stringify(res.body)}`);
  return (res.body as { id: string }).id;
}

/** Linhas da ADR-0054 acrescentadas à rede de teste, para a matriz de RLS. */
export interface NfeFixture {
  nfeDocumentId: string;
}

/** INSERT de uma nota de compra de um emitente de fora; devolve o comando e os parâmetros. */
export const documentInsert = (t: TenantFixture, number: number): [string, ...unknown[]] => {
  const issuer = cnpjFrom('443355660001');
  return [
    `INSERT INTO nfe_documents (tenant_id, legal_entity_id, kind, access_key, number, series, issued_on, operation,
       issuer_cnpj, issuer_name, recipient_cnpj, total, products_total, xml_sealed, xml_sha256, unit_id, stored_by)
     VALUES ($1::uuid, $2::uuid, 'purchase', $3, $4::int, 1, '2026-12-01', 'Venda', $5, 'Emitente de teste',
       coalesce((SELECT cnpj FROM legal_entities WHERE id = $2::uuid), repeat('0', 14)), 10, 10, $6::bytea, $7, $8::uuid,
       $9::uuid)`,
    t.tenantId,
    t.legalEntityId,
    nfeKey(issuer, number),
    number,
    issuer,
    randomBytes(48),
    'a'.repeat(64),
    t.unitId,
    t.userId,
  ];
};

export const itemInsert = (tenantId: string, documentId: string): [string, ...unknown[]] => [
  `INSERT INTO nfe_document_items (tenant_id, document_id, item_number, description, unit, quantity, unit_price,
     product_value, cbs_amount, ibs_amount)
   VALUES ($1::uuid, $2::uuid, 1, 'Seringa de teste', 'CX', 1, 10, 10, 0.90, 0.10)`,
  tenantId,
  documentId,
];

/** Uma nota de compra com um item e uma pendência na transferência entre CNPJs, como a API grava (sl_app). */
export async function addNfeRows(client: PrismaClient, f: TenantFixture & IntercompanyFixture): Promise<NfeFixture> {
  return runInTenantTransaction(client, { tenantId: f.tenantId, userId: f.userId }, async (tx) => {
    const [sql, ...params] = documentInsert(f, 501);
    const [document] = await tx.$queryRawUnsafe<{ id: string }[]>(`${sql} RETURNING id`, ...params);
    const [itemSql, ...itemParams] = itemInsert(f.tenantId, document!.id);
    await tx.$executeRawUnsafe(itemSql, ...itemParams);
    await tx.stockTransferFiscalIssue.create({
      data: { tenantId: f.tenantId, transferId: f.crossTransferId, kind: 'lost', doses: 1, openedBy: f.userId },
    });
    // ADR-0054 §13: a conta a pagar que nasceu da nota (a eliminação da rede apaga a conta antes da nota).
    await tx.financeTitle.create({
      data: {
        tenantId: f.tenantId,
        direction: 'payable',
        unitId: f.unitId,
        legalEntityId: f.legalEntityId,
        origin: 'received_note',
        nfeDocumentId: document!.id,
        counterpartyKind: 'other',
        counterpartyName: 'Emitente de teste',
        documentNumber: '501',
        description: 'Nota fiscal nº 501 (série 1)',
        issuedOn: new Date('2026-12-01T00:00:00Z'),
        amount: '10.00',
        status: 'to_review',
        createdBy: f.userId,
      },
    });
    return { nfeDocumentId: document!.id };
  });
}
