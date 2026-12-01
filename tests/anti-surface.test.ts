import { describe, expect, it } from "vitest";
import { runHeadless, SimulationEngine } from "../src/sim/engine";
import { createAmbiguityScenarioConfig } from "../src/sim/scenarios";
import {
  ANTI_SURFACE_MIN_TRACK_AGE_S,
  defaultDoctrine,
  initialTewaState,
  updateTewa,
  type TewaCandidate,
  type TewaState,
} from "../src/sim/tewa";
import type { ContactClass } from "../src/sim/classify";
import type { DoctrineConfig, TrackEstimate } from "../src/sim/types";

/**
 * The anti-surface mission: the operator presets the weapon for a surface
 * engagement and the doctrine engages on measured depth and SUSTAINED
 * speed, setting classification aside. Every rule here is mission-gated.
 */

const MISSION: DoctrineConfig = {
  ...defaultDoctrine(),
  mission: "anti-surface",
  autoAuthorizeSustain: 10,
};

const DT = 0.1;

interface Actor {
  trackId: number;
  /** Speed (m/s) at a given time; position is fixed. */
  speedAt: (t: number) => number;
  depth: number | null;
  best?: ContactClass;
  confidence?: number;
  x?: number;
  y?: number;
}

function candidateFor(actor: Actor, t: number): TewaCandidate {
  const speed = actor.speedAt(t);
  const covariance = [
    [400, 0, 0, 0],
    [0, 400, 0, 0],
    [0, 0, 20, 0],
    [0, 0, 0, 20],
  ];
  const estimate: TrackEstimate = {
    timestamp: t,
    position: { x: actor.x ?? 1500, y: actor.y ?? 300 },
    velocity: { x: speed, y: 0 },
    covariance,
    age: 0,
    valid: true,
    source: "ekf",
  };
  return {
    trackId: actor.trackId,
    estimate,
    quality: "confirmed",
    depth: actor.depth,
    // createdAt is the first OBSERVATION time: acoustic travel time puts
    // it several seconds before the doctrine ever sees the track.
    createdAt: t - 3,
    classification: {
      best: actor.best ?? "unknown",
      confidence: actor.confidence ?? 0.9,
      probabilities: {} as Record<ContactClass, number>,
    },
  };
}

/** Steps the doctrine at DT and returns every state along the way. */
function simulate(actors: Actor[], until: number, doctrine = MISSION): TewaState[] {
  const states: TewaState[] = [];
  let state = initialTewaState();
  for (let t = DT; t <= until + 1e-9; t += DT) {
    state = updateTewa({
      state,
      now: t,
      candidates: actors.map((actor) => candidateFor(actor, t)),
      ownPosition: { x: 0, y: 0 },
      doctrine,
    });
    states.push(state);
  }
  return states;
}

const authorizedAt = (states: TewaState[]): number | null => {
  const event = states.at(-1)?.events.find((e) => e.stage === "authorize");
  return event ? event.at : null;
};

const WARSHIP = (id = 1): Actor => ({
  trackId: id,
  speedAt: () => 16,
  depth: 1,
  best: "unknown",
});

