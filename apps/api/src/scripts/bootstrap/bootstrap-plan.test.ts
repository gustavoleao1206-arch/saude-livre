import { isValidCnpj } from '@sl/contracts';
import { describe, expect, it } from 'vitest';
import {
  BootstrapInputError,
  buildBootstrapPlan,
  buildDemoPlan,
  DEFAULT_ADMIN_NAME,
  slugify,
} from './bootstrap-plan.js';

const valid = {
  tenantName: '  Rede Saúde Livre  ',
  cnpj: '12.abc.345/01de-35',
  corporateName: 'Saúde Livre Vacinas Ltda',
  tradeName: '',
  unitName: 'Unidade Ponta Verde',
  unitCode: 'mcz-01',
  unitCity: 'Maceió',
  unitUf: ' al ',
  adminEmail: ' Luis@Exemplo.TEST ',
};

describe('plano do bootstrap', () => {
  it('normaliza a entrada com os esquemas dos contratos', () => {
    const plan = buildBootstrapPlan(valid);
    expect(plan).toEqual({
      mode: 'standard',
      tenant: { name: 'Rede Saúde Livre', slug: 'rede-saude-livre' },
      legalEntities: [{ cnpj: '12ABC34501DE35', corporateName: 'Saúde Livre Vacinas Ltda', tradeName: null }],
      units: [
        {
          legalEntityIndex: 0,
          name: 'Unidade Ponta Verde',
          code: 'MCZ-01',
          city: 'Maceió',
          uf: 'AL',
          timezone: 'America/Maceio',
          cnes: null,
        },
      ],
      admin: { name: DEFAULT_ADMIN_NAME, email: 'luis@exemplo.test' },
    });
  });

  it('aponta cada campo inválido ou ausente', () => {
    try {
      buildBootstrapPlan({ ...valid, cnpj: '11.222.333/0001-82', unitCode: undefined, adminEmail: 'x' });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(BootstrapInputError);
      const issues = (error as BootstrapInputError).issues;
      expect(issues.map((i) => i.field).sort()).toEqual(['adminEmail', 'cnpj', 'unitCode']);
      expect(issues.find((i) => i.field === 'cnpj')?.message).toBe('CNPJ inválido');
      expect(issues.find((i) => i.field === 'unitCode')?.message).toBe('Campo obrigatório');
    }
  });

  it('fuso informado prevalece sobre o padrão da UF; CNES aceita máscara', () => {
    const plan = buildBootstrapPlan({ ...valid, unitUf: 'BA', unitTimezone: 'America/Bahia', unitCnes: '123.456-7' });
    expect(plan.units[0]).toMatchObject({ uf: 'BA', timezone: 'America/Bahia', cnes: '1234567' });
  });

  it('demonstração: dados fictícios válidos, 2 CNPJs (um alfanumérico) e 4 unidades no Nordeste', () => {
    const plan = buildDemoPlan();
    expect(plan.mode).toBe('demo');
    expect(plan.legalEntities.map((l) => l.cnpj)).toEqual(['11222333000181', '12ABC34501DE35']);
    expect(plan.legalEntities.every((l) => isValidCnpj(l.cnpj))).toBe(true);
    expect(plan.units.map((u) => `${u.code}/${u.uf}`)).toEqual(['MCZ-01/AL', 'REC-01/PE', 'SSA-01/BA', 'FOR-01/CE']);
    expect(plan.admin).toEqual({ name: DEFAULT_ADMIN_NAME, email: 'admin@rede-demo.test' });
    expect(buildDemoPlan({ email: 'Outro@Exemplo.test' }).admin.email).toBe('outro@exemplo.test');
  });

  it('slug sem acentos nem símbolos', () => {
    expect(slugify('Rede São João & Cia. — Nordeste')).toBe('rede-sao-joao-cia-nordeste');
    expect(slugify('***')).toBe('rede');
    expect(slugify('a'.repeat(80)).length).toBe(60);
  });
});
