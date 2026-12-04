export function setNoStore<
  T extends { setHeader(name: string, value: string): unknown },
>(response: T): T {
  response.setHeader("Cache-Control", "no-store");
  return response;
}
