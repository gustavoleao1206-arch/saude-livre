import { describe, expect, it } from 'vitest';
import { CpfLookupSourceSchema, PatientCpfLookupRequestSchema, PatientCpfLookupResultSchema } from './index.js';

/** CPF sintético com dígitos verificadores válidos (não é de ninguém). */
const CPF = '52998224725';

describe('consulta de CPF (0.56.0, ADR-0046)', () => {
  it('o pedido aceita só o CPF, formatado ou não; a data de nascimento é opcional', () => {
    expect(PatientCpfLookupRequestSchema.parse({ cpf: '529.982.247-25' })).toEqual({ cpf: CPF });
    expect(PatientCpfLookupRequestSchema.parse({ cpf: CPF, birthDate: '1990-05-10' })).toEqual({
      cpf: CPF,
      birthDate: '1990-05-10',
    });
    expect(PatientCpfLookupRequestSchema.safeParse({ cpf: '11111111111' }).success).toBe(false);
    expect(PatientCpfLookupRequestSchema.safeParse({}).success).toBe(false);
    // A data, quando vem, continua validada (aba antiga aberta durante a publicação).
    expect(PatientCpfLookupRequestSchema.safeParse({ cpf: CPF, birthDate: '1990-02-31' }).success).toBe(false);
  });

  it('o resultado traz a data de nascimento encontrada, e a fonte pode ser a Assertiva', () => {
    expect(CpfLookupSourceSchema.options).toContain('assertiva');
    const found = {
      matched: true,
      fullName: 'Pessoa Fictícia da Silva',
      socialName: null,
      birthDate: '1985-07-21',
      situation: null,
      sex: null,
      motherName: null,
      phones: [],
      email: null,
      address: null,
      source: 'assertiva',
    } as const;
    expect(PatientCpfLookupResultSchema.parse(found)).toEqual(found);
    const notFound = { ...found, matched: false, fullName: null, birthDate: null };
    expect(PatientCpfLookupResultSchema.parse(notFound)).toEqual(notFound);
    expect(PatientCpfLookupResultSchema.safeParse({ ...found, birthDate: '21/07/1985' }).success).toBe(false);
    const { birthDate: _omitted, ...withoutBirthDate } = found;
    expect(PatientCpfLookupResultSchema.safeParse(withoutBirthDate).success).toBe(false);
  });

  it('(0.58.0, ADR-0047) o resultado traz o nome da mãe, até dois telefones e o endereço, nos formatos da ficha', () => {
    const found = {
      matched: true,
      fullName: 'PESSOA FICTICIA DA SILVA',
      socialName: null,
      birthDate: '1985-07-21',
      situation: null,
      sex: 'female',
      motherName: 'MAE FICTICIA DA SILVA',
      phones: [
        { number: '+558233330000', whatsapp: false },
        { number: '+5582999990000', whatsapp: true },
      ],
      email: 'pessoa.ficticia@exemplo.test',
      address: {
        postalCode: '57000000',
        street: 'Rua Fictícia',
        number: '10',
        complement: null,
        district: 'Centro',
        city: 'Maceió',
        uf: 'AL',
      },
      source: 'assertiva',
    } as const;
    expect(PatientCpfLookupResultSchema.parse(found)).toEqual(found);
    // Os três campos são obrigatórios na resposta (vazios quando não há).
    for (const key of ['motherName', 'phones', 'address'] as const) {
      const { [key]: _omitted, ...without } = found;
      expect(PatientCpfLookupResultSchema.safeParse(without).success).toBe(false);
    }
    // Telefone fora do E.164, mais de dois telefones, CEP com hífen e UF inexistente: recusados.
    const bad = [
      { ...found, phones: [{ number: '(82) 99999-0000', whatsapp: true }] },
      { ...found, phones: [...found.phones, { number: '+5582988880000', whatsapp: false }] },
      { ...found, address: { ...found.address, postalCode: '57000-000' } },
      { ...found, address: { ...found.address, uf: 'XX' } },
    ];
    for (const value of bad) expect(PatientCpfLookupResultSchema.safeParse(value).success).toBe(false);
  });

  it('(0.59.0, ADR-0048) o resultado traz o sexo (só feminino ou masculino) e o e-mail, obrigatórios', () => {
    const found = {
      matched: true,
      fullName: 'PESSOA FICTICIA DA SILVA',
      socialName: null,
      birthDate: '1985-07-21',
      situation: null,
      sex: 'male',
      motherName: null,
      phones: [],
      email: 'pessoa.ficticia@exemplo.test',
      address: null,
      source: 'assertiva',
    } as const;
    expect(PatientCpfLookupResultSchema.parse(found)).toEqual(found);
    expect(PatientCpfLookupResultSchema.parse({ ...found, sex: null, email: null })).toMatchObject({
      sex: null,
      email: null,
    });
    for (const key of ['sex', 'email'] as const) {
      const { [key]: _omitted, ...without } = found;
      expect(PatientCpfLookupResultSchema.safeParse(without).success).toBe(false);
    }
    // "Não informado" é escolha de quem cadastra, nunca da consulta; e-mail inválido ou longo demais é recusado.
    const bad = [
      { ...found, sex: 'not_informed' },
      { ...found, sex: 'M' },
      { ...found, email: 'sem-arroba' },
      { ...found, email: `${'a'.repeat(250)}@exemplo.test` },
    ];
    for (const value of bad) expect(PatientCpfLookupResultSchema.safeParse(value).success).toBe(false);
  });
});
