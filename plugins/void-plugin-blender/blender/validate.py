# Job file validation for the studio script, in plain Python (no bpy), so it can be tested on its own.
#
# The job file is written by the plugin's server, but the script trusts nothing in it: every value is checked
# against schema.json (the same file the server validates with) for its type, range or allowed values before
# any of it is used. Unknown keys, NaN/Infinity, duplicate keys and files over the size limit are refused.
# Values are only ever used as data (numbers, colours, a text body); nothing here or in the studio script
# evaluates them as code.
import json
import math
import os
import re

# fullmatch, not match: "$" would also match before a trailing newline
COLOR = re.compile(r"#[0-9a-fA-F]{6}")
PRINTABLE = re.compile(r"[\x20-\x7e]+")
JOB_KEYS = {"version", "scene", "params"}


class JobError(ValueError):
    pass


def load_schema(path=None):
    path = path or os.path.join(os.path.dirname(os.path.abspath(__file__)), "schema.json")
    with open(path, "r", encoding="utf-8") as handle:
        return json.load(handle)


def _reject_constant(name):
    raise JobError("the job file holds %s, which is not a number" % name)


def _no_duplicates(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            raise JobError("the job file repeats the key %r" % key)
        out[key] = value
    return out


def parse_job_text(text):
    try:
        return json.loads(text, parse_constant=_reject_constant, object_pairs_hook=_no_duplicates)
    except JobError:
        raise
    except ValueError as err:
        raise JobError("the job file is not valid JSON: %s" % err.__class__.__name__)


def _is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def check_value(name, spec, value):
    kind = spec["type"]
    if kind == "enum":
        if not isinstance(value, str) or value not in spec["values"]:
            raise JobError("%s must be one of %s" % (name, ", ".join(spec["values"])))
        return value
    if kind == "bool":
        if not isinstance(value, bool):
            raise JobError("%s must be true or false" % name)
        return value
    if kind in ("int", "number"):
        if not _is_number(value):
            raise JobError("%s must be a number" % name)
        if kind == "int":
            if float(value) != int(value):
                raise JobError("%s must be a whole number" % name)
            value = int(value)
        if value < spec["min"] or value > spec["max"]:
            raise JobError("%s must be between %s and %s" % (name, spec["min"], spec["max"]))
        return value
    if kind == "color":
        if not isinstance(value, str) or not COLOR.fullmatch(value):
            raise JobError("%s must be a colour like #a1b2c3" % name)
        return value.lower()
    if kind == "text":
        if not isinstance(value, str) or not PRINTABLE.fullmatch(value) or not value.strip():
            raise JobError("%s must be printable ASCII text that is not blank" % name)
        if len(value) > spec["maxLength"]:
            raise JobError("%s must be at most %d characters" % (name, spec["maxLength"]))
        return value
    raise JobError("the schema has an unknown type for %s" % name)


def validate_params(scene, params, schema):
    specs = dict(schema["common"])
    specs.update(schema["scenes"][scene]["params"])
    if not isinstance(params, dict):
        raise JobError("params must be an object")
    unknown = sorted(key for key in params if key not in specs)
    if unknown:
        raise JobError("unknown parameter: %s" % ", ".join(unknown))
    clean = {}
    for name, spec in specs.items():
        clean[name] = check_value(name, spec, params[name]) if name in params else spec["default"]
    limits = schema["limits"]
    if clean["width"] * clean["height"] > limits["maxPixels"]:
        raise JobError("width x height must be at most %d pixels" % limits["maxPixels"])
    if clean["atSec"] > clean["durationSec"]:
        raise JobError("atSec must not be after durationSec")
    return clean


def frame_count(params):
    return max(1, int(math.floor(params["fps"] * params["durationSec"] + 0.5)))


def validate_job(job, schema):
    if not isinstance(job, dict):
        raise JobError("the job must be a JSON object")
    unknown = sorted(key for key in job if key not in JOB_KEYS)
    if unknown:
        raise JobError("unknown job field: %s" % ", ".join(unknown))
    if job.get("version") != schema["version"]:
        raise JobError("the job file version must be %d" % schema["version"])
    scene = job.get("scene")
    if not isinstance(scene, str) or scene not in schema["scenes"]:
        raise JobError("scene must be one of %s" % ", ".join(sorted(schema["scenes"])))
    return {"scene": scene, "params": validate_params(scene, job.get("params", {}), schema)}


def read_job(path, schema):
    if not isinstance(path, str) or not os.path.isabs(path) or not path.endswith(".json"):
        raise JobError("the job file must be an absolute path to a .json file")
    if not os.path.isfile(path):
        raise JobError("the job file does not exist")
    if os.path.getsize(path) > schema["limits"]["jobFileBytes"]:
        raise JobError("the job file is too large")
    with open(path, "rb") as handle:
        raw = handle.read()
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise JobError("the job file is not UTF-8")
    return validate_job(parse_job_text(text), schema)
