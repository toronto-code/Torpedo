import { magnitude2 } from "./math";
import type { ContactClass, TrackClassification } from "./classify";
import type { DoctrineConfig, TrackEstimate, Vec2 } from "./types";

/**
 * Threat evaluation, weapon-target pairing, and engagement authorization.
 *
 * Consumes classification and track state only — never truth identity. The
 * pipeline stages (select → authorize) are logged as timeline events. All
 * decisions are deterministic given the track picture.
 */

export type PipelineStage =
  | "select"
  | "relinquish"
  | "authorize"
  | "manual-override";

export interface PipelineEvent {
  stage: PipelineStage;
  at: number;
  detail: string;
}

export interface TewaCandidate {
  trackId: number;
  estimate: TrackEstimate;
  classification: TrackClassification;
  quality: string;
  /** Smoothed depression-angle depth (m down) for depth steering; measurement
   *  data, never truth. Null until a depth-bearing observation arrives. */
  depth: number | null;
  /** Sim time when the track was initiated (s) — drives the doctrine's
   *  picture-development window. */
  createdAt: number;
}

export interface TewaState {
  designation: { trackId: number; since: number } | null;
  authorized: boolean;
  authorizedAt: number | null;
  doctrineSatisfiedSince: number | null;
  events: PipelineEvent[];
  /** Anti-surface mission only: last designated estimate position, for
   *  continuity through an echo-split track death. */
  lastDesignatedPosition: Vec2 | null;
  /** Anti-surface mission only: when satisfaction last dropped (grace). */
  unsatisfiedSince: number | null;
  /** Anti-surface mission only: sustained (exponentially averaged) speed
   *  per track id — the statistic a newborn track cannot fake. */
  sustainedSpeed: Record<number, number>;
  /** Anti-surface mission only: wall-clock time the doctrine first saw
   *  each track. A track's own creation time is its first OBSERVATION
   *  time, which acoustic travel time pushes 2-4 s into the past at
   *  engagement ranges — a newborn would look born already grown. */
  firstSeenAt: Record<number, number>;
  sustainedAt: number | null;
}

export const HOSTILITY_WEIGHT: Record<ContactClass, number> = {
  "sub-like": 1,
  "friendly-sub": 0,
  "surface-commercial": 0,
  biological: 0,
  decoy: 0.25,
  unknown: 0,
};

export function defaultDoctrine(): DoctrineConfig {
  return {
    mode: "autonomous",
    requiredConfidence: 0.6,
    excludedClasses: [
      "friendly-sub",
      "surface-commercial",
      "biological",
      "unknown",
      "decoy",
    ],
    autoAuthorizeSustain: 3,
    redesignateAfter: 5,
    redesignateMargin: 1,
  };
}

export function initialTewaState(): TewaState {
  return {
    designation: null,
    authorized: false,
    authorizedAt: null,
    doctrineSatisfiedSince: null,
    events: [],
    lastDesignatedPosition: null,
    unsatisfiedSince: null,
    sustainedSpeed: {},
    firstSeenAt: {},
    sustainedAt: null,
  };
}

function qualityFactor(quality: string): number {
  if (quality === "confirmed") return 1;
  if (quality === "coasting") return 0.6;
  return 0.4;
}

/** Anti-surface mission bar: sustained speed above any merchant traffic
 *  (~26 kn). A warship hides among merchants by echo; speed betrays it. */
export const FAST_SURFACE_THRESHOLD_MS = 13.5;
/** A newborn track's velocity estimate is worthless — it is born at zero
 *  with a ±15 m/s prior and sweeps toward the truth through every class
 *  band — so a track must live this long before the mission may engage it. */
export const ANTI_SURFACE_MIN_TRACK_AGE_S = 5;
/** Measured depth separating surface contacts from submerged ones. */
const SURFACE_DEPTH_M = 12;
/** Time constant of the sustained-speed average (s). */
const SUSTAINED_SPEED_TAU_S = 4;

interface MissionContext {
  now: number;
  sustainedSpeed: Record<number, number>;
  firstSeenAt: Record<number, number>;
}

/** Anti-surface mission: a contact the mission may engage at all — at the
 *  surface by MEASURED depth, and neither a biologic nor a decoy by class.
 *  The classifier's sub-like / merchant / unknown distinction is
 *  deliberately not used: a warship's track sweeps through "sub-like" as
 *  its velocity estimate settles, and its settled class is honestly
 *  "merchant" or "unknown" because warship speeds fit no band. */
