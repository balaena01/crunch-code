/-
Fencing and termination.

  * A move carrying an old epoch is refused (`stale_refused`, `stale_refused_more`): when a lease ran
    out and someone else took the task, the old holder's late result cannot land.
  * Epochs only go up, claims and handoffs raise them (`step_counters`), so once a task changed
    hands every earlier token stays stale.
  * Termination of the work: in any run of commands, a task is claimed at most `cap` times in total
    (`claims_bounded`).
  * A concrete reachable state with two workers running at once, each holding the same file in its own
    worktree (`two_workers_same_file`).
-/
import Kernel.Proofs.Concurrency

namespace Kernel

/-- A permitted write belongs to a running task at the given epoch with a live lease. -/
theorem covers_live {s : State} {i e : Nat} {p : String} (h : s.covers i e p = true) :
    ∃ t, s.tasks[i]? = some t ∧ t.status = .running ∧ t.epoch = e ∧ s.now ≤ t.lease := by
  cases ht : s.tasks[i]? with
  | none => simp [State.covers, State.heldResources, ht] at h
  | some t =>
    by_cases live : t.status = .running ∧ t.epoch = e ∧ s.now ≤ t.lease
    · exact ⟨t, rfl, live⟩
    · simp [State.covers, State.heldResources, ht, live] at h

