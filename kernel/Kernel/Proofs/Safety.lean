/-
Safety: what holds in every state the kernel can reach, whatever commands arrive in whatever order.

  `Inv` (below) is the list. Every accepted move keeps it (`step_inv`), the empty state has it, so every
  reachable state has it (`reachable_inv`).
-/
import Kernel.Proofs.Basic

namespace Kernel

/-- What always holds. -/
structure Inv (s : State) : Prop where
  /-- every dependency names a task that exists, and a blocking one a task of smaller rank -/
  deps : ∀ (i : Nat) (t : Task), s.tasks[i]? = some t → ∀ d ∈ t.deps,
    d.on < s.tasks.length ∧ (d.blocking = true → s.rankOf d.on < t.rank)
  /-- a task has a holder exactly while claimed, running or blocked -/
  owned : ∀ (i : Nat) (t : Task), s.tasks[i]? = some t → t.owner.isSome = held t.status
  /-- running and done tasks have everything they wait for -/
  ready : ∀ (i : Nat) (t : Task), s.tasks[i]? = some t →
    (t.status = .running ∨ t.status = .done) → s.depsMet t = true
  /-- only done work is merged -/
  merged : ∀ (i : Nat) (t : Task), s.tasks[i]? = some t → t.merged = true → t.status = .done
  /-- never claimed more often than allowed -/
  cap : ∀ (i : Nat) (t : Task), s.tasks[i]? = some t → t.attempts ≤ t.cap
  /-- only running tasks hold resources -/
  lockRun : ∀ l ∈ s.locks, ∃ t, s.tasks[l.task]? = some t ∧ t.status = .running
  /-- no two held resources clash -/
  lockOk : s.locks.Pairwise fun a b => clash a b = false
  /-- a task waiting for resources is running and holds none -/
  wants : ∀ (i : Nat) (t : Task), s.tasks[i]? = some t → t.wants ≠ [] →
    t.status = .running ∧ s.holds i = false

theorem holds_running {s : State} {i : Nat} {t : Task} (hs : Inv s) (ht : s.tasks[i]? = some t)
    (h : s.holds i = true) : t.status = .running := by
  unfold State.holds at h
  rw [List.any_eq_true] at h
  obtain ⟨l, hl, hli⟩ := h
  obtain ⟨u, hu, hur⟩ := hs.lockRun l hl
  have : l.task = i := by simpa using hli
  rw [this, ht] at hu
  cases hu
  exact hur

theorem not_holds {s : State} {i : Nat} {t : Task} (hs : Inv s) (ht : s.tasks[i]? = some t)
    (h : t.status ≠ .running) : s.holds i = false := by
  cases hh : s.holds i
  · rfl
  · exact absurd (holds_running hs ht hh) h

theorem merged_false {s : State} {i : Nat} {t : Task} (hs : Inv s) (ht : s.tasks[i]? = some t)
    (h : t.status ≠ .done) : t.merged = false := by
  cases hm : t.merged
  · rfl
  · exact absurd (hs.merged i t ht hm) h

theorem dep_ne_self {s : State} {i : Nat} {t : Task} (hs : Inv s) (ht : s.tasks[i]? = some t)
    {d : Dep} (hd : d ∈ t.deps) (hb : d.blocking = true) : d.on ≠ i := by
  intro he
  have := (hs.deps i t ht d hd).2 hb
  rw [he, rankOf_some ht] at this
  exact Nat.lt_irrefl _ this

/-! ### Changing one task -/

