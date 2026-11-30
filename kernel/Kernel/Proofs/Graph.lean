/-
No circles: the task graph and the wait-for graph.

  * `Edge`/`Path`: task a waits (blocking) for task b. Ranks go strictly down along every edge, so the
    graph is a DAG in every reachable state (`no_dep_cycle`), however dependencies were added.
  * A new dependency is refused as `wouldCycle` only when it really closes a circle
    (`refuses_only_cycles`): old tasks may wait for new ones, nothing is held back for nothing.
  * `WaitsOn`: who waits for whom right now: for a dependency still to come, or for a resource another
    task holds. A potential (0 for holders, rank+1 otherwise) goes down along every wait, so nobody
    ever waits in a circle (`no_wait_cycle`) and some unfinished task is always waiting for no one
    (`someone_free`): deadlock freedom.
-/
import Kernel.Proofs.Step

namespace Kernel

/-- Task `a` waits (through a blocking dependency) for task `b`. -/
def Edge (s : State) (a b : Nat) : Prop :=
  ∃ t, s.tasks[a]? = some t ∧ ∃ d ∈ t.deps, d.blocking = true ∧ d.on = b

/-- A chain of waits from `a` to `b` (at least one step). -/
inductive Path (s : State) : Nat → Nat → Prop
  | edge {a b : Nat} : Edge s a b → Path s a b
  | cons {a b c : Nat} : Edge s a b → Path s b c → Path s a c

theorem edge_rank {s : State} {a b : Nat} (hs : Inv s) (h : Edge s a b) : s.rankOf b < s.rankOf a := by
  obtain ⟨t, ht, d, hd, hb, rfl⟩ := h
  rw [rankOf_some ht]
  exact (hs.deps a t ht d hd).2 hb

theorem path_rank {s : State} {a b : Nat} (hs : Inv s) (h : Path s a b) : s.rankOf b < s.rankOf a := by
  induction h with
  | edge he => exact edge_rank hs he
  | cons he _ ih => exact Nat.lt_trans ih (edge_rank hs he)

/-- The task graph never has a circle, in any reachable state. -/
theorem no_dep_cycle {s : State} (h : Reachable s) (a : Nat) : ¬ Path s a a := fun hp =>
  Nat.lt_irrefl _ (path_rank (reachable_inv h) hp)

/-! ### Refused only for a real circle -/

