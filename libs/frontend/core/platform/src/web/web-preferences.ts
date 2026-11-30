import {
  isPreferenceKey,
  portOk,
  portUnavailable,
  type PortResult,
  type PreferencesPort,
} from "../ports.ts";

/** Every stored key carries this prefix so the wrapper never touches other localStorage entries. */
export const WEB_PREFERENCE_PREFIX = "pl.pref.";
export const MAX_PREFERENCE_VALUE_LENGTH = 256;

const CREDENTIAL_LIKE = [
  /^eyJ[\w-]+\.[\w-]+\.[\w-]*$/, // JWT
  /^bearer\s+/i,
  /[\w.+-]+@[\w-]+\.[\w.-]+/, // email address
];

/** Conservative check: values that look like a credential or contact detail are refused. */
export function isPrivateOrCredentialLike(value: string): boolean {
  return CREDENTIAL_LIKE.some((pattern) => pattern.test(value));
}

/**
 * Preferences over `localStorage` (Requirement 24.5). `localStorage` is used only here, behind a
 * closed key allowlist. Storage failures (quota, privacy mode) become `unavailable`, never throws.
 */
export class WebPreferences implements PreferencesPort {
  constructor(
    private readonly storage: () => Storage | undefined = defaultStorage,
  ) {}

  get(key: string): Promise<PortResult<string | null>> {
    if (!isPreferenceKey(key))
      return Promise.resolve(portUnavailable("disallowed"));
    return Promise.resolve(
      this.run(
        (s) => portOk(s.getItem(WEB_PREFERENCE_PREFIX + key)),
        portUnavailable("failed"),
      ),
    );
  }

  set(key: string, value: string): Promise<PortResult<true>> {
    if (
      !isPreferenceKey(key) ||
      typeof value !== "string" ||
      value.length > MAX_PREFERENCE_VALUE_LENGTH ||
      isPrivateOrCredentialLike(value)
    ) {
      return Promise.resolve(portUnavailable("disallowed"));
    }
    return Promise.resolve(
      this.run((s) => {
        s.setItem(WEB_PREFERENCE_PREFIX + key, value);
        return portOk(true as const);
      }, portUnavailable("failed")),
    );
  }

  remove(key: string): Promise<PortResult<true>> {
    if (!isPreferenceKey(key))
      return Promise.resolve(portUnavailable("disallowed"));
    return Promise.resolve(
      this.run((s) => {
        s.removeItem(WEB_PREFERENCE_PREFIX + key);
        return portOk(true as const);
      }, portUnavailable("failed")),
    );
  }

  private run<T>(
    action: (storage: Storage) => PortResult<T>,
    failure: PortResult<T>,
  ): PortResult<T> {
    try {
      const storage = this.storage();
      if (!storage) return portUnavailable("unsupported-platform");
      return action(storage);
    } catch {
      return failure;
    }
  }
}

function defaultStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
