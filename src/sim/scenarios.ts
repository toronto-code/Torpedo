import { createDefaultConfig } from "./config";
import { defaultDoctrine } from "./tewa";
import type { ContactSpec, SimulationConfig, VehicleConfig } from "./types";

/**
 * Shipped multi-contact ambiguity presets. Every preset is deterministic
 * per seed and exercises a specific confusion source in the
 * detect → track → classify → select → authorize chain. All parameters are
 * synthetic and fictional.
 */

export type AmbiguityPreset =
  | "crossing-subs"
  | "cluttered-approach"
  | "decoy-stress"
  | "ambiguous-fluctuator"
  | "silent-approach"
  | "wire-guided"
  | "salvo"
  | "fast-boat"
  | "high-ambiguity";

function contactVehicle(
  base: VehicleConfig,
  x: number,
  y: number,
  heading: number,
  speed: number,
  depth: number,
): VehicleConfig {
  const vehicle = structuredClone(base);
  vehicle.initial = {
    position: { x, y, z: depth },
    heading,
    speed,
    depth,
  };
  vehicle.commandedSpeed = speed;
  vehicle.commandedDepth = depth;
  return vehicle;
}

export function createAmbiguityScenarioConfig(
  preset: AmbiguityPreset,
  seed = 20260814,
): SimulationConfig {
  const config = createDefaultConfig();
  config.seed = seed;
  config.runtime.maxTime = 200;
  config.guidance.mode = "ekf";
  config.interceptRadius = 14;
  config.torpedo.commandedSpeed = 30;
  // Speed-dependent self-noise: sprinting degrades the weapon's own
  // receiver. Synthetic values.
  config.sensor.selfNoise = { baseDb: 52, dbPerMs: 0.55 };
  // Depression-angle depth reporting so the weapon can dive with a contact
  // that goes below the layer. Synthetic noise level.
  config.sensor.depthSigmaM = 8;
  // Maneuver adaptation: an evading contact momentarily inflates the
  // process noise instead of failing the innovation gate.
  config.estimator.maneuverNoiseScale = 12;
  // Depth-dependent sound speed with a mid-range shadow band when the
  // weapon and contact straddle the layer. Synthetic values.
  config.environment = config.environment ?? createDefaultConfig().environment!;
  config.environment.soundProfile = {
    layerDepth: 60,
    thermoclineDrop: 20,
    deepGradient: 0.017,
    layerLossDb: 12,
    recoveryRange: 3500,
    fadeWidth: 1500,
  };
  // A hard seabed gives a bottom-bounce arrival that partly beats the
  // layer shadow (steep crossings refract less).
  config.environment.bottomBounce = { reflectionLossDb: 6, layerLossFactor: 0.35 };
  config.doctrine = defaultDoctrine();
  // Picture-development window: no autonomous authorization on a track
  // younger than 20 s, so classification evidence (dive behavior, echo
  // stability) matures before the weapon commits.
  config.doctrine.minTrackAgeS = 20;
  config.weapon = {
    phases: { enableTime: 4, terminalRange: 500, reacquireAfter: 3 },
    speed: { cruiseSpeed: 30, sprintSpeed: 40, searchSpeed: 18 },
    endurance: {
      // Heavyweight-class synthetic battery: ~6 min cruise / ~2.5 min
      // sprint, so a 2 km transit plus terminal sprint fits comfortably.
      battery: { capacityWs: 8.5e6, hotelW: 200, dragKW: 0.8 },
    },
    terminalSensor: { cadenceHz: 20, innovationGate: 9, fovHalfAngle: (80 * Math.PI) / 180 },
    fuze: { detectionRadius: 25, minTargetSpeedMs: 2.5 },
    effectiveness: { lethalRadius: 14, shape: 2 },
  };
  const vehicle = contactVehicle.bind(null, config.target);

  const hostile = (heading: number, speed = 6): ContactSpec => {
    // The hostile needs real depth authority to dive below the layer.
    const hostileVehicle = vehicle(2000, 650, heading, speed, 30);
    hostileVehicle.parameters = {
      ...hostileVehicle.parameters,
      maxDepthRate: 1.5,
      maxDepthAcceleration: 0.5,
      depthResponseTime: 3,
    };
    return {
    id: "hostile",
    kind: "hostile-sub",
    vehicle: hostileVehicle,
    aspectEcho: { bowDb: 8, beamDb: 19 },
    // Quiet nuclear-ish plant: audible on passive at close range, faint
    // once the weapon sprints (self-noise deafens the passive band).
    radiatedNoiseDb: 132,
    behavior: { kind: "scripted-evasive", triggerRange: 700, rate: -0.05 },
    // Truth-side threat perception: hears the weapon's pings, then evades
    // and dives below the layer — shielding itself acoustically both ways.
    perception: {
      detectionThresholdDb: 45,
      detectionTransitionDb: 3,
      reactionDelay: 4,
      reactionGrace: 6,
      evasiveRate: 0.05,
      diveDepth: 130,
      bearingSigmaRad: 0.1,
    },
    };
  };

  switch (preset) {
    case "crossing-subs": {
      // Two sub-like contacts on crossing courses plus a friend: the
      // association layer is the stress target.
      config.contacts = [
        { ...hostile(Math.PI - 0.35), id: "hostile" },
        {
          id: "unknown-sub",
          kind: "ambiguous",
          vehicle: vehicle(-400, 1400, 0.35, 7, 28),
          targetStrengthDb: 13,
          behavior: { kind: "constant-velocity" },
        },
        {
          id: "friendly",
          kind: "friendly-sub",
          vehicle: vehicle(1600, -700, Math.PI, 5, 25),
          aspectEcho: { bowDb: 7, beamDb: 17 },
          radiatedNoiseDb: 135,
          behavior: { kind: "constant-velocity" },
          friendlySignature: 0.9,
        },
      ];
      return config;
    }
    case "cluttered-approach": {
      // Commercial traffic overhead and biologics in the path: the
      // classification layer is the stress target.
      config.contacts = [
        hostile(Math.PI - 0.35),
        {
          id: "freighter",
          kind: "commercial-surface",
          vehicle: vehicle(600, -1500, 1.2, 12, 0.5),
          targetStrengthDb: 22,
          radiatedNoiseDb: 165,
          behavior: { kind: "constant-velocity" },
        },
        {
          id: "whale",
          kind: "biological",
          vehicle: vehicle(900, 900, 2.4, 1.6, 4),
          targetStrengthDb: -8,
          radiatedNoiseDb: 148,
          behavior: { kind: "biologic-wander", amplitude: 0.8, period: 35 },
        },
        {
          id: "whale-2",
          kind: "biological",
          vehicle: vehicle(1400, 1100, -2.2, 1.3, 6),
          targetStrengthDb: -9,
          radiatedNoiseDb: 146,
          behavior: { kind: "biologic-wander", amplitude: 0.6, period: 45 },
        },
      ];
      return config;
    }
    case "decoy-stress": {
      // Decoy deployment on terminal approach: seduction stress.
      config.contacts = [
        hostile(Math.PI - 0.35),
        {
          id: "decoy",
          kind: "decoy",
          vehicle: vehicle(2000, 650, Math.PI - 0.35, 4, 30),
          targetStrengthDb: 21,
          radiatedNoiseDb: 112,
          behavior: { kind: "decoy", triggerRange: 650, deploySpeed: 4, headingOffset: 0.5 },
          deployedBy: "hostile",
        },
        {
          // Layered defense, outer ring: an in-band noise jammer that
          // raises the weapon receiver's floor and degrades every
          // detection while it is in range.
          id: "jammer",
          kind: "jammer",
          vehicle: vehicle(2000, 650, Math.PI - 0.35, 0, 30),
          targetStrengthDb: 4,
          behavior: { kind: "jammer", triggerRange: 1200, noiseDb: 132 },
          deployedBy: "hostile",
        },
        {
          // Occluding screen: breaks the lock by crossing loss rather
          // than by presenting a false target.
          id: "screen",
          kind: "bubble-screen",
          vehicle: vehicle(2000, 650, Math.PI - 0.35, 0, 30),
          targetStrengthDb: 4,
          behavior: {
            kind: "bubble-screen",
            triggerRange: 850,
            effectRadiusM: 130,
            lossDb: 11,
            fadeDbPerS: 0.08,
          },
          deployedBy: "hostile",
        },
        {
          // The classic layered terminal defense: decoy first, then the
          // knuckle — a hard-turn turbulence cloud inside 500 m that
          // presents a loud fresh echo and fades over ~80 s.
          id: "knuckle",
          kind: "knuckle",
          vehicle: vehicle(2000, 650, Math.PI - 0.35, 0, 30),
          targetStrengthDb: 18,
          behavior: { kind: "knuckle", triggerRange: 420, driftSpeed: 1.5, fadeDbPerS: 1.2 },
          deployedBy: "hostile",
        },
      ];
      return config;
    }
    case "ambiguous-fluctuator": {
      // An intermittent, fluctuating echo straddling class boundaries:
      // confidence and hold-fire stress.
      config.contacts = [
        hostile(Math.PI - 0.35),
        {
          id: "fluctuator",
          kind: "ambiguous",
          vehicle: vehicle(1700, 200, Math.PI - 0.2, 4, 20),
          targetStrengthDb: 9,
          echoFluctuation: { amplitudeDb: 9, period: 12 },
          radiatedNoiseDb: 128,
          behavior: { kind: "constant-velocity" },
        },
      ];
      return config;
    }
    case "silent-approach": {
      // Bearings-only TMA: the weapon runs a silent passive midcourse —
      // the target hears nothing until terminal activation — and the
      // doctrine refuses to authorize until the solution has converged.
      // One sub among the noise-makers: this preset isolates the TMA
      // mechanic (crossing-sub ambiguity is the crossing-subs preset).
      config.contacts = [
        hostile(Math.PI - 0.35),
        {
          id: "freighter",
          kind: "commercial-surface",
          vehicle: vehicle(600, -1500, 1.2, 12, 0.5),
          targetStrengthDb: 22,
          radiatedNoiseDb: 165,
          behavior: { kind: "constant-velocity" },
        },
        {
          id: "whale",
          kind: "biological",
          vehicle: vehicle(900, 900, 2.4, 1.6, 4),
          targetStrengthDb: -8,
          radiatedNoiseDb: 148,
          behavior: { kind: "biologic-wander", amplitude: 0.8, period: 35 },
        },
      ];
      // Bearing-only tracking assumes benign motion between own-ship legs;
      // the maneuver adapter covers the late evasion.
      config.estimator.accelerationNoise = 0.3;
      config.weapon!.sensorPolicy = "passive-midcourse";
      // A sprinting heavyweight is audible for kilometres; quiet search
      // speed (18 m/s) stays below the hostile's counter-detection.
      config.weapon!.radiatedNoise = { baseDb: 130, dbPerMs: 0.8 };
      config.doctrine!.maxSolutionSigmaM = 700;
      config.doctrine!.postAuthDesignationAgeS = 5;
      // Passive pictures move slowly: hold the designation through score
      // seesaw (a challenger needs 3x), and age the track faster than the
      // active presets since passive evidence accumulates continuously.
      config.doctrine!.redesignateMargin = 3;
      config.doctrine!.minTrackAgeS = 12;
      // Passive classification is honestly weaker (no echo, no TS feature,
      // no IFF marking): the solution gate carries the safety burden here.
      config.doctrine!.requiredConfidence = 0.45;
      return config;
    }
    case "wire-guided": {
      // The platform architecture: a launching submarine runs the passive
      // fire-control problem (towed array, own-ship TMA legs), authorizes,
      // and steers the weapon over wire. The launch transient is loud —
      // the target knows something is in the water almost immediately.
      config.contacts = [
        hostile(Math.PI - 0.35),
        {
          id: "freighter",
          kind: "commercial-surface",
          vehicle: vehicle(600, -1500, 1.2, 12, 0.5),
          targetStrengthDb: 22,
          radiatedNoiseDb: 165,
          behavior: { kind: "constant-velocity" },
        },
        {
          id: "whale",
          kind: "biological",
          vehicle: vehicle(900, 900, 2.4, 1.6, 4),
          targetStrengthDb: -8,
          radiatedNoiseDb: 148,
          behavior: { kind: "biologic-wander", amplitude: 0.8, period: 35 },
        },
      ];
      const platformVehicle = structuredClone(config.torpedo);
      platformVehicle.initial = {
        position: { x: -150, y: -250, z: 60 },
        heading: Math.PI - 0.35,
        speed: 8,
        depth: 60,
      };
      platformVehicle.parameters = {
        ...platformVehicle.parameters,
        maxSpeed: 18,
        maxTurnRate: 0.08,
      };
      // Flank-speed TMA legs: the launch transient already announced the
      // shot, and geometry separation is the platform's whole job.
      platformVehicle.commandedSpeed = 14;
      platformVehicle.commandedDepth = 60;
      config.platform = {
        vehicle: platformVehicle,
        radiatedNoiseDb: 128,
        transientS: 6,
        transientDb: 22,
        bearingSigmaScale: 0.6,
        cadenceHz: 2,
        legPeriodS: 30,
      };
      config.weapon!.sensorPolicy = "passive-midcourse";
      config.weapon!.wireGuidance = true;
      config.weapon!.radiatedNoise = { baseDb: 130, dbPerMs: 0.8 };
      config.estimator.accelerationNoise = 0.3;
      config.doctrine!.maxSolutionSigmaM = 700;
      config.doctrine!.postAuthDesignationAgeS = 5;
      config.doctrine!.requiredConfidence = 0.45;
      // Two-sensor triangulation converges in seconds, far faster than
      // classification matures — hold fire until the picture does too.
      config.doctrine!.minTrackAgeS = 25;
      config.runtime.maxTime = 330;
      return config;
    }
    case "salvo": {
      // Two-weapon spread against the full countermeasure gauntlet: the
      // wingman launches 8 s behind the lead, offset 10 degrees — the
      // classic spread that covers solution error and splits the
      // countermeasures between two arrivals.
      config.contacts = structuredClone(
        createAmbiguityScenarioConfig("decoy-stress", seed).contacts,
      );
      config.weapon!.salvo = { intervalS: 8, spreadDeg: 10 };
      return config;
    }
    case "fast-boat": {
      // WORK IN PROGRESS — not exposed in the scenario selector yet.
      // Machinery is in (kind, doctrine fast-surface rule, scoring,
      // visuals); the engagement does not yet authorize reliably. Root
      // causes found so far, for the next session:
      //  1. An 18 m/s contact fits NO class band (merchants ~11, subs
      //     ~6), so it classifies "unknown" and the excluded-classes
      //     doctrine bars it; widening eligibility to unknown+fast let
      //     merged slow tracks steal designation in OTHER presets.
      //  2. Adding a 7th classifier class ("hostile-surface") cascaded
      //     through the softmax: merged hostile/freighter tracks (speed
      //     blends ~15 m/s) found an engageable home there and got
      //     silent-approach killed 9/10 on the freighter.
      //  3. Co-bearing surface contacts merge in the NN tracker during
      //     terminal (weapon homed merged estimates onto merchants).
      //  4. PASS 3 (association-layer attempt, fully reverted): naive
      //     identity resurrection (a newborn within 250 m of a recently
      //     dead track inherits its id/createdAt) committed identity
      //     THEFT in dense scenes - the decoy's identity attached to the
      //     hostile's newborn and every preset collapsed to wrong-contact
      //     (crossing-subs 10/10). Identity transfer requires signature
      //     + kinematic matching, i.e. true multi-hypothesis data
      //     association as a subsystem. Also proven in pass 3: the boat
      //     DOES authorize and kill with (standoff-orbits-designation +
      //     sustained-speed eligibility at 13.5 m/s + kinematic-override
      //     confidence + satisfaction grace 2 s), reaching clean kills at
      //     t~211 in permissive seeds - the remaining blocker was the
      //     echo-split satisfaction ping-pong that resurrection was
      //     meant to solve. THE definitive scope: MHT with signature
      //     matching. Anything less whack-a-moles.
      //  5. From the second debugging pass: the boat's bow-on echo
      //     (~11 dB) plus 18 m/s fits NO band positively, so it churns
      //     weak sub-like tracks (confidence 0.3-0.48, dying in seconds)
      //     through the normal path; authorization lands late (t~275) on
      //     whatever track survives, and the kill falls on the nearest
      //     merchant. Four independent fixes (band widening, eligibility
      //     doors, kinematic confidence, no-standoff-for-runners) all
      //     left outcomes byte-identical - the binding constraint is
      //     upstream track stability on a fast bow-on contact, so the
      //     next pass should start at the association layer.
      // A hostile surface combatant among merchant traffic: no layer to
      // dive under — its defense is speed and hard turns, and the real
      // problem is telling a warship from the merchants it hides among.
      // Runs in the northern half: co-bearing surface contacts merge in
      // the tracker's nearest-neighbor gate, so the merchants stay south.
      const boatVehicle = vehicle(2200, 1100, Math.PI - 0.15, 18, 1);
      boatVehicle.parameters = {
        ...boatVehicle.parameters,
        maxSpeed: 24,
        maxAcceleration: 1.5,
        speedResponseTime: 6,
        maxTurnRate: (8 * Math.PI) / 180,
        maxTurnAcceleration: (12 * Math.PI) / 180,
      };
      boatVehicle.commandedSpeed = 18;
      config.runtime.maxTime = 330;
      config.contacts = [
        {
          id: "hostile",
          kind: "hostile-surface",
          vehicle: boatVehicle,
          targetStrengthDb: 17,
          radiatedNoiseDb: 158,
          aspectEcho: { bowDb: 11, beamDb: 24 },
          behavior: { kind: "scripted-evasive", triggerRange: 900, rate: -0.08 },
          perception: {
            detectionThresholdDb: 45,
            detectionTransitionDb: 3,
            reactionDelay: 3,
            reactionGrace: 6,
            evasiveRate: 0.08,
            bearingSigmaRad: 0.1,
          },
        },
        {
          id: "freighter",
          kind: "commercial-surface",
          vehicle: vehicle(600, -1500, 1.2, 12, 0.5),
          targetStrengthDb: 22,
          radiatedNoiseDb: 165,
          behavior: { kind: "constant-velocity" },
        },
        {
          id: "trawler",
          kind: "commercial-surface",
          vehicle: vehicle(1500, -900, -0.4, 9, 0.5),
          targetStrengthDb: 14,
          radiatedNoiseDb: 150,
          behavior: { kind: "constant-velocity" },
        },
        {
          id: "whale",
          kind: "biological",
          vehicle: vehicle(900, 900, 2.4, 1.6, 4),
          targetStrengthDb: -8,
          radiatedNoiseDb: 148,
          behavior: { kind: "biologic-wander", amplitude: 0.8, period: 35 },
        },
      ];
      return config;
    }
    case "high-ambiguity":
    default: {
      // Combined preset and the default interactive scenario.
      config.contacts = [
        hostile(Math.PI - 0.35),
        {
          id: "friendly",
          kind: "friendly-sub",
          vehicle: vehicle(1600, -700, Math.PI, 5, 25),
          aspectEcho: { bowDb: 7, beamDb: 17 },
          radiatedNoiseDb: 135,
          behavior: { kind: "constant-velocity" },
          friendlySignature: 0.9,
        },
        {
          id: "whale",
          kind: "biological",
          vehicle: vehicle(900, 900, 2.4, 1.6, 4),
          targetStrengthDb: -8,
          radiatedNoiseDb: 148,
          behavior: { kind: "biologic-wander", amplitude: 0.8, period: 35 },
        },
        {
          id: "freighter",
          kind: "commercial-surface",
          vehicle: vehicle(600, -1500, 1.2, 12, 0.5),
          targetStrengthDb: 22,
          radiatedNoiseDb: 165,
          behavior: { kind: "constant-velocity" },
        },
        {
          id: "fluctuator",
          kind: "ambiguous",
          vehicle: vehicle(1700, 200, Math.PI - 0.2, 4, 20),
          targetStrengthDb: 9,
          echoFluctuation: { amplitudeDb: 9, period: 12 },
          radiatedNoiseDb: 128,
          behavior: { kind: "constant-velocity" },
        },
        {
          id: "decoy",
          kind: "decoy",
          vehicle: vehicle(2000, 650, Math.PI - 0.35, 4, 30),
          targetStrengthDb: 21,
          radiatedNoiseDb: 112,
          behavior: { kind: "decoy", triggerRange: 650, deploySpeed: 4, headingOffset: 0.5 },
          deployedBy: "hostile",
        },
      ];
      return config;
    }
  }
}