function surfaceDomain(candidate: TewaCandidate): boolean {
  const kind = candidate.classification.best;
  if (kind === "biological" || kind === "decoy") return false;
  return candidate.depth !== null && candidate.depth <= SURFACE_DEPTH_M;
}

function threatEligible(
  candidate: TewaCandidate,
  doctrine: DoctrineConfig,
  mission: MissionContext,
): boolean {
  if (doctrine.mission === "anti-surface") {
    if (!surfaceDomain(candidate)) return false;
    const firstSeen = mission.firstSeenAt[candidate.trackId];
    const seenFor = firstSeen === undefined ? 0 : mission.now - firstSeen;
    if (seenFor < ANTI_SURFACE_MIN_TRACK_AGE_S) return false;
    // The sustained average carries the certainty. An instantaneous speed
    // cannot: a continuously turning contact's velocity covariance never
    // settles (the maneuver adapter keeps re-inflating it), and a just-born
    // track's spikes to warship speed for a second or two.
    const sustained = mission.sustainedSpeed[candidate.trackId];
    return sustained !== undefined && sustained >= FAST_SURFACE_THRESHOLD_MS;
  }
  const excluded = doctrine.excludedClasses.includes(
    candidate.classification.best,
  );
  if (!excluded) return HOSTILITY_WEIGHT[candidate.classification.best] > 0;
  return false;
}

export function candidateScore(
  candidate: TewaCandidate,
  ownPosition: Vec2,
): number {
  const range = Math.max(
    1,
    Math.hypot(
      candidate.estimate.position.x - ownPosition.x,
      candidate.estimate.position.y - ownPosition.y,
    ),
  );
  const geometry = 1 / (1 + range / 2000);
  return (
    HOSTILITY_WEIGHT[candidate.classification.best] *
    candidate.classification.confidence *
    qualityFactor(candidate.quality) *
    geometry
  );
}

/** Anti-surface mission score: in a merchant theater the warship is the
 *  fast surface contact, so sustained speed is the hostility proxy. */
function antiSurfaceScore(
  candidate: TewaCandidate,
  sustainedSpeed: number,
  ownPosition: Vec2,
): number {
  const range = Math.max(
    1,
    Math.hypot(
      candidate.estimate.position.x - ownPosition.x,
      candidate.estimate.position.y - ownPosition.y,
    ),
  );
  const geometry = 1 / (1 + range / 2000);
  return (
    Math.min(1, sustainedSpeed / 18) *
    candidate.classification.confidence *
    qualityFactor(candidate.quality) *
    geometry
  );
}

export interface TewaUpdateInput {
  state: TewaState;
  now: number;
  candidates: TewaCandidate[];
  ownPosition: Vec2;
  doctrine: DoctrineConfig;
}

