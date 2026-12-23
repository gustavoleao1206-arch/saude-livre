import { expect, it } from "vitest";
import { CONTRACT_DOCUMENT_MAX_BYTES } from "@sl/contracts";
import config from "../../next.config";

// (ADR-0067) Acima deste limite o Next corta o corpo sem avisar, e o PDF chegaria quebrado à API.
it("o proxy do site deixa passar o maior contrato em PDF que a API aceita", () => {
  const limit = config.experimental?.proxyClientMaxBodySize;
  const megabytes = /^(\d+)mb$/.exec(String(limit))?.[1];
  expect(Number(megabytes) * 1024 * 1024).toBeGreaterThan(CONTRACT_DOCUMENT_MAX_BYTES);
});
