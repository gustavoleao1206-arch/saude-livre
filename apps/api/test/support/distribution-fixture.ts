import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/*
 * Notas e eventos SINTÉTICOS como o Ambiente Nacional os distribui (ADR-0050), no leiaute oficial v1.01 ou, com
 * `layout`, v1.02: cada um é conferido contra o XSD (`distributionXsdErrors`). Nenhum CNPJ, CPF ou nome é real.
 */

const XSD_DIR = resolve(import.meta.dirname, '../fixtures');
export type FakeLayout = '1.01' | '1.02';
const NS = 'http://www.sped.fazenda.gov.br/nfse';
const SIGNATURE =
  '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignedInfo>' +
  '<CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/>' +
  '<SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/>' +
  '<Reference URI=""><DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>' +
  '<DigestValue>AAAA</DigestValue></Reference></SignedInfo><SignatureValue>AAAA</SignatureValue></Signature>';

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * A chave de acesso (50 posições) da nota `number` do emitente. Na v1.02 (NT 009, item 2.17), os 9 números sorteados do
 * fim dão lugar à série da DPS (5) e a 4 caracteres com letras.
 */
export const noteKey = (emitterCnpj: string, number: number, layout: FakeLayout = '1.01'): string =>
  `270430222${emitterCnpj}${String(number).padStart(13, '0')}2612` +
  (layout === '1.01' ? String(number).padStart(9, '0') : '00001K7ZB') +
  '7';

export type FakeParty =
  { cnpj: string; name?: string } | { cpf: string; name?: string } | { foreign: true; name?: string };

const party = (tag: string, who: FakeParty, extra = ''): string => {
  const id =
    'cnpj' in who ? `<CNPJ>${who.cnpj}</CNPJ>` : 'cpf' in who ? `<CPF>${who.cpf}</CPF>` : '<cNaoNIF>1</cNaoNIF>';
  return `<${tag}>${id}${who.name ? `<xNome>${escape(who.name)}</xNome>` : ''}${extra}</${tag}>`;
};

export interface FakeNote {
  readonly number: number;
  /** A versão do leiaute; padrão, 1.01. */
  readonly layout?: FakeLayout;
  /** A chave da nota; padrão, a do emitente com o número (`noteKey`). */
  readonly accessKey?: string;
  readonly provider: FakeParty;
  readonly taker?: FakeParty;
  readonly intermediary?: FakeParty;
  /** Quem emitiu a nota; padrão, o prestador. */
  readonly emitter?: { cnpj: string; name: string };
  readonly amount?: string;
  readonly iss?: string;
  readonly net?: string;
  /** 1 não retido, 2 retido pelo tomador, 3 retido pelo intermediário. */
  readonly retention?: 1 | 2 | 3;
  /** O grupo `tribFed`, já em XML, e a soma das retenções que a nota declara. */
  readonly federal?: string;
  readonly totalRetained?: string;
  readonly description?: string;
  readonly issuedAt?: string;
  readonly competence?: string;
  /** O IBS e a CBS calculados pelo Ambiente Nacional, e o total da nota com eles. */
  readonly ibsCbs?: { readonly cbs: string; readonly ibs: string; readonly total: string };
  /** 1 não optante (padrão), 2 MEI, 3 ME ou EPP do Simples. */
  readonly simples?: 1 | 2 | 3;
  /** Código de tributação nacional; padrão, 040303. */
  readonly serviceCode?: string;
  /** Prefixo de namespace na nota inteira (alguns municípios geram assim). */
  readonly prefix?: string;
}