export function updateTewa(input: TewaUpdateInput): TewaState {
  const antiSurface = input.doctrine.mission === "anti-surface";
  const state: TewaState = {
    ...input.state,
    designation: input.state.designation ? { ...input.state.designation } : null,
    events: [...input.state.events],
    sustainedSpeed: antiSurface ? { ...input.state.sustainedSpeed } : input.state.sustainedSpeed,
    firstSeenAt: antiSurface ? { ...input.state.firstSeenAt } : input.state.firstSeenAt,
  };

  // Sustained speed per track (anti-surface). The average is what makes a
  // warship distinguishable from a biologic or a merchant: single samples
  // of a track's speed estimate spike and dip through every band.
  if (antiSurface) {
    const elapsed =
      state.sustainedAt === null ? 0 : Math.min(1, Math.max(0, input.now - state.sustainedAt));
    state.sustainedAt = input.now;
    const alpha = 1 - Math.exp(-elapsed / SUSTAINED_SPEED_TAU_S);
    for (const candidate of input.candidates) {
      if (state.firstSeenAt[candidate.trackId] === undefined) {
        state.firstSeenAt[candidate.trackId] = input.now;
      }
      const speed = magnitude2(candidate.estimate.velocity);
      const previous = state.sustainedSpeed[candidate.trackId];
      state.sustainedSpeed[candidate.trackId] =
        previous === undefined ? speed : previous + (speed - previous) * alpha;
    }
  }
  const mission: MissionContext = {
    now: input.now,
    sustainedSpeed: state.sustainedSpeed,
    firstSeenAt: state.firstSeenAt,
  };

  const scoreOf = (candidate: TewaCandidate): number =>
    antiSurface
      ? antiSurfaceScore(
          candidate,
          state.sustainedSpeed[candidate.trackId] ?? 0,
          input.ownPosition,
        )
      : candidateScore(candidate, input.ownPosition);
  const eligible = input.candidates.filter((candidate) =>
    threatEligible(candidate, input.doctrine, mission),
  );
  const scored = eligible
    .map((candidate) => ({
      candidate,
      score: scoreOf(candidate),
    }))
    .sort(
      (a, b) =>
        b.score - a.score || a.candidate.trackId - b.candidate.trackId,
    );

  const current = state.designation
    ? input.candidates.find(
        (candidate) => candidate.trackId === state.designation!.trackId,
      )
    : null;

  if (state.designation && !current) {
    // Anti-surface continuity: a warship's aspect swing splits its echo
    // into two tracks that alternate dying; each death would reset the
    // doctrine clock. In the spatially sparse surface theater (no
    // co-located sub contacts to steal), the designation transfers to a
    // candidate at the designation's last position with its clock intact.
    const heir =
      antiSurface && state.lastDesignatedPosition
        ? input.candidates.find((candidate) => {
            // Heirs must be engageable surface contacts: biologics and
            // decoys never inherit a surface designation.
            if (!surfaceDomain(candidate)) return false;
            const position = candidate.estimate.position;
            return (
              Math.hypot(
                position.x - state.lastDesignatedPosition!.x,
                position.y - state.lastDesignatedPosition!.y,
              ) <= 400
            );
          }) ?? null
        : null;
    if (heir) {
      // The heir is the same contact: it continues the dead track's
      // validated sustained speed instead of re-qualifying from birth.
      const inherited = state.sustainedSpeed[state.designation.trackId];
      if (inherited !== undefined) {
        state.sustainedSpeed[heir.trackId] = inherited;
      }
      // ...and its age: without this the heir would fail the minimum-age
      // gate for a few seconds and be dropped as "not a surface contact".
      const inheritedSeen = state.firstSeenAt[state.designation.trackId];
      if (inheritedSeen !== undefined) {
        const own = state.firstSeenAt[heir.trackId];
        state.firstSeenAt[heir.trackId] =
          own === undefined ? inheritedSeen : Math.min(own, inheritedSeen);
      }
      state.events.push({
        stage: "select",
        at: input.now,
        detail: `continuity: track ${state.designation.trackId} -> ${heir.trackId} (echo split)`,
      });
      state.designation = {
        trackId: heir.trackId,
        since: state.designation.since,
      };
    } else {
      state.events.push({
        stage: "relinquish",
        at: input.now,
        detail: `track ${state.designation.trackId} lost`,
      });
      state.designation = null;
      state.doctrineSatisfiedSince = null;
    }
  }

  // Post-authorization hygiene (anti-surface): a re-selected track can
  // be a transient — eligible at selection (newborn velocity estimates
  // overshoot while settling) and garbage once settled (biological).
  // Commit-lock is for the CONTACT, not for a mis-classification.
  if (antiSurface && state.authorized && state.designation) {
    const designatedNow = input.candidates.find(
      (candidate) => candidate.trackId === state.designation!.trackId,
    );
    if (designatedNow && !threatEligible(designatedNow, input.doctrine, mission)) {
      if (state.unsatisfiedSince === null) {
        state.unsatisfiedSince = input.now;
      } else if (input.now - state.unsatisfiedSince > 3) {
        state.events.push({
          stage: "relinquish",
          at: input.now,
          detail: `track ${state.designation.trackId} left the mission domain`,
        });
        state.designation = null;
        state.doctrineSatisfiedSince = null;
        state.unsatisfiedSince = null;
      }
    } else if (designatedNow) {
      state.unsatisfiedSince = null;
    }
  }

  if (scored.length > 0) {
    const best = scored[0];
    if (!state.designation) {
      // Post-authorization re-selection may carry an evidence floor (see
      // DoctrineConfig): a track born seconds ago has not had time for
      // slow evidence to classify it away from sub-like.
      const floorAge = input.doctrine.postAuthDesignationAgeS ?? 0;
      const candidate =
        state.authorized && floorAge > 0
          ? scored.find(
              (entry) =>
                input.now - entry.candidate.createdAt >= floorAge,
            ) ?? null
          : best;
      if (!candidate) {
        // Nothing mature enough to re-designate: search on, hold fire.
      } else {
      state.designation = { trackId: candidate.candidate.trackId, since: input.now };
      state.events.push({
        stage: "select",
        at: input.now,
        detail: `track ${candidate.candidate.trackId} (${candidate.candidate.classification.best}, confidence ${candidate.candidate.classification.confidence.toFixed(2)})`,
      });
      }
    } else if (
      !state.authorized &&
      current &&
      best.candidate.trackId !== state.designation.trackId &&
      input.now - state.designation.since >= input.doctrine.redesignateAfter
    ) {
      // Redesignation only happens before authorization: once a weapon is
      // committed, it stays paired with its designated track until that
      // track is lost. Mid-flight retargeting is an operator action.
      const currentScore = scoreOf(current);
      if (best.score > currentScore * (1 + input.doctrine.redesignateMargin)) {
        state.events.push({
          stage: "select",
          at: input.now,
          detail: `redesignate ${state.designation.trackId} -> ${best.candidate.trackId}`,
        });
        state.designation = {
          trackId: best.candidate.trackId,
          since: input.now,
        };
      }
    }
  }

  // Doctrine satisfaction for authorization.
  const designated = state.designation
    ? input.candidates.find(
        (candidate) => candidate.trackId === state.designation!.trackId,
      )
    : null;
  if (designated && antiSurface) {
    state.lastDesignatedPosition = {
      x: designated.estimate.position.x,
      y: designated.estimate.position.y,
    };
  }
  let satisfied = false;
  if (designated) {
    const range = magnitude2({
      x: designated.estimate.position.x - input.ownPosition.x,
      y: designated.estimate.position.y - input.ownPosition.y,
    });
    const solutionSigma =
      input.doctrine.maxSolutionSigmaM === undefined
        ? null
        : 2 *
          Math.sqrt(
            Math.max(
              0,
              (designated.estimate.covariance[0]?.[0] ?? 0) +
                (designated.estimate.covariance[1]?.[1] ?? 0),
            ),
          );
    // Anti-surface mission: classification confidence is meaningless
    // ("90% sure it's unknown") — the sustained-speed bar carries it.
    satisfied =
      (antiSurface ||
        designated.classification.confidence >=
          input.doctrine.requiredConfidence) &&
      threatEligible(designated, input.doctrine, mission) &&
      (input.doctrine.engagementMaxRange === undefined ||
        range <= input.doctrine.engagementMaxRange) &&
      (input.doctrine.minTrackAgeS === undefined ||
        input.now - designated.createdAt >= input.doctrine.minTrackAgeS) &&
      (solutionSigma === null ||
        input.doctrine.maxSolutionSigmaM === undefined ||
        solutionSigma <= input.doctrine.maxSolutionSigmaM);
  }

  if (!state.authorized) {
    if (!antiSurface) {
      // General doctrine: a flap is a changed picture.
      if (satisfied && state.doctrineSatisfiedSince === null) {
        state.doctrineSatisfiedSince = input.now;
      } else if (!satisfied) {
        state.doctrineSatisfiedSince = null;
      }
    } else if (satisfied) {
      state.unsatisfiedSince = null;
      if (state.doctrineSatisfiedSince === null) {
        state.doctrineSatisfiedSince = input.now;
      }
    } else {
      // Mission grace: a turning contact's speed estimate oscillates
      // through the eligibility bar; a brief flap is not a change.
      if (state.unsatisfiedSince === null) {
        state.unsatisfiedSince = input.now;
      } else if (input.now - state.unsatisfiedSince > 2) {
        state.doctrineSatisfiedSince = null;
      }
    }
    if (
      input.doctrine.mode === "autonomous" &&
      satisfied &&
      state.doctrineSatisfiedSince !== null &&
      input.now - state.doctrineSatisfiedSince >=
        input.doctrine.autoAuthorizeSustain
    ) {
      state.authorized = true;
      state.authorizedAt = input.now;
      state.events.push({
        stage: "authorize",
        at: input.now,
        detail: `autonomous, track ${state.designation?.trackId}`,
      });
    }
  }

  if (antiSurface) {
    // Forget tracks that left the picture.
    const live = new Set(input.candidates.map((candidate) => candidate.trackId));
    for (const id of Object.keys(state.sustainedSpeed)) {
      if (live.has(Number(id))) continue;
      delete state.sustainedSpeed[Number(id)];
      delete state.firstSeenAt[Number(id)];
    }
  }

  return state;
}

/** Manual authorization (operator override). */
export function manualAuthorize(state: TewaState, now: number): TewaState {
  if (state.authorized) return state;
  return {
    ...state,
    authorized: true,
    authorizedAt: now,
    events: [
      ...state.events,
      { stage: "manual-override", at: now, detail: "operator authorized" },
    ],
  };
}
