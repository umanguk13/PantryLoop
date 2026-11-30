// Test-only entry point. Not re-exported from the library `index.ts`.
export {
  FakeAuthAdapter,
  createFakeAuthAdapter,
  type FakeAuthAccount,
  type FakeAuthAdapterOptions,
  type FakeAuthCall,
} from "./fake-auth-adapter.ts";
