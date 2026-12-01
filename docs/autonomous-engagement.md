# Autonomous engagement

Multi-contact engagement turns the simulator into a detect → track →
classify → legitimize → select → authorize → engage chain. All labels,
doctrine, and parameters are synthetic and fictional.

## Identity boundary

Ground-truth contact identity is consumed only by truth dynamics, truth
symbology, and results/scoring. Observations are anonymous and carry
features: bearing/range, echo-derived implied target strength (spreading
removed), and a synthetic friendly-marking correlation — a fictional IFF
analog the seeker receiver always measures (high for marked contacts,
baseline otherwise). Classification, association, selection, and
authorization consume features/estimates only.

## Pipeline

* **Seeker**: independent per-contact pings with dedicated seed streams;
  per-contact target strength feeds the existing link budget.
* **Tracker** (`tracker.ts`): nearest-neighbor Mahalanobis association,
  tentative/confirmed/coasting/deleted lifecycle, delivery-delay-aware
  staleness. Cross-track swaps on crossing geometry are an expected,
  survivable failure mode.
* **Classifier** (`classify.ts`): log-space evidence with exponential
  forgetting over implied TS, kinematic bands, heading wander, and the
  signature correlation; softmax confidence. "unknown" is a fixed-evidence
  fallback. Classification lag is the experiment.
* **TEWA** (`tewa.ts`): doctrine-driven legitimacy and exclusions
  (friendly/commercial/biological/unknown/decoy), hysteresis-stabilized
  designation, and an authorization gate — manual (engine-enforced
  hold-fire until the operator authorizes) or autonomous (sustained
  doctrine satisfaction). Pipeline stages are logged as replay events.
* **Weapon**: phases/fuze follow the designated track; the fuze resolves
  the nearest true contact; results score engagement correctness
  (correct-hostile / decoy-seduction / wrong-contact / miss).

## Studies

`npm run sim:engagement -- --runs 6` sweeps the ambiguity presets
(crossing subs, cluttered approach, decoy stress, ambiguous fluctuator,
silent approach, wire-guided platform, the anti-surface fast boat, combined
high ambiguity) on paired seeds with outcome mixes and
time-to-authorize. Legacy single-target configurations are bit-identical
(golden regression).

## Countermeasures

The decoy-stress preset carries the full layered terminal defense in the
classic order: **decoy** (mobile, strong stable echo) deployed at 650 m,
then a **knuckle** at 420 m — the turbulence cloud left by a hard turn,
modeled as a near-stationary contact whose echo strength decays linearly
(1.2 dB/s) after deployment. A knuckle presents a loud fresh echo that can
steal a vacant designation during track confusion, then fades, forcing the
weapon back to search — burning time and battery against its energy budget.

Two weapon-side answers exist:

- **Doppler-style fuze discrimination** (`fuze.minTargetSpeedMs`): contacts
  moving slower than the gate cannot actuate the influence fuze, so
  near-stationary scatter (turbulence, bottom features) is ignored while
  hard maneuvering targets still trigger. Scoring treats knuckle kills as
  countermeasure seduction.
- **Quiet search speed** (`weapon.speed.searchSpeed`): during reacquisition
  the weapon slows to 18 m/s; with the self-noise model this genuinely
  lowers flow noise and widens the effective detection cone — search slow,
  sprint to kill.

## Shots-to-kill: the sequential salvo study

`npm run sim:salvo` answers the weaponeering question the single-weapon
engine could not: how many weapons does a kill cost? The study fires a
standard engagement; if the countermeasure suite seduces or defeats it,
a follow-up is launched after a 90 s reload delay at the extrapolated
survivor with its expendables depleted (decoys, knuckles, jammers, and
screens decay far inside the delay) and the first shot's distraction
discredited.

The headline finding across ten seeds: the full countermeasure gauntlet
(decoy-stress) costs ~1.4 weapons per kill with no survivors of two
shots — while pure scene ambiguity (high-ambiguity) costs ~2.4, because
ambiguity is not an expendable: a second shot re-runs the same
classification lottery. **Ambiguity costs more shots than
countermeasures.**

A follow-up timing sweep (delays 20 / 45 / 90 s, with per-kind
countermeasure decay modeled at arrival — fading knuckles and screens,
battery-persistent decoys) is delay-INSENSITIVE at every setting:
~1.4 in the gauntlet, ~2.4 under ambiguity. Knowledge dominates
physics: the first shot's discredited distraction removes the seducer
whatever its battery life, and scene difficulty was never expendable.
A fast follow-up buys nothing in this model. Since that study, engine-level salvos exist (`weapon.salvo`): a wingman
weapon with its own vehicle, seeker phase machine, fuze, and energy
prosecutes the SAME designated solution with a covariance-scaled
lateral spread (aiming along the solution's error ellipse — a heading
spread alone washes out by midcourse). The `salvo` preset fires the
two-weapon spread into the full countermeasure gauntlet. The measured
finding: the spread reproduces the single-weapon outcome mix exactly —
a shared-authority salvo inherits the designation's fate, and the
gauntlet kills through ambiguity, not geometry. Two independent methods
(the sequential study and the simultaneous spread) now agree: the
classification problem, not the counter-countermeasure problem, is
where weapons are lost.

