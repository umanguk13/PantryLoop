declare module "*openapi-validation.mjs" {
  export function readSpec(location: string): {
    paths: Record<string, Record<string, unknown>>;
  };
  export function createResponseValidator(spec: unknown): {
    validate(
      path: string,
      method: string,
      response: {
        status: number;
        headers: Headers;
        body: string;
      },
    ): string[];
  };
  export function lintSpecs(files: string[]): {
    ok: boolean;
    problems: unknown[];
  };
  export function checkErrorEnvelopeSync(spec: unknown): string[];
}
