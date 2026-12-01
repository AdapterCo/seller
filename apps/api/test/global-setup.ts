import { startTestDatabaseServer } from "@adapter/db/testing";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
    bootstrapDatabaseUrl: string;
  }
}

export default async function setup(project: TestProject) {
  const server = await startTestDatabaseServer();
  // Banco compartilhado pelos testes (dados isolados por organização criada em cada teste)
  // e um banco exclusivo para o bootstrap, que exige banco sem OWNER.
  project.provide("databaseUrl", await server.createDatabase("adapter_test"));
  project.provide("bootstrapDatabaseUrl", await server.createDatabase("adapter_bootstrap_test"));
  return async () => {
    await server.stop();
  };
}
