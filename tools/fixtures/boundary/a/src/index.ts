// DELIBERATE VIOLATION: scope:fixture-a imports scope:fixture-b.
// Never linted by the normal run. Proven to fail by tools/scripts/boundary-fixture.test.mjs.
import { fixtureB } from "@pantryloop-fixture/b";

export const fixtureA = fixtureB;