theorem inv_upd {s : State} {i : Nat} {t0 t : Task} {dr : Bool} (hs : Inv s) (h0 : s.tasks[i]? = some t0)
    (hrank : t.rank = t0.rank)
    (hdeps : ∀ d ∈ t.deps, d.on < s.tasks.length ∧ (d.blocking = true → s.rankOf d.on < t.rank))
    (hmono : Mono t0 t)
    (hown : t.owner.isSome = held t.status)
    (hready : (t.status = .running ∨ t.status = .done) → s.depsMet t = true)
    (hmerged : t.merged = true → t.status = .done)
    (hcap : t.attempts ≤ t.cap)
    (hlocks : dr = false → s.holds i = true → t.status = .running)
    (hwants : t.wants ≠ [] → t.status = .running ∧ (dr = true ∨ s.holds i = false)) :
    Inv (s.upd i t dr) := by
  have hrk : ∀ j, (s.upd i t dr).rankOf j = s.rankOf j := fun j => rankOf_upd h0 hrank
  constructor
  · intro j u hu d hd
    rw [length_upd, hrk]
    by_cases hj : j = i
    · rw [hj, getElem?_upd_self h0] at hu
      cases hu
      exact hdeps d hd
    · rw [getElem?_upd_ne h0 hj] at hu
      exact hs.deps j u hu d hd
  · intro j u hu
    by_cases hj : j = i
    · rw [hj, getElem?_upd_self h0] at hu
      cases hu
      exact hown
    · rw [getElem?_upd_ne h0 hj] at hu
      exact hs.owned j u hu
  · intro j u hu hst
    by_cases hj : j = i
    · rw [hj, getElem?_upd_self h0] at hu
      cases hu
      exact depsMet_upd_mono h0 hmono (hready hst)
    · rw [getElem?_upd_ne h0 hj] at hu
      exact depsMet_upd_mono h0 hmono (hs.ready j u hu hst)
  · intro j u hu hm
    by_cases hj : j = i
    · rw [hj, getElem?_upd_self h0] at hu
      cases hu
      exact hmerged hm
    · rw [getElem?_upd_ne h0 hj] at hu
      exact hs.merged j u hu hm
  · intro j u hu
    by_cases hj : j = i
    · rw [hj, getElem?_upd_self h0] at hu
      cases hu
      exact hcap
    · rw [getElem?_upd_ne h0 hj] at hu
      exact hs.cap j u hu
  · intro l hl
    obtain ⟨hl0, hdrop⟩ := mem_upd_locks hl
    obtain ⟨u, hu, hur⟩ := hs.lockRun l hl0
    by_cases hj : l.task = i
    · cases dr with
      | true => exact absurd hj (hdrop rfl)
      | false =>
        have hh : s.holds i = true := by
          unfold State.holds
          rw [List.any_eq_true]
          exact ⟨l, hl0, by simp [hj]⟩
        rw [hj]
        exact ⟨t, getElem?_upd_self h0, hlocks rfl hh⟩
    · rw [getElem?_upd_ne h0 hj]
      exact ⟨u, hu, hur⟩
  · unfold State.upd
    cases dr
    · exact hs.lockOk
    · exact List.Pairwise.sublist List.filter_sublist hs.lockOk
  · intro j u hu hw
    by_cases hj : j = i
    · rw [hj, getElem?_upd_self h0] at hu
      cases hu
      obtain ⟨hr, hd⟩ := hwants hw
      refine ⟨hr, ?_⟩
      rw [hj]
      rcases hd with hd | hd
      · subst hd
        exact holds_upd_drop s i _
      · exact holds_upd_le hd
    · rw [getElem?_upd_ne h0 hj] at hu
      obtain ⟨hr, hh⟩ := hs.wants j u hu hw
      exact ⟨hr, holds_upd_le hh⟩

/-- Moves that keep a task's status, holder and wants (only epoch, lease, artifacts change). -/
theorem inv_upd_same {s : State} {i : Nat} {t0 t : Task} (hs : Inv s) (h0 : s.tasks[i]? = some t0)
    (hrank : t.rank = t0.rank) (hdeps : t.deps = t0.deps) (hst : t.status = t0.status)
    (hown : t.owner.isSome = t0.owner.isSome) (hart : ∀ n, t0.artifacts.contains n = true → t.artifacts.contains n = true)
    (hmg : t.merged = t0.merged) (hcap : t.attempts = t0.attempts ∧ t.cap = t0.cap) (hw : t.wants = t0.wants) :
    Inv (s.upd i t false) := by
  refine inv_upd hs h0 hrank ?_ ⟨fun h => hst ▸ h, hart, fun h => hmg ▸ h⟩ ?_ ?_ ?_ ?_ ?_ ?_
  · intro d hd
    rw [hdeps] at hd
    rw [hrank]
    exact hs.deps i t0 h0 d hd
  · rw [hown, hst]; exact hs.owned i t0 h0
  · intro h
    rw [hst] at h
    have := hs.ready i t0 h0 h
    unfold State.depsMet at *
    rw [hdeps]
    exact this
  · intro h
    rw [hmg] at h
    rw [hst]
    exact hs.merged i t0 h0 h
  · rw [hcap.1, hcap.2]; exact hs.cap i t0 h0
  · intro _ hh
    rw [hst]
    exact holds_running hs h0 hh
  · intro h
    rw [hw] at h
    obtain ⟨hr, hh⟩ := hs.wants i t0 h0 h
    exact ⟨hst ▸ hr, .inr hh⟩

