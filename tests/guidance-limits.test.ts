import { describe, expect, it } from "vitest";
import { runHeadless } from "../src/sim/engine";
import { createAmbiguityScenarioConfig } from "../src/sim/scenarios";

/**
 * The weapon has two real actuator limits on turning: the guidance laws'
 * own lateral-acceleration limit, and the vehicle's maximum turn rate. A
 * reported command may never exceed the LARGER of the two.
 *
 * This guards against a class of mistake made three times: clamping a
 * steering command with a one-sided Math.min, which returns the raw value
 * whenever the heading error is negative. That let the controller readout
 * show commands up to 33.9 m/s² against a 9 m/s² limit — beyond both
 * limits at once. (Flight paths were unaffected: the turn-rate cap was
 * the tighter one, which is why it went unnoticed.)
 *
 * The search loiter is the one deliberate exception to the acceleration
 * limit: it asks for the vehicle's maximum turn rate so the seeker sweeps
 * 360 degrees promptly, and at sprint speed that rate needs more than the
 * guidance limit. The autopilot honours it by turn rate, so it is exactly
 * the second limit — allowed by this rule, not exempted from it.
 */
describe("guidance command limits", () => {
  const presets = [
    "crossing-subs",
    "cluttered-approach",
    "decoy-stress",
    "ambiguous-fluctuator",
    "silent-approach",
    "wire-guided",
    "salvo",
    "fast-boat",
    "high-ambiguity",
  ] as const;

  it("never commands a turn beyond either actuator limit", { timeout: 180000 }, () => {
    for (const preset of presets) {
      for (let index = 0; index < 2; index += 1) {
        const config = createAmbiguityScenarioConfig(preset, 20260814 + index);
        const accelerationLimit = config.guidance.maxLateralAcceleration;
        const maxTurnRate = config.torpedo.parameters.maxTurnRate;
        const samples = runHeadless(config).telemetry;
        expect(samples.length).toBeGreaterThan(100);
        for (const sample of samples) {
          const allowed = Math.max(
            accelerationLimit,
            maxTurnRate * sample.torpedo.speed,
          );
          // The command is computed at a 50 Hz guidance tick and the
          // sample reports the speed at its own 20 Hz tick, so the two
          // differ by a few cm/s. 2% absorbs that skew and is still an
          // order of magnitude below the overrun this guards against.
          expect(
            Math.abs(sample.guidance.lateralAcceleration),
            `${preset} seed ${config.seed} at t=${sample.timestamp.toFixed(2)}`,
          ).toBeLessThanOrEqual(allowed * 1.02);
        }
      }
    }
  });
});
