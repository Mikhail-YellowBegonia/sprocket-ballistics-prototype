export type HatchPattern = 'solid' | 'diagonal' | 'cross' | 'dots';

export interface Material {
  id: string;
  name: string;
  density: number; // g/cm^3
  strength: number; // MPa
  ductility: number; // %
  tntEquivalent: number; // relative to TNT
  detonationVelocity: number; // km/s
  insensitivity: number; // dimensionless
  color: string; // hex color
  hatch: HatchPattern;
}

export interface TailSegment {
  length: number; // mm
  shape: number; // 0.6 ~ 1.0 (taper ratio)
}

export interface BodySegment {
  length: number; // mm
  diameter: number; // mm
}

export interface HeadSegment {
  length: number; // mm
  shape: number; // 0 ~ 1 (remapped to power p in [1, 50])
}

export interface WarheadLayer {
  enabled: boolean;
  start: number; // mm from warhead base (z = 0)
  tail: TailSegment;
  body: BodySegment;
  head: HeadSegment;
  material: string; // Material.id
}

export type PropulsionType = 'rocket' | 'propellant';

export interface PropulsionStage {
  type: PropulsionType;
  diameter: number; // mm
  length: number; // mm
  material: string; // Material.id
  burnTime?: number; // s, rocket only
}

export type FuzeType = 'none' | 'impact' | 'base_delay' | 'timed' | 'proximity';

export interface AmmoTraits {
  sabot: boolean;
  ballisticCap: boolean;
  apCap: boolean;
  tracer: boolean;
  smoke: boolean;
  finStabilized: boolean;
  fuze: FuzeType;
}

export interface AmmoDesign {
  name: string;
  seatingDepth: number; // mm, warhead base seated into front propulsion stage
  warhead: {
    shell: WarheadLayer;
    core: WarheadLayer;
    filling: WarheadLayer;
  };
  /** Ordered from warhead to breech (LTR: Front -> Rear). Rockets must precede propellants. */
  propulsion: PropulsionStage[];
  traits: AmmoTraits;
  customMaterials?: Material[];
}
