> **Language**: [简体中文 (Source)](tech.md) | [繁體中文](tech.zh-TW.md) | English | [日本語](tech.ja.md) | [한국어](tech.ko.md)
> This document is a one-way translation synced from [docs/tech.md](tech.md). Future edits are made to the Simplified Chinese edition first.

# Gunwright — Design & Modeling Overview

This document and project explore a lightweight, game-oriented modeling framework for armor-projectile interaction that balances physical realism with sandbox playability.

> This project is independent of any existing game. Thanks to Sprocket, Armour Sandbox, and similar titles for their inspiration.

The sections below summarize the physical models and deliberate simplifications used at each stage without diving into source code, aiming to give any reader enough detail to reproduce the core mechanics.

## Overall Structure

<p align="center">
  <img src="assets/image.png" alt="Menu" width="520" /><br />
  <em>Top-level main menu</em>
</p>

The application is divided into two main workspaces: the Designer and the Simulator. The Simulator is organized sequentially into three stages: Ballistics, Shaped Charge Transposition, and Terminal Effects. The UI adopts a restrained, classic Windows 98 engineering-tool aesthetic focused on clear visualization rather than modern ornamentation.

## Global Material Pool

<p align="center">
  <img src="assets/image-1.png" alt="Materials" width="760" /><br />
  <em>Default global material pool</em>
</p>

Six scalar physical properties have proven sufficient to drive every simulation module: density, strength (ignoring tensile/compressive distinction), ductility (ignoring anisotropy), TNT equivalence factor, detonation velocity, and insensitivity factor. Properties that do not apply to a given material default to 0, while non-explosive materials default to an insensitivity factor of 1. Each material also carries display metadata such as name, color, and cross-section hatch pattern.

## Designer Overview

An ammunition round is split into two assemblies: the Warhead (payload / effector) and the Propulsion section (casing / propellant / rocket motor). To keep both computation and editing simple, nearly all length and diameter parameters are clamped to 1 mm integer increments.

### Propulsion

The propulsion section consists of one or more rocket and/or gun propellant stages arranged in series.

<p align="center">
  <img src="assets/image-2.png" alt="Propulsion" width="420" /><br />
  <em>Propulsion section of a BMP-1 HEAT round: low-pressure propellant and rocket sustainer</em>
</p>

Rocket stages use the Tsiolkovsky rocket equation, modeled as cylindrical grains with freely configurable burn times. Gun propellant stages consist of cylindrical (or automatically bottlenecked/shouldered) charges whose mass is determined by diameter, length, density, and TNT equivalence, using an empirical ~55% packing fraction to separate solid grain volume from free chamber ullage.

Constraints and simplifications: gun propellant stages cannot be placed behind rocket stages (preventing the physical absurdity of gun powder igniting outside the barrel). Neither brass cartridge walls nor rocket motor casings are modeled separately; the propellant outer diameter serves directly as the exterior contour.

<p align="center">
  <img src="assets/image-3.png" alt="Propulsion2" width="640" /><br />
  <em>Consecutive propellant stages automatically rendered as separate-loading bag charges</em>
</p>

When multiple propellant stages appear consecutively, they are automatically rendered as separate-loading propellant bags; this is currently a visual distinction with no separate solver branch.

### Warhead

Warhead geometry relies on three foundational simplifications: strict rotational symmetry, a compact family of legal profile curves, and leaving minor components (fuze, tracer, fins, etc.) as trait labels rather than physical geometry for now.

<p align="center">
  <img src="assets/image-4.png" alt="Editor" width="500" /><br />
  <em>A single warhead layer inside the CAD blueprint editor</em>
</p>

The warhead is composed of stacked Layers, each consisting of a Head, Body, and Tail segment. The Head follows a power curve $r(z) = R(1 - (z/L)^p)$ with shape parameter $p \in [1, +\infty)$; the cylindrical Body defines the shared reference radius; and the Tail is a frustum controlled by a taper ratio $k \in [0.6, 1]$. This parameterization covers most real-world projectile profiles. Layers follow an explicit override order where the topmost layer defines the material at any point, naturally enabling hard cores, explosive cavities, and multi-material shells.

<p align="center">
  <img src="assets/image-5.png" alt="Editor2" width="520" /><br />
  <em>A typical conical shaped-charge (HEAT) warhead</em>
</p>

