import type { AmmoDesign } from './types';

export interface AmmoPreset {
  id: string;
  labelKey: string;
  design: AmmoDesign;
}

export const AMMO_PRESETS: AmmoPreset[] = [
  {
    id: '75mm_apcr',
    labelKey: 'preset_apcr',
    design: {
      name: '75mm APCR (Draft Example)',
      seatingDepth: 15,
      warhead: {
        shell: {
          enabled: true,
          start: 0,
          tail: { length: 15, shape: 0.95 },
          body: { length: 105, diameter: 75 },
          head: { length: 40, shape: 0.05 },
          material: 'Aluminum_Alloy',
        },
        core: {
          enabled: true,
          start: 45,
          tail: { length: 5, shape: 0.98 },
          body: { length: 90, diameter: 32 },
          head: { length: 70, shape: 0.45 },
          material: 'Tungsten_Alloy',
        },
        filling: {
          enabled: false,
          start: 10,
          tail: { length: 0, shape: 1.0 },
          body: { length: 40, diameter: 20 },
          head: { length: 10, shape: 0.3 },
          material: 'Picric_Acid',
        },
      },
      propulsion: [
        {
          type: 'propellant',
          diameter: 96,
          length: 495,
          material: 'Double_Base_Propellant',
        },
      ],
      traits: {
        sabot: false,
        ballisticCap: true,
        apCap: false,
        tracer: true,
        smoke: false,
        finStabilized: false,
        fuze: 'none',
      },
    },
  },
  {
    id: '85mm_aphe',
    labelKey: 'preset_aphe',
    design: {
      name: '85mm APHEBC',
      seatingDepth: 22,
      warhead: {
        shell: {
          enabled: true,
          start: 0,
          tail: { length: 22, shape: 0.88 },
          body: { length: 160, diameter: 85 },
          head: { length: 118, shape: 0.48 },
          material: 'Steel_RHA',
        },
        core: {
          enabled: false,
          start: 30,
          tail: { length: 5, shape: 0.95 },
          body: { length: 80, diameter: 30 },
          head: { length: 40, shape: 0.3 },
          material: 'Tungsten_Alloy',
        },
        filling: {
          enabled: true,
          start: 28,
          tail: { length: 8, shape: 0.85 },
          body: { length: 95, diameter: 42 },
          head: { length: 30, shape: 0.2 },
          material: 'TNT',
        },
      },
      propulsion: [
        {
          type: 'propellant',
          diameter: 112,
          length: 629,
          material: 'Double_Base_Propellant',
        },
      ],
      traits: {
        sabot: false,
        ballisticCap: true,
        apCap: true,
        tracer: true,
        smoke: false,
        finStabilized: false,
        fuze: 'base_delay',
      },
    },
  },
  {
    id: '152mm_mgm51',
    labelKey: 'preset_mgm51',
    design: {
      name: '152mm MGM-51 Shillelagh',
      seatingDepth: 0,
      warhead: {
        shell: {
          enabled: true,
          start: 0,
          tail: { length: 0, shape: 1.0 },
          body: { length: 220, diameter: 152 },
          head: { length: 260, shape: 0.35 },
          material: 'Aluminum_Alloy',
        },
        core: {
          enabled: false,
          start: 0,
          tail: { length: 0, shape: 1.0 },
          body: { length: 100, diameter: 50 },
          head: { length: 50, shape: 0.3 },
          material: 'Copper',
        },
        filling: {
          enabled: true,
          start: 15,
          tail: { length: 0, shape: 1.0 },
          body: { length: 190, diameter: 136 },
          head: { length: 120, shape: 0.25 },
          material: 'Picric_Acid',
        },
      },
      propulsion: [
        {
          type: 'rocket',
          diameter: 140,
          length: 480,
          material: 'Solid_Rocket_Fuel',
          burnTime: 1.2,
        },
        {
          type: 'propellant',
          diameter: 152,
          length: 80,
          material: 'Double_Base_Propellant',
        },
      ],
      traits: {
        sabot: false,
        ballisticCap: false,
        apCap: false,
        tracer: true,
        smoke: false,
        finStabilized: true,
        fuze: 'impact',
      },
    },
  },
  {
    id: '152mm_sep_he',
    labelKey: 'preset_sep_he',
    design: {
      name: '152mm Separate-Loading HE',
      seatingDepth: 0,
      warhead: {
        shell: {
          enabled: true,
          start: 0,
          tail: { length: 45, shape: 0.85 },
          body: { length: 340, diameter: 152 },
          head: { length: 235, shape: 0.42 },
          material: 'Steel_RHA',
        },
        core: {
          enabled: false,
          start: 0,
          tail: { length: 0, shape: 1.0 },
          body: { length: 100, diameter: 40 },
          head: { length: 40, shape: 0.3 },
          material: 'Tungsten_Alloy',
        },
        filling: {
          enabled: true,
          start: 40,
          tail: { length: 20, shape: 0.8 },
          body: { length: 300, diameter: 112 },
          head: { length: 165, shape: 0.35 },
          material: 'TNT',
        },
      },
      propulsion: [
        {
          type: 'propellant',
          diameter: 152,
          length: 160,
          material: 'Double_Base_Propellant',
        },
        {
          type: 'propellant',
          diameter: 152,
          length: 160,
          material: 'Double_Base_Propellant',
        },
        {
          type: 'propellant',
          diameter: 152,
          length: 160,
          material: 'Double_Base_Propellant',
        },
      ],
      traits: {
        sabot: false,
        ballisticCap: false,
        apCap: false,
        tracer: false,
        smoke: false,
        finStabilized: false,
        fuze: 'impact',
      },
    },
  },
];

export function cloneDesign(design: AmmoDesign): AmmoDesign {
  return structuredClone(design);
}
