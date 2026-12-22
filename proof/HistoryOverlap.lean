/-
Sparse comparisons of finalized history exports.
The assumptions concern a pair of finite, already validated windows. This
model compares header identities only. It does not authenticate either RPC.
-/
import Std
set_option autoImplicit false

namespace HistoryOverlap

variable {α : Type} [DecidableEq α]

/-- On the shared interval, none means that the report spans a gap at that slot. -/
abbrev Lookup (α : Type) := Nat → Option α

/-- Exactly the union of observed header slots in a closed interval. -/
def Covers (a b : Lookup α) (lo hi : Nat) (slots : List Nat) : Prop :=
  ∀ s, s ∈ slots ↔ lo ≤ s ∧ s ≤ hi ∧ (a s ≠ none ∨ b s ≠ none)

/-- An increasing scan stops at the first gap/block or identity disagreement. -/
def scan (a b : Lookup α) : List Nat → Option Nat
  | [] => none
  | s :: tail => if a s = b s then scan a b tail else some s

theorem scan_symm (a b : Lookup α) (slots : List Nat) : scan a b slots = scan b a slots := by
  induction slots with
  | nil => rfl
  | cons s slots ih =>
    by_cases h : a s = b s
    · simp [scan, h, ih]
    · simp [scan, h, Ne.symm h]

private theorem scan_none (a b : Lookup α) (slots : List Nat) :
    scan a b slots = none ↔ ∀ s ∈ slots, a s = b s := by
  induction slots with
  | nil => simp [scan]
  | cons s slots ih =>
    by_cases h : a s = b s <;> simp [scan, h, ih]

omit [DecidableEq α] in
/-- Omitted slots can be ignored exactly because both lookups are absent there. -/
private theorem observed {a b : Lookup α} {s : Nat} (h : a s ≠ b s) :
    a s ≠ none ∨ b s ≠ none := by
  by_cases ha : a s = none
  · exact Or.inr fun hb => h (ha.trans hb.symm)
  · exact Or.inl ha

variable {a b : Lookup α} {lo hi k : Nat} {slots : List Nat}

theorem agreement_iff (cover : Covers a b lo hi slots) :
    scan a b slots = none ↔ ∀ s, lo ≤ s → s ≤ hi → a s = b s := by
  rw [scan_none]
  constructor
  · intro h s hl hr
    by_cases he : a s = b s
    · exact he
    · exact h s ((cover s).mpr ⟨hl, hr, observed he⟩)
  · intro h s hs
    obtain ⟨hl, hr, _⟩ := (cover s).mp hs
    exact h s hl hr

private theorem found (ordered : slots.Pairwise (· < ·)) (result : scan a b slots = some k) :
    k ∈ slots ∧ a k ≠ b k ∧ ∀ s ∈ slots, s < k → a s = b s := by
  induction slots with
  | nil => simp [scan] at result
  | cons x xs ih =>
    obtain ⟨first, rest⟩ := List.pairwise_cons.mp ordered
    by_cases hx : a x = b x
    · rw [scan, ite_eq_left hx] at result
      obtain ⟨hm, hn, earlier⟩ := ih rest result
      refine ⟨List.mem_cons_of_mem _ hm, hn, ?_⟩
      intro s hs sk
      rcases List.mem_cons.mp hs with rfl | hs
      · exact hx
      · exact earlier s hs sk
    · rw [scan, ite_eq_right hx, Option.some.injEq] at result
      subst k
      refine ⟨List.mem_cons_self, hx, ?_⟩
      intro s hs sk
      rcases List.mem_cons.mp hs with rfl | hs
      · exact (Nat.lt_irrefl _ sk).elim
      · exact (Nat.lt_asymm (first s hs) sk).elim

/-- This describes the first disagreement over every integer slot, including
    slots absent from one or both lists. -/
theorem first_disagreement_iff (cover : Covers a b lo hi slots)
    (ordered : slots.Pairwise (· < ·)) :
    scan a b slots = some k ↔
    lo ≤ k ∧ k ≤ hi ∧ a k ≠ b k ∧ ∀ s, lo ≤ s → s < k → a s = b s := by
  constructor
  · intro result
    obtain ⟨hm, hn, earlier⟩ := found ordered result
    obtain ⟨hl, hr, _⟩ := (cover k).mp hm
    refine ⟨hl, hr, hn, ?_⟩
    intro s hsl sk
    by_cases he : a s = b s
    · exact he
    · exact earlier s ((cover s).mpr ⟨hsl, Nat.le_trans (Nat.le_of_lt sk) hr, observed he⟩) sk
  · rintro ⟨hl, hr, hn, earlier⟩
    cases result : scan a b slots with
    | none => exact (hn ((agreement_iff cover).mp result k hl hr)).elim
    | some j =>
      obtain ⟨hm, hj, before⟩ := found ordered result
      have jl := ((cover j).mp hm).1
      have km := (cover k).mpr ⟨hl, hr, observed hn⟩
      rcases Nat.lt_trichotomy j k with h | h | h
      · exact (hj (earlier j jl h)).elim
      · exact congrArg some h
      · exact (hn (before k km h)).elim