export function noteXml(n: FakeNote): { accessKey: string; xml: string } {
  const emitter =
    n.emitter ??
    ('cnpj' in n.provider ? { cnpj: n.provider.cnpj, name: n.provider.name ?? 'Empresa Emitente de Teste' } : null);
  if (!emitter) throw new Error('informe o emitente da nota');
  const layout = n.layout ?? '1.01';
  const accessKey = n.accessKey ?? noteKey(emitter.cnpj, n.number, layout);
  const issuedAt = n.issuedAt ?? '2026-12-10T09:30:00-03:00';
  // Na DPS, o prestador que emite a própria nota vai sem o nome.
  const ownNote = 'cnpj' in n.provider && n.provider.cnpj === emitter.cnpj;
  const provider = ownNote && 'cnpj' in n.provider ? { cnpj: n.provider.cnpj } : n.provider;
  const amount = n.amount ?? '300.00';
  const inner =
    `<infNFSe Id="NFS${accessKey}"><xLocEmi>Maceió</xLocEmi><xLocPrestacao>Maceió</xLocPrestacao>` +
    `<nNFSe>${n.number}</nNFSe><xTribNac>Serviço de teste</xTribNac><verAplic>TESTE</verAplic><ambGer>2</ambGer>` +
    `<tpEmis>1</tpEmis><cStat>100</cStat><dhProc>${issuedAt}</dhProc><nDFSe>${n.number}</nDFSe>` +
    `<emit><CNPJ>${emitter.cnpj}</CNPJ><xNome>${escape(emitter.name)}</xNome><enderNac><xLgr>Rua de Teste</xLgr>` +
    `<nro>1</nro><xBairro>Centro</xBairro><cMun>2704302</cMun><UF>AL</UF><CEP>57000000</CEP></enderNac></emit>` +
    `<valores><vBC>${amount}</vBC><pAliqAplic>2.00</pAliqAplic><vISSQN>${n.iss ?? '6.00'}</vISSQN>` +
    (n.totalRetained ? `<vTotalRet>${n.totalRetained}</vTotalRet>` : '') +
    `<vLiq>${n.net ?? amount}</vLiq></valores>` +
    (n.ibsCbs
      ? `<IBSCBS><cLocalidadeIncid>2704302</cLocalidadeIncid><valores><vBC>${amount}</vBC>` +
        `<uf><pIBSUF>0.05</pIBSUF><pAliqEfetUF>0.05</pAliqEfetUF></uf>` +
        `<mun><pIBSMun>0.05</pIBSMun><pAliqEfetMun>0.05</pAliqEfetMun></mun>` +
        `<fed><pCBS>1.00</pCBS><pAliqEfetCBS>1.00</pAliqEfetCBS></fed></valores>` +
        `<totCIBS><vTotNF>${n.ibsCbs.total}</vTotNF><gIBS><vIBSTot>${n.ibsCbs.ibs}</vIBSTot>` +
        `<gIBSUFTot><vIBSUF>${n.ibsCbs.ibs}</vIBSUF></gIBSUFTot><gIBSMunTot><vIBSMun>0.00</vIBSMun></gIBSMunTot></gIBS>` +
        `<gCBS><vCBS>${n.ibsCbs.cbs}</vCBS></gCBS></totCIBS></IBSCBS>`
      : '') +
    `<DPS versao="${layout}"><infDPS Id="DPS27043022${emitter.cnpj}00001${String(n.number).padStart(15, '0')}">` +
    `<tpAmb>2</tpAmb><dhEmi>${issuedAt}</dhEmi><verAplic>TESTE</verAplic><serie>1</serie><nDPS>${n.number}</nDPS>` +
    `<dCompet>${n.competence ?? issuedAt.slice(0, 10)}</dCompet><tpEmit>${ownNote ? 1 : 2}</tpEmit>` +
    `<finNFSe>0</finNFSe><cLocEmi>2704302</cLocEmi>` +
    party('prest', provider, `<regTrib><opSimpNac>${n.simples ?? 1}</opSimpNac><regEspTrib>0</regEspTrib></regTrib>`) +
    (n.taker ? party('toma', n.taker) : '') +
    '<indDest>0</indDest>' +
    (n.intermediary ? party('interm', n.intermediary) : '') +
    `<serv><locPrest><cLocPrestacao>2704302</cLocPrestacao></locPrest><cServ><cTribNac>${n.serviceCode ?? '040303'}</cTribNac>` +
    `<xDescServ>${escape(n.description ?? 'Serviço de teste')}</xDescServ></cServ></serv>` +
    `<valores><vServPrest><vServ>${amount}</vServ></vServPrest><trib><tribMun><tribISSQN>1</tribISSQN>` +
    `<tpRetISSQN>${n.retention ?? 1}</tpRetISSQN></tribMun>` +
    (n.federal ? `<tribFed>${n.federal}</tribFed>` : '') +
    `<totTrib><indTotTrib>0</indTotTrib></totTrib></trib>` +
    `</valores></infDPS></DPS></infNFSe>`;
  const plain = `<?xml version="1.0" encoding="UTF-8"?><NFSe xmlns="${NS}" versao="${layout}">${inner}${SIGNATURE}</NFSe>`;
  if (!n.prefix) return { accessKey, xml: plain };
  const body = `<NFSe versao="${layout}">${inner}</NFSe>`.replace(/<(\/?)([A-Za-z])/g, `<$1${n.prefix}:$2`);
  return { accessKey, xml: body.replace(`<${n.prefix}:NFSe `, `<${n.prefix}:NFSe xmlns:${n.prefix}="${NS}" `) };
}

const EVENT_BODY: Readonly<Record<string, string>> = {
  '101101':
    '<e101101><xDesc>Cancelamento de NFS-e</xDesc><cMotivo>1</cMotivo><xMotivo>Nota emitida com erro de teste</xMotivo></e101101>',
  '203202': '<e203202><xDesc>Manifestação de NFS-e - Confirmação do Tomador</xDesc></e203202>',
};

export function eventXml(
  code: string,
  accessKey: string,
  author: string,
  at = '2026-12-11T10:00:00-03:00',
  layout: FakeLayout = '1.01',
): string {
  const body = EVENT_BODY[code] ?? `<e${code}><xDesc>Evento de teste</xDesc></e${code}>`;
  const id = `27043022${author}${'0'.repeat(33)}`.slice(0, 22) + '0'.repeat(34);
  return (
    `<?xml version="1.0" encoding="UTF-8"?><evento xmlns="${NS}" versao="${layout}"><infEvento Id="EVT${id}000">` +
    `<verAplic>TESTE</verAplic><ambGer>2</ambGer><nSeqEvento>1</nSeqEvento><dhProc>${at}</dhProc><nDFSe>1</nDFSe>` +
    `<pedRegEvento versao="${layout}"><infPedReg Id="PRE${id}"><tpAmb>2</tpAmb><verAplic>TESTE</verAplic>` +
    `<dhEvento>${at}</dhEvento><CNPJAutor>${author}</CNPJAutor><chNFSe>${accessKey}</chNFSe>${body}` +
    `</infPedReg></pedRegEvento></infEvento>${SIGNATURE}</evento>`
  );
}

/** Erros do documento contra o XSD oficial (vazio: válido). */
export function distributionXsdErrors(xml: string, schema: `${'NFSe' | 'evento'}_v${FakeLayout}.xsd`): string {
  const work = mkdtempSync(join(tmpdir(), 'sl-adn-'));
  try {
    const file = join(work, 'doc.xml');
    writeFileSync(file, xml, 'utf8');
    execFileSync(
      'xmllint',
      ['--noout', '--nonet', '--schema', join(XSD_DIR, `nfse-xsd-${schema.slice(-8, -4)}`, schema), file],
      { stdio: 'pipe' },
    );
    return '';
  } catch (error) {
    return String((error as { stderr?: Buffer }).stderr ?? error);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
