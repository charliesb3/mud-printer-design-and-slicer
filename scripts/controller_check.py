"""Validate .mudjob files with the independent controller's own parser.

usage: python3 scripts/controller_check.py <controller pi-interface dir> job.mudjob [...]
Prints one JSON summary per file; exit code 1 if any file is rejected.
"""
import json
import sys
from pathlib import Path

ctrl = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(ctrl))
from app.jobs.current_job import load_job_from_file, JobFormatError  # noqa: E402
from app.jobs.preflight import job_preflight  # noqa: E402

ok = True
for f in sys.argv[2:]:
    try:
        job = load_job_from_file(Path(f))
        prof = {"name": "check", "units": "in", "x_extent": 120.0, "y_extent": 120.0, "max_build_z": None, "z_travel_per_frame": 18.0}
        pf = job_preflight(job, prof)
        prog = job.progress()
        print(json.dumps({
            "file": f, "accepted": True, "kind": job.kind, "executable": job.executable,
            "lifts": job.total_lifts, "lines": job.total_lines, "classified": job.profile.classified,
            "adjustable": job.layout.adjustable, "print_in": prog["print_in"], "path_in": prog["path_in"],
            "total_s": prog["total_s"], "unknown_lines": prog["unknown_lines"],
            "preflight_fits": pf["fits"], "checks": [(c["id"], c["status"]) for c in pf["checks"]],
            "unresolved": job.unresolved, "notes": pf["notes"],
        }))
    except (JobFormatError, ValueError) as e:
        ok = False
        print(json.dumps({"file": f, "accepted": False, "error": str(e)}))
sys.exit(0 if ok else 1)
