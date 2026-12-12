# Runs the bundled job validator (blender/validate.py) under Blender's own Python over the shared cases
# (job-cases.json) plus raw job-file texts JSON cannot express, and writes what it decided as JSON:
#   blender -b --factory-startup --python-exit-code 1 --python validate_cases.py -- <cases.json> <raw.json> <out.json>
# raw.json is a list of { name, text } job-file bodies. The test compares the results with the JS validator.
import json
import os
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "blender"))
import validate  # noqa: E402


def decide(fn):
    try:
        return {"ok": True, "value": fn()}
    except validate.JobError as err:
        return {"ok": False, "error": str(err)}


def main():
    cases_path, raw_path, out_path = sys.argv[sys.argv.index("--") + 1:]
    schema = validate.load_schema()
    with open(cases_path, encoding="utf-8") as handle:
        cases = json.load(handle)
    with open(raw_path, encoding="utf-8") as handle:
        raw = json.load(handle)
    out = {
        "valid": [decide(lambda c=case: validate.validate_job(c["job"], schema)) for case in cases["valid"]],
        "invalid": [decide(lambda c=case: validate.validate_job(c["job"], schema)) for case in cases["invalid"]],
        "raw": [decide(lambda r=item: validate.validate_job(validate.parse_job_text(r["text"]), schema)) for item in raw],
    }
    with open(out_path, "w", encoding="utf-8") as handle:
        json.dump(out, handle)


main()
