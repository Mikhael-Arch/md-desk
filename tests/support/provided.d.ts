import "vitest";
declare module "vitest" {
  export interface ProvidedContext {
    testdb: { url: string; serviceKey: string; pgPort: number };
  }
}
