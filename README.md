> **Language**: English | [简体中文](README.zh.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md)

# Gunwright — Parametric Ammunition Designer

An open-source interactive algorithm showcase for game-oriented parametric ammunition design, 2D axial cross-section modeling, and lightweight ballistics / terminal-effects simulation. Built with modular TypeScript and Vite, bundled into a standalone single-file HTML page with zero external runtime dependencies.

- **Online Demo**: [Launch Gunwright](https://mikhail-yellowbegonia.github.io/sprocket-ballistics-prototype/)
- **Design & Modeling Overview**: [English](docs/tech.en.md) | [简体中文](docs/tech.md) | [繁體中文](docs/tech.zh-TW.md) | [日本語](docs/tech.ja.md) | [한국어](docs/tech.ko.md)

## Overview

- **Parametric CAD Designer**: Multi-layer rotationally symmetric warheads (power-curve nose, cylindrical body, tapered boat-tail), atomic coupled Shaped Charge (`HEAT` / `JPC` / `EFP`) superellipse liners with truncated-apex support, `Void` cavities, multi-stage rocket / propellant propulsion, and direct blueprint-style canvas scrubbing.
- **3-Stage Simulation Pipeline** (`Ballistics → HEAT / EFP → Terminal Effects`):
  1. **Internal & External Ballistics**: Noble-Abel / Lagrange bore ODE, rifling twist & energy loss, 1D-slice aerodynamics & Barrowman $C_p$, unified Aero + Spin stability gauge, and atmospheric flight trajectories (including powered rocket trim).
  2. **Shaped Charge Transposer**: Analytic Gurney / Birkhoff time-sliced transposition (`JET` / `JPC` / `EFP`) with ductility-driven jet breakup and flash-X-ray stroboscopic waterfall visualization.
  3. **Terminal Effects (KE + HE)**: Sequential multi-layer armor stack with auto-inserted sloped air gaps and precomputed $N = 1$ Markov Trigram composite mechanics (NERA, ceramic backing, spaced gap, hard face), Shatter & Rear-Face Spall, Impact / Base-Delay fuze logic, and a full-width cutaway with texture-coded Sankey ribbons and interactive behind-armor dispersion fans.
- **Form Backend & Utilities**: Full raw parameter tables, editable Material Pool, 3–6 slot Ammo Belt dimensional validator, clipboard JSON import/export, and EN / 中文 toggle.

## Development

```bash
npm install
npm run dev        # Local dev server
npm run typecheck  # TypeScript check
npm run build      # Build standalone dist/index.html
```
