/-
Safety, continued: the moves that change more than one task (posting, waiting on the fly with raised
ranks, taking resources), then `step_inv` for every move and `reachable_inv` for every reachable state.
-/
import Kernel.Proofs.Safety

namespace Kernel

theorem localStep_ok {s s' : State} {c : Cmd} {i : Nat} (h : localStep s c i = .ok s') :
    ∃ t, s.tasks[i]? = some t ∧ c.check s t = none ∧ s' = s.upd i (c.eff t s.now) c.drops := by
  unfold localStep at h
  split at h
  · cases h
  · next t ht =>
    split at h
    · cases h
    · next hc =>
      cases h
      exact ⟨t, ht, hc, rfl⟩

/-- A new task at the end keeps everything. -/
theorem inv_push {s : State} {n : Task} (hs : Inv s)
    (hdeps : ∀ d ∈ n.deps, d.on < s.tasks.length ∧ (d.blocking = true → s.rankOf d.on < n.rank))
    (hst : n.status = .todo) (hown : n.owner = none) (hm : n.merged = false) (hcap : n.attempts ≤ n.cap)
    (hw : n.wants = []) : Inv { s with tasks := s.tasks ++ [n] } := by
  have hold : ∀ j, j < s.tasks.length → (s.tasks ++ [n])[j]? = s.tasks[j]? :=
    fun j hj => List.getElem?_append_left hj
  have hrk : ∀ j, j < s.tasks.length → State.rankOf { s with tasks := s.tasks ++ [n] } j = s.rankOf j := by
    intro j hj
    unfold State.rankOf
    simp only
    rw [hold j hj]
  have hmet : ∀ d : Dep, d.on < s.tasks.length → State.met { s with tasks := s.tasks ++ [n] } d = s.met d := by
    intro d hd
    unfold State.met State.statusOf
    simp only
    rw [hold d.on hd]
  have hdm : ∀ u : Task, (∀ d ∈ u.deps, d.on < s.tasks.length) →
      State.depsMet { s with tasks := s.tasks ++ [n] } u = s.depsMet u := by
    intro u hu
    unfold State.depsMet
    rw [Bool.eq_iff_iff, List.all_eq_true, List.all_eq_true]
    exact ⟨fun h d hd => by rw [← hmet d (hu d hd)]; exact h d hd,
           fun h d hd => by rw [hmet d (hu d hd)]; exact h d hd⟩
  constructor
  · intro j u hu d hd
    simp only [List.length_append, List.length_singleton]
    rw [getElem?_push] at hu
    split at hu
    · obtain ⟨h1, h2⟩ := hs.deps j u hu d hd
      exact ⟨by omega, fun hb => by rw [hrk _ h1]; exact h2 hb⟩
    · split at hu
      · cases hu
        obtain ⟨h1, h2⟩ := hdeps d hd
        exact ⟨by omega, fun hb => by rw [hrk _ h1]; exact h2 hb⟩
      · cases hu
  · intro j u hu
    rw [getElem?_push] at hu
    split at hu
    · exact hs.owned j u hu
    · split at hu
      · cases hu; simp [hown, hst, held]
      · cases hu
  · intro j u hu hr
    rw [getElem?_push] at hu
    split at hu
    · rw [hdm u (fun d hd => (hs.deps j u hu d hd).1)]
      exact hs.ready j u hu hr
    · split at hu
      · cases hu; rw [hst] at hr; simp at hr
      · cases hu
  · intro j u hu hmg
    rw [getElem?_push] at hu
    split at hu
    · exact hs.merged j u hu hmg
    · split at hu
      · cases hu; rw [hm] at hmg; cases hmg
      · cases hu
  · intro j u hu
    rw [getElem?_push] at hu
    split at hu
    · exact hs.cap j u hu
    · split at hu
      · cases hu; exact hcap
      · cases hu
  · intro l hl
    obtain ⟨u, hu, hr⟩ := hs.lockRun l hl
    exact ⟨u, by show (s.tasks ++ [n])[l.task]? = some u; rw [hold _ (lt_of_some hu)]; exact hu, hr⟩
  · exact hs.lockOk
  · intro j u hu hwu
    rw [getElem?_push] at hu
    split at hu
    · exact hs.wants j u hu hwu
    · split at hu
      · cases hu; exact absurd hw hwu
      · cases hu

