// Shared fast-check helper (PL-001 Requirement 30.1): every property test runs at least
// MIN_PROPERTY_RUNS iterations. A caller may ask for more, never fewer.
import fc from "fast-check";

export const MIN_PROPERTY_RUNS = 100;

export function propertyParameters<T = unknown>(
  overrides: fc.Parameters<T> = {},
): fc.Parameters<T> {
  return {
    ...overrides,
    numRuns: Math.max(
      overrides.numRuns ?? MIN_PROPERTY_RUNS,
      MIN_PROPERTY_RUNS,
    ),
  };
}

/** Runs a property with at least 100 iterations. */
export function assertProperty<Ts extends unknown[]>(
  property: fc.IPropertyWithHooks<Ts>,
  overrides: fc.Parameters<Ts> = {},
): void {
  fc.assert(property, propertyParameters(overrides));
}

export { fc };
