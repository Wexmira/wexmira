"""QA helper: read a .sav with pyreadstat and print JSON (columns, labels, value labels, types, rows).
Usage: python -I qa/read_exports.py <file.sav>
"""
import json
import sys

import pyreadstat

data, meta = pyreadstat.read_sav(sys.argv[1], apply_value_formats=False, output_format="dict")
nrows = len(next(iter(data.values()))) if data else 0
rows = [{k: data[k][i] for k in data} for i in range(min(nrows, 60))]
out = {
    "rows": nrows,
    "columns": list(meta.column_names),
    "labels": dict(zip(meta.column_names, meta.column_labels)),
    "valueLabels": {k: {str(kk): vv for kk, vv in v.items()} for k, v in meta.variable_value_labels.items()},
    "types": {k: str(v) for k, v in meta.readstat_variable_types.items()},
    "measure": dict(meta.variable_measure),
    "firstRows": rows,
    "missingRanges": {k: str(v) for k, v in meta.missing_ranges.items()},
}
sys.stdout.buffer.write(json.dumps(out, ensure_ascii=False, default=str).encode("utf-8"))
