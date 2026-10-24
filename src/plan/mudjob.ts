import type { Project } from '../model/types';
import type { PrintPlan, Timing } from './plan';
import type { SupportFinding } from '../construct/types';

/**
 * .mudjob — the external contract with the independent printer controller.
 *
 * Derived only from the controller's actual input requirements (see
 * docs/MUDJOB_CONTRACT.md): format/version, executable + unresolved, ordered
 * lifts each carrying self-contained GRBL XY G-code (units + distance mode set
 * before motion, no Z words, no G10/G92, no program pause/end, no '$'/'%'),
 * explicit frame repositions before later lifts, travel classification, layer
 * marks that are re-entry points, and display metadata (Z ranges, lengths,
 * bounds, planned feeds). Everything is serialized from the PrintPlan.
 */

export const DECIMALS = 4;
const fmt = (v: number) => {
  const s = v.toFixed(DECIMALS);
  return s === '-0.0000' ? '0.0000' : s;
};

export interface MudJobLift {
  index: number;
  description: string;
  reposition_before?: { rise: number; z_bottom: number; instruction: string };
  layers: { first: number; last: number; count: number };
  z_bottom: number;
  z_top: number;
  print_length: number;
  travel_length: number;
  gcode: string[];
  layer_marks: { line: number; layer: number; z: number; z_in_lift: number }[];
  travel_lines: number[];
}

export interface MudJob {
  format: 'mudprinter-job';
  version: 1;
  name: string;
  units: 'in';
  executable: boolean;
  unresolved: { id: string; summary: string }[];
  reentry_marks: true;
  xy_bounds: { min_x: number; min_y: number; max_x: number; max_y: number };
  lift_plan: { target_lift_height: number; max_z_travel: number; layer_height: number };
  machine: { feeds_in_min: { print: number; travel: number } };
  lifts: MudJobLift[];
}

export function exportMudJob(p: Project, plan: PrintPlan, timing: Timing, findings: SupportFinding[], unsolvedNotes: string[] = [], issues: { wallId: string; message: string }[] = []): MudJob {
  const unresolved: { id: string; summary: string }[] = [];
  const byLayer = new Map<number, SupportFinding[]>();
  for (const f of findings) {
    if (!byLayer.has(f.layer)) byLayer.set(f.layer, []);
    byLayer.get(f.layer)!.push(f);
  }
  if (findings.length) {
    const layersList = [...byLayer.keys()].sort((a, b) => a - b);
    const worst = findings.reduce((a, f) => Math.max(a, f.overhang), 0);
    unresolved.push({
      id: 'support',
      summary: `${findings.length} unsupported bead region(s) on layer(s) ${layersList.slice(0, 8).map((l) => l + 1).join(', ')}${layersList.length > 8 ? '…' : ''}; worst overhang ${worst.toFixed(2)} in exceeds Maximum Overhang ${p.material.maxOverhang} in.`,
    });
  }
  unsolvedNotes.forEach((n, i) => unresolved.push({ id: `topology-${i + 1}`, summary: n }));
  issues.forEach((x, i) => unresolved.push({ id: `architecture-${i + 1}`, summary: x.message }));
  const executable = unresolved.length === 0;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  // bounds of the commanded motion targets (what the G-code visits), not the assumed start position
  for (const m of plan.moves)
    for (const q of m.kind === 'travel' ? [m.pts[m.pts.length - 1]] : m.pts) {
      if (q.x < minX) minX = q.x;
      if (q.y < minY) minY = q.y;
      if (q.x > maxX) maxX = q.x;
      if (q.y > maxY) maxY = q.y;
    }
  const pf = timing.printSpeed;
  const tf = timing.travelSpeed;
  const lifts: MudJobLift[] = plan.lifts.map((lift) => {
    const gcode: string[] = [];
    const marks: MudJobLift['layer_marks'] = [];
    const travel: number[] = [];
    gcode.push(`(Lift ${lift.index + 1}: layers ${lift.firstLayer + 1}-${lift.lastLayer + 1}, Z ${fmt(lift.zBottom)}-${fmt(lift.zTop)} in)`);
    let printL = 0;
    let travelL = 0;
    let curLayer = -1;
    for (let mi = lift.firstMove; mi < lift.lastMove; mi++) {
      const m = plan.moves[mi];
      if (m.layer !== curLayer) {
        curLayer = m.layer;
        const L = plan.layers[m.layer];
        marks.push({ line: gcode.length, layer: m.layer, z: Number(fmt(L.zTop)), z_in_lift: Number(fmt(L.zTop - lift.zBottom)) });
        gcode.push('G20');
        gcode.push('G90');
      }
      if (m.kind === 'travel') {
        travelL += m.length;
        const q = m.pts[m.pts.length - 1];
        travel.push(gcode.length);
        gcode.push(`G1 X${fmt(q.x)} Y${fmt(q.y)} F${fmt(tf)}`);
      } else {
        printL += m.length;
        for (let k = 1; k < m.pts.length; k++) {
          const q = m.pts[k];
          gcode.push(k === 1 ? `G1 X${fmt(q.x)} Y${fmt(q.y)} F${fmt(pf)}` : `G1 X${fmt(q.x)} Y${fmt(q.y)}`);
        }
      }
    }
    const out: MudJobLift = {
      index: lift.index,
      description: `Layers ${lift.firstLayer + 1}–${lift.lastLayer + 1}`,
      layers: { first: lift.firstLayer, last: lift.lastLayer, count: lift.lastLayer - lift.firstLayer + 1 },
      z_bottom: Number(fmt(lift.zBottom)),
      z_top: Number(fmt(lift.zTop)),
      print_length: Number(printL.toFixed(2)),
      travel_length: Number(travelL.toFixed(2)),
      gcode,
      layer_marks: marks,
      travel_lines: travel,
    };
    if (lift.index > 0) {
      const prev = plan.lifts[lift.index - 1];
      out.reposition_before = {
        rise: Number(fmt(lift.zBottom - prev.zBottom)),
        z_bottom: Number(fmt(lift.zBottom)),
        instruction: `Raise the frame by ${fmt(lift.zBottom - prev.zBottom)} in so the nozzle sits at Z ${fmt(lift.zBottom)} in; keep the XY print origin.`,
      };
    }
    return out;
  });
  return {
    format: 'mudprinter-job',
    version: 1,
    name: p.name,
    units: 'in',
    executable,
    unresolved,
    reentry_marks: true,
    xy_bounds: { min_x: Number(fmt(minX)), min_y: Number(fmt(minY)), max_x: Number(fmt(maxX)), max_y: Number(fmt(maxY)) },
    lift_plan: { target_lift_height: p.machine.liftZ, max_z_travel: p.machine.liftZ, layer_height: p.assembly.layerHeight },
    machine: { feeds_in_min: { print: pf, travel: tf } },
    lifts,
  };
}

/** Non-executable jobs carry no G-code (controller rule). */
export function serializeMudJob(job: MudJob): string {
  if (!job.executable) {
    const stripped = { ...job, lifts: job.lifts.map(({ gcode, layer_marks, travel_lines, ...rest }) => rest) };
    return JSON.stringify(stripped, null, 1);
  }
  return JSON.stringify(job);
}