describe("anti-surface mission doctrine", () => {
  it("authorizes on a sustained warship-speed surface contact", () => {
    const states = simulate([WARSHIP()], 20);
    // Eligible after the minimum age, authorized after the picture holds.
    const select = states.at(-1)!.events.find((e) => e.stage === "select")!;
    expect(select.at).toBeGreaterThanOrEqual(ANTI_SURFACE_MIN_TRACK_AGE_S - 1e-6);
    // (Stepped at 0.1 s, so the instant carries up to a step of slack.)
    const authorized = authorizedAt(states);
    expect(authorized).not.toBeNull();
    expect(authorized!).toBeGreaterThanOrEqual(ANTI_SURFACE_MIN_TRACK_AGE_S + 10);
    expect(authorized!).toBeLessThanOrEqual(ANTI_SURFACE_MIN_TRACK_AGE_S + 10.5);
  });

  it("sets the classification label aside", () => {
    // A warship's track sweeps through "sub-like" as its velocity settles
    // and lands on "merchant" or "unknown": all must be engageable.
    for (const label of ["sub-like", "surface-commercial", "unknown"] as const) {
      const states = simulate([{ ...WARSHIP(), best: label }], 20);
      expect(authorizedAt(states)).not.toBeNull();
    }
  });

  it("never engages a submerged contact, whatever its speed", () => {
    const states = simulate([{ ...WARSHIP(), depth: 40 }], 25);
    expect(states.at(-1)!.events.filter((e) => e.stage === "select")).toHaveLength(0);
    expect(authorizedAt(states)).toBeNull();
  });

  it("never engages a biologic or a decoy, whatever its speed", () => {
    for (const label of ["biological", "decoy"] as const) {
      const states = simulate([{ ...WARSHIP(), depth: 5, best: label }], 25);
      expect(states.at(-1)!.events.filter((e) => e.stage === "select")).toHaveLength(0);
    }
  });

  it("never engages merchant traffic", () => {
    for (const speed of [7, 9, 12]) {
      const states = simulate(
        [{ trackId: 1, speedAt: () => speed, depth: 0.5, best: "surface-commercial" }],
        25,
      );
      expect(authorizedAt(states)).toBeNull();
    }
  });

  it("is not fooled by a newborn track's speed spike", () => {
    // A track born reading warship speed for a second — the transient that
    // let a biologic next to the weapon steal the engagement.
    const spike: Actor = {
      trackId: 1,
      speedAt: (t) => (t < 1 ? 20 : 1.6),
      depth: 5,
      best: "unknown",
    };
    const states = simulate([spike], 25);
    expect(states.at(-1)!.events.filter((e) => e.stage === "select")).toHaveLength(0);
  });

  it("is not fooled by a brief spike on an established slow track", () => {
    const lateSpike: Actor = {
      trackId: 1,
      speedAt: (t) => (t >= 10 && t < 11 ? 22 : 1.6),
      depth: 5,
      best: "unknown",
    };
    const states = simulate([lateSpike], 25);
    expect(states.at(-1)!.events.filter((e) => e.stage === "select")).toHaveLength(0);
  });

  it("rides out a brief dip in eligibility, but not a long one", () => {
    const brief: Actor = { trackId: 1, speedAt: (t) => (t >= 7 && t < 7.8 ? 0 : 16), depth: 1 };
    const long: Actor = { trackId: 1, speedAt: (t) => (t >= 7 && t < 11 ? 0 : 16), depth: 1 };
    const briefAt = authorizedAt(simulate([brief], 24));
    const longAt = authorizedAt(simulate([long], 40));
    // A flap shorter than the grace is not a changed picture.
    expect(briefAt).not.toBeNull();
    expect(briefAt!).toBeLessThanOrEqual(16);
    // A long drop resets the clock.
    expect(longAt).not.toBeNull();
    expect(longAt!).toBeGreaterThan(22);
  });

  it("prefers the warship over merchants and biologics in the same picture", () => {
    const states = simulate(
      [
        { trackId: 1, speedAt: () => 9, depth: 0.5, best: "surface-commercial", x: 400, y: 0 },
        { trackId: 2, speedAt: () => 1.6, depth: 5, best: "biological", x: 200, y: 150 },
        WARSHIP(3),
      ],
      20,
    );
    const select = states.at(-1)!.events.find((e) => e.stage === "select")!;
    expect(select.detail).toContain("track 3");
  });

  it("transfers the designation to the same contact's reborn track", () => {
    // A warship's echo splits: the designated track dies and a newborn
    // appears at the same place with a fresh, still-low speed estimate.
    // It is the same contact — the designation moves without resetting.
    let state = initialTewaState();
    for (let t = DT; t <= 20; t += DT) {
      const actors: Actor[] =
        t < 9
          ? [WARSHIP(1)]
          : [
              {
                trackId: 2,
                // A newborn's estimate starts near zero and sweeps up.
                speedAt: (now) => 16 * (1 - Math.exp(-(now - 9) / 0.8)),
                depth: 1,
              },
            ];
      state = updateTewa({
        state,
        now: t,
        candidates: actors.map((actor) => candidateFor(actor, t)),
        ownPosition: { x: 0, y: 0 },
        doctrine: MISSION,
      });
    }
    expect(state.events.some((e) => e.detail.startsWith("continuity: track 1 -> 2"))).toBe(
      true,
    );
    expect(state.designation?.trackId).toBe(2);
    // The clock rode through: authorization is not delayed by the split.
    const authorize = state.events.find((e) => e.stage === "authorize");
    expect(authorize?.at ?? Infinity).toBeLessThanOrEqual(16);
  });

  it("does not hand a surface designation to a biologic standing nearby", () => {
    let state = initialTewaState();
    for (let t = DT; t <= 12; t += DT) {
      const whale: Actor = {
        trackId: 2,
        speedAt: () => 18,
        depth: 5,
        best: "biological",
        x: 1510,
        y: 305,
      };
      state = updateTewa({
        state,
        now: t,
        candidates: (t < 7 ? [WARSHIP(1)] : [whale]).map((actor) =>
          candidateFor(actor, t),
        ),
        ownPosition: { x: 0, y: 0 },
        doctrine: MISSION,
      });
    }
    expect(state.events.some((e) => e.detail.startsWith("continuity"))).toBe(false);
    expect(state.designation).toBeNull();
  });

  it("leaves the general doctrine untouched by the same contacts", () => {
    // Under the general doctrine the warship is an excluded "unknown".
    const states = simulate([WARSHIP()], 20, defaultDoctrine());
    expect(states.at(-1)!.events.filter((e) => e.stage === "select")).toHaveLength(0);
    expect(authorizedAt(states)).toBeNull();
  });
});

