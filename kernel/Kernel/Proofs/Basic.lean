/-
Small facts the proofs share: reading a state after one task changed, after ranks were raised,
after a task was added; and pulling the conditions out of a passed check.
-/
import Kernel.Model

namespace Kernel

theorem ite_none {p : Prop} [Decidable p] {x : Err} {r : Option Err}
    (h : (if p then some x else r) = none) : ¬p ∧ r = none := by
  by_cases hp : p
  · simp only [hp, ↓reduceIte] at h
    cases h
  · simp only [hp, ↓reduceIte] at h
    exact ⟨hp, h⟩

theorem ite_err {p : Prop} [Decidable p] {e : Err} {r : Except Err State} {s' : State}
    (h : (if p then Except.error e else r) = .ok s') : ¬p ∧ r = .ok s' := by
  by_cases hp : p
  · simp only [hp, ↓reduceIte] at h
    cases h
  · simp only [hp, ↓reduceIte] at h
    exact ⟨hp, h⟩

theorem ite_ok {p : Prop} [Decidable p] {a b : Except Err State} {s' : State}
    (h : (if p then a else b) = .ok s') : (p ∧ a = .ok s') ∨ (¬p ∧ b = .ok s') := by
  by_cases hp : p
  · simp only [hp, ↓reduceIte] at h
    exact .inl ⟨hp, h⟩
  · simp only [hp, ↓reduceIte] at h
    exact .inr ⟨hp, h⟩

theorem lt_of_some {l : List Task} {i : Nat} {t : Task} (h : l[i]? = some t) : i < l.length :=
  (List.getElem?_eq_some_iff.mp h).1

theorem held_iff (st : Status) : held st = true ↔ (st = .claimed ∨ st = .running ∨ st = .blocked) := by
  cases st <;> simp [held]

/-! ### One task changed -/

theorem getElem?_upd {s : State} {i j : Nat} {t0 t : Task} {d : Bool} (h0 : s.tasks[i]? = some t0) :
    (s.upd i t d).tasks[j]? = if j = i then some t else s.tasks[j]? := by
  have hi := lt_of_some h0
  unfold State.upd
  simp only
  rw [List.getElem?_set]
  by_cases hj : j = i
  · subst hj; simp [hi]
  · simp [hj, Ne.symm hj]

theorem length_upd (s : State) (i : Nat) (t : Task) (d : Bool) :
    (s.upd i t d).tasks.length = s.tasks.length := by
  simp [State.upd]

theorem mem_upd_locks {s : State} {i : Nat} {t : Task} {d : Bool} {l : Lock}
    (h : l ∈ (s.upd i t d).locks) : l ∈ s.locks ∧ (d = true → l.task ≠ i) := by
  unfold State.upd at h
  cases d with
  | false => exact ⟨h, by simp⟩
  | true =>
    simp only [↓reduceIte, List.mem_filter, bne_iff_ne, ne_eq] at h
    exact ⟨h.1, fun _ => h.2⟩

theorem holds_upd_le {s : State} {i j : Nat} {t : Task} {d : Bool} (h : s.holds j = false) :
    (s.upd i t d).holds j = false := by
  unfold State.holds at *
  rw [List.any_eq_false] at *
  intro l hl
  exact h l (mem_upd_locks hl).1

theorem holds_upd_drop (s : State) (i : Nat) (t : Task) : (s.upd i t true).holds i = false := by
  unfold State.holds
  rw [List.any_eq_false]
  intro l hl
  have := (mem_upd_locks hl).2 rfl
  simpa using this

theorem holds_upd_keep (s : State) (i j : Nat) (t : Task) : (s.upd i t false).holds j = s.holds j := by
  simp [State.upd, State.holds]

theorem rankOf_upd {s : State} {i j : Nat} {t0 t : Task} {d : Bool} (h0 : s.tasks[i]? = some t0)
    (hr : t.rank = t0.rank) : (s.upd i t d).rankOf j = s.rankOf j := by
  unfold State.rankOf
  rw [getElem?_upd h0]
  by_cases hj : j = i
  · subst hj; simp [h0, hr]
  · simp [hj]

/-- A change to a task that never takes back what others may be waiting for. -/
def Mono (t0 t : Task) : Prop :=
  (t0.status = .done → t.status = .done) ∧
  (∀ n, t0.artifacts.contains n = true → t.artifacts.contains n = true) ∧
  (t0.merged = true → t.merged = true)

theorem met_upd_ne {s : State} {i : Nat} {t0 t : Task} {d : Bool} (h0 : s.tasks[i]? = some t0)
    {dp : Dep} (hne : dp.on ≠ i) : (s.upd i t d).met dp = s.met dp := by
  unfold State.met State.statusOf
  rw [getElem?_upd h0]
  simp [hne]

theorem met_upd_mono {s : State} {i : Nat} {t0 t : Task} {d : Bool} (h0 : s.tasks[i]? = some t0)
    (hm : Mono t0 t) {dp : Dep} (h : s.met dp = true) : (s.upd i t d).met dp = true := by
  by_cases hne : dp.on = i
  · obtain ⟨hd, ha, hmg⟩ := hm
    unfold State.met State.statusOf at *
    rw [getElem?_upd h0]
    rw [hne, h0] at h
    simp only [hne, ↓reduceIte]
    cases hk : dp.kind with
    | hard =>
      rw [hk] at h
      simp at h
      simp [hd h]
    | artifact n =>
      rw [hk] at h
      simp at h
      have := ha n (by simpa using h)
      simpa using this
    | merge =>
      rw [hk] at h
      simp at h
      simp [hmg h]
    | soft => rfl
  · rw [met_upd_ne h0 hne]
    exact h

theorem depsMet_upd_mono {s : State} {i : Nat} {t0 t : Task} {d : Bool} (h0 : s.tasks[i]? = some t0)
    (hm : Mono t0 t) {u : Task} (h : s.depsMet u = true) : (s.upd i t d).depsMet u = true := by
  unfold State.depsMet at *
  rw [List.all_eq_true] at *
  intro dp hdp
  exact met_upd_mono h0 hm (h dp hdp)

/-! ### Ranks raised -/

theorem getElem?_bump (s : State) (S : List Nat) (b k : Nat) :
    (s.bump S b).tasks[k]? = s.tasks[k]?.map (fun u => if S.contains k then { u with rank := u.rank + b } else u) := by
  simp [State.bump, List.getElem?_mapIdx]

theorem length_bump (s : State) (S : List Nat) (b : Nat) : (s.bump S b).tasks.length = s.tasks.length := by
  simp [State.bump]

theorem met_bump (s : State) (S : List Nat) (b : Nat) (dp : Dep) : (s.bump S b).met dp = s.met dp := by
  unfold State.met State.statusOf
  rw [getElem?_bump]
  cases h : s.tasks[dp.on]? with
  | none => simp
  | some u => cases dp.kind <;> by_cases hs : dp.on ∈ S <;> simp [hs]

theorem depsMet_bump (s : State) (S : List Nat) (b : Nat) (u : Task) :
    (s.bump S b).depsMet u = s.depsMet u := by
  unfold State.depsMet
  have : (s.bump S b).met = s.met := funext (met_bump s S b)
  rw [this]

theorem rankOf_bump {s : State} {S : List Nat} {b k : Nat} {u : Task} (h : s.tasks[k]? = some u) :
    (s.bump S b).rankOf k = if S.contains k then s.rankOf k + b else s.rankOf k := by
  unfold State.rankOf
  rw [getElem?_bump, h]
  by_cases hs : k ∈ S <;> simp [hs]

/-! ### A task added at the end -/

theorem getElem?_push {l : List Task} {n : Task} {j : Nat} :
    (l ++ [n])[j]? = if j < l.length then l[j]? else if j = l.length then some n else none := by
  by_cases h : j < l.length
  · simp only [h, ↓reduceIte]
    rw [List.getElem?_append_left h]
  · simp only [h, ↓reduceIte]
    rw [List.getElem?_append_right (Nat.le_of_not_lt h)]
    by_cases h2 : j = l.length
    · subst h2
      simp
    · simp only [h2, ↓reduceIte]
      have : j - l.length ≠ 0 := by omega
      cases hk : j - l.length with
      | zero => exact absurd hk this
      | succ k => simp

theorem topRank_gt (s : State) (ds : List Dep) :
    ∀ d ∈ ds, d.blocking = true → s.rankOf d.on < s.topRank ds := by
  induction ds with
  | nil => intro d hd; cases hd
  | cons d0 ds ih =>
    intro d hd hb
    unfold State.topRank
    rcases List.mem_cons.mp hd with h | h
    · subst h
      simp only [hb, ↓reduceIte]
      omega
    · have := ih d h hb
      split <;> omega

end Kernel

namespace Kernel

theorem getElem?_upd_self {s : State} {i : Nat} {t0 t : Task} {d : Bool} (h0 : s.tasks[i]? = some t0) :
    (s.upd i t d).tasks[i]? = some t := by
  rw [getElem?_upd h0]
  simp

theorem getElem?_upd_ne {s : State} {i j : Nat} {t0 t : Task} {d : Bool} (h0 : s.tasks[i]? = some t0)
    (hj : j ≠ i) : (s.upd i t d).tasks[j]? = s.tasks[j]? := by
  rw [getElem?_upd h0]
  simp [hj]

theorem ite_none' {p : Prop} [Decidable p] {r : Option Err}
    (h : (if p then none else r) = none) : p ∨ r = none := by
  by_cases hp : p
  · exact .inl hp
  · simp only [hp, ↓reduceIte] at h
    exact .inr h

theorem rankOf_some {s : State} {i : Nat} {t : Task} (h : s.tasks[i]? = some t) : s.rankOf i = t.rank := by
  simp [State.rankOf, h]

theorem mem_grow {s : State} {S : List Nat} {x : Nat} (h : x ∈ S) : x ∈ s.grow S := by
  unfold State.grow
  exact List.mem_append_left _ h

theorem mem_growN {s : State} : ∀ (n : Nat) {S : List Nat} {x : Nat}, x ∈ S → x ∈ s.growN n S
  | 0, _, _, h => h
  | n + 1, _, _, h => mem_growN n (mem_grow h)

theorem mem_above_self (s : State) (i : Nat) : i ∈ s.above i := by
  unfold State.above
  exact mem_growN _ (List.mem_singleton.mpr rfl)

theorem closedUp_spec {s : State} {S : List Nat} (h : s.closedUp S = true) :
    ∀ (k : Nat) (u : Task), s.tasks[k]? = some u → ∀ d ∈ u.deps, d.blocking = true → d.on ∈ S → k ∈ S := by
  intro k u hu d hd hb hin
  unfold State.closedUp at h
  rw [List.all_eq_true] at h
  have hk := h k (List.mem_range.mpr (lt_of_some hu))
  rw [hu] at hk
  simp only at hk
  rw [List.all_eq_true] at hk
  have := hk d hd
  simp [hb, hin] at this
  exact this

end Kernel
