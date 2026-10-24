import type { Vec } from '../geom/vec';

/** A path node; handles are relative offsets (cubic Bézier). */
export interface PathNode {
  x: number;
  y: number;
  hin?: Vec | null;
  hout?: Vec | null;
  /** Authored smooth node: handles are kept collinear while editing. */
  smooth?: boolean;
}

export type Shape =
  | { type: 'path'; nodes: PathNode[]; closed: boolean }
  | { type: 'rect'; cx: number; cy: number; w: number; h: number; rot: number }
  | { type: 'circle'; cx: number; cy: number; r: number }
  | { type: 'ellipse'; cx: number; cy: number; rx: number; ry: number; rot: number };

export type WallKind = 'thick' | 'thin';
export type Alignment = 'center' | 'left' | 'right';
export type CornerStyle = 'miter' | 'round';
export type EndStyle = 'flat' | 'rounded' | 'looped';

export interface Wall {
  id: string;
  name: string;
  shape: Shape;
  kind: WallKind;
  /** Finished architectural width (THICK only). */
  thickness: number;
  alignment: Alignment;
  cornerStyle: CornerStyle;
  /** architectural shape of free ends */
  endShape: 'square' | 'round';
  systemId: string;
  /** 'base' or the id of the Variant that introduced it. */
  origin: string;
}

export interface Variant {
  id: string;
  name: string;
  /** Inherited (base) walls absent in this Variant. */
  removed: string[];
}

export type OpeningShape = 'rect' | 'diamond' | 'lens' | 'arch';

export interface Opening {
  id: string;
  hostId: string;
  /** Center along the host, reference arc length (in). */
  s: number;
  width: number;
  sill: number;
  height: number;
  shape: OpeningShape;
  header: boolean;
  transform: 'plumb' | 'follow';
  /** null = every state where the host exists. */
  stateId: string | null;
}

/** State-specific non-destructive removal of part of a wall (whole height). */
export interface Trim {
  id: string;
  wallId: string;
  s0: number;
  s1: number;
  stateId: string | null;
}

export type TopCutKind = 'linear' | 'stepped' | 'curved';

export interface TopCut {
  id: string;
  name: string;
  kind: TopCutKind;
  /** Walls this cut applies to. */
  wallIds: string[];
  /** Plan reference point and direction (degrees) of increasing distance. */
  x: number;
  y: number;
  angle: number;
  /** Top height at the reference point. */
  z0: number;
  /** linear: rise per inch along direction; stepped: height per step. */
  slope: number;
  stepLength: number;
  stepHeight: number;
  /** curved: circular profile; peak at reference point, radius in plan/Z. */
  radius: number;
}

export interface Transform2 {
  dx: number;
  dy: number;
  rot: number; // degrees
  scale: number;
}

export interface Section {
  id: string;
  name: string;
  height: number;
  stateId: string;
  /** Transform reached at the top of this section (start = previous end). */
  end: Transform2;
}

export type ScaleMode = 'scale-construction' | 'preserve-physical';

export interface Assembly {
  layerHeight: number;
  scaleMode: ScaleMode;
  center: Vec;
  sections: Section[];
}

export interface Material {
  beadWidth: number;
  contactOverlap: number;
  parallelOverlap: number;
  maxOverhang: number;
}

export type SystemType = 'hollow' | 'skin-web' | 'parallel' | 'interleaved' | 'linked' | 'chained' | 'thin';

export interface WallSystem {
  id: string;
  name: string;
  type: SystemType;
  /** Target web angle (deg) for skin-web. */
  webAngle: number;
  /** Lanes (parallel), strands (interleaved), rows (linked). */
  pathCount: number;
  /** Wave length / loop pitch target (in) for wave & loop systems; 0 = derive. */
  wavelength: number;
  endStyle: EndStyle;
  /** Alternate valid solution index (Try Again) — never a parameter. */
  variation: number;
}

export interface JunctionSetting {
  treatment: 'miter' | 'round';
}

export interface Machine {
  envelopeX: number;
  envelopeY: number;
  grid: number;
  liftZ: number;
  printSpeed: number; // in/min
  travelSpeed: number; // in/min
}

export interface RoutingPrefs {
  start: Vec | null;
  direction: 'auto' | 'ccw' | 'cw';
}

export interface Project {
  format: 'mud-designer-project';
  version: 1;
  name: string;
  units: 'in';
  machine: Machine;
  material: Material;
  walls: Wall[];
  variants: Variant[];
  openings: Opening[];
  trims: Trim[];
  junctions: Record<string, JunctionSetting>;
  /** Explicitly connected crossings: canonical "wallA|wallB" keys. */
  connectedCrossings: string[];
  systems: WallSystem[];
  defaultSystemId: string;
  assembly: Assembly;
  topCuts: TopCut[];
  routing: RoutingPrefs;
}

export const BASE = 'base';
