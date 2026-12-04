// IPC sender and payload validation for Desktop_Main (PL-001 Requirements 27.2, 27.3, 27.4, 32.2).
// Pure and free of any `electron` import, so it is unit-tested directly.
import {
  findIpcChannel,
  IPC_INVALID_PAYLOAD,
} from "@pantryloop/frontend/core/platform/desktop-contract";

/** Stable code returned when the sender is not the application's own main frame (Requirement 27.2). */
export const IPC_UNAUTHORIZED_SENDER = "IPC_UNAUTHORIZED_SENDER";

/** The parts of an Electron `IpcMainInvokeEvent` that sender validation reads. */
export interface IpcSenderEvent {
  readonly senderFrame: { readonly url: string } | null | undefined;
  readonly sender: { readonly mainFrame: unknown };
}

/** Key identifying an origin. `URL.origin` is "null" for `app:`, so protocol and host are compared. */
function originKey(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.host === "") return undefined;
  return `${url.protocol}//${url.host}`;
}

/**
 * Accepts only a message sent by the main frame of the web contents (not a sub-frame) whose
 * origin equals the application origin.
 */
export function isValidIpcSender(
  event: IpcSenderEvent,
  appOrigin: string,
): boolean {
  const frame = event.senderFrame;
  if (frame === null || frame === undefined) return false;
  if (frame !== event.sender.mainFrame) return false;
  const actual = originKey(frame.url);
  const expected = originKey(appOrigin);
  return actual !== undefined && expected !== undefined && actual === expected;
}

export type IpcGateResult =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly code: string };

/** Validates a payload against the channel's request schema from `desktop-contract`. Never throws. */
export function validateIpcPayload(
  channel: string,
  payload: unknown,
): IpcGateResult {
  const def = findIpcChannel(channel);
  if (def === undefined) return { ok: false, code: IPC_INVALID_PAYLOAD };
  const parsed = def.request.safeParse(payload);
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, code: IPC_INVALID_PAYLOAD };
}

export type IpcDecision =
  | { readonly kind: "ignored" }
  | { readonly kind: "rejected"; readonly code: string }
  | { readonly kind: "accepted"; readonly data: unknown };

/**
 * Full gate for one incoming message. A channel outside the allowlist is ignored and only its name
 * is logged (never the payload). Sender is checked before the payload is parsed.
 */
export function gateIpcMessage(
  event: IpcSenderEvent,
  channel: unknown,
  payload: unknown,
  appOrigin: string,
  logIgnoredChannel: (channel: string) => void,
): IpcDecision {
  if (findIpcChannel(channel) === undefined) {
    logIgnoredChannel(typeof channel === "string" ? channel : "<non-string>");
    return { kind: "ignored" };
  }
  if (!isValidIpcSender(event, appOrigin)) {
    return { kind: "rejected", code: IPC_UNAUTHORIZED_SENDER };
  }
  const result = validateIpcPayload(channel as string, payload);
  return result.ok
    ? { kind: "accepted", data: result.data }
    : { kind: "rejected", code: result.code };
}

export type IpcHandlerResult =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly code: string };

export type IpcHandler = (data: unknown) => Promise<unknown> | unknown;

/** Thrown by a handler to return a stable failure code. Its message is never sent to the renderer. */
export class IpcHandlerError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "IpcHandlerError";
  }
}

/** Code returned when a handler fails without a stable code of its own. */
export const IPC_HANDLER_FAILED = "IPC_HANDLER_FAILED";

/** Code returned when a handler result does not match the channel's response schema (Requirement 27.5). */
export const IPC_INVALID_RESPONSE = "IPC_INVALID_RESPONSE";

/**
 * Parses a handler result with the channel's response schema. Response schemas are strict, so any
 * extra field (a path, an environment variable, process information) fails the parse and nothing
 * from the rejected result is returned. Never throws.
 */
export function enforceIpcResponse(
  channel: string,
  result: unknown,
): IpcHandlerResult {
  const def = findIpcChannel(channel);
  if (def === undefined) return { ok: false, code: IPC_INVALID_RESPONSE };
  const parsed = def.response.safeParse(result);
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, code: IPC_INVALID_RESPONSE };
}

/** The subset of Electron's `ipcMain` used for registration. */
export interface IpcMainLike {
  handle(
    channel: string,
    listener: (
      event: IpcSenderEvent,
      payload: unknown,
    ) => Promise<IpcHandlerResult>,
  ): void;
}

/**
 * Registers one gated handler per channel that has an implementation. Channels outside the
 * allowlist are never registered, so they are ignored; handler output is not forwarded unless
 * the sender and payload passed validation.
 */
export function registerIpcHandlers(
  ipcMain: IpcMainLike,
  handlers: Readonly<Record<string, IpcHandler>>,
  appOrigin: string,
  logIgnoredChannel: (channel: string) => void,
): void {
  for (const [channel, handler] of Object.entries(handlers)) {
    if (findIpcChannel(channel) === undefined) {
      logIgnoredChannel(channel);
      continue;
    }
    ipcMain.handle(channel, async (event, payload) => {
      const decision = gateIpcMessage(
        event,
        channel,
        payload,
        appOrigin,
        logIgnoredChannel,
      );
      if (decision.kind === "accepted") {
        try {
          return enforceIpcResponse(channel, await handler(decision.data));
        } catch (error) {
          return {
            ok: false,
            code:
              error instanceof IpcHandlerError
                ? error.code
                : IPC_HANDLER_FAILED,
          };
        }
      }
      return {
        ok: false,
        code:
          decision.kind === "rejected" ? decision.code : IPC_INVALID_PAYLOAD,
      };
    });
  }
}
