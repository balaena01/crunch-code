/-
LAB mode invariants (v0.5.0, docs/internal/lab-mode.md 4-2, theorems L1–L6):

  * L1 `lab_contract_immutable`: once locked by `lab_init`, the `LabContract` never changes under
    any sequence of commands.
  * L2 `lab_finding_requires_evidence`: in every reachable state, every finding in the ledger has
    passing harness evidence (`ok = true`, matching contract `evalDigest`) and a passing refutation.
  * L3 `lab_refuter_distinct_provider`: under `requireDistinctProvider = true`, every finding in
    every reachable state has `originProvider ≠ refuterProvider`.
  * L4 `lab_immutable_paths_protected`: under a locked contract, exclusive `acquire` on any key
    overlapping `immutableKeys` is always refused and `covers` is always `false`.
  * L5 `lab_budget_bounded`: in every reachable state under a locked contract, `currentGen ≤ maxGen`,
    `branches.length ≤ maxBranches`, `spentCost ≤ maxCost`, and `rateTimestamps.length ≤ maxRate`.
  * L6 `lab_scope_target_allowed`: every target accepted by `lab_check_target` belongs to
    `allowedTargets`, is absent from `deniedTargets`, and uses a method in `allowedMethods`.
-/
import Kernel.Proofs.Progress

namespace Kernel

/-! ### Helper lemmas for non-LAB commands preserving `State.lab` -/

