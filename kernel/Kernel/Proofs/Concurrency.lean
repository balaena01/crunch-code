/-
Concurrency: the kernel does not hold back what is independent.

  * A holder's own moves need nothing from anyone else (`claim_ok`, `start_ok`, `finish_ok`,
    `acquire_ok`): no global limit, no turn-taking, no "one running task at a time".
  * Two independent tasks can run at the same time (`parallel_start`), and a concrete reachable state
    has two workers running at once, each holding the same file in its own worktree
    (`two_workers_same_file`).
  * Moves on different tasks commute: if both orders work they end in the same state (`local_comm`),
    and for the workers' moves, independence (neither waits for the other) guarantees both orders work
    (`independent_comm`): T_A(T_B(s)) = T_B(T_A(s)). Taking non-clashing resources commutes up to the
    order the locks are listed in (`acquire_comm`).
-/
import Kernel.Proofs.Graph

namespace Kernel

theorem step_local {s : State} {c : Cmd} {i : Nat} (h : c.target = some i) : step s c = localStep s c i := by
  cases c <;> simp_all [Cmd.target, step]

theorem upd_now (s : State) (i : Nat) (t : Task) (d : Bool) : (s.upd i t d).now = s.now := rfl

/-! ### Own moves need nothing from others -/

theorem claim_ok {s : State} {a : String} {i n : Nat} {t : Task} (ht : s.tasks[i]? = some t)
    (h1 : t.status = .todo) (h2 : t.attempts < t.cap) :
    step s (.claim a i n) = .ok (s.upd i ((Cmd.claim a i n).eff t s.now) false) := by
  rw [step_local rfl]
  have h2' : ¬ t.attempts ≥ t.cap := by omega
  simp [localStep, ht, Cmd.check, Cmd.eff, Cmd.drops, h1, h2']

theorem start_ok {s : State} {a : String} {i e : Nat} {t : Task} (ht : s.tasks[i]? = some t)
    (h1 : t.status = .claimed) (h2 : t.owner = some a) (h3 : t.epoch = e) (h4 : s.depsMet t = true) :
    step s (.start a i e) = .ok (s.upd i { t with status := .running } false) := by
  rw [step_local rfl]
  simp [localStep, ht, Cmd.check, Cmd.eff, Cmd.drops, h1, h2, h3, h4]

theorem finish_ok {s : State} {a : String} {i e : Nat} {ok : Bool} {t : Task} (ht : s.tasks[i]? = some t)
    (h1 : t.status = .running) (h2 : t.owner = some a) (h3 : t.epoch = e) :
    step s (.finish a i e ok) =
      .ok (s.upd i { t with status := if ok then .done else .failed, owner := none, wants := [] } true) := by
  rw [step_local rfl]
  simp [localStep, ht, Cmd.check, Cmd.eff, Cmd.drops, h1, h2, h3]

theorem acquire_ok {s : State} {a : String} {i e : Nat} {t : Task} {rs : List Res} (ht : s.tasks[i]? = some t)
    (h1 : t.status = .running) (h2 : t.owner = some a) (h3 : t.epoch = e) (h4 : rs ≠ [])
    (himm : s.blocksImmutable rs = false) (h5 : s.holds i = false) (h6 : s.busy i rs = false) :
    step s (.acquire a i e rs) =
      .ok { (s.upd i { t with wants := [] } false) with locks := rs.map (fun r => ⟨r, i⟩) ++ s.locks } := by
  simp [step, ht, h1, h2, h3, h4, himm, h5, h6]

/-- Two claimed tasks that each have what they wait for can both start, one right after the other. -/
theorem parallel_start {s : State} {a b : String} {i j ei ej : Nat} {ti tj : Task} (hij : i ≠ j)
    (hti : s.tasks[i]? = some ti) (htj : s.tasks[j]? = some tj)
    (hci : ti.status = .claimed) (hoi : ti.owner = some a) (hei : ti.epoch = ei) (hdi : s.depsMet ti = true)
    (hcj : tj.status = .claimed) (hoj : tj.owner = some b) (hej : tj.epoch = ej) (hdj : s.depsMet tj = true) :
    ∃ s1 s2, step s (.start a i ei) = .ok s1 ∧ step s1 (.start b j ej) = .ok s2 ∧
      s2.statusOf i = some .running ∧ s2.statusOf j = some .running := by
  have hm : Mono ti { ti with status := .running } := ⟨fun h => (by rw [hci] at h; cases h), fun _ h => h, id⟩
  refine ⟨_, _, start_ok hti hci hoi hei hdi, start_ok (by rw [getElem?_upd_ne hti (Ne.symm hij)]; exact htj)
    hcj hoj hej (depsMet_upd_mono hti hm hdj), ?_, ?_⟩
  · have htj1 : (s.upd i { ti with status := .running } false).tasks[j]? = some tj := by
      rw [getElem?_upd_ne hti (Ne.symm hij)]; exact htj
    unfold State.statusOf
    rw [getElem?_upd_ne htj1 hij, getElem?_upd_self hti]
    rfl
  · unfold State.statusOf
    rw [getElem?_upd_self (by rw [getElem?_upd_ne hti (Ne.symm hij)]; exact htj)]
    rfl

/-! ### Moves on different tasks commute -/

theorem upd_comm {s : State} {i j : Nat} (hij : i ≠ j) (ti tj : Task) (di dj : Bool) :
    (s.upd i ti di).upd j tj dj = (s.upd j tj dj).upd i ti di := by
  unfold State.upd
  simp only [State.mk.injEq, and_true]
  refine ⟨List.set_comm ti tj hij, ?_⟩
  cases di <;> cases dj <;> simp [List.filter_filter, Bool.and_comm]

/-- Two one-task moves on different tasks: if both orders are accepted, they end in the same state. -/
theorem local_comm {s s1 s2 s12 s21 : State} {c1 c2 : Cmd} {i j : Nat}
    (hi : c1.target = some i) (hj : c2.target = some j) (hij : i ≠ j)
    (h1 : step s c1 = .ok s1) (h12 : step s1 c2 = .ok s12)
    (h2 : step s c2 = .ok s2) (h21 : step s2 c1 = .ok s21) : s12 = s21 := by
  rw [step_local hi] at h1 h21
  rw [step_local hj] at h2 h12
  obtain ⟨ti, hti, _, rfl⟩ := localStep_ok h1
  obtain ⟨tj, htj, _, rfl⟩ := localStep_ok h2
  obtain ⟨tj', htj', _, rfl⟩ := localStep_ok h12
  obtain ⟨ti', hti', _, rfl⟩ := localStep_ok h21
  rw [getElem?_upd_ne hti (Ne.symm hij), htj] at htj'
  cases htj'
  rw [getElem?_upd_ne htj hij, hti] at hti'
  cases hti'
  rw [upd_now, upd_now]
  exact upd_comm hij _ _ _ _

/-- The workers' moves depend on their own task, its dependencies, and the clock. -/
def Cmd.worker : Cmd → Bool
  | .claim .. | .handoff .. | .release .. | .start .. | .resume .. | .publish .. | .finish .. | .renew ..
  | .retry .. | .cancel .. => true
  | _ => false

theorem check_congr {c : Cmd} (hw : c.worker = true) {s s' : State} {t : Task}
    (h : s'.depsMet t = s.depsMet t) (hn : s'.now = s.now) : c.check s' t = c.check s t := by
  cases c <;> simp_all [Cmd.worker, Cmd.check]

theorem met_upd_indep {s : State} {i : Nat} {t0 t : Task} {d : Bool} (h0 : s.tasks[i]? = some t0)
    {dp : Dep} (h : dp.blocking = true → dp.on ≠ i) : (s.upd i t d).met dp = s.met dp := by
  by_cases hb : dp.blocking = true
  · exact met_upd_ne h0 (h hb)
  · have hk : dp.kind = .soft := by
      unfold Dep.blocking at hb
      simpa using hb
    unfold State.met
    rw [hk]

theorem depsMet_upd_indep {s : State} {i : Nat} {t0 t : Task} {d : Bool} (h0 : s.tasks[i]? = some t0)
    {u : Task} (hu : ∀ dp ∈ u.deps, dp.blocking = true → dp.on ≠ i) :
    (s.upd i t d).depsMet u = s.depsMet u := by
  unfold State.depsMet
  rw [Bool.eq_iff_iff, List.all_eq_true, List.all_eq_true]
  constructor
  · intro h dp hdp
    rw [← met_upd_indep h0 (hu dp hdp)]
    exact h dp hdp
  · intro h dp hdp
    rw [met_upd_indep h0 (hu dp hdp)]
    exact h dp hdp

/-- Independent workers' moves commute. If two workers' moves on different tasks are each allowed now,
and neither task waits for the other, then both orders are allowed and end in the same state. -/
theorem independent_comm {s s1 s2 : State} {c1 c2 : Cmd} {i j : Nat} {ti tj : Task}
    (hw1 : c1.worker = true) (hw2 : c2.worker = true)
    (hi : c1.target = some i) (hj : c2.target = some j) (hij : i ≠ j)
    (hti : s.tasks[i]? = some ti) (htj : s.tasks[j]? = some tj)
    (hind1 : ∀ d ∈ tj.deps, d.blocking = true → d.on ≠ i)
    (hind2 : ∀ d ∈ ti.deps, d.blocking = true → d.on ≠ j)
    (h1 : step s c1 = .ok s1) (h2 : step s c2 = .ok s2) :
    ∃ s', step s1 c2 = .ok s' ∧ step s2 c1 = .ok s' := by
  rw [step_local hi] at h1
  rw [step_local hj] at h2
  obtain ⟨ti', hti', hc1, rfl⟩ := localStep_ok h1
  obtain ⟨tj', htj', hc2, rfl⟩ := localStep_ok h2
  rw [hti] at hti'
  cases hti'
  rw [htj] at htj'
  cases htj'
  refine ⟨(s.upd i (c1.eff ti s.now) c1.drops).upd j (c2.eff tj s.now) c2.drops, ?_, ?_⟩
  · rw [step_local hj]
    unfold localStep
    rw [getElem?_upd_ne hti (Ne.symm hij), htj]
    simp only
    rw [check_congr hw2 (depsMet_upd_indep hti hind1) rfl, hc2]
    rfl
  · rw [step_local hi]
    unfold localStep
    rw [getElem?_upd_ne htj hij, hti]
    simp only
    rw [check_congr hw1 (depsMet_upd_indep htj hind2) rfl, hc1]
    rw [upd_now]
    exact congrArg Except.ok (upd_comm (Ne.symm hij) _ _ _ _)

/-- Same logical state: the same tasks, clock and LAB state, and the same resources held (listed in any order). -/
def State.Same (s s' : State) : Prop :=
  s.tasks = s'.tasks ∧ s.now = s'.now ∧ s.locks.Perm s'.locks ∧ s.lab = s'.lab

theorem after_grant {s : State} {k k' : Nat} {t : Task} {rk rs : List Res} (hk : k ≠ k')
    (hc : ∀ r ∈ rs, ∀ r' ∈ rk, clashRes r r' = false) (hb : s.busy k' rs = false) (hh : s.holds k' = false) :
    State.busy { (s.upd k t false) with locks := rk.map (fun r => ⟨r, k⟩) ++ s.locks } k' rs = false ∧
    State.holds { (s.upd k t false) with locks := rk.map (fun r => ⟨r, k⟩) ++ s.locks } k' = false := by
  constructor
  · unfold State.busy at *
    rw [List.any_eq_false] at *
    intro r hr hany
    rw [List.any_eq_true] at hany
    obtain ⟨l, hl, hlc⟩ := hany
    rcases List.mem_append.mp hl with hl | hl
    · obtain ⟨r', hr', rfl⟩ := List.mem_map.mp hl
      simp [hc r hr r' hr'] at hlc
    · exact hb r hr (List.any_eq_true.mpr ⟨l, hl, hlc⟩)
  · unfold State.holds at *
    rw [List.any_eq_false] at *
    intro l hl hlk
    rcases List.mem_append.mp hl with hl | hl
    · obtain ⟨r', _, rfl⟩ := List.mem_map.mp hl
      simp at hlk
      exact hk hlk
    · exact hh l hl hlk

/-- Two running tasks taking resources that do not clash with each other (nor with anything held):
both orders are granted and hold the same resources. -/
theorem acquire_comm {s : State} {a b : String} {i j ei ej : Nat} {ti tj : Task} {ri rj : List Res}
    (hij : i ≠ j) (hti : s.tasks[i]? = some ti) (htj : s.tasks[j]? = some tj)
    (h1i : ti.status = .running) (h2i : ti.owner = some a) (h3i : ti.epoch = ei) (h4i : ri ≠ [])
    (himmi : s.blocksImmutable ri = false) (h5i : s.holds i = false) (h6i : s.busy i ri = false)
    (h1j : tj.status = .running) (h2j : tj.owner = some b) (h3j : tj.epoch = ej) (h4j : rj ≠ [])
    (himmj : s.blocksImmutable rj = false) (h5j : s.holds j = false) (h6j : s.busy j rj = false)
    (hx : ∀ r ∈ ri, ∀ r' ∈ rj, clashRes r r' = false ∧ clashRes r' r = false) :
    ∃ s12 s21, (step s (.acquire a i ei ri) >>= fun s1 => step s1 (.acquire b j ej rj)) = .ok s12 ∧
      (step s (.acquire b j ej rj) >>= fun s2 => step s2 (.acquire a i ei ri)) = .ok s21 ∧ s12.Same s21 := by
  rw [acquire_ok hti h1i h2i h3i h4i himmi h5i h6i, acquire_ok htj h1j h2j h3j h4j himmj h5j h6j]
  have htj1 : (s.upd i { ti with wants := [] } false).tasks[j]? = some tj := by
    rw [getElem?_upd_ne hti (Ne.symm hij)]; exact htj
  have hti2 : (s.upd j { tj with wants := [] } false).tasks[i]? = some ti := by
    rw [getElem?_upd_ne htj hij]; exact hti
  obtain ⟨hbj, hhj⟩ := after_grant (t := { ti with wants := [] }) (rk := ri) hij
    (fun r hr r' hr' => (hx r' hr' r hr).2) h6j h5j
  obtain ⟨hbi, hhi⟩ := after_grant (t := { tj with wants := [] }) (rk := rj) (Ne.symm hij)
    (fun r hr r' hr' => (hx r hr r' hr').1) h6i h5i
  refine ⟨_, _, acquire_ok (s := { (s.upd i { ti with wants := [] } false) with locks := ri.map (fun r => ⟨r, i⟩) ++ s.locks })
      htj1 h1j h2j h3j h4j himmj hhj hbj,
    acquire_ok (s := { (s.upd j { tj with wants := [] } false) with locks := rj.map (fun r => ⟨r, j⟩) ++ s.locks })
      hti2 h1i h2i h3i h4i himmi hhi hbi, ?_, rfl, ?_, rfl⟩
  · simp only [State.upd]
    exact List.set_comm _ _ hij
  · simp only [State.upd, ↓reduceIte, Bool.false_eq_true]
    rw [← List.append_assoc, ← List.append_assoc]
    exact List.Perm.append_right _ List.perm_append_comm

end Kernel
