import { Global, Module } from '@nestjs/common';
import { FiscalCertificateCipher } from './fiscal-certificate.js';
import { PaymentKeyCipher } from './payment-key.js';
import { BlindIndex, PiiCipher } from './pii.js';
import { SecretBox } from './secret-box.js';

/**
 * Cifragem de segredos (TOTP), de identificadores pessoais, da chave PIX de devolução (ADR-0009) e do certificado A1
 * (ADR-0020), com o índice cego.
 */
@Global()
@Module({
  providers: [SecretBox, PiiCipher, BlindIndex, PaymentKeyCipher, FiscalCertificateCipher],
  exports: [SecretBox, PiiCipher, BlindIndex, PaymentKeyCipher, FiscalCertificateCipher],
})
export class CryptoModule {}
