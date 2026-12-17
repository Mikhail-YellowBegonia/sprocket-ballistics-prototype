# Gunwright — Parametric Ammunition Designer

An open-source interactive algorithm showcase for game-oriented parametric ammunition design and 2D axial cross-section modeling. Built with modular TypeScript and Vite, bundled into a standalone static page.

## Features

- **Dynamic Multi-Layer Warhead Modeling**: Up to 10 rotationally symmetric layers (`z = 0` at warhead base), with back-to-front override and outer-envelope contour extraction.
- **Atomic Shaped Charge (`HEAT`) Layer**: Couples explosive charge (`Tail + Body`) and superellipse metallic liner (`Depth`, `Thickness`, `Shape n`) into a single constraint-enforced layer, plus a `Void` cavity material for standoff cones and hollow spaces.
- **Multi-Stage Propulsion**: Supports fixed cased propellant (with adaptive bottleneck shoulder/neck geometry), separate-loading bag charges, rocket-assisted projectiles, and pure multi-stage rockets.
- **Ammo Library & Belt Editor**: Manage multiple rounds and compose 3–6 slot repeating ammo belts with strict integer-mm dimensional compatibility checks.
- **Clipboard JSON Import/Export** & **EN / 中文 UI**.

## Development

```bash
npm install
npm run dev        # Local dev server
npm run typecheck  # TypeScript check
npm run build      # Build standalone dist/index.html
```