describe("anti-surface mission in the engine", () => {
  it("is a first-class scenario: the warship is engaged, nothing else", { timeout: 120000 }, () => {
    const config = createAmbiguityScenarioConfig("fast-boat", 20260815);
    expect(config.doctrine?.mission).toBe("anti-surface");
    expect(config.contacts?.find((c) => c.id === "hostile")?.kind).toBe("hostile-surface");
    const run = runHeadless(config);
    expect(run.result.terminationReason).toBe("fuzed-detonation");
    expect(run.result.engagementOutcome).toBe("correct-hostile");
    expect(run.result.engagedContact?.kind).toBe("hostile-surface");
    // Deterministic per seed.
    const again = runHeadless(config).result;
    expect(again.fuzeMissDistance).toEqual(run.result.fuzeMissDistance);
    expect(again.elapsedTime).toEqual(run.result.elapsedTime);
  });

  it("homes by pure pursuit; other presets keep proportional navigation", { timeout: 120000 }, () => {
    const boat = runHeadless(
      createAmbiguityScenarioConfig("fast-boat", 20260815),
    ).telemetry.filter((s) => s.weapon?.phase === "homing");
    expect(boat.length).toBeGreaterThan(0);
    expect(boat.every((s) => s.guidance.law === "pure-pursuit")).toBe(true);

    const sub = runHeadless(
      createAmbiguityScenarioConfig("crossing-subs", 20260815),
    ).telemetry.filter((s) => s.weapon?.phase === "homing");
    expect(sub.length).toBeGreaterThan(0);
    expect(sub.every((s) => s.guidance.law === "proportional-navigation")).toBe(true);
  });

  it("closes on the runner while holding fire, and never sprints at it", { timeout: 120000 }, () => {
    const samples = runHeadless(
      createAmbiguityScenarioConfig("fast-boat", 20260815),
    ).telemetry;
    const authorizeIndex = samples.findIndex((s) => s.engagement?.authorized);
    expect(authorizeIndex).toBeGreaterThan(0);
    const boat = (s: (typeof samples)[number]) =>
      s.contacts!.find((c) => c.id === "hostile")!;
    const range = (s: (typeof samples)[number]) =>
      Math.hypot(
        boat(s).position.x - s.torpedo.position.x,
        boat(s).position.y - s.torpedo.position.y,
      );
    // Shadowing a runner hands it distance: the range must shrink before
    // authorization, not grow.
    expect(range(samples[authorizeIndex])).toBeLessThan(range(samples[0]));
    // Sprinting drains the battery against a quarry that cannot dive away.
    // (The weapon leaves the tube at 32 m/s and settles to cruise.)
    expect(samples.every((s) => s.torpedo.speed < 35)).toBe(true);
  });

  it("survives an operator who authorizes before the picture has formed", { timeout: 120000 }, () => {
    // Authorizing seconds after launch leaves nothing designated and
    // nothing mature enough to steer by. The weapon must run straight and
    // keep the warship in view — not fly the submarine search circle,
    // which sweeps the seeker past the target faster than any track can
    // live long enough to qualify.
    for (const at of [5, 12, 30]) {
      const config = createAmbiguityScenarioConfig("fast-boat", 20260814);
      config.doctrine = { ...config.doctrine!, mode: "manual" };
      const engine = new SimulationEngine(config);
      let authorized = false;
      let outcome: string | undefined;
      for (let step = 0; step < 70000 && !engine.completed; step += 1) {
        outcome = engine.step().result?.engagementOutcome;
        if (!authorized && engine.timestamp >= at) {
          engine.authorize();
          authorized = true;
        }
      }
      expect(outcome, `authorize @${at}s`).toBe("correct-hostile");
    }
  });

  it("closes straight on the warship while holding fire", { timeout: 120000 }, () => {
    // The submarine standoff spiral points 45 deg off a slow contact to
    // keep it in view while orbiting. Against a fast surface contact that
    // is a veer at the very edge of the seeker's view, so the mission must
    // not use it: the warship stays comfortably inside the view for the
    // whole hold, including the opening seconds (no mature track yet: fly
    // straight) and while the sustained average is still climbing.
    const samples = runHeadless(
      createAmbiguityScenarioConfig("fast-boat", 20260814),
    ).telemetry;
    const holding = samples.filter((s) => s.timestamp >= 12 && !s.engagement?.authorized);
    expect(holding.length).toBeGreaterThan(0);
    for (const sample of holding) {
      const boat = sample.contacts!.find((c) => c.id === "hostile")!;
      const bearing = Math.atan2(
        boat.position.y - sample.torpedo.position.y,
        boat.position.x - sample.torpedo.position.x,
      );
      const offBore = Math.abs(
        Math.atan2(
          Math.sin(bearing - sample.torpedo.heading),
          Math.cos(bearing - sample.torpedo.heading),
        ),
      );
      // Well inside the midcourse seeker's +/-50 deg view.
      expect((offBore * 180) / Math.PI).toBeLessThan(35);
    }
  });

  it("is not distracted by merchants right beside the warship", { timeout: 180000 }, () => {
    // A shipping lane with the warship in the middle of it: a freighter
    // to the south on its course, a trawler to the north on the opposite
    // one. For part of the chase a merchant is between the weapon and the
    // warship on nearly the same bearing - the "hiding among traffic"
    // problem the mission exists for. The warship is the one fast surface
    // contact, and it is the only thing ever engaged.
    const lane = (
      seed: number,
      freighter: [number, number],
      trawler: [number, number],
    ) => {
      const config = createAmbiguityScenarioConfig("fast-boat", seed);
      const place = (id: string, [x, y]: [number, number], heading: number, speed: number) => {
        const vehicle = config.contacts!.find((c) => c.id === id)!.vehicle;
        const depth = vehicle.initial.depth;
        vehicle.initial = { position: { x, y, z: depth }, heading, speed, depth };
        vehicle.commandedSpeed = speed;
      };
      place("freighter", freighter, Math.PI - 0.15, 9);
      place("trawler", trawler, -0.15, 7);
      return config;
    };
    for (const separation of [150, 400]) {
      for (let index = 0; index < 4; index += 1) {
        const run = runHeadless(
          lane(500000 + index * 3571, [2000, 1100 - separation], [1000, 1100 + separation]),
        );
        expect(run.result.engagementOutcome, `lane ${separation} m, run ${index}`).toBe(
          "correct-hostile",
        );
        expect(run.result.engagedContact?.kind).toBe("hostile-surface");
      }
    }
  });

  it("ships a warship that is actually among traffic", () => {
    // The scenario's premise. Its merchants were once kept well away from
    // the chase on a limitation that turned out not to exist; this keeps
    // them in the scene.
    const config = createAmbiguityScenarioConfig("fast-boat", 20260816);
    const warship = config.contacts!.find((c) => c.id === "hostile")!;
    const lane = warship.vehicle.initial.position.y;
    const warshipHeading = warship.vehicle.initial.heading;
    for (const id of ["freighter", "trawler"]) {
      const merchant = config.contacts!.find((c) => c.id === id)!.vehicle.initial;
      expect(Math.abs(merchant.position.y - lane), id).toBeLessThan(500);
      const offset = Math.abs(Math.atan2(
        Math.sin(merchant.heading - warshipHeading),
        Math.cos(merchant.heading - warshipHeading),
      ));
      // On the lane's course or its reciprocal, not crossing it at an angle.
      expect(Math.min(offset, Math.PI - offset), id).toBeLessThan(0.2);
    }
  });
});