/-- Every one-task move that passes its check keeps the invariant. -/
theorem inv_local {s : State} {c : Cmd} {i : Nat} {t : Task} (hs : Inv s) (ht : s.tasks[i]? = some t)
    (hc : c.check s t = none) : Inv (s.upd i (c.eff t s.now) c.drops) := by
  have hdeps := hs.deps i t ht
  cases c with
  | claim a _ n =>
    simp only [Cmd.check] at hc
    obtain ⟨h1, hc⟩ := ite_none hc
    obtain ⟨h2, -⟩ := ite_none hc
    have h1 : t.status = .todo := Classical.not_not.mp h1
    simp only [Cmd.eff, Cmd.drops]
    refine inv_upd hs ht rfl hdeps ⟨fun h => (by rw [h1] at h; cases h), fun _ h => h, id⟩
      (by simp [held]) (by simp) ?_ (by simp; omega) ?_ (by simp)
    · intro hm; have := hs.merged i t ht hm; rw [h1] at this; cases this
    · intro _ hh; have := holds_running hs ht hh; rw [h1] at this; cases this
  | handoff a _ e b =>
    simp only [Cmd.check] at hc
    obtain ⟨h1, hc⟩ := ite_none hc
    simp only [Cmd.eff, Cmd.drops]
    refine inv_upd_same hs ht rfl rfl rfl ?_ (fun _ h => h) rfl ⟨rfl, rfl⟩ rfl
    have := hs.owned i t ht
    have h1 : held t.status = true := by simpa using h1
    rw [this, h1]; rfl
  | release a _ e =>
    simp only [Cmd.check] at hc
    obtain ⟨h1, hc⟩ := ite_none hc
    have h1 : held t.status = true := by simpa using h1
    have hnd : t.status ≠ .done := by intro h; rw [h] at h1; simp [held] at h1
    simp only [Cmd.eff, Cmd.drops]
    refine inv_upd hs ht rfl hdeps ⟨fun h => absurd h hnd, fun _ h => h, id⟩
      (by simp [held]) (by simp) ?_ (hs.cap i t ht) (by simp) (by simp)
    intro hm; exact absurd (hs.merged i t ht hm) hnd
  | start a _ e =>
    simp only [Cmd.check] at hc
    obtain ⟨h1, hc⟩ := ite_none hc
    obtain ⟨h2, hc⟩ := ite_none hc
    obtain ⟨h3, hc⟩ := ite_none hc
    obtain ⟨h4, -⟩ := ite_none hc
    have h1 : t.status = .claimed := Classical.not_not.mp h1
    have h2 : t.owner = some a := Classical.not_not.mp h2
    have h4 : s.depsMet t = true := by simpa using h4
    simp only [Cmd.eff, Cmd.drops]
    refine inv_upd hs ht rfl hdeps ⟨fun h => (by rw [h1] at h; cases h), fun _ h => h, id⟩
      (by simp [h2, held]) (fun _ => h4) ?_ (hs.cap i t ht) (by simp) ?_
    · intro hm; have := hs.merged i t ht hm; rw [h1] at this; cases this
    · intro hw; have := (hs.wants i t ht hw).1; rw [h1] at this; cases this
  | resume a _ e =>
    simp only [Cmd.check] at hc
    obtain ⟨h1, hc⟩ := ite_none hc
    obtain ⟨h2, hc⟩ := ite_none hc
    obtain ⟨h3, hc⟩ := ite_none hc
    obtain ⟨h4, -⟩ := ite_none hc
    have h1 : t.status = .blocked := Classical.not_not.mp h1
    have h2 : t.owner = some a := Classical.not_not.mp h2
    have h4 : s.depsMet t = true := by simpa using h4
    simp only [Cmd.eff, Cmd.drops]
    refine inv_upd hs ht rfl hdeps ⟨fun h => (by rw [h1] at h; cases h), fun _ h => h, id⟩
      (by simp [h2, held]) (fun _ => h4) ?_ (hs.cap i t ht) (by simp) ?_
    · intro hm; have := hs.merged i t ht hm; rw [h1] at this; cases this
    · intro hw; have := (hs.wants i t ht hw).1; rw [h1] at this; cases this
  | publish a _ e n =>
    simp only [Cmd.eff, Cmd.drops]
    refine inv_upd_same hs ht rfl rfl rfl rfl ?_ rfl ⟨rfl, rfl⟩ rfl
    intro m hm
    split
    · exact hm
    · simp only [List.contains_cons, Bool.or_eq_true]; exact .inr hm
  | finish a _ e ok =>
    simp only [Cmd.check] at hc
    obtain ⟨h1, hc⟩ := ite_none hc
    have h1 : t.status = .running := Classical.not_not.mp h1
    simp only [Cmd.eff, Cmd.drops]
    refine inv_upd hs ht rfl hdeps ⟨fun h => (by rw [h1] at h; cases h), fun _ h => h, id⟩
      (by cases ok <;> simp [held]) (fun _ => hs.ready i t ht (.inl h1)) ?_ (hs.cap i t ht) (by simp) (by simp)
    intro hm; have := hs.merged i t ht hm; rw [h1] at this; cases this
  | renew a _ e n =>
    simp only [Cmd.eff, Cmd.drops]
    exact inv_upd_same hs ht rfl rfl rfl rfl (fun _ h => h) rfl ⟨rfl, rfl⟩ rfl
  | retry a _ =>
    simp only [Cmd.check] at hc
    obtain ⟨h1, -⟩ := ite_none hc
    have h1 : t.status = .failed := Classical.not_not.mp h1
    have hown := hs.owned i t ht
    rw [h1] at hown
    simp only [Cmd.eff, Cmd.drops]
    refine inv_upd hs ht rfl hdeps ⟨fun h => (by rw [h1] at h; cases h), fun _ h => h, id⟩
      (hown.trans rfl) (by simp) ?_ (hs.cap i t ht) ?_ ?_
    · intro hm; have := hs.merged i t ht hm; rw [h1] at this; cases this
    · intro _ hh; have := holds_running hs ht hh; rw [h1] at this; cases this
    · intro hw; have := (hs.wants i t ht hw).1; rw [h1] at this; cases this
  | cancel a _ =>
    simp only [Cmd.check] at hc
    have hnd : t.status ≠ .done := by
      intro hd
      rw [hd] at hc
      simp [held] at hc
    simp only [Cmd.eff, Cmd.drops]
    refine inv_upd hs ht rfl hdeps ⟨fun h => absurd h hnd, fun _ h => h, id⟩
      (by simp [held]) (by simp) ?_ (hs.cap i t ht) (by simp) (by simp)
    intro hm; exact absurd (hs.merged i t ht hm) hnd
  | expire a _ =>
    simp only [Cmd.check] at hc
    obtain ⟨h1, -⟩ := ite_none hc
    have h1 : held t.status = true := by simpa using h1
    have hnd : t.status ≠ .done := by intro h; rw [h] at h1; simp [held] at h1
    simp only [Cmd.eff, Cmd.drops]
    refine inv_upd hs ht rfl hdeps ⟨fun h => absurd h hnd, fun _ h => h, id⟩
      (by simp [held]) (by simp) ?_ (hs.cap i t ht) (by simp) (by simp)
    intro hm; exact absurd (hs.merged i t ht hm) hnd
  | merge a m e key j =>
    simp only [Cmd.check] at hc
    obtain ⟨h1, hc⟩ := ite_none hc
    have h1 : t.status = .done := Classical.not_not.mp h1
    simp only [Cmd.eff, Cmd.drops]
    refine inv_upd hs ht rfl hdeps ⟨fun h => h, fun _ h => h, fun _ => rfl⟩
      (hs.owned i t ht) (fun _ => hs.ready i t ht (.inr h1)) (fun _ => h1) (hs.cap i t ht) ?_ ?_
    · intro _ hh; have := holds_running hs ht hh; rw [h1] at this; cases this
    · intro hw; have := (hs.wants i t ht hw).1; rw [h1] at this; cases this
  | post | addDep | await | acquire | unlock | tick
  | labInit | labBranchOpen | labCheckTarget | labRecordEvidence | labRecordRefute | labPromoteFinding =>
    simp [Cmd.check] at hc

end Kernel