## The anti-surface mission

`doctrine.mission: "anti-surface"` engages a warship hiding among merchant
traffic (the `fast-boat` preset). It is a weapon mission preset in the
real-world sense: before launch the operator presets the weapon for the
surface engagement, and the doctrine resolves what the seeker honestly
cannot.

**The honest problem.** A small seeker array cannot separate a warship
from a merchant by echo, and warship speed fits no classification band
(merchants run ~13 m/s, submarines ~6), so the warship's track settles
on "merchant" or "unknown". Under the general doctrine both are
excluded, and no amount of classification tuning fixes that without
breaking the submarine presets (see the git history: commits `df99964`,
`ae3e454`, `2176d61`).

**What the mission engages on** — every rule gated on the mission, so
no other preset is touched by construction:

- **Measured depth**, not class, separates surface from submerged
  (≤ 12 m). The classifier's sub-like / merchant / unknown distinction is
  set aside, because a warship's newborn track sweeps through "sub-like"
  as its velocity estimate settles.
- **Sustained speed**, not instantaneous, is the threat cue: an
  exponentially averaged speed above any merchant traffic (~26 kn). A
  single sample of a track's speed estimate is worthless — a just-born
  track's spikes to warship speed for a second, which is how a biologic
  passing next to the weapon used to steal the engagement.
- **Minimum track age**, by wall clock. (A track's own creation time is
  its first *observation* time, which acoustic travel time pushes 2–4 s
  into the past at engagement ranges — a newborn would look born already
  grown.)
- **The picture must hold**: a 10 s sustain window with a 2 s grace, so a
  turning contact's speed estimate oscillating through the bar does not
  reset the clock.
- **Continuity through an echo split**: a warship's aspect swing splits
  its echo into two tracks that alternate dying. The designation moves to
  the twin at the same position with its clock, age, and sustained speed
  intact. Heirs must be surface contacts, so a biologic standing nearby
  cannot inherit.

**How the weapon fights it.** A 30 m/s weapon chasing a 16 m/s runner
needs no lead, so the mission homes by pure pursuit: proportional
navigation aims with the track's velocity estimate, whose noise settled
on a 44–72° off-nose spiral chasing a target moving straight away, with
the range opening again. Pure pursuit keeps the contact centred in the
seeker's view and closes at ≥ 14 m/s.

The submarine-era hold-fire and search behaviors are all wrong for a
runner, so the mission replaces each:

- **While holding fire**, close directly on the surface contact with the
  greatest sustained speed among tracks old enough to be trusted — never
  the standoff spiral, which points 45° off a slow contact to keep it in
  view and is a veer at the edge of the seeker's view against a fast one.
  Before any track is that old (the opening seconds), fly straight.
- **No sprint**: a surface quarry cannot dive away, and the sprint only
  drains the battery.
- **On losing the track**, pursue the dead-reckoned last known course
  instead of flying the search circle, which surrenders geometry.
- **Authorized before anything is designated** (an operator authorizing
  seconds after launch), keep closing on the best surface contact — and
  with nothing mature to steer by, run straight. The search circle there
  sweeps the seeker past the warship faster than any track can live long
  enough to qualify: a loop the weapon can never break out of.

**Result.** 10/10 paired seeds and 40/40 across an untrained seed range
are clean warship kills (138–139 s, 8.7 m miss) with zero merchant,
biologic, or decoy engagements; the baseline gate enforces exactly that.
It holds in every mode the app can select — TRUTH BASELINE, manual
authorization at any operator time from 5 s on, and with a second
weapon in the water.

**Merchants in the chase.** The preset puts its merchants in a shipping
lane around the warship (a freighter 400 m south on its course, a trawler
300 m north on the opposite one); for part of the chase a merchant sits
between the weapon and the warship on nearly the same bearing. An earlier
revision kept them away from the chase and recorded "co-bearing surface
contacts merge in the tracker" as a known limit. That limit no longer
exists: it was observed under the general classification doctrine, and
the mission's eligibility rules dissolve it, because a merchant's
sustained speed can never reach the warship bar however its track is
polluted. Measured on the current engine: 240 runs with merchants placed
in and around the chase (crossing it, following the warship at 120 m,
sitting 100 m ahead on its course, 150 m either side of its track, one
running 1 m/s under the bar) produced only clean warship kills. No track
merging is needed. The one residual hazard is geometric, not a tracking
problem: the fuze acts on whatever is nearest, so a merchant within the
25 m radius of an armed weapon would be detonated on. Across those runs
the armed weapon never came within 50 m of a merchant.
