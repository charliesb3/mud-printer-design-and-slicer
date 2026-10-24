import type { Vec } from '../geom/vec';

export type BeadRole = 'lane' | 'strand' | 'cap' | 'web' | 'connector' | 'coil';

/** A printable bead centerline (polyline). */
export interface Bead {
  id: number;
  pts: Vec[];
  /** closed ring (first point == last point) */
  closed: boolean;
  wallIds: string[];
  systemId: string;
  chainId: string;
  role: BeadRole;
  /** endpoints that must attach onto another bead (split it at the nearest point) */
  attach?: { end: 0 | 1; chainId: string; role?: BeadRole }[];
}

/** An open terminal at a junction end, to be spliced / connected across walls. */
export interface Terminal {
  chainId: string;
  wallId: string;
  /** role of the wall end at the junction */
  role: 'start' | 'end';
  junctionKey: string;
  /** chain-side of the terminal ('L' = left face, 'R' = right face), chain orientation */
  side: 'L' | 'R';
  beadId: number;
  beadEnd: 0 | 1;
  point: Vec;
  /** outward direction (toward the junction) */
  dir: Vec;
}

export interface Cell {
  id: number;
  wallId: string;
  /** wall-local reference arc length (design coordinates) */
  u: number;
  /** lattice phase index */
  j: number;
}

export interface SupportFinding {
  layer: number;
  z: number;
  x: number;
  y: number;
  overhang: number;
  wallIds: string[];
  kind: 'final' | 'preliminary';
  message: string;
}

export interface LayerConstruction {
  index: number;
  z: number;
  beads: Bead[];
  /** connected crossings keys realized at this layer (for graph nodes) */
  connectedPairs: [string, string][];
  cells: Cell[];
  notes: string[];
  unsolved: { wallIds: string[]; message: string; at: Vec }[];
}
