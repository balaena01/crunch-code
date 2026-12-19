/-
Progress, and what the kernel refuses.

  * `progress`: whenever there is unfinished work, some task can really move: an enabled move changes
    that task's status (claim, start, resume, finish, retry; not a clock tick, not a do-nothing move),
    or the task is used up (it may only be cancelled), or it waits for something that can never come
    (`DeadDep`, and it stays dead: `dead_stays`), or it waits only for a merge that nobody is doing
    (a merger can be started).
  * Refusals are needed (permissiveness): a refused start, a refused claim over the cap, granting a
    clashing resource would each break the invariant (`start_refusal_needed`, `claim_cap_needed`,
    `acquire_clash_needed`); a refused new wait really closes a circle (`refuses_only_cycles`).
  * A refused move changes nothing (`exec_refused`).
-/
import Kernel.Proofs.Fencing

namespace Kernel

/-- A dependency that can never be met any more: its task is cancelled, or done without the artifact. -/
def DeadDep (s : State) (d : Dep) : Prop :=
  s.met d = false ∧ ∃ u, s.tasks[d.on]? = some u ∧ (u.status = .cancelled ∨ (u.status = .done ∧ d.kind ≠ .merge))

/-- A dependency waiting only for a done task to be merged. -/
def MergeDue (s : State) (d : Dep) : Prop :=
  d.kind = .merge ∧ s.met d = false ∧ s.statusOf d.on = some .done

/-- A refused move changes nothing. -/
theorem exec_refused {s : State} {c : Cmd} {e : Err} (h : step s c = .error e) : exec s c = s := by
  simp [exec, h]

/-! ### Finished tasks stay as they are -/

theorem local_final_frozen {s : State} {c : Cmd} {t : Task} (hc : c.check s t = none)
    (hf : t.status = .done ∨ t.status = .cancelled) (now : Nat) :
    (c.eff t now).status = t.status ∧ (c.eff t now).artifacts = t.artifacts ∧
      (t.status = .cancelled → (c.eff t now).merged = t.merged) := by
  cases c <;> rcases hf with h | h <;> simp [Cmd.check, h, held] at hc <;> simp [Cmd.eff, h]