theorem bump_some {s : State} {S : List Nat} {b k : Nat} {ub : Task}
    (h : (s.bump S b).tasks[k]? = some ub) :
    ∃ u, s.tasks[k]? = some u ∧ ub.deps = u.deps ∧ ub.status = u.status ∧ ub.owner = u.owner ∧
      ub.merged = u.merged ∧ ub.attempts = u.attempts ∧ ub.cap = u.cap ∧ ub.wants = u.wants ∧
      ub.artifacts = u.artifacts ∧ (ub.rank = if k ∈ S then u.rank + b else u.rank) := by
  rw [getElem?_bump] at h
  cases hk : s.tasks[k]? with
  | none => rw [hk] at h; cases h
  | some u =>
    rw [hk] at h
    simp only [Option.map_some, Option.some.injEq] at h
    subst h
    refine ⟨u, rfl, ?_⟩
    by_cases hS : k ∈ S <;> simp [hS]

/-- Raising the ranks of a set closed upward (nothing outside waits for something inside) keeps
everything. -/
theorem inv_bump {s : State} {S : List Nat} {b : Nat} (hs : Inv s) (hc : s.closedUp S = true) :
    Inv (s.bump S b) := by
  have hdm : ∀ u, (s.bump S b).depsMet u = s.depsMet u := depsMet_bump s S b
  constructor
  · intro k ub hub d hd
    obtain ⟨u, hu, hdp, -, -, -, -, -, -, -, hr⟩ := bump_some hub
    rw [hdp] at hd
    obtain ⟨hlt, hrk⟩ := hs.deps k u hu d hd
    refine ⟨by rw [length_bump]; exact hlt, fun hb => ?_⟩
    obtain ⟨v, hv⟩ : ∃ v, s.tasks[d.on]? = some v := ⟨_, List.getElem?_eq_getElem hlt⟩
    rw [rankOf_bump hv, hr]
    have := hrk hb
    by_cases hS : d.on ∈ S
    · have hkS : k ∈ S := closedUp_spec hc k u hu d hd hb hS
      simp [hS, hkS]
      omega
    · have hS' : S.contains d.on = false := by simpa using hS
      rw [hS']
      simp only [Bool.false_eq_true, ↓reduceIte]
      split <;> omega
  · intro k ub hub
    obtain ⟨u, hu, -, hst, hown, -⟩ := bump_some hub
    rw [hst, hown]
    exact hs.owned k u hu
  · intro k ub hub hr
    obtain ⟨u, hu, hdp, hst, -⟩ := bump_some hub
    rw [hdm]
    unfold State.depsMet
    rw [hdp]
    rw [hst] at hr
    exact hs.ready k u hu hr
  · intro k ub hub hm
    obtain ⟨u, hu, -, hst, -, hmg, -⟩ := bump_some hub
    rw [hst]
    rw [hmg] at hm
    exact hs.merged k u hu hm
  · intro k ub hub
    obtain ⟨u, hu, -, -, -, -, ha, hcp, -⟩ := bump_some hub
    rw [ha, hcp]
    exact hs.cap k u hu
  · intro l hl
    obtain ⟨u, hu, hr⟩ := hs.lockRun l hl
    refine ⟨if l.task ∈ S then { u with rank := u.rank + b } else u, ?_, ?_⟩
    · rw [getElem?_bump, hu]
      by_cases hS : l.task ∈ S <;> simp [hS]
    · by_cases hS : l.task ∈ S <;> simp [hS, hr]
  · exact hs.lockOk
  · intro k ub hub hw
    obtain ⟨u, hu, -, hst, -, -, -, -, hwu, -⟩ := bump_some hub
    rw [hwu] at hw
    rw [hst]
    exact hs.wants k u hu hw

theorem inv_addWait {s s' : State} {i : Nat} {t0 t : Task} {d : Dep} {st : Status} {dr : Bool}
    (hs : Inv s) (h0 : s.tasks[i]? = some t0)
    (hdeps : t.deps = t0.deps) (hrank : t.rank = t0.rank) (hnd : t0.status ≠ .done)
    (hst1 : st ≠ .running) (hst2 : st ≠ .done)
    (hart : t.artifacts = t0.artifacts) (hmg : t.merged = t0.merged)
    (hown : t.owner.isSome = held st) (hcap : t.attempts = t0.attempts ∧ t.cap = t0.cap)
    (hlocks : dr = true ∨ s.holds i = false) (hw : t.wants = [])
    (h : s.addWait i t d st dr = .ok s') : Inv s' := by
  have hm0 : t0.merged = false := merged_false hs h0 hnd
  have hcap0 := hs.cap i t0 h0
  unfold State.addWait at h
  obtain ⟨hex, h⟩ := ite_err h
  have hlt : d.on < s.tasks.length := by omega
  rcases ite_ok h with ⟨hsoft, h⟩ | ⟨hblk, h⟩
  · cases h
    refine inv_upd hs h0 hrank ?_ ⟨fun h => absurd h hnd, fun n h => by simp only; rw [hart]; exact h,
      fun h => by simp only; rw [hmg]; exact h⟩ hown ?_ ?_ ?_ ?_ ?_
    · intro x hx
      rcases List.mem_cons.mp hx with hx | hx
      · subst hx
        exact ⟨hlt, fun hb => by rw [hsoft] at hb; cases hb⟩
      · rw [hdeps] at hx
        have := hs.deps i t0 h0 x hx
        simp only
        rw [hrank]
        exact this
    · intro h; rcases h with h | h <;> simp only at h <;> contradiction
    · intro h; simp only at h; rw [hmg, hm0] at h; cases h
    · simp only; rw [hcap.1, hcap.2]; exact hcap0
    · intro hd hh; rcases hlocks with hl | hl
      · rw [hl] at hd; cases hd
      · rw [hl] at hh; cases hh
    · intro h; simp only at h; exact absurd hw h
  · simp only at h
    obtain ⟨hnin, h⟩ := ite_err h
    obtain ⟨hcl, h⟩ := ite_err h
    cases h
    have hcl : s.closedUp (s.above i) = true := by simpa using hcl
    have hb := inv_bump (b := s.rankOf d.on + 1 - t.rank) hs hcl
    have hiS : i ∈ s.above i := mem_above_self s i
    have h0b : (s.bump (s.above i) (s.rankOf d.on + 1 - t.rank)).tasks[i]? =
        some { t0 with rank := t0.rank + (s.rankOf d.on + 1 - t.rank) } := by
      rw [getElem?_bump, h0]
      simp [hiS]
    refine inv_upd hb h0b (by simp only; rw [hrank]) ?_ ⟨fun h => absurd h hnd,
      fun n h => by simp only at h ⊢; rw [hart]; exact h, fun h => by simp only at h ⊢; rw [hmg]; exact h⟩
      hown ?_ ?_ ?_ ?_ ?_
    · intro x hx
      rcases List.mem_cons.mp hx with hx | hx
      · subst hx
        refine ⟨by rw [length_bump]; exact hlt, fun _ => ?_⟩
        obtain ⟨v, hv⟩ : ∃ v, s.tasks[x.on]? = some v := ⟨_, List.getElem?_eq_getElem hlt⟩
        rw [rankOf_bump hv]
        have hnin' : (s.above i).contains x.on = false := by simpa using hnin
        rw [hnin']
        simp only [Bool.false_eq_true, ↓reduceIte]
        omega
      · rw [hdeps] at hx
        have := hb.deps i _ h0b x hx
        simp only at this ⊢
        rw [hrank] at this ⊢
        exact this
    · intro h; rcases h with h | h <;> simp only at h <;> contradiction
    · intro h; simp only at h; rw [hmg, hm0] at h; cases h
    · simp only; rw [hcap.1, hcap.2]; exact hcap0
    · intro hd hh; rcases hlocks with hl | hl
      · rw [hl] at hd; cases hd
      · have : (s.bump (s.above i) (s.rankOf d.on + 1 - t.rank)).holds i = s.holds i := rfl
        rw [this, hl] at hh; cases hh
    · intro h; simp only at h; exact absurd hw h

theorem pairwise_same_task (rs : List Res) (i : Nat) :
    (rs.map fun r => (⟨r, i⟩ : Lock)).Pairwise fun a b => clash a b = false := by
  induction rs with
  | nil => simp
  | cons r rs ih =>
    simp only [List.map_cons, List.pairwise_cons]
    refine ⟨fun b hb => ?_, ih⟩
    obtain ⟨r', _, rfl⟩ := List.mem_map.mp hb
    simp [clash]

/-- Taking resources that clash with nothing held keeps everything. -/
theorem inv_grant {s : State} {i : Nat} {t : Task} {rs : List Res} (hs : Inv s) (ht : s.tasks[i]? = some t)
    (hr : t.status = .running) (hw : t.wants = []) (hh : s.holds i = false)
    (hfree : ∀ r ∈ rs, ∀ l ∈ s.locks, l.task ≠ i → clashRes r l.res = false) :
    Inv { s with locks := rs.map (fun r => ⟨r, i⟩) ++ s.locks } := by
  have hheld : ∀ l ∈ s.locks, l.task ≠ i := by
    intro l hl he
    unfold State.holds at hh
    rw [List.any_eq_false] at hh
    exact hh l hl (by simp [he])
  constructor
  · exact hs.deps
  · exact hs.owned
  · exact hs.ready
  · exact hs.merged
  · exact hs.cap
  · intro l hl
    rcases List.mem_append.mp hl with hl | hl
    · obtain ⟨r, _, rfl⟩ := List.mem_map.mp hl
      exact ⟨t, ht, hr⟩
    · exact hs.lockRun l hl
  · refine List.pairwise_append.mpr ⟨pairwise_same_task rs i, hs.lockOk, ?_⟩
    intro a ha b hb
    obtain ⟨r, hr, rfl⟩ := List.mem_map.mp ha
    have hbi := hheld b hb
    have := hfree r hr b hb hbi
    simp [clash, this]
  · intro j u hu hwu
    obtain ⟨hru, hhj⟩ := hs.wants j u hu hwu
    refine ⟨hru, ?_⟩
    have hji : j ≠ i := by
      intro he
      rw [he, ht] at hu
      cases hu
      exact hwu hw
    unfold State.holds at *
    rw [List.any_eq_false] at *
    intro l hl
    rcases List.mem_append.mp hl with hl | hl
    · obtain ⟨r, _, rfl⟩ := List.mem_map.mp hl
      simp [Ne.symm hji]
    · exact hhj l hl

theorem holds_filter_le {s : State} {p : Lock → Bool} {j : Nat} (h : s.holds j = false) :
    State.holds { s with locks := s.locks.filter p } j = false := by
  unfold State.holds at *
  rw [List.any_eq_false] at *
  intro l hl
  exact h l (List.mem_filter.mp hl).1

theorem wants_nil {s : State} {i : Nat} {t : Task} (hs : Inv s) (ht : s.tasks[i]? = some t)
    (h : t.status ≠ .running) : t.wants = [] := by
  cases hw : t.wants with
  | nil => rfl
  | cons _ _ => exact absurd (hs.wants i t ht (by simp [hw])).1 h

/-- Every accepted move keeps the invariant. -/
theorem step_inv {s s' : State} {c : Cmd} (hs : Inv s) (h : step s c = .ok s') : Inv s' := by
  cases c with
  | post a deps cap =>
    simp only [step] at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨hd, h⟩ := ite_err h
    cases h
    have hd : ∀ d ∈ deps, d.on < s.tasks.length := by simpa using hd
    exact inv_push hs (fun d hd' => ⟨hd d hd', fun hb => topRank_gt s deps d hd' hb⟩) rfl rfl rfl
      (Nat.zero_le _) rfl
  | addDep a i d =>
    simp only [step] at h
    split at h
    · cases h
    · next t ht =>
      have hown := hs.owned i t ht
      rcases ite_ok h with ⟨h1, h⟩ | ⟨h1, h⟩
      · have hnr : t.status ≠ .running := by rw [h1]; decide
        exact inv_addWait (st := .todo) hs ht rfl rfl (by rw [h1]; decide) (by decide) (by decide) rfl rfl
          (by rw [hown, h1]) ⟨rfl, rfl⟩ (.inr (not_holds hs ht hnr)) (wants_nil hs ht hnr) h
      · rcases ite_ok h with ⟨h2, h⟩ | ⟨h2, h⟩
        · obtain ⟨_, h⟩ := ite_err h
          have hnr : t.status ≠ .running := by rcases h2 with h2 | h2 <;> rw [h2] <;> decide
          have hnd : t.status ≠ .done := by rcases h2 with h2 | h2 <;> rw [h2] <;> decide
          exact inv_addWait hs ht rfl rfl hnd hnr hnd rfl rfl hown ⟨rfl, rfl⟩
            (.inr (not_holds hs ht hnr)) (wants_nil hs ht hnr) h
        · cases h
  | await a i e d =>
    simp only [step] at h
    split at h
    · cases h
    · next t ht =>
      obtain ⟨h1, h⟩ := ite_err h
      obtain ⟨h2, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      have h1 : t.status = .running := Classical.not_not.mp h1
      have h2 : t.owner = some a := Classical.not_not.mp h2
      exact inv_addWait (t := { t with wants := [] }) (st := .blocked) hs ht rfl rfl (by rw [h1]; decide)
        (by decide) (by decide) rfl rfl (by simp [h2, held]) ⟨rfl, rfl⟩ (.inl rfl) rfl h
  | acquire a i e rs =>
    simp only [step] at h
    split at h
    · cases h
    · next t ht =>
      obtain ⟨h1, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨h5, h⟩ := ite_err h
      have h1 : t.status = .running := Classical.not_not.mp h1
      have h5 : s.holds i = false := by simpa using h5
      rcases ite_ok h with ⟨_, h⟩ | ⟨h6, h⟩
      · cases h
        refine inv_upd hs ht rfl (hs.deps i t ht) ⟨fun h => h, fun _ h => h, id⟩ (hs.owned i t ht)
          (fun hr => hs.ready i t ht hr) (hs.merged i t ht) (hs.cap i t ht) (fun _ _ => h1) ?_
        intro _
        exact ⟨h1, .inr h5⟩
      · cases h
        have hs1 : Inv (s.upd i { t with wants := [] } false) :=
          inv_upd hs ht rfl (hs.deps i t ht) ⟨fun h => h, fun _ h => h, id⟩ (hs.owned i t ht)
            (fun hr => hs.ready i t ht hr) (hs.merged i t ht) (hs.cap i t ht) (fun _ _ => h1)
            (fun hw => absurd rfl hw)
        have h6 : ∀ r ∈ rs, ∀ l ∈ s.locks, l.task ≠ i → clashRes r l.res = false := by
          intro r hr l hl hli
          have h6 : s.busy i rs = false := by simpa using h6
          unfold State.busy at h6
          rw [List.any_eq_false] at h6
          have := h6 r hr
          simp only [Bool.not_eq_true, List.any_eq_false] at this
          have := this l hl
          simpa [hli] using this
        exact inv_grant hs1 (getElem?_upd_self ht) h1 rfl (by rw [holds_upd_keep]; exact h5) h6
  | unlock a i e key =>
    simp only [step] at h
    split at h
    · cases h
    · next t ht =>
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      cases h
      constructor
      · exact hs.deps
      · exact hs.owned
      · exact hs.ready
      · exact hs.merged
      · exact hs.cap
      · intro l hl; exact hs.lockRun l (List.mem_filter.mp hl).1
      · exact List.Pairwise.sublist List.filter_sublist hs.lockOk
      · intro j u hu hw
        obtain ⟨hr, hh⟩ := hs.wants j u hu hw
        exact ⟨hr, holds_filter_le hh⟩
  | tick n =>
    simp only [step] at h
    cases h
    exact ⟨hs.deps, hs.owned, hs.ready, hs.merged, hs.cap, hs.lockRun, hs.lockOk, hs.wants⟩
  | labInit c =>
    simp only [step] at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    cases h
    exact ⟨hs.deps, hs.owned, hs.ready, hs.merged, hs.cap, hs.lockRun, hs.lockOk, hs.wants⟩
  | labBranchOpen gen branchId provider cost =>
    simp only [step] at h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      cases h
      exact ⟨hs.deps, hs.owned, hs.ready, hs.merged, hs.cap, hs.lockRun, hs.lockOk, hs.wants⟩
  | labCheckTarget origin method now =>
    simp only [step] at h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      cases h
      exact ⟨hs.deps, hs.owned, hs.ready, hs.merged, hs.cap, hs.lockRun, hs.lockOk, hs.wants⟩
  | labRecordEvidence evidId branchId ok evalDigest =>
    simp only [step] at h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      cases h
      exact ⟨hs.deps, hs.owned, hs.ready, hs.merged, hs.cap, hs.lockRun, hs.lockOk, hs.wants⟩
  | labRecordRefute refId evidId originProv refuterProv passed =>
    simp only [step] at h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      split at h
      · cases h
      · split at h
        · cases h
        · obtain ⟨_, h⟩ := ite_err h
          obtain ⟨_, h⟩ := ite_err h
          cases h
          exact ⟨hs.deps, hs.owned, hs.ready, hs.merged, hs.cap, hs.lockRun, hs.lockOk, hs.wants⟩
  | labPromoteFinding findId evidId refId =>
    simp only [step] at h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      split at h
      · cases h
      · obtain ⟨_, h⟩ := ite_err h
        split at h
        · cases h
        · obtain ⟨_, h⟩ := ite_err h
          obtain ⟨_, h⟩ := ite_err h
          cases h
          exact ⟨hs.deps, hs.owned, hs.ready, hs.merged, hs.cap, hs.lockRun, hs.lockOk, hs.wants⟩
  | claim | handoff | release | start | resume | publish | finish | renew | retry | cancel | expire | merge =>
    simp only [step, Cmd.target] at h
    obtain ⟨t, ht, hc, rfl⟩ := localStep_ok h
    exact inv_local hs ht hc

/-! ### Every state the running kernel can reach -/

theorem inv_init : Inv ({} : State) := by
  constructor <;> simp

theorem exec_inv {s : State} (hs : Inv s) (c : Cmd) : Inv (exec s c) := by
  unfold exec
  split
  · next s' h => exact step_inv hs h
  · exact hs

/-- The states the kernel can be in: the empty one, and whatever commands make of it (refused
commands leave the state as it was). -/
inductive Reachable : State → Prop
  | init : Reachable {}
  | next {s : State} (c : Cmd) : Reachable s → Reachable (exec s c)

/-- Safety: every reachable state satisfies the invariant. -/
theorem reachable_inv {s : State} (h : Reachable s) : Inv s := by
  induction h with
  | init => exact inv_init
  | next c _ ih => exact exec_inv ih c

end Kernel
