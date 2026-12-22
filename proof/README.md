# History comparison in Lean 4

[HistoryOverlap.lean](HistoryOverlap.lean) models the search for the first differing block in two already validated reports. At a slot inside both windows, a header represents a block identity such as the pair of blockhash and height. No header means that the report spans a gap there.

The scanner visits the sorted union of observed slots inside the shared interval. It can skip slots missing from both reports. The model uses a finite list of slot/header pairs for each report and a `Std.TreeSet` to build the ordered union.

| Result | Meaning |
| --- | --- |
| `scan_symm` | Swapping the lookups leaves the answer unchanged for a given slot list. |
| `observedSlots_cover` and `observedSlots_ordered` | The slot list is strictly ordered and contains exactly the relevant keys. |
| `compare_none` | Returning no conflict is equivalent to equality at every integer slot in the supplied interval. |
| `compare_first` | A reported slot differs and every smaller slot inside the supplied interval matches. |
| `skipped_count` | For increasing slots, the total gap count is the span minus the number of links. |

The caller supplies the shared bounds. An empty intersection and a matching single header have no conflicting slot. The CLI distinguishes these cases because neither supplies a shared link.

## Reproduce the check

Use Lean 4.36.0 from a checkout of this repository. No mathlib dependency is required. The temporary directory keeps compiled files outside the source tree.

```sh
cd proof
workdir="$(mktemp -d)" &&
  lean -DwarningAsError=true -o "$workdir/HistoryOverlap.olean" HistoryOverlap.lean &&
  LEAN_PATH="$workdir" leanchecker --fresh HistoryOverlap
```

The source ends with six `#print axioms` checks. The combined dependencies observed on Lean 4.36.0 were `propext`, `Quot.sound` and `Classical.choice`. Both the strict compilation and fresh kernel replay completed successfully.

This is a model of the scan and gap arithmetic. It assumes validated windows. The parsing of JavaScript values, record validation, clock metadata, RPC integrity and actual network finality remain outside its scope. The [JavaScript comparison tests](../test/compare.test.mjs) check behavior against the recorded fixture and a separate reference implementation.