theorem addWait_lab {s s' : State} {i : Nat} {t : Task} {d : Dep} {st : Status} {dr : Bool}
    (h : s.addWait i t d st dr = .ok s') : s'.lab = s.lab := by
  unfold State.addWait at h
  obtain ⟨_, h⟩ := ite_err h
  rcases ite_ok h with ⟨_, h⟩ | ⟨_, h⟩
  · cases h; rfl
  · simp only at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    cases h
    rfl

theorem addWait_locks_sub {s s' : State} {i : Nat} {t : Task} {d : Dep} {st : Status} {dr : Bool}
    (h : s.addWait i t d st dr = .ok s') : ∀ l ∈ s'.locks, l ∈ s.locks := by
  unfold State.addWait at h
  obtain ⟨_, h⟩ := ite_err h
  rcases ite_ok h with ⟨_, h⟩ | ⟨_, h⟩
  · cases h
    intro l hl
    exact (mem_upd_locks hl).1
  · simp only at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    cases h
    intro l hl
    exact (mem_upd_locks hl).1

theorem localStep_lab {s s' : State} {c : Cmd} {i : Nat} (h : localStep s c i = .ok s') :
    s'.lab = s.lab := by
  obtain ⟨_, _, _, rfl⟩ := localStep_ok h
  rfl

theorem localStep_locks_sub {s s' : State} {c : Cmd} {i : Nat} (h : localStep s c i = .ok s') :
    ∀ l ∈ s'.locks, l ∈ s.locks := by
  obtain ⟨_, _, _, rfl⟩ := localStep_ok h
  intro l hl
  exact (mem_upd_locks hl).1

/-! ### L1: Immutable Scope Contract -/

theorem lab_contract_step_ok {s s' : State} {c : LabContract} {cmd : Cmd}
    (hc : s.lab.contract = some c) (h : step s cmd = .ok s') : s'.lab.contract = some c := by
  cases cmd with
  | post a deps cap =>
    simp only [step] at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    cases h; exact hc
  | addDep a i d =>
    simp only [step] at h
    split at h
    · cases h
    · rcases ite_ok h with ⟨_, h⟩ | ⟨_, h⟩
      · rw [addWait_lab h]; exact hc
      · rcases ite_ok h with ⟨_, h⟩ | ⟨_, h⟩
        · obtain ⟨_, h⟩ := ite_err h
          rw [addWait_lab h]; exact hc
        · cases h
  | await a i e d =>
    simp only [step] at h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      rw [addWait_lab h]; exact hc
  | acquire a i e rs =>
    simp only [step] at h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      rcases ite_ok h with ⟨_, h⟩ | ⟨_, h⟩ <;> (cases h; exact hc)
  | unlock a i e key =>
    simp only [step] at h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      cases h; exact hc
  | tick n =>
    simp only [step] at h
    cases h; exact hc
  | labInit c' =>
    simp only [step, hc] at h
    cases h
  | labBranchOpen gen branchId provider cost =>
    simp only [step, hc] at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    cases h; rfl
  | labCheckTarget origin method now =>
    simp only [step, hc] at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    cases h; rfl
  | labRecordEvidence evidId branchId ok evalDigest =>
    simp only [step, hc] at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    cases h; rfl
  | labRecordRefute refId evidId originProv refuterProv passed =>
    simp only [step, hc] at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    split at h
    · cases h
    · split at h
      · cases h
      · obtain ⟨_, h⟩ := ite_err h
        obtain ⟨_, h⟩ := ite_err h
        cases h; rfl
  | labPromoteFinding findId evidId refId =>
    simp only [step, hc] at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      split at h
      · cases h
      · obtain ⟨_, h⟩ := ite_err h
        obtain ⟨_, h⟩ := ite_err h
        cases h; rfl
  | claim | handoff | release | start | resume | publish | finish | renew | retry | cancel | expire | merge =>
    simp only [step, Cmd.target] at h
    rw [localStep_lab h]; exact hc

theorem lab_contract_step {s : State} {c : LabContract} (hc : s.lab.contract = some c) (cmd : Cmd) :
    (exec s cmd).lab.contract = some c := by
  unfold exec
  split
  · next s' h => exact lab_contract_step_ok hc h
  · exact hc

/-- L1: Once locked by `lab_init`, the `LabContract` never changes under any sequence of commands. -/
theorem lab_contract_immutable {s : State} {c : LabContract} (hc : s.lab.contract = some c)
    (cs : List Cmd) : (cs.foldl exec s).lab.contract = some c := by
  induction cs generalizing s with
  | nil => exact hc
  | cons cmd rest ih => exact ih (lab_contract_step hc cmd)

/-! ### Reachable LAB state invariant (backing L2, L3, L5) -/

structure LabInv (s : State) : Prop where
  preInit : s.lab.contract = none →
    s.lab.currentGen = 0 ∧ s.lab.branches = [] ∧ s.lab.spentCost = 0 ∧
    s.lab.evidence = [] ∧ s.lab.refutes = [] ∧ s.lab.findings = [] ∧
    s.lab.rateTimestamps = []
  budgets : ∀ c, s.lab.contract = some c →
    s.lab.currentGen ≤ c.maxGen ∧
    s.lab.branches.length ≤ c.maxBranches ∧
    s.lab.spentCost ≤ c.maxCost ∧
    s.lab.rateTimestamps.length ≤ c.maxRate
  findings : ∀ c, s.lab.contract = some c →
    ∀ f ∈ s.lab.findings,
      (∃ ev ∈ s.lab.evidence, ev.id = f.evidenceId ∧ ev.ok = true ∧ ev.evalDigest = c.evalDigest) ∧
      (∃ rf ∈ s.lab.refutes, rf.id = f.refuteId ∧ rf.evidenceId = f.evidenceId ∧ rf.passed = true ∧
        rf.originProvider = f.originProvider ∧ rf.refuterProvider = f.refuterProvider) ∧
      (c.requireDistinctProvider = true → f.originProvider ≠ f.refuterProvider)
  noImmutableLocks : ∀ c, s.lab.contract = some c →
    ∀ l ∈ s.locks, l.res.mode = .exclusive → c.isImmutable l.res.key = false

theorem labInv_init : LabInv ({} : State) := by
  refine ⟨?_, ?_, ?_, ?_⟩
  · intro _; exact ⟨rfl, rfl, rfl, rfl, rfl, rfl, rfl⟩
  · intro c hc; cases hc
  · intro c hc; cases hc
  · intro c hc; cases hc

theorem labInv_same_lab_sub_locks {s s' : State} (hs : LabInv s) (hlab : s'.lab = s.lab)
    (hlocks : ∀ l ∈ s'.locks, l ∈ s.locks) : LabInv s' := by
  refine ⟨?_, ?_, ?_, ?_⟩
  · rw [hlab]; exact hs.preInit
  · rw [hlab]; exact hs.budgets
  · rw [hlab]; exact hs.findings
  · intro c hc l hl hmode
    rw [hlab] at hc
    exact hs.noImmutableLocks c hc l (hlocks l hl) hmode

theorem step_labInv {s s' : State} {cmd : Cmd} (hs : LabInv s) (h : step s cmd = .ok s') : LabInv s' := by
  cases cmd with
  | post a deps cap =>
    simp only [step] at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    cases h
    exact labInv_same_lab_sub_locks hs rfl (fun _ hl => hl)
  | addDep a i d =>
    simp only [step] at h
    split at h
    · cases h
    · rcases ite_ok h with ⟨_, h⟩ | ⟨_, h⟩
      · exact labInv_same_lab_sub_locks hs (addWait_lab h) (addWait_locks_sub h)
      · rcases ite_ok h with ⟨_, h⟩ | ⟨_, h⟩
        · obtain ⟨_, h⟩ := ite_err h
          exact labInv_same_lab_sub_locks hs (addWait_lab h) (addWait_locks_sub h)
        · cases h
  | await a i e d =>
    simp only [step] at h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      exact labInv_same_lab_sub_locks hs (addWait_lab h) (addWait_locks_sub h)
  | acquire a i e rs =>
    simp only [step] at h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨himm, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      rcases ite_ok h with ⟨_, h⟩ | ⟨_, h⟩
      · cases h
        exact labInv_same_lab_sub_locks hs rfl (fun l hl => (mem_upd_locks hl).1)
      · cases h
        have himmF : s.blocksImmutable rs = false := by simpa using himm
        refine ⟨hs.preInit, hs.budgets, hs.findings, ?_⟩
        intro c hc l hl hmode
        rcases List.mem_append.mp hl with hl | hl
        · obtain ⟨r, hr, rfl⟩ := List.mem_map.mp hl
          unfold State.blocksImmutable at himmF
          rw [List.any_eq_false] at himmF
          have hr' := himmF r hr
          simp only [Bool.and_eq_true, beq_iff_eq, not_and, Bool.not_eq_true] at hr'
          have h1 := hr' hmode
          have hcs : s.lab.contract = some c := hc
          simpa [LabState.isImmutable, hcs] using h1
        · exact hs.noImmutableLocks c hc l hl hmode
  | unlock a i e key =>
    simp only [step] at h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      cases h
      exact labInv_same_lab_sub_locks hs rfl (fun l hl => (List.mem_filter.mp hl).1)
  | tick n =>
    simp only [step] at h
    cases h
    exact labInv_same_lab_sub_locks hs rfl (fun _ hl => hl)
  | labInit c =>
    simp only [step] at h
    obtain ⟨hnone, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨hnoL, h⟩ := ite_err h
    cases h
    have hcNone : s.lab.contract = none := by
      cases hco : s.lab.contract with
      | none => rfl
      | some _ => simp [hco] at hnone
    obtain ⟨hg, hb, hsp, _, _, hf, hr⟩ := hs.preInit hcNone
    refine ⟨?_, ?_, ?_, ?_⟩
    · intro h' ; cases h'
    · intro c' hc'
      cases hc'
      simp [hg, hb, hsp, hr]
    · intro c' hc' f hfin
      cases hc'
      simp [hf] at hfin
    · intro c' hc' l hl hmode
      cases hc'
      have hnoL' : (s.locks.any fun l => l.res.mode == .exclusive && c.isImmutable l.res.key) = false := by
        simpa using hnoL
      rw [List.any_eq_false] at hnoL'
      have := hnoL' l hl
      simp [hmode] at this
      exact this
  | labBranchOpen gen branchId provider cost =>
    simp only [step] at h
    cases hco : s.lab.contract with
    | none => rw [hco] at h; cases h
    | some c =>
      rw [hco] at h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨hgen, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨hbr, h⟩ := ite_err h
      obtain ⟨hcost, h⟩ := ite_err h
      cases h
      obtain ⟨bg, bb, bc, br⟩ := hs.budgets c hco
      refine ⟨?_, ?_, ?_, ?_⟩
      · intro h'; cases h'
      · intro c' hc'
        cases hc'
        refine ⟨?_, ?_, ?_, br⟩
        · simp only [Nat.max_le]; exact ⟨bg, by omega⟩
        · simp only [List.length_cons]; omega
        · simp only; omega
      · intro c' hc' f hfin
        cases hc'
        exact hs.findings c hco f hfin
      · intro c' hc' l hl hmode
        cases hc'
        exact hs.noImmutableLocks c hco l hl hmode
  | labCheckTarget origin method now =>
    simp only [step] at h
    cases hco : s.lab.contract with
    | none => rw [hco] at h; cases h
    | some c =>
      rw [hco] at h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨hrate, h⟩ := ite_err h
      cases h
      obtain ⟨bg, bb, bc, _⟩ := hs.budgets c hco
      refine ⟨?_, ?_, ?_, ?_⟩
      · intro h'; cases h'
      · intro c' hc'
        cases hc'
        refine ⟨bg, bb, bc, ?_⟩
        simp only [List.length_cons]
        omega
      · intro c' hc' f hfin
        cases hc'
        exact hs.findings c hco f hfin
      · intro c' hc' l hl hmode
        cases hc'
        exact hs.noImmutableLocks c hco l hl hmode
  | labRecordEvidence evidId branchId ok evalDigest =>
    simp only [step] at h
    cases hco : s.lab.contract with
    | none => rw [hco] at h; cases h
    | some c =>
      rw [hco] at h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      cases h
      refine ⟨?_, ?_, ?_, ?_⟩
      · intro h'; cases h'
      · intro c' hc'; cases hc'; exact hs.budgets c hco
      · intro c' hc' f hfin
        cases hc'
        obtain ⟨⟨ev, hev, hevSpec⟩, hrf, hdp⟩ := hs.findings c hco f hfin
        exact ⟨⟨ev, List.mem_cons_of_mem _ hev, hevSpec⟩, hrf, hdp⟩
      · intro c' hc' l hl hmode; cases hc'; exact hs.noImmutableLocks c hco l hl hmode
  | labRecordRefute refId evidId originProv refuterProv passed =>
    simp only [step] at h
    cases hco : s.lab.contract with
    | none => rw [hco] at h; cases h
    | some c =>
      rw [hco] at h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      split at h
      · cases h
      · split at h
        · cases h
        · obtain ⟨_, h⟩ := ite_err h
          obtain ⟨_, h⟩ := ite_err h
          cases h
          refine ⟨?_, ?_, ?_, ?_⟩
          · intro h'; cases h'
          · intro c' hc'; cases hc'; exact hs.budgets c hco
          · intro c' hc' f hfin
            cases hc'
            obtain ⟨hev, ⟨rf, hrf, hrfSpec⟩, hdp⟩ := hs.findings c hco f hfin
            exact ⟨hev, ⟨rf, List.mem_cons_of_mem _ hrf, hrfSpec⟩, hdp⟩
          · intro c' hc' l hl hmode; cases hc'; exact hs.noImmutableLocks c hco l hl hmode
  | labPromoteFinding findId evidId refId =>
    simp only [step] at h
    cases hco : s.lab.contract with
    | none => rw [hco] at h; cases h
    | some c =>
      rw [hco] at h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      cases hevFind : s.lab.evidence.find? (fun e => e.id == evidId) with
      | none => rw [hevFind] at h; cases h
      | some ev =>
        rw [hevFind] at h
        obtain ⟨hevOk, h⟩ := ite_err h
        cases hrfFind : s.lab.refutes.find? (fun r => r.id == refId) with
        | none => rw [hrfFind] at h; cases h
        | some rf =>
          rw [hrfFind] at h
          obtain ⟨hrfOk, h⟩ := ite_err h
          obtain ⟨hdpOk, h⟩ := ite_err h
          cases h
          have hevMem : ev ∈ s.lab.evidence := List.mem_of_find?_eq_some hevFind
          have hevId : ev.id = evidId := by
            have := List.find?_some hevFind
            simpa using this
          have hrfMem : rf ∈ s.lab.refutes := List.mem_of_find?_eq_some hrfFind
          have hrfId : rf.id = refId := by
            have := List.find?_some hrfFind
            simpa using this
          have hevTrue : ev.ok = true ∧ ev.evalDigest = c.evalDigest := by
            simp only [Bool.or_eq_true, decide_eq_true_eq, not_or] at hevOk
            exact ⟨by cases h : ev.ok <;> simp_all, Classical.not_not.mp hevOk.2⟩
          have hrfTrue : rf.evidenceId = evidId ∧ rf.passed = true := by
            simp only [Bool.or_eq_true, decide_eq_true_eq, not_or] at hrfOk
            exact ⟨Classical.not_not.mp hrfOk.1, by cases h : rf.passed <;> simp_all⟩
          have hdpTrue : c.requireDistinctProvider = true → rf.originProvider ≠ rf.refuterProvider := by
            intro hreq heq
            apply hdpOk
            simp [hreq, heq]
          refine ⟨?_, ?_, ?_, ?_⟩
          · intro h'; cases h'
          · intro c' hc'; cases hc'; exact hs.budgets c hco
          · intro c' hc' f hfin
            cases hc'
            rcases List.mem_cons.mp hfin with rfl | hfin'
            · exact ⟨⟨ev, hevMem, hevId, hevTrue.1, hevTrue.2⟩,
                     ⟨rf, hrfMem, hrfId, hrfTrue.1, hrfTrue.2, rfl, rfl⟩,
                     hdpTrue⟩
            · exact hs.findings c hco f hfin'
          · intro c' hc' l hl hmode; cases hc'; exact hs.noImmutableLocks c hco l hl hmode
  | claim | handoff | release | start | resume | publish | finish | renew | retry | cancel | expire | merge =>
    simp only [step, Cmd.target] at h
    exact labInv_same_lab_sub_locks hs (localStep_lab h) (localStep_locks_sub h)

theorem exec_labInv {s : State} (hs : LabInv s) (cmd : Cmd) : LabInv (exec s cmd) := by
  unfold exec
  split
  · next s' h => exact step_labInv hs h
  · exact hs

theorem reachable_labInv {s : State} (h : Reachable s) : LabInv s := by
  induction h with
  | init => exact labInv_init
  | next cmd _ ih => exact exec_labInv ih cmd

/-! ### L2: Every ledger finding has passing evidence and passing refutation -/

/-- L2: In every reachable state, every promoted finding has `ok = true` evidence matching the
contract's `evalDigest` and a `passed = true` refutation of that evidence. -/
theorem lab_finding_requires_evidence {s : State} (h : Reachable s) {f : FindingRec}
    (hf : f ∈ s.lab.findings) :
    ∃ c ev rf,
      s.lab.contract = some c ∧
      ev ∈ s.lab.evidence ∧ ev.id = f.evidenceId ∧ ev.ok = true ∧ ev.evalDigest = c.evalDigest ∧
      rf ∈ s.lab.refutes ∧ rf.id = f.refuteId ∧ rf.evidenceId = f.evidenceId ∧ rf.passed = true ∧
      rf.originProvider = f.originProvider ∧ rf.refuterProvider = f.refuterProvider := by
  have hi := reachable_labInv h
  cases hc : s.lab.contract with
  | none =>
    have hnil := (hi.preInit hc).2.2.2.2.2.1
    rw [hnil] at hf
    cases hf
  | some c =>
    obtain ⟨⟨ev, hev, hevId, hevOk, hevDig⟩, ⟨rf, hrf, hrfId, hrfEv, hrfPass, hrfOrig, hrfRef⟩, _⟩ :=
      hi.findings c hc f hf
    exact ⟨c, ev, rf, rfl, hev, hevId, hevOk, hevDig, hrf, hrfId, hrfEv, hrfPass, hrfOrig, hrfRef⟩

/-! ### L3: Distinct-provider refutation when required by contract -/

/-- L3: Under a contract with `requireDistinctProvider = true`, every promoted finding in every
reachable state has `originProvider ≠ refuterProvider`. -/
theorem lab_refuter_distinct_provider {s : State} (h : Reachable s) {c : LabContract}
    (hc : s.lab.contract = some c) (hd : c.requireDistinctProvider = true)
    {f : FindingRec} (hf : f ∈ s.lab.findings) :
    f.originProvider ≠ f.refuterProvider :=
  ((reachable_labInv h).findings c hc f hf).2.2 hd

/-! ### L4: Immutable paths are protected from exclusive `acquire` and `covers` -/

/-- L4: Under a locked contract, any key `p` overlapping an immutable key `k ∈ c.immutableKeys`
can never be exclusively acquired (always refused) and `covers` is always `false`. -/
theorem lab_immutable_paths_protected {s : State} {c : LabContract} (hc : s.lab.contract = some c)
    {k p : String} (hk : k ∈ c.immutableKeys) (hov : overlaps p k = true) :
    (∀ a i e rs s', ⟨p, .exclusive⟩ ∈ rs → step s (.acquire a i e rs) ≠ .ok s') ∧
    (∀ i e, s.covers i e p = false) := by
  have himm : s.lab.isImmutable p = true := by
    unfold LabState.isImmutable LabContract.isImmutable
    rw [hc, List.any_eq_true]
    exact ⟨k, hk, hov⟩
  constructor
  · intro a i e rs s' hrs hstep
    have hblk : s.blocksImmutable rs = true := by
      unfold State.blocksImmutable
      rw [List.any_eq_true]
      exact ⟨⟨p, .exclusive⟩, hrs, by simp [himm]⟩
    simp only [step] at hstep
    split at hstep
    · cases hstep
    · obtain ⟨_, hstep⟩ := ite_err hstep
      obtain ⟨_, hstep⟩ := ite_err hstep
      obtain ⟨_, hstep⟩ := ite_err hstep
      obtain ⟨_, hstep⟩ := ite_err hstep
      obtain ⟨hnb, _⟩ := ite_err hstep
      exact hnb hblk
  · intro i e
    simp [State.covers, himm]

/-! ### L5: Budgets and rate window are bounded -/

/-- L5: In every reachable state under a locked contract, generation, branch count, spent cost,
and requests in the active rate window stay within the contract limits. -/
theorem lab_budget_bounded {s : State} (h : Reachable s) {c : LabContract}
    (hc : s.lab.contract = some c) :
    s.lab.currentGen ≤ c.maxGen ∧
    s.lab.branches.length ≤ c.maxBranches ∧
    s.lab.spentCost ≤ c.maxCost ∧
    s.lab.rateTimestamps.length ≤ c.maxRate :=
  (reachable_labInv h).budgets c hc

/-! ### L6: Accepted targets are in `allowedTargets`, not in `deniedTargets`, with allowed method -/

/-- L6: Any target accepted by `lab_check_target` belongs to `allowedTargets`, is absent from
`deniedTargets`, and uses an allowed HTTP method. -/
theorem lab_scope_target_allowed {s s' : State} {origin method : String} {now : Nat}
    (h : step s (.labCheckTarget origin method now) = .ok s') :
    ∃ c, s.lab.contract = some c ∧
      origin ∈ c.allowedTargets ∧
      origin ∉ c.deniedTargets ∧
      method ∈ c.allowedMethods := by
  simp only [step] at h
  cases hco : s.lab.contract with
  | none => rw [hco] at h; cases h
  | some c =>
    rw [hco] at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨hallow, _⟩ := ite_err h
    have hall : c.allowsTarget origin method = true := by
      cases ha : c.allowsTarget origin method
      · exact absurd ha hallow
      · rfl
    unfold LabContract.allowsTarget at hall
    simp only [Bool.and_eq_true, Bool.not_eq_true', List.contains_iff_mem] at hall
    have hnot : origin ∉ c.deniedTargets := by
      intro hmem
      have : c.deniedTargets.contains origin = true := List.contains_iff_mem.mpr hmem
      rw [this] at hall
      cases hall.1.2
    exact ⟨c, rfl, hall.1.1, hnot, hall.2⟩

end Kernel
