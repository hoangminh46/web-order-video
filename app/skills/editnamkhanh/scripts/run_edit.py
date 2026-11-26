"""One-command runner for editnamkhanh after writing plan.py:

    PYTHONUTF8=1 python run_edit.py --check [--broll DIR]
    PYTHONUTF8=1 python run_edit.py --export --project "order" [--broll DIR]
"""
import argparse
import os
import subprocess
import sys

sys.stdout.reconfigure(encoding="utf-8")
HERE = os.path.dirname(os.path.abspath(__file__))
PY = sys.executable


def run_step(label, cmd):
    print(f"==> {label}", flush=True)
    res = subprocess.run(cmd, env={**os.environ, "PYTHONUTF8": "1"})
    if res.returncode != 0:
        raise SystemExit(res.returncode)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="Run plan.py and preview.py")
    ap.add_argument("--export", action="store_true", help="Run plan.py, build.py (--dry-run + build), and render_demo.py")
    ap.add_argument("--project", default="order")
    ap.add_argument("--broll", default="")
    args = ap.parse_args()

    if not args.check and not args.export:
        args.check = True

    run_step("Validate plan.py -> model.json", [PY, "plan.py"])

    if args.check:
        cmd = [PY, os.path.join(HERE, "preview.py")]
        if args.broll:
            cmd += ["--broll", args.broll]
        run_step("Generate preview sheets", cmd)

    if args.export:
        broll_args = ["--broll", args.broll] if args.broll else []
        run_step("CapCut dry-run", [PY, os.path.join(HERE, "build.py"), "--project", args.project, *broll_args, "--dry-run"])
        run_step("Build CapCut draft", [PY, os.path.join(HERE, "build.py"), "--project", args.project, *broll_args])
        run_step("Render lightweight demo", [PY, os.path.join(HERE, "render_demo.py"), *broll_args])


if __name__ == "__main__":
    main()
