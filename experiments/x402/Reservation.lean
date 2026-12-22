/-!
Sequential reservation model for the offline x402 experiment, Lean 4.36.0.
`eligible` is the decision of an abstract evidence checker. Its correctness
is outside this model. Completion retains both keys.
-/

namespace Receipt

structure Attempt where
  invoice : Nat
  tx : Nat
  eligible : Bool
  deriving DecidableEq

abbrev Log := List Attempt

def UniqueKeys (log : Log) : Prop :=
  (log.map Attempt.invoice).Nodup ∧ (log.map Attempt.tx).Nodup

def step (log : Log) (a : Attempt) : Log :=
  if a.eligible = true ∧ a.invoice ∉ log.map Attempt.invoice ∧ a.tx ∉ log.map Attempt.tx then
    a :: log
  else
    log

theorem step_preserves (log : Log) (a : Attempt) (h : UniqueKeys log) :
    UniqueKeys (step log a) := by
  unfold step
  split
  · rename_i fresh
    exact ⟨List.nodup_cons.mpr ⟨fresh.2.1, h.1⟩,
           List.nodup_cons.mpr ⟨fresh.2.2, h.2⟩⟩
  · exact h

theorem run_preserves (xs : List Attempt) (log : Log) (h : UniqueKeys log) :
    UniqueKeys (xs.foldl step log) := by
  induction xs generalizing log with
  | nil => exact h
  | cons x xs ih => exact ih (step log x) (step_preserves log x h)

theorem unique_from_empty (xs : List Attempt) : UniqueKeys (xs.foldl step []) :=
  run_preserves xs [] (by simp [UniqueKeys])

theorem conflict_unchanged (log : Log) (a : Attempt)
    (used : a.invoice ∈ log.map Attempt.invoice ∨ a.tx ∈ log.map Attempt.tx) :
    step log a = log := by
  unfold step
  split
  · rename_i fresh
    exact False.elim (used.elim fresh.2.1 fresh.2.2)
  · rfl

theorem fresh_added (log : Log) (a : Attempt) (ok : a.eligible = true)
    (invoice : a.invoice ∉ log.map Attempt.invoice) (tx : a.tx ∉ log.map Attempt.tx) :
    step log a = a :: log := by
  simp [step, ok, invoice, tx]

theorem rejected_unchanged (log : Log) (a : Attempt) (bad : a.eligible = false) :
    step log a = log := by
  simp [step, bad]

example : [⟨1, 1, true⟩, ⟨1, 2, true⟩, ⟨2, 1, true⟩, ⟨2, 2, false⟩,
    ⟨2, 2, true⟩].foldl step [] = [⟨2, 2, true⟩, ⟨1, 1, true⟩] := by decide

#print axioms unique_from_empty
#print axioms conflict_unchanged
#print axioms fresh_added
#print axioms rejected_unchanged

end Receipt
