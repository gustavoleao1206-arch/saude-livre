import { formatCep, formatCnae, formatCnpj } from '@sl/contracts';

const STATUS_LABELS: Readonly<Record<string, string>> = { active: 'Ativa', inactive: 'Inativa' };
import type { RawRow } from '../report-table.js';
import { dimsOf, type ReportRunner } from './definition.js';

interface AddressParts {
  readonly street: string | null;
  readonly number: string | null;
  readonly complement: string | null;
  readonly district: string | null;
  readonly postalCode: string | null;
  readonly city: string | null;
  readonly uf: string | null;
}

/** O endereço numa linha, como no cartão: logradouro, número, complemento, bairro, cidade/UF e CEP. */
export function addressLine(a: AddressParts): string | null {
  const place = [a.city, a.uf].filter(Boolean).join('/');
  const parts = [
    a.street,
    a.number,
    a.complement,
    a.district,
    place || null,
    a.postalCode ? `CEP ${formatCep(a.postalCode)}` : null,
  ].filter((p): p is string => !!p);
  return a.street || a.district || a.postalCode ? parts.join(', ') : null;
}

const day = (value: Date | null): string | null => (value ? value.toISOString().slice(0, 10) : null);

/**
 * `registry` (ADR-0022): o cadastro das empresas e das unidades no alcance de quem lê. Por CNPJ, os dados do cartão
 * (da última consulta na Receita); por unidade, o endereço dela e o CNPJ. Só dado de pessoa jurídica e de unidade.
 */
export const registryReport: ReportRunner = {
  code: 'registry',
  noTotal: [],
  async run({ tx, units, query }) {
    const rows = await tx.unit.findMany({
      where: { id: { in: units.map((u) => u.id) } },
      select: {
        id: true,
        name: true,
        code: true,
        city: true,
        uf: true,
        cnes: true,
        status: true,
        street: true,
        number: true,
        complement: true,
        district: true,
        postalCode: true,
        legalEntity: {
          select: {
            id: true,
            cnpj: true,
            corporateName: true,
            tradeName: true,
            receitaStreet: true,
            receitaNumber: true,
            receitaComplement: true,
            receitaDistrict: true,
            receitaPostalCode: true,
            receitaCity: true,
            receitaUf: true,
            receitaMainCnaeCode: true,
            receitaMainCnaeDescription: true,
            receitaSecondaryCnaes: true,
            receitaStatus: true,
            receitaStatusDate: true,
            receitaOpenedOn: true,
            receitaLegalNature: true,
            receitaSize: true,
            receitaCheckedAt: true,
            receitaSource: true,
          },
        },
      },
    });

    if (query.groupBy === 'unit') {
      return {
        rows: rows.map((u): RawRow => ({
          key: u.id,
          dims: dimsOf('unit', [u.name]),
          measures: {},
          text: {
            code: u.code,
            cnpj: formatCnpj(u.legalEntity.cnpj),
            address: addressLine({ ...u, city: u.city, uf: u.uf }),
            cnes: u.cnes,
            status: STATUS_LABELS[u.status] ?? u.status,
          },
        })),
        notes: ['Endereço da unidade: preenchido no cadastro da unidade.'],
      };
    }

    const byEntity = new Map<string, { entity: (typeof rows)[number]['legalEntity']; units: number }>();
    for (const u of rows) {
      const entry = byEntity.get(u.legalEntity.id) ?? { entity: u.legalEntity, units: 0 };
      entry.units += 1;
      byEntity.set(u.legalEntity.id, entry);
    }
    const entities = [...byEntity.values()];
    const notes = ['Dados do cartão CNPJ da última consulta na Receita. CNPJ sem consulta aparece sem esses dados.'];
    if (entities.some((e) => e.entity.receitaSource === 'simulated'))
      notes.push('Há dados de consulta simulada (sem valor oficial).');
    return {
      notes,
      rows: entities.map(({ entity: e, units: count }): RawRow => {
        const secondary = (e.receitaSecondaryCnaes as { code: string; description: string }[] | null) ?? [];
        return {
          key: e.id,
          dims: dimsOf('legal_entity', [formatCnpj(e.cnpj), e.corporateName]),
          measures: { units: count },
          text: {
            tradeName: e.tradeName,
            address: addressLine({
              street: e.receitaStreet,
              number: e.receitaNumber,
              complement: e.receitaComplement,
              district: e.receitaDistrict,
              postalCode: e.receitaPostalCode,
              city: e.receitaCity,
              uf: e.receitaUf,
            }),
            mainCnae: e.receitaMainCnaeCode
              ? `${formatCnae(e.receitaMainCnaeCode)} · ${e.receitaMainCnaeDescription ?? ''}`.trim()
              : null,
            secondaryCnaes: secondary.length
              ? secondary.map((c) => `${formatCnae(c.code)} · ${c.description}`).join('; ')
              : null,
            receitaStatus: e.receitaStatus,
            receitaStatusDate: day(e.receitaStatusDate),
            openedOn: day(e.receitaOpenedOn),
            legalNature: e.receitaLegalNature,
            size: e.receitaSize,
            checkedAt: e.receitaCheckedAt ? e.receitaCheckedAt.toISOString() : null,
          },
        };
      }),
    };
  },
};
