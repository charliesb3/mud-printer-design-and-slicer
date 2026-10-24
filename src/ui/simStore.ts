import { create } from 'zustand';

export interface SimStore {
  t: number;
  playing: boolean;
  rate: number;
  view: 'top' | '3d';
  set: (p: Partial<SimStore>) => void;
}

export const useSim = create<SimStore>((set) => ({ t: 0, playing: false, rate: 60, view: '3d', set: (p) => set(p) }));