/-- Interpret a finite report as a slot-to-header lookup. A header contains
    the block hash and height. Timestamps are deliberately excluded. -/
def readHeader : List (Nat × α) → Lookup α
  | [], _ => none
  | (k, v) :: tail, s => if s = k then some v else readHeader tail s

omit [DecidableEq α] in
theorem support (xs : List (Nat × α)) (s : Nat) :
    s ∈ xs.map Prod.fst ↔ readHeader xs s ≠ none := by
  induction xs with
  | nil => simp [readHeader]
  | cons x xs ih =>
    obtain ⟨k, v⟩ := x
    by_cases h : s = k
    · simp [readHeader, h]
    · simp [readHeader, h, ih]

/-- Sort and deduplicate only recorded keys. The cost is independent of the
    numerical span between the lowest and highest slot. -/
def observedSlots (xs ys : List (Nat × α)) (lo hi : Nat) : List Nat :=
  let keys := xs.map Prod.fst ++ ys.map Prod.fst
  (Std.TreeSet.ofList (keys.filter (fun s => decide (lo ≤ s ∧ s ≤ hi)))).toList

omit [DecidableEq α] in
theorem observedSlots_ordered (xs ys : List (Nat × α)) (lo hi : Nat) :
    (observedSlots xs ys lo hi).Pairwise (· < ·) := by
  unfold observedSlots
  exact (Std.TreeSet.ordered_toList (t := Std.TreeSet.ofList (α := Nat) _)).imp
    fun h => Nat.compare_eq_lt.mp h

omit [DecidableEq α] in
theorem observedSlots_cover (xs ys : List (Nat × α)) (lo hi : Nat) :
    Covers (readHeader xs) (readHeader ys) lo hi (observedSlots xs ys lo hi) := by
  intro s
  simp only [observedSlots, Std.TreeSet.mem_toList, Std.TreeSet.mem_ofList,
    List.contains_iff_mem, List.mem_filter, List.mem_append, decide_eq_true_eq,
    support]
  constructor
  · rintro ⟨hm, hl, hr⟩
    exact ⟨hl, hr, hm⟩
  · rintro ⟨hl, hr, hm⟩
    exact ⟨hm, hl, hr⟩

def compareReports (xs ys : List (Nat × α)) (lo hi : Nat) : Option Nat :=
  scan (readHeader xs) (readHeader ys) (observedSlots xs ys lo hi)

theorem compare_none (xs ys : List (Nat × α)) (lo hi : Nat) :
    compareReports xs ys lo hi = none ↔
    ∀ s, lo ≤ s → s ≤ hi → readHeader xs s = readHeader ys s :=
  agreement_iff (observedSlots_cover xs ys lo hi)

theorem compare_first (xs ys : List (Nat × α)) (lo hi slot : Nat) :
    compareReports xs ys lo hi = some slot ↔
    lo ≤ slot ∧ slot ≤ hi ∧ readHeader xs slot ≠ readHeader ys slot ∧
    ∀ s, lo ≤ s → s < slot → readHeader xs s = readHeader ys s :=
  first_disagreement_iff (observedSlots_cover xs ys lo hi) (observedSlots_ordered xs ys lo hi)

example : compareReports [(348, 1), (349, 2), (351, 3)] [(348, 1), (349, 2), (351, 3)]
    348 351 = none := by decide
example : compareReports [(348, 1), (349, 2), (351, 3)] [(348, 1), (350, 2), (351, 3)]
    348 351 = some 349 := by decide

/-- Sum the interior gaps on each observed parent link. -/
def gaps (parent : Nat) : List Nat → Nat
  | [] => 0
  | child :: more => (child - parent - 1) + gaps child more

def lastSlot (parent : Nat) : List Nat → Nat
  | [] => parent
  | child :: more => lastSlot child more

theorem span_eq (parent : Nat) (children : List Nat)
    (ordered : (parent :: children).Pairwise (· < ·)) :
    lastSlot parent children = parent + children.length + gaps parent children := by
  induction children generalizing parent with
  | nil => simp [lastSlot, gaps]
  | cons c cs ih =>
    obtain ⟨lt, ord⟩ := List.pairwise_cons.mp ordered
    have hp : parent < c := lt c List.mem_cons_self
    simp only [lastSlot, gaps, List.length_cons, ih c ord]
    omega

theorem skipped_count (parent : Nat) (children : List Nat)
    (ordered : (parent :: children).Pairwise (· < ·)) :
    gaps parent children = lastSlot parent children - parent - children.length := by
  rw [span_eq parent children ordered]
  omega

example : gaps 348 [349, 351] = 1 := by decide

#print axioms scan_symm
#print axioms agreement_iff
#print axioms first_disagreement_iff
#print axioms compare_none
#print axioms compare_first
#print axioms skipped_count

end HistoryOverlap
