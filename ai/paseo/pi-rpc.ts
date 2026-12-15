import process from "node:process";

import { launchPi } from "../pi/runtime/pi-launcher.ts";
import { presets } from "../pi/runtime/presets.ts";

try {
  const accelOs = process.env["ACCEL_OS"];
  if (!accelOs) {
    throw new Error("ACCEL_OS must be set by the Paseo launcher");
  }
  await launchPi(accelOs, presets.default, process.argv.slice(2), { discoverExtensions: true });
} catch (error: unknown) {
  process.stderr.write(`Paseo Pi: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
