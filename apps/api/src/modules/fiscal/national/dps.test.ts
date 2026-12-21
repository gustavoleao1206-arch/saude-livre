import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SignedXml } from 'xml-crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { syntheticA1 } from '../../../../test/support/a1-fixture.js';
import { parseA1 } from '../a1-certificate.js';
import { brasiliaDateTime, buildDps, DpsInputError, type DpsInput } from './dps.js';
import { buildCancelEvent, latin1Text } from './event.js';
import { type NfseSignatureAlgorithm, signXml } from './xml-signer.js';

/*
 * C-21b (ADR-0020): a DPS montada pela API passa no XSD oficial v1.02 da Produção Restrita, antes e depois da
 * assinatura, e a assinatura confere com o certificado do A1. Tudo SINTÉTICO: CNPJ, CPF e o A1 autoassinado.
 */

const XSD_DIR = resolve(import.meta.dirname, '../../../../test/fixtures/nfse-xsd-1.02');
const work = mkdtempSync(join(tmpdir(), 'sl-dps-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Valida com o xmllint (sem rede) e devolve o erro do esquema, se houver. */
function schemaErrors(xml: string, xsd = 'DPS_v1.02.xsd'): string | null {
  const file = join(work, `doc-${Math.random().toString(36).slice(2)}.xml`);
  writeFileSync(file, xml, 'utf8');
  try {
    execFileSync('xmllint', ['--noout', '--nonet', '--schema', join(XSD_DIR, xsd), file], { stdio: 'pipe' });
    return null;
  } catch (error) {
    return String((error as { stderr?: Buffer }).stderr ?? error);
  }
}

const CNPJ = '11222333000181';
const PASSWORD = 'senha sintetica';
const a1 = parseA1(syntheticA1({ cnpj: CNPJ, password: PASSWORD }), PASSWORD);

const base: DpsInput = {
  environment: 'homologation',
  issuedAt: new Date('2026-11-29T15:04:05.000Z'),
  competenceAt: new Date('2026-11-29T14:00:00.000Z'),
  appVersion: 'SaudeLivre-0.23.0',
  series: '1',
  number: 42n,
  municipalityCode: '2704302',
  provider: { cnpj: CNPJ, municipalRegistration: '123456', specialTaxRegime: '0' },
  taker: { kind: 'person', cpf: '52998224725', name: 'Pessoa Sintética de Teste' },
  service: {
    nationalCode: '040301',
    nbsCode: '123019900',
    description: 'Aplicação de vacina (serviço de vacinação humana).',
  },
  amount: '150.00',
  issRate: null,
  approximateTaxes: { federal: '13.45', state: '0.00', municipal: '5.00' },
  ibsCbs: { cst: '000', classCode: '000001', operationIndicator: '030101' },
};

const signatureOf = (xml: string): string => {
  const match = /<Signature xmlns="http:\/\/www\.w3\.org\/2000\/09\/xmldsig#">.*<\/Signature>/s.exec(xml);
  if (!match) throw new Error('sem assinatura');
  return match[0];
};

const verify = (xml: string): boolean => {
  const verifier = new SignedXml({ publicCert: a1.certificatePem });
  verifier.loadSignature(signatureOf(xml));
  try {
    return verifier.checkSignature(xml);
  } catch {
    return false;
  }
};

describe('DPS v1.02 (C-21b): montagem', () => {
  it('monta o identificador de 45 posições: DPS + IBGE + 2 (CNPJ) + CNPJ + série (5) + número (15)', () => {
    const { id } = buildDps(base);
    expect(id).toBe('DPS270430221122233300018100001000000000000042');
    expect(id).toHaveLength(45);
    expect(id).toMatch(/^DPS[0-9]{7}(1[0-9]{14}|2[0-9A-Z]{14})[0-9]{20}$/);
  });

  it('passa no XSD oficial (sem a assinatura, que é opcional no esquema)', () => {
    const { xml } = buildDps(base);
    expect(schemaErrors(xml)).toBeNull();
    expect(
      xml.startsWith(
        '<?xml version="1.0" encoding="UTF-8"?><DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.02"><infDPS Id="DPS',
      ),
    ).toBe(true);
  });

  it('declara o que a v1 promete: tpEmit 1, tributável sem retenção, pTotTrib e o grupo IBS/CBS', () => {
    const { xml } = buildDps(base);
    for (const part of [
      '<tpAmb>2</tpAmb>',
      '<dhEmi>2026-11-29T12:04:05-03:00</dhEmi>',
      '<serie>1</serie><nDPS>42</nDPS><dCompet>2026-11-29</dCompet><tpEmit>1</tpEmit><finNFSe>0</finNFSe>',
      '<prest><CNPJ>11222333000181</CNPJ><IM>123456</IM><regTrib><opSimpNac>1</opSimpNac><regEspTrib>0</regEspTrib></regTrib></prest>',
      '<toma><CPF>52998224725</CPF><xNome>Pessoa Sintética de Teste</xNome></toma><indDest>0</indDest>',
      '<locPrest><cLocPrestacao>2704302</cLocPrestacao></locPrest>',
      '<cTribNac>040301</cTribNac><cNBS>123019900</cNBS>',
      '<vServPrest><vServ>150.00</vServ></vServPrest>',
      '<tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>1</tpRetISSQN></tribMun>',
      '<pTotTrib><pTotTribFed>13.45</pTotTribFed><pTotTribEst>0.00</pTotTribEst><pTotTribMun>5.00</pTotTribMun></pTotTrib>',
      '<IBSCBS><cIndOp>030101</cIndOp><valores><trib><CST>000</CST><cClassTrib>000001</cClassTrib></trib></valores></IBSCBS>',
    ]) {
      expect(xml).toContain(part);
    }
    // Com tpEmit = 1, nem o nome nem o endereço do prestador vão (E0218); sem prefixo de namespace (E1228).
    expect(xml).not.toMatch(/<prest>.*<xNome>.*<\/prest>/);
    expect(xml).not.toMatch(/<[a-z]+:/i);
    expect(xml).not.toContain('pAliq');
  });

  it('produção: tpAmb 1; alíquota quando a configuração manda; empresa como tomadora; sem tomador; sem cIndOp', () => {
    const company = buildDps({
      ...base,
      environment: 'production',
      issRate: '2',
      taker: { kind: 'company', cnpj: '11444777000161', name: 'Empresa Sintética & Filhos <Teste>' },
      ibsCbs: { cst: '410', classCode: '410001', operationIndicator: null },
    });
    expect(schemaErrors(company.xml)).toBeNull();
    expect(company.xml).toContain('<tpAmb>1</tpAmb>');
    expect(company.xml).toContain('<tpRetISSQN>1</tpRetISSQN><pAliq>2.00</pAliq>');
    expect(company.xml).toContain(
      '<toma><CNPJ>11444777000161</CNPJ><xNome>Empresa Sintética &amp; Filhos &lt;Teste&gt;</xNome></toma>',
    );
    expect(company.xml).toContain('<IBSCBS><valores>');
    const anonymous = buildDps({ ...base, taker: null, provider: { ...base.provider, municipalRegistration: null } });
    expect(schemaErrors(anonymous.xml)).toBeNull();
    expect(anonymous.xml).not.toContain('<toma>');
    expect(anonymous.xml).not.toContain('<IM>');
  });

  it('limpa o texto livre: sem caracteres de controle, espaços em sequência e no limite do campo', () => {
    const { xml } = buildDps({
      ...base,
      taker: { kind: 'person', cpf: '52998224725', name: '  Pessoa\u0007   Sintética\tde   Teste  ' },
      service: { ...base.service, description: `Linha 1\r\n   Linha   2\u0000${'x'.repeat(3000)}` },
    });
    expect(schemaErrors(xml)).toBeNull();
    expect(xml).toContain('<xNome>Pessoa Sintética de Teste</xNome>');
    const desc = /<xDescServ>([\s\S]*)<\/xDescServ>/.exec(xml)?.[1] ?? '';
    expect(desc.startsWith('Linha 1\nLinha 2 x')).toBe(true);
    expect(Array.from(desc)).toHaveLength(2000);
  });

  it('competência depois da emissão vira a data da emissão (E0015); dhEmi no fuso de Brasília', () => {
    const { xml } = buildDps({
      ...base,
      issuedAt: new Date('2026-12-01T02:30:00.000Z'),
      competenceAt: new Date('2026-12-02T12:00:00.000Z'),
    });
    expect(xml).toContain('<dhEmi>2026-11-30T23:30:00-03:00</dhEmi>');
    expect(xml).toContain('<dCompet>2026-11-30</dCompet>');
    expect(brasiliaDateTime(new Date('2026-01-01T00:00:00Z'))).toBe('2025-12-31T21:00:00-03:00');
  });

  it('recusa sem enviar o que o esquema ou as regras básicas recusariam', () => {
    const field = (patch: Partial<DpsInput>) => {
      try {
        buildDps({ ...base, ...patch });
      } catch (error) {
        return error instanceof DpsInputError ? error.field : 'outro';
      }
      return 'aceitou';
    };
    expect(field({ ibsCbs: { cst: '000', classCode: '200001', operationIndicator: null } })).toBe('ibsCbs.classCode');
    expect(field({ issRate: '2.00', provider: { ...base.provider, specialTaxRegime: '6' } })).toBe('issRate');
    expect(field({ issRate: '5.50' })).toBe('issRate');
    expect(field({ amount: '0.00' })).toBe('amount');
    expect(field({ amount: '1.234' })).toBe('amount');
    expect(field({ series: '90000' })).toBe('series');
    expect(field({ series: '50000' })).toBe('series');
    expect(field({ service: { ...base.service, municipalCode: '04' } })).toBe('municipalTaxCode');
    expect(field({ issWithheld: true })).toBe('issWithheld');
    expect(field({ number: 0n })).toBe('number');
    expect(field({ provider: { ...base.provider, municipalRegistration: '1234567890123456' } })).toBe(
      'municipalRegistration',
    );
    expect(field({ taker: { kind: 'company', cnpj: CNPJ, name: 'A própria' } })).toBe('taker.cnpj');
    expect(field({ taker: { kind: 'person', cpf: '123', name: 'Sem CPF' } })).toBe('taker.cpf');
    expect(field({ service: { ...base.service, nbsCode: '12345' } })).toBe('nbsCode');
  });
});

describe('DPS v1.02 (ADR-0049): código municipal, informações complementares e ISS retido', () => {
  it('cTribMun depois do cTribNac, infoCompl depois do cServ e tpRetISSQN 2 passam no XSD', () => {
    const { xml } = buildDps({
      ...base,
      series: '10001',
      taker: { kind: 'company', cnpj: '11444777000161', name: 'Empresa Sintética Ltda' },
      service: { ...base.service, municipalCode: '004', description: 'Vacinas aplicadas:\n1. Vacina X – Lote: L1' },
      additionalInfo: 'Continuação da descrição.\nTributos aproximados conforme Lei nº 12.741/2012 – IBPT.',
      issWithheld: true,
    });
    expect(schemaErrors(xml)).toBeNull();
    expect(xml).toContain('<cTribNac>040301</cTribNac><cTribMun>004</cTribMun><cNBS>123019900</cNBS>');
    expect(xml).toContain('</cServ><infoCompl><xInfComp>Continuação da descrição. | Tributos aproximados');
    expect(xml).toContain('<tpRetISSQN>2</tpRetISSQN>');
    expect(xml).toContain('<serie>10001</serie>');
  });

  it('sem código municipal nem informação complementar, os elementos ficam de fora', () => {
    const { xml } = buildDps({ ...base, additionalInfo: '   ' });
    expect(schemaErrors(xml)).toBeNull();
    expect(xml).not.toContain('cTribMun');
    expect(xml).not.toContain('infoCompl');
    expect(xml).toContain('<tpRetISSQN>1</tpRetISSQN>');
  });
});

describe('DPS v1.02 (ADR-0049): NBS de vacinação por CNPJ, matriz e filial', () => {
  /** CNPJs fictícios (matriz /0001 e filial /0002 da mesma raiz, dígitos válidos); os reais só na tela de produção. */
  const estabelecimentos = [
    { nome: 'matriz', cnpj: '11222333000181', series: '10001' },
    { nome: 'filial', cnpj: '11222333000262', series: '10002' },
  ] as const;

  it.each(estabelecimentos)('$nome (série $series): cNBS 123019900 com os códigos comuns passa no XSD', (e) => {
    const { id, xml } = buildDps({
      ...base,
      series: e.series,
      number: 1n,
      provider: { ...base.provider, cnpj: e.cnpj },
      service: {
        nationalCode: '040303',
        municipalCode: '004',
        nbsCode: '123019900',
        description:
          'VACINAS APLICADAS:\n1. Vacina sintética – Lote: L1 – Validade: 31/12/2027 – 1 x R$ 150,00 = R$ 150,00',
      },
      ibsCbs: { cst: '200', classCode: '200029', operationIndicator: '030101' },
    });
    expect(schemaErrors(xml)).toBeNull();
    expect(id).toBe(`DPS27043022${e.cnpj}${e.series}000000000000001`);
    expect(xml).toContain(`<CNPJ>${e.cnpj}</CNPJ>`);
    expect(xml).toContain(`<serie>${e.series}</serie>`);
    // 1.2301.99.00 (LC 214/2025, Anexo III, item 20, "serviços de vacinação"); a 1.2301.19.00 é de serviços hospitalares.
    expect(xml).toContain('<cTribNac>040303</cTribNac><cTribMun>004</cTribMun><cNBS>123019900</cNBS>');
    expect(xml).not.toContain('123011900');
    expect(xml).toContain('<CST>200</CST><cClassTrib>200029</cClassTrib>');
    expect(xml).toContain('<cIndOp>030101</cIndOp>');
  });
});

describe('DPS v1.02 (C-21b): assinatura XML-DSig com o A1', () => {
  it.each<NfseSignatureAlgorithm>(['rsa-sha256', 'rsa-sha1'])(
    '%s: assina infDPS, passa no XSD e confere com o certificado',
    (algorithm) => {
      const { id, xml } = buildDps(base);
      const signed = signXml(xml, 'infDPS', a1, algorithm);
      expect(schemaErrors(signed)).toBeNull();
      expect(verify(signed)).toBe(true);
      // A assinatura vem logo depois de infDPS, sem prefixo, com a referência ao Id e o certificado do A1.
      expect(signed).toMatch(/<\/infDPS><Signature xmlns="http:\/\/www\.w3\.org\/2000\/09\/xmldsig#">/);
      expect(signed).toContain(`<Reference URI="#${id}">`);
      expect(signed).toContain('<CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/>');
      expect(signed).toContain('http://www.w3.org/2000/09/xmldsig#enveloped-signature');
      expect(signed).toContain(
        algorithm === 'rsa-sha256'
          ? '<SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/>'
          : '<SignatureMethod Algorithm="http://www.w3.org/2000/09/xmldsig#rsa-sha1"/>',
      );
      const certificate = a1.certificatePem.replace(/-----(BEGIN|END) CERTIFICATE-----|\s/g, '');
      expect(signed).toContain(`<X509Data><X509Certificate>${certificate}</X509Certificate></X509Data>`);
      expect(signed).not.toMatch(/<[a-z]+:/i);
    },
  );

  it('qualquer mudança depois de assinar invalida a assinatura', () => {
    const signed = signXml(buildDps(base).xml, 'infDPS', a1, 'rsa-sha256');
    expect(verify(signed.replace('<vServ>150.00</vServ>', '<vServ>15.00</vServ>'))).toBe(false);
    expect(verify(signed.replace('52998224725', '11144477735'))).toBe(false);
  });
});

describe('pedido de evento de cancelamento (C-21c)', () => {
  const chave = `2704302221122233300018100000000000422611000000042${'7'}`;

  it('monta o PRE com a chave e o código 101101, passa no XSD assinado e confere com o A1', () => {
    const { id, xml } = buildCancelEvent({
      environment: 'homologation',
      at: new Date('2026-11-29T15:00:00Z'),
      appVersion: 'SaudeLivreCRM-1.0',
      cnpj: CNPJ,
      accessKey: chave,
      reasonCode: '1',
      reason: 'Erro na emissão — valor “errado” na nota',
    });
    expect(id).toBe(`PRE${chave}101101`);
    expect(xml).toContain('<xMotivo>Erro na emissão - valor "errado" na nota</xMotivo>');
    const signed = signXml(xml, 'infPedReg', a1, 'rsa-sha256');
    expect(schemaErrors(signed, 'pedRegEvento_v1.02.xsd')).toBeNull();
    expect(verify(signed)).toBe(true);
  });

  it('a chave da v1.02, com a série da DPS e letras, também cancela (NT 009, item 2.17)', () => {
    // Município, ambiente e tipo · CNPJ · número · ano e mês · série da DPS · 4 caracteres sorteados e o dígito.
    const accessKey = `270430222${CNPJ}0000000000042261210001A7KZ7`;
    expect(accessKey).toHaveLength(50);
    const { id, xml } = buildCancelEvent({
      environment: 'homologation',
      at: new Date('2026-12-21T18:00:00Z'),
      appVersion: 'SaudeLivreCRM-1.0',
      cnpj: CNPJ,
      accessKey,
      reasonCode: '1',
      reason: 'Erro na emissão da nota',
    });
    expect(id).toBe(`PRE${accessKey}101101`);
    expect(schemaErrors(signXml(xml, 'infPedReg', a1, 'rsa-sha256'), 'pedRegEvento_v1.02.xsd')).toBeNull();
  });

  it('texto do motivo só em Latin-1; motivo curto ou chave inválida recusam', () => {
    expect(latin1Text('Ação “ok” – fim… 😀', 255)).toBe('Ação "ok" - fim...');
    const base = {
      environment: 'production' as const,
      at: new Date(),
      appVersion: 'x',
      cnpj: CNPJ,
      accessKey: chave,
      reasonCode: '9' as const,
      reason: 'Motivo suficiente para cancelar',
    };
    expect(() => buildCancelEvent({ ...base, reason: '😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀 curto' })).toThrow(DpsInputError);
    expect(() => buildCancelEvent({ ...base, accessKey: '123' })).toThrow(DpsInputError);
    expect(buildCancelEvent(base).xml).toContain('<tpAmb>1</tpAmb>');
  });
});
