"""The project's own check runner: imports every checks/check_*.py and calls each check_* function in it."""
import importlib.util
import pathlib
import sys
import traceback

HERE = pathlib.Path(__file__).parent
sys.path.insert(0, str(HERE.parent))

failed = ran = 0
for path in sorted(HERE.glob("check_*.py")):
    spec = importlib.util.spec_from_file_location(path.stem, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    for name in sorted(n for n in dir(module) if n.startswith("check_")):
        ran += 1
        try:
            getattr(module, name)()
            print(f"ok   {path.name}::{name}")
        except Exception:
            failed += 1
            print(f"FAIL {path.name}::{name}")
            traceback.print_exc()

print(f"{ran} checks, {failed} failed")
sys.exit(1 if failed or not ran else 0)