theorem addWait_other {s s' : State} {k : Nat} {t0 tk : Task} {d : Dep} {st : Status} {dr : Bool}
    (h0 : s.tasks[k]? = some t0) (h : s.addWait k tk d st dr = .ok s') {i : Nat} {u : Task}
    (hu : s.tasks[i]? = some u) (hik : i ≠ k) :
    ∃ u', s'.tasks[i]? = some u' ∧ u'.status = u.status ∧ u'.artifacts = u.artifacts ∧ u'.merged = u.merged := by
  unfold State.addWait at h
  obtain ⟨_, h⟩ := ite_err h
  rcases ite_ok h with ⟨_, h⟩ | ⟨_, h⟩
  · cases h
    exact ⟨u, by rw [getElem?_upd_ne h0 hik]; exact hu, rfl, rfl, rfl⟩
  · simp only at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    cases h
    have hkb : ∃ tb, (s.bump (s.above k) (s.rankOf d.on + 1 - tk.rank)).tasks[k]? = some tb := by
      rw [getElem?_bump, h0]; exact ⟨_, rfl⟩
    obtain ⟨tb, hkb⟩ := hkb
    have hib : (s.bump (s.above k) (s.rankOf d.on + 1 - tk.rank)).tasks[i]? =
        some (if (s.above k).contains i then { u with rank := u.rank + (s.rankOf d.on + 1 - tk.rank) } else u) := by
      rw [getElem?_bump, hu]; rfl
    refine ⟨_, by rw [getElem?_upd_ne hkb hik]; exact hib, ?_⟩
    split <;> exact ⟨rfl, rfl, rfl⟩

theorem local_frozen {s s' : State} {c : Cmd} {k : Nat} (hk0 : c.target = some k) (h : step s c = .ok s')
    {i : Nat} {u : Task} (hu : s.tasks[i]? = some u) (hf : u.status = .done ∨ u.status = .cancelled) :
    ∃ u', s'.tasks[i]? = some u' ∧ u'.status = u.status ∧ u'.artifacts = u.artifacts ∧
      (u.status = .cancelled → u'.merged = u.merged) := by
  rw [step_local hk0] at h
  obtain ⟨tk, hk, hc, rfl⟩ := localStep_ok h
  by_cases hik : i = k
  · rw [hik, hk] at hu
    cases hu
    obtain ⟨e1, e2, e3⟩ := local_final_frozen hc hf s.now
    exact ⟨_, by rw [hik]; exact getElem?_upd_self hk, e1, e2, e3⟩
  · exact ⟨u, by rw [getElem?_upd_ne hk hik]; exact hu, rfl, rfl, fun _ => rfl⟩

/-- Done and cancelled tasks never change what others could wait for: their status and artifacts stay,
and a cancelled task is never merged. -/
theorem step_final_frozen {s s' : State} {c : Cmd} (hs : Inv s) (h : step s c = .ok s') {i : Nat} {u : Task}
    (hu : s.tasks[i]? = some u) (hf : u.status = .done ∨ u.status = .cancelled) :
    ∃ u', s'.tasks[i]? = some u' ∧ u'.status = u.status ∧ u'.artifacts = u.artifacts ∧
      (u.status = .cancelled → u'.merged = u.merged) := by
  have notk : ∀ {k : Nat} {tk : Task}, s.tasks[k]? = some tk → tk.status ≠ .done → tk.status ≠ .cancelled →
      i ≠ k := by
    intro k tk hk h1 h2 hik
    rw [hik, hk] at hu
    cases hu
    rcases hf with hf | hf
    · exact h1 hf
    · exact h2 hf
  cases c with
  | post a deps cap =>
    simp only [step] at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    cases h
    exact ⟨u, by show (s.tasks ++ _)[i]? = some u; rw [List.getElem?_append_left (lt_of_some hu)]; exact hu,
      rfl, rfl, fun _ => rfl⟩
  | addDep a k d =>
    simp only [step] at h
    split at h
    · cases h
    · next tk hk =>
      have key : ∀ {st : Status}, tk.status ≠ .done → tk.status ≠ .cancelled →
          s.addWait k tk d st false = .ok s' →
          ∃ u', s'.tasks[i]? = some u' ∧ u'.status = u.status ∧ u'.artifacts = u.artifacts ∧
            (u.status = .cancelled → u'.merged = u.merged) := by
        intro st h1 h2 hw
        obtain ⟨u', h1', h2', h3', h4'⟩ := addWait_other hk hw hu (notk hk h1 h2)
        exact ⟨u', h1', h2', h3', fun _ => h4'⟩
      rcases ite_ok h with ⟨h1, h⟩ | ⟨h1, h⟩
      · exact key (by rw [h1]; decide) (by rw [h1]; decide) h
      · rcases ite_ok h with ⟨h2, h⟩ | ⟨_, h⟩
        · obtain ⟨_, h⟩ := ite_err h
          exact key (by rcases h2 with h2 | h2 <;> rw [h2] <;> decide)
            (by rcases h2 with h2 | h2 <;> rw [h2] <;> decide) h
        · cases h
  | await a k e d =>
    simp only [step] at h
    split at h
    · cases h
    · next tk hk =>
      obtain ⟨h1, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      have h1 : tk.status = .running := Classical.not_not.mp h1
      obtain ⟨u', h1', h2', h3', h4'⟩ := addWait_other (tk := { tk with wants := [] }) hk h hu
        (notk hk (by rw [h1]; decide) (by rw [h1]; decide))
      exact ⟨u', h1', h2', h3', fun _ => h4'⟩
  | acquire a k e rs =>
    simp only [step] at h
    split at h
    · cases h
    · next tk hk =>
      obtain ⟨h1, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      have h1 : tk.status = .running := Classical.not_not.mp h1
      have hik := notk hk (by rw [h1]; decide) (by rw [h1]; decide)
      rcases ite_ok h with ⟨_, h⟩ | ⟨_, h⟩
      · cases h
        exact ⟨u, by rw [getElem?_upd_ne hk hik]; exact hu, rfl, rfl, fun _ => rfl⟩
      · cases h
        exact ⟨u, by show (s.upd k _ false).tasks[i]? = some u; rw [getElem?_upd_ne hk hik]; exact hu,
          rfl, rfl, fun _ => rfl⟩
  | unlock a k e key =>
    simp only [step] at h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      cases h
      exact ⟨u, hu, rfl, rfl, fun _ => rfl⟩
  | tick n =>
    simp only [step] at h
    cases h
    exact ⟨u, hu, rfl, rfl, fun _ => rfl⟩
  | labInit c =>
    simp only [step] at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    cases h
    exact ⟨u, hu, rfl, rfl, fun _ => rfl⟩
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
      exact ⟨u, hu, rfl, rfl, fun _ => rfl⟩
  | labCheckTarget origin method now =>
    simp only [step] at h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      cases h
      exact ⟨u, hu, rfl, rfl, fun _ => rfl⟩
  | labRecordEvidence evidId branchId ok evalDigest =>
    simp only [step] at h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      cases h
      exact ⟨u, hu, rfl, rfl, fun _ => rfl⟩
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
          exact ⟨u, hu, rfl, rfl, fun _ => rfl⟩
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
          exact ⟨u, hu, rfl, rfl, fun _ => rfl⟩
  | claim | handoff | release | start | resume | publish | finish | renew | retry | cancel | expire | merge =>
    exact local_frozen rfl h hu hf

/-- A dead dependency stays dead, whatever happens next. -/
theorem dead_stays {s s' : State} {c : Cmd} (hs : Inv s) (h : step s c = .ok s') {d : Dep}
    (hd : DeadDep s d) : DeadDep s' d := by
  obtain ⟨hm, u, hu, hk⟩ := hd
  have hf : u.status = .done ∨ u.status = .cancelled := by
    rcases hk with hk | hk
    · exact .inr hk
    · exact .inl hk.1
  obtain ⟨u', hu', hst, har, hmg⟩ := step_final_frozen hs h hu hf
  refine ⟨?_, u', hu', by rw [hst]; exact hk⟩
  unfold State.met State.statusOf at hm ⊢
  rw [hu] at hm
  rw [hu']
  cases hkd : d.kind with
  | hard =>
    rw [hkd] at hm
    simp only [Option.map_some, Option.some.injEq, decide_eq_false_iff_not] at hm ⊢
    rw [hst]
    exact hm
  | artifact n =>
    rw [hkd] at hm
    simp only [Option.map_some, Option.getD_some] at hm ⊢
    rw [har]
    exact hm
  | merge =>
    rw [hkd] at hm hk
    simp only [Option.map_some, Option.getD_some] at hm ⊢
    rcases hk with hk | hk
    · rw [hmg hk]; exact hm
    · exact absurd rfl hk.2
  | soft =>
    rw [hkd] at hm
    cases hm

/-! ### Progress -/

/-- The moves that move a task forward (or bring a failed one back to the board). -/
def Cmd.advances : Cmd → Bool
  | .claim .. | .start .. | .resume .. | .finish .. | .retry .. => true
  | _ => false

theorem statusOf_upd_self {s : State} {i : Nat} {t0 t : Task} {d : Bool} (h0 : s.tasks[i]? = some t0) :
    (s.upd i t d).statusOf i = some t.status := by
  unfold State.statusOf
  rw [getElem?_upd_self h0]
  rfl

/-- A free task that cannot go on yet: something it waits for is dead, or it waits for a merge nobody
is doing. -/
theorem stuck_reason {s : State} (hs : Inv s) {b : Nat} {t : Task} (ht : s.tasks[b]? = some t)
    (hnd : t.status ≠ .done) (hnc : t.status ≠ .cancelled) (hnr : t.status ≠ .running)
    (hfree : ∀ c, ¬ WaitsOn s b c) (hdm : s.depsMet t = false) :
    (∃ d ∈ t.deps, d.blocking = true ∧ DeadDep s d) ∨
    (∃ d ∈ t.deps, MergeDue s d ∧ ∀ l ∈ s.locks, isMergeLock l = false) := by
  unfold State.depsMet at hdm
  obtain ⟨d, hd, hmd⟩ : ∃ d ∈ t.deps, s.met d = false := by
    rw [List.all_eq_false] at hdm
    obtain ⟨d, hd, hm⟩ := hdm
    exact ⟨d, hd, by simpa using hm⟩
  have hb : d.blocking = true := by
    cases hk : d.kind <;> simp_all [Dep.blocking, State.met]
  have hlt := (hs.deps b t ht d hd).1
  obtain ⟨u, hu⟩ : ∃ u, s.tasks[d.on]? = some u := ⟨_, List.getElem?_eq_getElem hlt⟩
  have hfin : u.status = .done ∨ u.status = .cancelled := by
    by_cases h1 : u.status = .done
    · exact .inl h1
    · by_cases h2 : u.status = .cancelled
      · exact .inr h2
      · exact absurd ⟨t, ht, .inl ⟨hnd, hnc, d, hd, hb, rfl, hmd, u, hu, h1, h2⟩⟩ (hfree d.on)
  rcases hfin with hfin | hfin
  · cases hk : d.kind with
    | hard =>
      unfold State.met State.statusOf at hmd
      rw [hk, hu] at hmd
      simp [hfin] at hmd
    | artifact n => exact .inl ⟨d, hd, hb, hmd, u, hu, .inr ⟨hfin, by rw [hk]; simp⟩⟩
    | merge =>
      refine .inr ⟨d, hd, ⟨hk, hmd, by simp [State.statusOf, hu, hfin]⟩, fun l hl => ?_⟩
      cases hml : isMergeLock l
      · rfl
      · exfalso
        have hlb : l.task ≠ b := by
          intro he
          have := holds_running hs ht (by unfold State.holds; rw [List.any_eq_true]; exact ⟨l, hl, by simp [he]⟩)
          exact hnr this
        exact hfree l.task ⟨t, ht, .inr (.inl ⟨hnd, hnc, d, hd, hk, hmd, by simp [State.statusOf, hu, hfin],
          l, hl, rfl, hlb, hml⟩)⟩
    | soft => simp [Dep.blocking, hk] at hb
  · exact .inl ⟨d, hd, hb, hmd, u, hu, .inl hfin⟩

/-- Progress: whenever there is unfinished work, some unfinished task really can move. Either a move
that changes that task's status is enabled right now (a claim by anyone, its holder's start, resume or
finish, or a retry), or the task is used up (it can only be cancelled), or something it waits for can
never come (it stays dead: `dead_stays`), or it waits only for a merge while nobody holds the merge
(so a merger can be started). Clock ticks and moves that change nothing do not count. -/
theorem progress {s : State} (h : Reachable s) {a : Nat} (ha : NonFinal s a) :
    ∃ b t, s.tasks[b]? = some t ∧ t.status ≠ .done ∧ t.status ≠ .cancelled ∧
      ((∃ c s', c.advances = true ∧ c.target = some b ∧ step s c = .ok s' ∧ s'.statusOf b ≠ s.statusOf b) ∨
       (t.status = .todo ∧ t.attempts = t.cap) ∨
       (∃ d ∈ t.deps, d.blocking = true ∧ DeadDep s d) ∨
       (∃ d ∈ t.deps, MergeDue s d ∧ ∀ l ∈ s.locks, isMergeLock l = false)) := by
  have hs := reachable_inv h
  obtain ⟨b, ⟨t, ht, hnd, hnc⟩, hfree⟩ := someone_free h ha
  refine ⟨b, t, ht, hnd, hnc, ?_⟩
  have hsb : s.statusOf b = some t.status := by simp [State.statusOf, ht]
  have hown := hs.owned b t ht
  cases hst : t.status with
  | todo =>
    by_cases hc : t.attempts < t.cap
    · refine .inl ⟨.claim "anyone" b 0, _, rfl, rfl, claim_ok ht hst hc, ?_⟩
      rw [statusOf_upd_self ht, hsb, hst]
      simp [Cmd.eff]
    · exact .inr (.inl ⟨rfl, by have := hs.cap b t ht; omega⟩)
  | claimed =>
    obtain ⟨ag, hag⟩ : ∃ ag, t.owner = some ag := by
      cases ho : t.owner with
      | none => rw [ho, hst] at hown; simp [held] at hown
      | some ag => exact ⟨ag, rfl⟩
    by_cases hdm : s.depsMet t = true
    · refine .inl ⟨.start ag b t.epoch, _, rfl, rfl, start_ok ht hst hag rfl hdm, ?_⟩
      rw [statusOf_upd_self ht, hsb, hst]
      simp
    · rcases stuck_reason hs ht hnd hnc (by rw [hst]; decide) hfree (by simpa using hdm) with h | h
      · exact .inr (.inr (.inl h))
      · exact .inr (.inr (.inr h))
  | running =>
    obtain ⟨ag, hag⟩ : ∃ ag, t.owner = some ag := by
      cases ho : t.owner with
      | none => rw [ho, hst] at hown; simp [held] at hown
      | some ag => exact ⟨ag, rfl⟩
    refine .inl ⟨.finish ag b t.epoch true, _, rfl, rfl, finish_ok ht hst hag rfl, ?_⟩
    rw [statusOf_upd_self ht, hsb, hst]
    simp
  | blocked =>
    obtain ⟨ag, hag⟩ : ∃ ag, t.owner = some ag := by
      cases ho : t.owner with
      | none => rw [ho, hst] at hown; simp [held] at hown
      | some ag => exact ⟨ag, rfl⟩
    by_cases hdm : s.depsMet t = true
    · have hok : step s (.resume ag b t.epoch) = .ok (s.upd b { t with status := .running } false) := by
        rw [step_local rfl]
        simp [localStep, ht, Cmd.check, Cmd.eff, Cmd.drops, hst, hag, hdm]
      refine .inl ⟨.resume ag b t.epoch, _, rfl, rfl, hok, ?_⟩
      rw [statusOf_upd_self ht, hsb, hst]
      simp
    · rcases stuck_reason hs ht hnd hnc (by rw [hst]; decide) hfree (by simpa using hdm) with h | h
      · exact .inr (.inr (.inl h))
      · exact .inr (.inr (.inr h))
  | failed =>
    have hok : step s (.retry "anyone" b) = .ok (s.upd b { t with status := .todo } false) := by
      rw [step_local rfl]
      simp [localStep, ht, Cmd.check, Cmd.eff, Cmd.drops, hst]
    refine .inl ⟨.retry "anyone" b, _, rfl, rfl, hok, ?_⟩
    rw [statusOf_upd_self ht, hsb, hst]
    simp
  | done => exact absurd hst hnd
  | cancelled => exact absurd hst hnc

/-! ### Refusals are needed -/

/-- Starting a task that lacks something would break the invariant: the kernel has to refuse it. -/
theorem start_refusal_needed {s : State} {i : Nat} {t : Task} (hs : Inv s) (ht : s.tasks[i]? = some t)
    (hd : s.depsMet t = false) : ¬ Inv (s.upd i { t with status := .running } false) := by
  intro hs'
  have := hs'.ready i _ (getElem?_upd_self ht) (.inl rfl)
  have hind : ∀ dp ∈ t.deps, dp.blocking = true → dp.on ≠ i := fun dp hdp hb => dep_ne_self hs ht hdp hb
  have heq : (s.upd i { t with status := .running } false).depsMet { t with status := .running } = s.depsMet t :=
    depsMet_upd_indep ht hind
  rw [heq, hd] at this
  cases this

/-- Claiming a used-up task would break the invariant. -/
theorem claim_cap_needed {s : State} {a : String} {i n : Nat} {t : Task} (_hs : Inv s)
    (ht : s.tasks[i]? = some t) (hc : t.attempts = t.cap) :
    ¬ Inv (s.upd i ((Cmd.claim a i n).eff t s.now) false) := by
  intro hs'
  have := hs'.cap i _ (getElem?_upd_self ht)
  simp [Cmd.eff] at this
  omega

/-- Granting a resource that clashes with one another task holds would break the invariant. -/
theorem acquire_clash_needed {s : State} {i : Nat} {rs : List Res} (_hs : Inv s)
    (hclash : ∃ r ∈ rs, ∃ l ∈ s.locks, l.task ≠ i ∧ clashRes r l.res = true) :
    ¬ Inv { s with locks := rs.map (fun r => ⟨r, i⟩) ++ s.locks } := by
  intro hs'
  obtain ⟨r, hr, l, hl, hli, hc⟩ := hclash
  have hp := hs'.lockOk
  simp only at hp
  rw [List.pairwise_append] at hp
  have := hp.2.2 ⟨r, i⟩ (List.mem_map.mpr ⟨r, hr, rfl⟩) l hl
  simp [clash, Ne.symm hli, hc] at this

end Kernel

namespace Kernel

/-- Merging is accepted whenever the merger runs, holds the merge exclusively, and the task is done and
not yet merged: the app can verify first, merge in git, then record it, and the record is never refused. -/
theorem merge_ok {s : State} {a : String} {m e j : Nat} {key : String} {mt t : Task}
    (hm : s.tasks[m]? = some mt) (h1 : mt.status = .running) (h2 : mt.owner = some a) (h3 : mt.epoch = e)
    (hk : key.startsWith "merge:" = true) (hl : s.locks.contains ⟨⟨key, .exclusive⟩, m⟩ = true)
    (ht : s.tasks[j]? = some t) (hd : t.status = .done) (hn : t.merged = false) :
    step s (.merge a m e key j) = .ok (s.upd j { t with merged := true } false) := by
  rw [step_local rfl]
  have hmerger : s.merger m a e key = true := by
    simp [State.merger, hm, h1, h2, h3, hk]
    simpa using hl
  simp [localStep, ht, Cmd.check, Cmd.eff, Cmd.drops, hd, hn, hmerger]

end Kernel
