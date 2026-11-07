// Sobe a API fictícia antes dos E2E com mocks e a derruba no fim (o retorno é o teardown).
import { FAKE_API_PORT, PRODUCTION_BUILD, WEB_ORIGIN } from "./env";
import { startFakeApi } from "./fake-api";

export default async function globalSetup() {
  const server = await startFakeApi({ port: FAKE_API_PORT, appOrigin: WEB_ORIGIN, production: PRODUCTION_BUILD });
  return () => new Promise<void>((resolve) => server.close(() => resolve()));
}