To support shaped charges, the system introduces a `Void` cavity material alongside a dedicated atomic Shaped Charge (`HEAT`) layer. This layer couples an explosive charge and a metallic liner whose profile follows the superellipse $r(u) = R(1 - (1 - u)^n)^{1/n}$. Varying $n \in (0.5, 3)$ spans trumpet, conical, hemispherical, and shallow dish (EFP) liners. Additional parameters include charge length/diameter and liner thickness/depth; liner depth is allowed to exceed the charge body length and is cleanly truncated at the rear wall of the charge, reproducing real-world truncated-trumpet liners.

An optional case-neck (seating depth) parameter allows embedding the warhead into the propellant stage, though dedicated cased-telescoped internal ballistics are not yet modeled.

### Ammo Belt Editor

<p align="center">
  <img src="assets/image-6.png" alt="Chain" width="660" /><br />
  <em>Mixed ammo belt with dimensional compatibility validation</em>
</p>

The Ammo Belt Editor is an experimental utility that groups compatible rounds into repeating belt segments by enforcing strict integer-mm equality across warhead diameter, propulsion diameter, and propulsion length.

## Simulator Overview

### Static Statistics Hub

Because every round is a 1 mm-resolution rotationally symmetric 1D profile, the system first integrates axial slices to produce a shared set of uncontroversial baseline statistics: total, warhead, post-discarding flight, and propellant masses; net high-explosive mass and TNT equivalence; flight center of mass $C_m$, effective length, max diameter, and aspect ratio $L/D$; plus polar ($I_x$) and transverse ($I_y$) moments of inertia for spin-stability calculations.

<p align="center">
  <img src="assets/image-7.png" alt="Stats" width="320" /><br />
  <em>Real-time static statistics displayed in the designer</em>
</p>

Although the UI consolidates the simulator into three tabs, the underlying engine is structured as six loosely coupled chronological modules: Internal Ballistics, External Ballistics, Shaped Charge Transposition, High-Explosive Analysis, Kinetic Penetration, and Blast Shockwave Analysis. All modules consume the same baseline statistics and can be tested independently or piped sequentially via engagement range.

### Internal Ballistics

<p align="center">
  <img src="assets/image-8.png" alt="Internal" width="500" /><br />
  <em>Left: in-bore velocity and breech pressure; right: stitched atmospheric flight velocity</em>
</p>

Internal ballistics sums all gun propellant stages into a total charge mass and solves the bore phase using the Noble-Abel equation of state with the Lagrange pressure gradient approximation. Burn fraction $z$ is integrated over time via Vieille's burn law ($\dot{z} \propto P^\alpha$), paired with free bore volume $V_{\text{free}} = V_0 + Ax - \omega(1 - z)/\rho_p - \alpha\omega z$ and energy conservation to compute mean pressure. The Lagrange gradient separates breech pressure $P_{\text{breech}}$ from projectile base pressure $P_{\text{base}}$, integrating to muzzle exit to yield muzzle velocity $v_0$, peak pressure, peak acceleration, burnout fraction, and recoil impulse.

<p align="center">
  <img src="assets/image-9.png" alt="Internal2" width="720" /><br />
  <em>Sinusoidal rifling projection rendered with 10× visual pitch exaggeration</em>
</p>

This module takes two additional integer inputs: barrel length and rifling twist rate (both in calibers). Rifling imparts spin angular momentum while imposing rotational inertia and friction energy losses; driving-band engraving is assumed instantaneous and lossless. Setting twist rate to `0d` selects a smoothbore barrel.

### External Ballistics

External ballistics inherits muzzle velocity and spin rate from Internal Ballistics and integrates 2D flight trajectories under coupled gravity, aerodynamic drag, and active rocket thrust.

<p align="center">
  <img src="assets/image-10.png" alt="Aero" width="480" /><br />
  <em>Half-cut axial drag distribution of a 75 mm APCR projectile</em>
</p>

Aerodynamics uses a 1D axial-slice approximation combining modified Newtonian wave drag, turbulent skin friction, and Hoerner base drag, scaled across Mach regimes for transonic drag rise and supersonic decay. Center of pressure $C_p$ is estimated via Barrowman's method.

<p align="center">
  <img src="assets/image-11.png" alt="Aero2" width="560" /><br />
  <em>Bare hulls are typically statically unstable; rifling spin or fins shift them into the stable zone</em>
</p>

Comparing $C_p$ against $C_m$ and adding the gyroscopic restoring stiffness from spin yields overall flight stability (assuming constant spin rate), distilled in the UI into a compact 1D stability gauge bar.

