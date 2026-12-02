import { startTestDatabaseServer } from "@adapter/db/testing";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

export default async function setup(project: TestProject) {
  const server = await startTestDatabaseServer();
  project.provide("databaseUrl", await server.createDatabase("adapter_notifications_test"));
  return async () => {
    await server.stop();
  };
}
