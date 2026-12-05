import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { type CepAddress, CepAddressSchema, CepLookupRequestSchema } from '@sl/contracts';
import { RequirePermission } from '../../core/access/require-permission.decorator.js';
import { ApiUnitHeader } from '../../core/access/unit-scope.guard.js';
import { CurrentAuth, type RequestAuth } from '../../core/auth/request-auth.js';
import { ADMIN_WRITE_PROBLEMS } from '../../core/serialization/admin-problems.js';
import { ApiProblems, ResponseSchema } from '../../core/serialization/response-schema.decorator.js';
import { CepLookupService } from './cep-lookup.service.js';

/**
 * Consulta do CEP (ADR-0039) para quem cadastra endereço: o paciente (`patients.write`) ou a unidade
 * (`admin.units.manage`). O CEP vai no corpo, nunca na URL; nada é gravado.
 */
@ApiTags('endereços')
@ApiUnitHeader()
@Controller({ path: 'addresses', version: '1' })
export class CepLookupController {
  constructor(private readonly cep: CepLookupService) {}

  @Post('cep-lookup')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(['patients.write', 'admin.units.manage'])
  @ApiOperation({
    operationId: 'lookupCep',
    summary: 'O endereço do CEP (logradouro, bairro, cidade e UF) para preencher o cadastro; nada é gravado',
    description:
      'A BrasilAPI, com o ViaCEP de reserva (gratuitos, sem chave). O CEP geral de uma cidade traz só a cidade e a ' +
      'UF. O mesmo CEP fica guardado na API por 7 dias; até 120 consultas ao provedor por pessoa, por hora.',
  })
  @ResponseSchema(CepAddressSchema, { description: 'O endereço do CEP' })
  @ApiProblems(
    ...ADMIN_WRITE_PROBLEMS,
    'address.cep_not_found',
    'address.cep_lookup_unavailable',
    'address.cep_lookup_limit_reached',
  )
  lookup(
    @Body({ schema: CepLookupRequestSchema }) body: { readonly cep: string },
    @CurrentAuth() auth: RequestAuth,
  ): Promise<CepAddress> {
    return this.cep.lookup(auth, body.cep);
  }
}