/-- Everything `above` collects really waits (a chain of blocking dependencies) for `i`. -/
theorem grow_sound {s : State} {i : Nat} {S : List Nat} (hS : ∀ x ∈ S, x = i ∨ Path s x i) :
    ∀ x ∈ s.grow S, x = i ∨ Path s x i := by
  intro x hx
  unfold State.grow at hx
  rcases List.mem_append.mp hx with hx | hx
  · exact hS x hx
  · rw [List.mem_filter] at hx
    obtain ⟨_, hx⟩ := hx
    simp only [Bool.and_eq_true, Bool.not_eq_true'] at hx
    obtain ⟨_, hx⟩ := hx
    split at hx
    · next u hu =>
      rw [List.any_eq_true] at hx
      obtain ⟨d, hd, hdb⟩ := hx
      simp only [Bool.and_eq_true, List.contains_iff_mem] at hdb
      obtain ⟨hb, hin⟩ := hdb
      have he : Edge s x d.on := ⟨u, hu, d, hd, hb, rfl⟩
      rcases hS d.on hin with h | h
      · rw [h] at he; exact .inr (.edge he)
      · exact .inr (.cons he h)
    · cases hx

theorem growN_sound {s : State} {i : Nat} :
    ∀ (n : Nat) {S : List Nat}, (∀ x ∈ S, x = i ∨ Path s x i) → ∀ x ∈ s.growN n S, x = i ∨ Path s x i
  | 0, _, hS => hS
  | n + 1, _, hS => growN_sound n (grow_sound hS)

theorem above_sound {s : State} {i x : Nat} (h : x ∈ s.above i) : x = i ∨ Path s x i := by
  unfold State.above at h
  exact growN_sound _ (fun y hy => .inl (List.mem_singleton.mp hy)) x h

theorem addWait_cycle {s : State} {i : Nat} {t : Task} {d : Dep} {st : Status} {dr : Bool}
    (h : s.addWait i t d st dr = .error .wouldCycle) : Path s d.on i := by
  unfold State.addWait at h
  by_cases h1 : d.on ≥ s.tasks.length ∨ d.on = i
  · simp only [h1, ↓reduceIte] at h; cases h
  · simp only [h1, ↓reduceIte] at h
    by_cases h2 : d.blocking = false
    · simp only [h2, ↓reduceIte] at h; cases h
    · simp only [h2, ↓reduceIte] at h
      by_cases h3 : (s.above i).contains d.on = true
      · rcases above_sound (by simpa using h3) with he | hp
        · exact absurd (.inr he) h1
        · exact hp
      · simp only [h3, Bool.false_eq_true, ↓reduceIte] at h
        by_cases h4 : s.closedUp (s.above i) = false
        · simp only [h4, ↓reduceIte] at h; cases h
        · simp only [h4, ↓reduceIte] at h; cases h

theorem ite_eq {α : Type} {p : Prop} [Decidable p] {a b x : α} (h : (if p then a else b) = x) :
    (p ∧ a = x) ∨ (¬p ∧ b = x) := by
  by_cases hp : p
  · exact .inl ⟨hp, by simpa [hp] using h⟩
  · exact .inr ⟨hp, by simpa [hp] using h⟩

/-- A new wait is refused as a circle only when the task waited for already waits (through a chain)
for the task that wants to wait: adding it really would close a circle. Old tasks may wait for new
ones; nothing else is held back. -/
theorem refuses_only_cycles {s : State} {a : String} {i : Nat} {d : Dep}
    (h : step s (.addDep a i d) = .error .wouldCycle) : Path s d.on i := by
  simp only [step] at h
  split at h
  · cases h
  · next t _ =>
    rcases ite_eq h with ⟨_, h⟩ | ⟨_, h⟩
    · exact addWait_cycle h
    · rcases ite_eq h with ⟨_, h⟩ | ⟨_, h⟩
      · rcases ite_eq h with ⟨_, h⟩ | ⟨_, h⟩
        · cases h
        · exact addWait_cycle h
      · cases h

/-- The same for a running task pausing to wait (`await`). -/
theorem await_refuses_only_cycles {s : State} {a : String} {i e : Nat} {d : Dep}
    (h : step s (.await a i e d) = .error .wouldCycle) : Path s d.on i := by
  simp only [step] at h
  split at h
  · cases h
  · next t _ =>
    rcases ite_eq h with ⟨_, h⟩ | ⟨_, h⟩
    · cases h
    · rcases ite_eq h with ⟨_, h⟩ | ⟨_, h⟩
      · cases h
      · rcases ite_eq h with ⟨_, h⟩ | ⟨_, h⟩
        · cases h
        · rcases ite_eq h with ⟨_, h⟩ | ⟨_, h⟩
          · cases h
          · exact addWait_cycle h

/-! ### The wait-for graph: dependencies and resources together -/

/-- Not finished: neither done nor cancelled. -/
def NonFinal (s : State) (k : Nat) : Prop :=
  ∃ t, s.tasks[k]? = some t ∧ t.status ≠ .done ∧ t.status ≠ .cancelled

/-- Is this lock the merge (a `merge:` resource held exclusively)? -/
def isMergeLock (l : Lock) : Bool := l.res.mode == .exclusive && l.res.key.startsWith "merge:"

/-- Task `a` waits for task `b` right now. Every kind of blocking at once (the composed graph):
  * a dependency still to come from unfinished `b`: a whole task (hard), an artifact, a merge, or an
    answer to a question (a question to another agent is a task the asker awaits);
  * the merge of a done task, while `b` holds the merge (whoever merges must finish first);
  * a resource `b` holds that clashes with one `a` asked for: files, the merge, worker slots
    (a provider's N slots are N exclusive resources `slot:<provider>#k`). -/
def WaitsOn (s : State) (a b : Nat) : Prop :=
  ∃ t, s.tasks[a]? = some t ∧
    ((t.status ≠ .done ∧ t.status ≠ .cancelled ∧
        ∃ d ∈ t.deps, d.blocking = true ∧ d.on = b ∧ s.met d = false ∧ NonFinal s b) ∨
     (t.status ≠ .done ∧ t.status ≠ .cancelled ∧
        ∃ d ∈ t.deps, d.kind = .merge ∧ s.met d = false ∧ s.statusOf d.on = some .done ∧
          ∃ l ∈ s.locks, l.task = b ∧ b ≠ a ∧ isMergeLock l = true) ∨
     (t.wants ≠ [] ∧ ∃ r ∈ t.wants, ∃ l ∈ s.locks, l.task = b ∧ b ≠ a ∧ clashRes r l.res = true))

/-- A chain of waits. -/
inductive WaitPath (s : State) : Nat → Nat → Prop
  | edge {a b : Nat} : WaitsOn s a b → WaitPath s a b
  | cons {a b c : Nat} : WaitsOn s a b → WaitPath s b c → WaitPath s a c

/-- The potential: 0 for a task holding resources, rank + 1 otherwise. -/
def State.pot (s : State) (k : Nat) : Nat := if s.holds k then 0 else s.rankOf k + 1

theorem waits_down {s : State} {a b : Nat} (hs : Inv s) (h : WaitsOn s a b) : s.pot b < s.pot a := by
  obtain ⟨t, ht, h⟩ := h
  rcases h with ⟨hnd, _, d, hd, hb, rfl, hm, _⟩ | ⟨_, _, d, hd, _, hm, _, l, hl, rfl, _, _⟩ |
    ⟨hw, r, _, l, hl, rfl, _, _⟩
  · -- waiting on a dependency: not running, so it holds nothing; ranks go down
    have hnr : t.status ≠ .running := by
      intro hr
      have := hs.ready a t ht (.inl hr)
      unfold State.depsMet at this
      rw [List.all_eq_true] at this
      rw [this d hd] at hm
      cases hm
    have hna : s.holds a = false := not_holds hs ht hnr
    have hlt := (hs.deps a t ht d hd).2 hb
    have hpa : s.pot a = t.rank + 1 := by simp [State.pot, hna, rankOf_some ht]
    have hpb : s.pot d.on ≤ s.rankOf d.on + 1 := by unfold State.pot; split <;> omega
    omega
  · -- waiting for a merge: not running, so it holds nothing; the merger holds the merge
    have hnr : t.status ≠ .running := by
      intro hr
      have := hs.ready a t ht (.inl hr)
      unfold State.depsMet at this
      rw [List.all_eq_true] at this
      rw [this d hd] at hm
      cases hm
    have hna : s.holds a = false := not_holds hs ht hnr
    have hhb : s.holds l.task = true := by
      unfold State.holds
      rw [List.any_eq_true]
      exact ⟨l, hl, by simp⟩
    unfold State.pot
    rw [hna, hhb]
    simp
  · -- waiting on a resource: it holds nothing, the holder holds something
    have hna := (hs.wants a t ht hw).2
    have hhb : s.holds l.task = true := by
      unfold State.holds
      rw [List.any_eq_true]
      exact ⟨l, hl, by simp⟩
    unfold State.pot
    rw [hna, hhb]
    simp

theorem waitPath_down {s : State} {a b : Nat} (hs : Inv s) (h : WaitPath s a b) : s.pot b < s.pot a := by
  induction h with
  | edge he => exact waits_down hs he
  | cons he _ ih => exact Nat.lt_trans ih (waits_down hs he)

/-- Nobody ever waits in a circle, counting resources as well as dependencies. -/
theorem no_wait_cycle {s : State} (h : Reachable s) (a : Nat) : ¬ WaitPath s a a := fun hp =>
  Nat.lt_irrefl _ (waitPath_down (reachable_inv h) hp)

theorem waits_target {s : State} {a b : Nat} (hs : Inv s) (h : WaitsOn s a b) : NonFinal s b := by
  obtain ⟨t, _, h⟩ := h
  rcases h with ⟨_, _, d, _, _, rfl, _, hnf⟩ | ⟨_, _, _, _, _, _, _, l, hl, rfl, _, _⟩ |
    ⟨_, _, _, l, hl, rfl, _, _⟩
  · exact hnf
  · obtain ⟨u, hu, hr⟩ := hs.lockRun l hl
    exact ⟨u, hu, by rw [hr]; decide, by rw [hr]; decide⟩
  · obtain ⟨u, hu, hr⟩ := hs.lockRun l hl
    exact ⟨u, hu, by rw [hr]; decide, by rw [hr]; decide⟩

theorem someone_free_aux {s : State} (hs : Inv s) :
    ∀ (n a : Nat), s.pot a ≤ n → NonFinal s a → ∃ b, NonFinal s b ∧ ∀ c, ¬ WaitsOn s b c := by
  intro n
  induction n with
  | zero =>
    intro a hp ha
    refine ⟨a, ha, fun c hc => ?_⟩
    have := waits_down hs hc
    omega
  | succ n ih =>
    intro a hp ha
    by_cases hw : ∃ c, WaitsOn s a c
    · obtain ⟨c, hc⟩ := hw
      exact ih c (by have := waits_down hs hc; omega) (waits_target hs hc)
    · exact ⟨a, ha, fun c hc => hw ⟨c, hc⟩⟩

/-- Whenever there is unfinished work, some unfinished task is waiting for nobody: its holder (or
anyone, if nobody holds it) can act on it. -/
theorem someone_free {s : State} (h : Reachable s) {a : Nat} (ha : NonFinal s a) :
    ∃ b, NonFinal s b ∧ ∀ c, ¬ WaitsOn s b c :=
  someone_free_aux (reachable_inv h) _ a (Nat.le_refl _) ha

/-- What "waiting for nobody" means for a task: everything it needs is there, or comes from a task that
is already finished (done, so a merge may still be due; or cancelled, so it will never come). -/
theorem free_needs {s : State} {b : Nat} {t : Task} (ht : s.tasks[b]? = some t)
    (hnd : t.status ≠ .done) (hnc : t.status ≠ .cancelled) (hfree : ∀ c, ¬ WaitsOn s b c) :
    ∀ d ∈ t.deps, d.blocking = true → s.met d = true ∨ ¬ NonFinal s d.on := by
  intro d hd hb
  by_cases hm : s.met d = true
  · exact .inl hm
  · refine .inr fun hnf => hfree d.on ⟨t, ht, .inl ⟨hnd, hnc, d, hd, hb, rfl, (by simpa using hm), hnf⟩⟩

/-- The four properties, kept apart.
  * Safety: every reachable state satisfies `Inv` (`reachable_inv`).
  * Deadlock freedom: nobody waits in a circle, and someone is always free (`DeadlockFree`).
  * Liveness: every task eventually finishes. This needs the agents to keep acting and leases to run
    out on silent ones; the kernel cannot promise what the agents do. What the kernel does promise is
    the part it controls: someone is always free to act (above), a holder's own moves need nothing
    from others (`start_ok`, `finish_ok`, Kernel/Proofs/Concurrency.lean), and a silent holder's task
    comes back with `expire`.
  * Termination: no task is worked on forever: it is claimed at most `cap` times (`claims_bounded`,
    Kernel/Proofs/Fencing.lean). -/
def DeadlockFree : Prop :=
  ∀ s, Reachable s → (∀ a, ¬ WaitPath s a a) ∧ (∀ a, NonFinal s a → ∃ b, NonFinal s b ∧ ∀ c, ¬ WaitsOn s b c)

theorem deadlock_free : DeadlockFree := fun _ h => ⟨no_wait_cycle h, fun _ ha => someone_free h ha⟩

end Kernel