/-- The epoch a one-task move carries (the holder's token), if any. -/
def Cmd.token : Cmd → Option Nat
  | .handoff _ _ e _ | .release _ _ e | .start _ _ e | .resume _ _ e | .publish _ _ e _
  | .finish _ _ e _ | .renew _ _ e _ => some e
  | _ => none

/-- A holder's move with an old epoch is refused. -/
theorem stale_refused {s s' : State} {c : Cmd} {i e : Nat} {t : Task} (hi : c.target = some i)
    (hk : c.token = some e) (ht : s.tasks[i]? = some t) (he : t.epoch ≠ e) : step s c ≠ .ok s' := by
  intro h
  rw [step_local hi] at h
  obtain ⟨t', ht', hc, -⟩ := localStep_ok h
  rw [ht] at ht'
  cases ht'
  cases c <;> simp only [Cmd.token, Option.some.injEq, reduceCtorEq] at hk <;> subst hk <;>
    simp only [Cmd.check] at hc
  all_goals
    obtain ⟨_, hc⟩ := ite_none hc
    obtain ⟨_, hc⟩ := ite_none hc
    obtain ⟨h3, -⟩ := ite_none hc
    exact h3 he

/-- The same for the moves that take resources, give them back, or pause to wait. -/
theorem stale_refused_more {s s' : State} {a : String} {i e : Nat} {t : Task} (ht : s.tasks[i]? = some t)
    (he : t.epoch ≠ e) :
    (∀ rs, step s (.acquire a i e rs) ≠ .ok s') ∧ (∀ key, step s (.unlock a i e key) ≠ .ok s') ∧
    (∀ d, step s (.await a i e d) ≠ .ok s') := by
  refine ⟨fun rs => ?_, fun key => ?_, fun d => ?_⟩ <;> simp [step, ht, he] <;> (repeat' split) <;> simp

/-! ### Counters only go up -/

/-- The task a move claims, if it is a claim. -/
def Cmd.claims : Cmd → Option Nat
  | .claim _ i _ => some i
  | _ => none

theorem counters_upd {s : State} {k i : Nat} {tk t t2 : Task} {d : Bool} (hk : s.tasks[k]? = some tk)
    (ht : s.tasks[i]? = some t) :
    ∃ t', (s.upd k t2 d).tasks[i]? = some t' ∧ (i = k → t' = t2 ∧ t = tk) ∧ (i ≠ k → t' = t) := by
  by_cases h : i = k
  · subst h
    rw [ht] at hk
    cases hk
    exact ⟨t2, getElem?_upd_self ht, fun _ => ⟨rfl, rfl⟩, fun h => absurd rfl h⟩
  · exact ⟨t, by rw [getElem?_upd_ne hk h]; exact ht, fun h' => absurd h' h, fun _ => rfl⟩

theorem addWait_counters {s s' : State} {k : Nat} {t0 tk : Task} {d : Dep} {st : Status} {dr : Bool}
    (h0 : s.tasks[k]? = some t0) (hc : tk.cap = t0.cap ∧ tk.epoch = t0.epoch ∧ tk.attempts = t0.attempts)
    (h : s.addWait k tk d st dr = .ok s') {i : Nat} {t : Task} (ht : s.tasks[i]? = some t) :
    ∃ t', s'.tasks[i]? = some t' ∧ t'.cap = t.cap ∧ t'.epoch = t.epoch ∧ t'.attempts = t.attempts := by
  unfold State.addWait at h
  obtain ⟨_, h⟩ := ite_err h
  rcases ite_ok h with ⟨_, h⟩ | ⟨_, h⟩
  · cases h
    obtain ⟨t', h1, h2, h3⟩ := counters_upd (t2 := { tk with deps := d :: tk.deps, status := st }) (d := dr) h0 ht
    refine ⟨t', h1, ?_⟩
    by_cases hik : i = k
    · obtain ⟨rfl, -⟩ := h2 hik
      subst hik
      rw [ht] at h0
      cases h0
      exact hc
    · rw [h3 hik]
      exact ⟨rfl, rfl, rfl⟩
  · simp only at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    cases h
    have hb : ∀ (j : Nat) (u : Task), s.tasks[j]? = some u →
        ∃ ub, (s.bump (s.above k) (s.rankOf d.on + 1 - tk.rank)).tasks[j]? = some ub ∧
          ub.cap = u.cap ∧ ub.epoch = u.epoch ∧ ub.attempts = u.attempts := by
      intro j u hu
      refine ⟨if (s.above k).contains j then { u with rank := u.rank + (s.rankOf d.on + 1 - tk.rank) } else u, ?_, ?_⟩
      · rw [getElem?_bump, hu]; rfl
      · split <;> exact ⟨rfl, rfl, rfl⟩
    obtain ⟨tkb, hkb, -⟩ := hb k t0 h0
    obtain ⟨tb, htb, hcb⟩ := hb i t ht
    obtain ⟨t', h1, h2, h3⟩ := counters_upd (t2 := { tk with deps := d :: tk.deps, status := st, rank := tk.rank + (s.rankOf d.on + 1 - tk.rank) }) (d := dr) hkb htb
    refine ⟨t', h1, ?_⟩
    by_cases hik : i = k
    · obtain ⟨rfl, -⟩ := h2 hik
      subst hik
      rw [ht] at h0
      cases h0
      exact hc
    · rw [h3 hik]
      exact hcb

theorem eff_counters (c : Cmd) (t : Task) (now : Nat) :
    (c.eff t now).cap = t.cap ∧ t.epoch ≤ (c.eff t now).epoch ∧
      (c.eff t now).attempts = t.attempts + (if c.claims.isSome then 1 else 0) := by
  cases c <;> simp [Cmd.eff, Cmd.claims]

theorem claims_target {c : Cmd} {j : Nat} (h : c.claims = some j) : c.target = some j := by
  cases c <;> simp_all [Cmd.claims, Cmd.target]

theorem claims_isSome_iff {c : Cmd} {k : Nat} (hk : c.target = some k) :
    (if c.claims.isSome then 1 else 0) = (if c.claims = some k then 1 else 0) := by
  cases c <;> simp_all [Cmd.claims, Cmd.target]

theorem claims_ne {c : Cmd} {i k : Nat} (hk : c.target = some k) (h : i ≠ k) : c.claims ≠ some i := by
  intro hc
  have := claims_target hc
  rw [hk] at this
  cases this
  exact h rfl

theorem local_counters {s s' : State} {c : Cmd} {k : Nat} (hk : c.target = some k) (h : step s c = .ok s')
    {i : Nat} {t : Task} (ht : s.tasks[i]? = some t) :
    ∃ t', s'.tasks[i]? = some t' ∧ t'.cap = t.cap ∧ t.epoch ≤ t'.epoch ∧
      t'.attempts = t.attempts + (if c.claims = some i then 1 else 0) := by
  rw [step_local hk] at h
  obtain ⟨tk, htk, _, rfl⟩ := localStep_ok h
  obtain ⟨t', h1, h2, h3⟩ := counters_upd (t2 := c.eff tk s.now) (d := c.drops) htk ht
  refine ⟨t', h1, ?_⟩
  by_cases hik : i = k
  · obtain ⟨rfl, rfl⟩ := h2 hik
    obtain ⟨e1, e2, e3⟩ := eff_counters c t s.now
    refine ⟨e1, e2, ?_⟩
    rw [e3, hik, claims_isSome_iff hk]
  · rw [h3 hik]
    exact ⟨rfl, Nat.le_refl _, by simp [claims_ne hk hik]⟩

/-- What a move can do to a task's counters: the cap never changes, the epoch never goes down, and the
number of claims goes up by one exactly when the move is an accepted claim of that task. -/
theorem step_counters {s s' : State} {c : Cmd} (h : step s c = .ok s') {i : Nat} {t : Task}
    (ht : s.tasks[i]? = some t) :
    ∃ t', s'.tasks[i]? = some t' ∧ t'.cap = t.cap ∧ t.epoch ≤ t'.epoch ∧
      t'.attempts = t.attempts + (if c.claims = some i then 1 else 0) := by
  cases c with
  | post a deps cap =>
    simp only [step] at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    cases h
    exact ⟨t, by show (s.tasks ++ _)[i]? = some t; rw [List.getElem?_append_left (lt_of_some ht)]; exact ht,
      rfl, Nat.le_refl _, by simp [Cmd.claims]⟩
  | addDep a k d =>
    simp only [step] at h
    split at h
    · cases h
    · next tk hk =>
      have key : ∀ {st : Status}, s.addWait k tk d st false = .ok s' →
          ∃ t', s'.tasks[i]? = some t' ∧ t'.cap = t.cap ∧ t.epoch ≤ t'.epoch ∧
            t'.attempts = t.attempts + (if (Cmd.addDep a k d).claims = some i then 1 else 0) := by
        intro st hw
        obtain ⟨t', h1, h2, h3, h4⟩ := addWait_counters hk ⟨rfl, rfl, rfl⟩ hw ht
        exact ⟨t', h1, h2, by omega, by simp [Cmd.claims, h4]⟩
      rcases ite_ok h with ⟨_, h⟩ | ⟨_, h⟩
      · exact key h
      · rcases ite_ok h with ⟨_, h⟩ | ⟨_, h⟩
        · obtain ⟨_, h⟩ := ite_err h
          exact key h
        · cases h
  | await a k e d =>
    simp only [step] at h
    split at h
    · cases h
    · next tk hk =>
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨t', h1, h2, h3, h4⟩ := addWait_counters (tk := { tk with wants := [] }) hk ⟨rfl, rfl, rfl⟩ h ht
      exact ⟨t', h1, h2, by omega, by simp [Cmd.claims, h4]⟩
  | acquire a k e rs =>
    simp only [step] at h
    split at h
    · cases h
    · next tk hk =>
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      rcases ite_ok h with ⟨_, h⟩ | ⟨_, h⟩
      · cases h
        obtain ⟨t', h1, h2, h3⟩ := counters_upd (t2 := { tk with wants := rs }) (d := false) hk ht
        refine ⟨t', h1, ?_⟩
        by_cases hik : i = k
        · obtain ⟨rfl, rfl⟩ := h2 hik; simp [Cmd.claims]
        · rw [h3 hik]; simp [Cmd.claims]
      · cases h
        obtain ⟨t', h1, h2, h3⟩ := counters_upd (t2 := { tk with wants := [] }) (d := false) hk ht
        refine ⟨t', h1, ?_⟩
        by_cases hik : i = k
        · obtain ⟨rfl, rfl⟩ := h2 hik; simp [Cmd.claims]
        · rw [h3 hik]; simp [Cmd.claims]
  | unlock a k e key =>
    simp only [step] at h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      cases h
      exact ⟨t, ht, rfl, Nat.le_refl _, by simp [Cmd.claims]⟩
  | tick n =>
    simp only [step] at h
    cases h
    exact ⟨t, ht, rfl, Nat.le_refl _, by simp [Cmd.claims]⟩
  | labInit c =>
    simp only [step] at h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    obtain ⟨_, h⟩ := ite_err h
    cases h
    exact ⟨t, ht, rfl, Nat.le_refl _, by simp [Cmd.claims]⟩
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
      exact ⟨t, ht, rfl, Nat.le_refl _, by simp [Cmd.claims]⟩
  | labCheckTarget origin method now =>
    simp only [step] at h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      cases h
      exact ⟨t, ht, rfl, Nat.le_refl _, by simp [Cmd.claims]⟩
  | labRecordEvidence evidId branchId ok evalDigest =>
    simp only [step] at h
    split at h
    · cases h
    · obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      obtain ⟨_, h⟩ := ite_err h
      cases h
      exact ⟨t, ht, rfl, Nat.le_refl _, by simp [Cmd.claims]⟩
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
          exact ⟨t, ht, rfl, Nat.le_refl _, by simp [Cmd.claims]⟩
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
          exact ⟨t, ht, rfl, Nat.le_refl _, by simp [Cmd.claims]⟩
  | claim | handoff | release | start | resume | publish | finish | renew | retry | cancel | expire | merge =>
    exact local_counters rfl h ht


/-! ### Termination: bounded claims -/

def accepted (s : State) (c : Cmd) : Bool :=
  match step s c with
  | .ok _ => true
  | .error _ => false

/-- How many claims of task `i` a run of commands gets accepted. -/
def claimsIn (i : Nat) : State → List Cmd → Nat
  | _, [] => 0
  | s, c :: cs => (if c.claims = some i ∧ accepted s c = true then 1 else 0) + claimsIn i (exec s c) cs

/-- Whatever commands come, task `i` is claimed at most `cap` times in total: no task is worked on
forever. -/
theorem claims_bounded : ∀ (cs : List Cmd) {s : State} {i : Nat} {t : Task}, Inv s →
    s.tasks[i]? = some t → claimsIn i s cs + t.attempts ≤ t.cap
  | [], _, i, t, hs, ht => by simp [claimsIn]; exact hs.cap i t ht
  | c :: cs, s, i, t, hs, ht => by
    unfold claimsIn
    cases hst : step s c with
    | error e =>
      have hx : exec s c = s := by simp [exec, hst]
      have ha : accepted s c = false := by simp [accepted, hst]
      rw [hx]
      have := claims_bounded cs hs ht
      simp [ha]
      omega
    | ok s' =>
      have hx : exec s c = s' := by simp [exec, hst]
      have ha : accepted s c = true := by simp [accepted, hst]
      rw [hx]
      obtain ⟨t', h1, h2, _, h4⟩ := step_counters hst ht
      have := claims_bounded cs (step_inv hs hst) h1
      rw [h2, h4] at this
      by_cases hc : c.claims = some i
      · simp [hc, ha] at this ⊢
        omega
      · simp [hc] at this ⊢
        omega

/-! ### A concrete run -/

theorem reachable_foldl : ∀ (cs : List Cmd) {s : State}, Reachable s → Reachable (cs.foldl exec s)
  | [], _, h => h
  | c :: cs, _, h => reachable_foldl cs (.next c h)

private def startTwoWorkers : List Cmd :=
  [.post "A" [] 1, .post "B" [] 1, .claim "A" 0 10, .claim "B" 1 10, .start "A" 0 1, .start "B" 1 1]

/-- Two workers in two worktrees of the same repository. -/
def twoWorkers : List Cmd := startTwoWorkers ++
  [.acquire "A" 0 1 [⟨"fs:/data/worktrees/r1/t0/src/app.js", .exclusive⟩],
   .acquire "B" 1 1 [⟨"fs:/data/worktrees/r1/t1/src/app.js", .exclusive⟩]]

/-- A reachable state where both run at once and each holds src/app.js of its own worktree exclusively. -/
theorem two_workers_same_file : ∃ s, Reachable s ∧ s.tasks.map Task.status = [.running, .running] ∧
    s.locks.map (·.task) = [1, 0] :=
  ⟨twoWorkers.foldl exec {}, reachable_foldl _ .init, by decide, by decide⟩

/-- Two Swarm workers ask for the same repository-relative file. The first holds it and the second waits. -/
theorem two_workers_same_relative_file :
    let r : Res := ⟨"fs:src/app.js", .exclusive⟩
    ∃ s, Reachable s ∧ s.tasks.map Task.status = [.running, .running] ∧
      s.locks = [⟨r, 0⟩] ∧ s.tasks.map Task.wants = [[], [r]] := by
  intro r
  let cmds := startTwoWorkers ++ [.acquire "A" 0 1 [r], .acquire "B" 1 1 [r]]
  exact ⟨cmds.foldl exec {}, reachable_foldl _ .init, by decide, by decide, by decide⟩

end Kernel
