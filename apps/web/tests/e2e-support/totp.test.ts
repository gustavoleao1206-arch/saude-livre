// O TOTP do E2E fullstack (e2e/support/totp.ts) contra os vetores oficiais da RFC 6238 (SHA-1).
import { expect, it } from "vitest";
import { base32Decode, hotp, secondsLeftInStep, totp, totpAtStep, totpStep } from "../../e2e/support/totp";

// "12345678901234567890" em base32: segredo PÚBLICO dos vetores da RFC 6238 (apêndice B).
const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"; // gitleaks:allow

it.each([
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
  [20000000000, "65353130"],
])("RFC 6238: T=%i → %s", (seconds, expected) => {
  expect(hotp(base32Decode(SECRET), BigInt(Math.floor(seconds / 30)), 8)).toBe(expected);
  expect(totp(SECRET, seconds * 1000)).toBe(expected.slice(-6));
});

it("decodifica base32 e calcula o tempo restante do passo", () => {
  expect(base32Decode(SECRET).toString("utf8")).toBe("12345678901234567890");
  expect(() => base32Decode("1")).toThrow();
  expect(secondsLeftInStep(59_000)).toBe(1);
  expect(secondsLeftInStep(60_000)).toBe(30);
  expect(totpStep(59_000)).toBe(1);
  expect(totpStep(60_000)).toBe(2);
  expect(totpAtStep(SECRET, totpStep(1234567890_000))).toBe("005924");
});
