export type HatchPattern = 'solid' | 'diagonal' | 'cross' | 'dots' | 'void';

export interface Material {
  id: string;
  name: string;
  isVoid?: boolean;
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
  length: number; // integer mm
  shape: number; // 0.6 ~ 1.0 (taper ratio)
}

export interface BodySegment {
  length: number; // integer mm
  diameter: number; // integer mm
}

export interface HeadSegment {
  length: number; // integer mm
  shape: number; // 0 ~ 1 (remapped to power p in [1, 50])
}

export interface SolidWarheadLayer {
  kind: 'solid';
  name: string;
  enabled: boolean;
  discarding: boolean; // sabot / discarding shell flag
  start: number; // integer mm from warhead base (z = 0)
  tail: TailSegment;
  body: BodySegment;
  head: HeadSegment;
  material: string; // Material.id (can be 'Void')
}

export interface LinerWarheadLayer {
  kind: 'liner';
  name: string;
  enabled: boolean;
  discarding: boolean;
  start: number; // integer mm (apex z, rear-most point of liner)
  depth: number; // integer mm (axial depth to open mouth at start + depth)
  diameter: number; // integer mm (mouth outer diameter)
  thickness: number; // integer mm (>= 1)
  shape: number; // superellipse n in [0.4, 2.5]: <1 trumpet, 1 cone, 2 hemisphere
  material: string; // Material.id
}

export type WarheadLayer = SolidWarheadLayer | LinerWarheadLayer;

export type PropulsionType = 'rocket' | 'propellant';

export interface PropulsionStage {
  type: PropulsionType;
  diameter: number; // integer mm
  length: number; // integer mm
  material: string; // Material.id
  burnTime?: number; // s, rocket only (decimal allowed)
}

export type FuzeType = 'none' | 'impact' | 'base_delay' | 'timed' | 'proximity';

export interface AmmoTraits {
  ballisticCap: boolean;
  apCap: boolean;
  tracer: boolean;
  smoke: boolean;
  finStabilized: boolean;
  fuze: FuzeType;
}

export interface AmmoDesign {
  id: string;
  name: string;
  seatingDepth: number; // integer mm
  /** Ordered back-to-front: later layers override earlier layers. Max 10 layers. */
  layers: WarheadLayer[];
  /** Ordered Warhead -> Breech. Rockets must precede propellants, max 2 rockets, >= 1 stage total. */
  propulsion: PropulsionStage[];
  traits: AmmoTraits;
  customMaterials?: Material[];
}

export interface AmmoBelt {
  /** 3 to 6 round IDs referencing the Ammo Library */
  slots: string[];
}