<p align="center">
  <img src="assets/image-12.png" alt="External" width="760" /><br />
  <em>BGM-71 TOW trajectory: level powered flight while the rocket burns, ballistic drop after burnout</em>
</p>

The trajectory integrator records retained velocity, vertical drop, and fall angle across range. For pure-rocket rounds during active burn, the solver computes a level-flight trim angle of attack that balances gravity using vertical thrust and aerodynamic lift (including induced drag); when thrust and lift suffice, the missile holds level flight until burnout before dropping ballistically.

### Shaped Charge Analysis

Because continuum fluid simulation of metal jets is prohibitively expensive, this module uses analytic empirical formulas to transpose a shaped charge at time $t$ microseconds after initiation into an equivalent hypervelocity kinetic penetrator. Because the formulation is closed-form rather than recursive, slices are evaluated at a fixed 5 µs step for downstream consumption.

<p align="center">
  <img src="assets/image-13.png" alt="HEAT" width="760" /><br />
  <em>Stroboscopic flash-X-ray time slices of a conical TOW HEAT jet</em>
</p>

<p align="center">
  <img src="assets/image-14.png" alt="EFP" width="760" /><br />
  <em>Modifying the liner into a shallow dish transitions the charge into an EFP regime</em>
</p>

Depending on liner geometry and effective half-cone angle, formation falls into three regimes: high-speed HEAT Jet + Rear Slug, transitional Jetting Projectile Charge (JPC), or Explosively Formed Penetrator (EFP). Jet breakup time is derived from liner ductility, causing particulation and effective-length decay beyond breakup to naturally define optimal standoff. The stroboscopic waterfall visualizes this evolution with physically accurate positions and dimensions, while fluid-like contour ripples are purely visual procedural effects driven by deterministic $C^2$ noise. Since jet formation consumes only a small fraction of total explosive energy, shaped-charge explosives are passed without deduction into the HE blast module.

### High-Explosive & Fragmentation Analysis

This module requires projectile velocity at detonation to preserve fragment momentum.

<p align="center">
  <img src="assets/image-15.png" alt="Frags" width="380" /><br />
  <em>Velocity-swept natural fragmentation cone of a 152 mm semi-armor-piercing HE shell</em>
</p>

Air-blast overpressure is evaluated via the Kinney-Graham free-air formula over Hopkinson-Cranz scaled distance $Z = R / W_{\text{TNT}}^{1/3}$, inverting for 100 / 35 / 10 kPa damage radii. Fragmentation computes radial ejection speed from the charge-to-casing mass ratio $C/M$ using the cylindrical Gurney equation $v_0 = \sqrt{2E}/\sqrt{M/C + 0.5}$, then performs vector addition with shell velocity to form a forward-swept spray cone. Characteristic fragment mass $m_0$ is estimated from casing wall thickness, caliber, and ductility, and analytically partitioned under Mott's distribution into three bins—Fine ($0.35 m_0$), Medium ($1.0 m_0$), and Heavy ($2.8 m_0$)—with compact-chunk RHA penetration evaluated including aerodynamic deceleration.

To communicate relative destructive potential across disparate penetrators and fragments, the visualization uses the geometric mean of kinetic energy and momentum, $\Phi = \sqrt{E_k \cdot p} \propto m v^{1.5}$, whose velocity exponent closely tracks the classical De Marre penetration scaling $b = \frac{V_c^{1.43} m^{0.715}}{K^{1.43} d^{1.07}}$.

### Kinetic Penetration Analysis

All solid effectors—monolithic AP, transposed HEAT/EFP penetrators, HE casing fragments, armor rear-spall, and shattered cores—are evaluated under a unified kinetic penetration framework. For conventional projectiles, 1D axial slices aggregate structural mass, effective length, mean density, and mean strength (explosive cavities contribute partial inertia without structural strength). Effective diameter is weighted by $\rho \cdot Y$ so composite APCR rounds converge naturally onto their dense core while retaining momentum from soft carriers or segmented spacers. High-aspect-ratio ($L/D \ge 6.5$) long rods and EFPs use a simplified Lanz-Odermatt equation, full-caliber AP uses De Marre scaling, and shaped-charge jets use hydrodynamic penetration.

Target armor supports arbitrary multi-layer stacks defined solely by material, integer thickness, and integer obliquity, with non-zero spacing automatically formatted as `Void` air gaps and outer/interior air sentinels. To capture composite interlayer mechanics in $O(N)$ time, the model applies an $N = 1$ Markov assumption in which each layer's local behavior depends only on its immediate predecessor and successor. All composite effects rely strictly on physical properties (never hardcoded material names except `Void`) with minimum activation gates, precomputed once via Trigram convolution during stack construction:

- NERA Bulging Disruption: a low-density, ductile interlayer sandwiched between stiffer plates at obliquity degrades HEAT jet coherence and induces long-rod erosion and yaw.
- Backing Confinement: hard, brittle layers backed by stiff ductile plates gain penetration resistance; if backed by air or weak material, rear-tension fracture sharply reduces resistance.
- Spaced Gap & Spall: thin hard outer plates followed by an air gap strip AP caps, disperse jets, and yaw long rods; ductile metallic plates backed by any air gap or interior cabin space shed rear-face spall (internal gap spall is absorbed by subsequent backing plates).

A face-hardened transition check is also included for hard-over-soft plate pairs.

<p align="center">
  <img src="assets/image-19.png" alt="Terminal2" width="100%" /><br />
  <em>BMP-1 HEAT defeating ceramic composite armor and injecting residual jet and rear spall</em>
</p>

For obliquity, full-caliber AP exhibits positive normalization (typically 4°–6.5°, increased by AP caps or high caliber-to-thickness overmatch) and ricochets beyond a critical angle (~65°–76°). Long rods and shaped-charge jets have minimal normalization: long rods leverage Lanz-Odermatt's slope term for superior sloped-plate performance, while jets follow line-of-sight thickness and only ricochet at extreme grazing angles (~80°).

For shatter, uncapped brittle rigid penetrators striking hard or steep plates at high velocity fracture under reflected tensile waves and branch into shatter fragments in the penetration tree. If an air gap follows, the separated chunks diverge and lose penetration dramatically—reproducing why spaced armor counters APCR—while an AP cap suppresses first-plate shatter.

<p align="center">
  <img src="assets/image-17.png" alt="Impact" width="540" /><br />
  <em>152 mm SAP-HE detonating on an impact fuze in front of thick armor with minimal effect</em>
</p>

<p align="center">
  <img src="assets/image-18.png" alt="Base" width="100%" /><br />
  <em>152 mm SAP-HE failing to perforate on a base-delay fuze, detonating inside the plate to trigger rear spall and cabin overpressure</em>
</p>

Three fuze modes are supported: None, Impact, and Base Delay. Impact fuzes allow configuring front standoff distance for airburst HE and standoff-sensitive HEAT (Base Delay is prohibited for HEAT). Base Delay detonates in the behind-armor cabin after full perforation; if stopped inside the armor, residual kinetic energy is confiscated and the remaining unbroken thickness is compared against the spall threshold to decide between rear-face spall or venting backward out of the entry hole.

<p align="center">
  <img src="assets/image-16.png" alt="Terminal" width="100%" /><br />
  <em>Terminal effects cutaway: approach silhouette (left), texture-coded stacked Sankey (center), and behind-armor dispersion fans (right)</em>
</p>

The terminal cutaway joins three horizontal zones: a translucent incoming round silhouette on the left (highlighting the primary penetrator or liner opaque), tilted target plates with trapezoid air gaps in the center, and a behind-armor cabin zone on the right. Penetration flow is drawn as a vertically stacked Sankey ribbon scaled to $\Phi \propto m v^{1.5}$ with textures encoding granularity: solid crimson for the main penetrator, 3-split cyan for shatter, hatched blue for armor spall, and dotted amber for HE fragments. Behind-armor effects appear as nested dispersion fans (radius = total potential, angle = dispersion cone); hovering any fan or plate reveals individual fragment trajectories and full statistics.

### Blast Shockwave Analysis

<p align="center">
  <img src="assets/image-20.png" alt="Blast" width="560" /><br />
  <em>Free-air incident overpressure (blue) vs. rigid-wall normal reflected overpressure (red)</em>
</p>

Airborne shock propagation uses the Kinney-Graham free-air overpressure curve. At a solid boundary with standoff, loading is computed via the Rankine-Hugoniot normal reflection formula $P_r = 2 P_{\text{so}} \frac{7 P_0 + 4 P_{\text{so}}}{7 P_0 + P_{\text{so}}}$; at contact, empirical charge-scaling formulas determine armor breach and rear-face spall. The interface reports the resulting cabin overpressure (kPa) and severity verdict directly.

## Outlook

This project and document present a low-overhead, real-time modeling approach for armor-projectile interaction that preserves high design freedom alongside grounded physical behavior. We hope it serves as a useful reference for game designers, military-tech enthusiasts, and educational demonstrations alike.
