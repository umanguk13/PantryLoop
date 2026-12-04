import { createCapacitorImplementation } from "../capacitor/index.ts";
import { createWebPlatformAdapters } from "../web/index.ts";
import { createFakeCapacitorBridge } from "./capacitor-fake-bridge.ts";
import { runPlatformPortContract } from "./port-contract.ts";

// Permissions use the real Capacitor adapter (task 40.5). Ports the Capacitor implementation
// does not provide (window info) keep their web adapters, exactly as `selectPlatformAdapters`
// merges them.
runPlatformPortContract("capacitor fakes", () => ({
  ...createWebPlatformAdapters(),
  ...createCapacitorImplementation(createFakeCapacitorBridge().bridge),
  platformDetection: {
    detect: () => ({ kind: "capacitor", operatingSystem: "android" }),
  },
}));

runPlatformPortContract("capacitor fakes without plugins", () => {
  const fake = createFakeCapacitorBridge();
  fake.state.available.clear();
  fake.state.secureAvailable = false;
  return {
    ...createWebPlatformAdapters(),
    ...createCapacitorImplementation(fake.bridge),
    platformDetection: {
      detect: () => ({ kind: "capacitor", operatingSystem: "ios" }),
    },
  };
});
