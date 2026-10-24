import { useEffect, useState, ReactNode } from 'react';

export function Num(props: {
  label?: string;
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  unit?: string;
  testid?: string;
  digits?: number;
  disabled?: boolean;
}) {
  const fmt = (v: number) => (Number.isFinite(v) ? String(Number(v.toFixed(props.digits ?? 3))) : '');
  const [txt, setTxt] = useState(fmt(props.value));
  useEffect(() => setTxt(fmt(props.value)), [props.value]);
  const commit = () => {
    const v = Number(txt);
    if (!Number.isFinite(v)) {
      setTxt(fmt(props.value));
      return;
    }
    let x = v;
    if (props.min !== undefined) x = Math.max(props.min, x);
    if (props.max !== undefined) x = Math.min(props.max, x);
    if (x !== props.value) props.onChange(x);
    setTxt(fmt(x));
  };
  return (
    <label className="field">
      {props.label && <span className="lbl">{props.label}</span>}
      <input
        data-testid={props.testid}
        type="text"
        inputMode="decimal"
        value={txt}
        disabled={props.disabled}
        onChange={(e) => setTxt(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const st = props.step ?? 1;
            let x = (Number(txt) || 0) + (e.key === 'ArrowUp' ? st : -st);
            if (props.min !== undefined) x = Math.max(props.min, x);
            if (props.max !== undefined) x = Math.min(props.max, x);
            props.onChange(x);
          }
        }}
      />
      {props.unit && <span className="unit">{props.unit}</span>}
    </label>
  );
}

export function Text(props: { label?: string; value: string; onChange: (v: string) => void; testid?: string }) {
  const [txt, setTxt] = useState(props.value);
  useEffect(() => setTxt(props.value), [props.value]);
  return (
    <label className="field">
      {props.label && <span className="lbl">{props.label}</span>}
      <input
        data-testid={props.testid}
        value={txt}
        onChange={(e) => setTxt(e.target.value)}
        onBlur={() => txt !== props.value && props.onChange(txt)}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    </label>
  );
}

export function Sel<T extends string>(props: { label?: string; value: T; options: [T, string][]; onChange: (v: T) => void; testid?: string }) {
  return (
    <label className="field">
      {props.label && <span className="lbl">{props.label}</span>}
      <select data-testid={props.testid} value={props.value} onChange={(e) => props.onChange(e.target.value as T)}>
        {props.options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Check(props: { label: string; value: boolean; onChange: (v: boolean) => void; testid?: string }) {
  return (
    <label className="check">
      <input data-testid={props.testid} type="checkbox" checked={props.value} onChange={(e) => props.onChange(e.target.checked)} />
      {props.label}
    </label>
  );
}

export function Group(props: { title: string; children: ReactNode; right?: ReactNode; open?: boolean; testid?: string }) {
  const [open, setOpen] = useState(props.open ?? true);
  return (
    <section className="group" data-testid={props.testid}>
      <header onClick={() => setOpen(!open)}>
        <span className="caret">{open ? '▾' : '▸'}</span>
        <span>{props.title}</span>
        <span className="grow" />
        {props.right}
      </header>
      {open && <div className="group-body">{props.children}</div>}
    </section>
  );
}

export function Chip(props: { kind: 'ok' | 'warn' | 'bad' | 'info' | 'run'; children: ReactNode; testid?: string; title?: string }) {
  return (
    <span className={`chip chip-${props.kind}`} data-testid={props.testid} title={props.title}>
      {props.children}
    </span>
  );
}

export function fmtTime(s: number): string {
  if (!Number.isFinite(s)) return '—';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${String(ss).padStart(2, '0')}s`;
}
