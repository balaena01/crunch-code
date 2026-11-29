/-
What always holds, proved for every possible sequence of commands (Kernel/Model.lean).

The six headline theorems, at the end of the file:
  1. deps_point_back      no cycles: a task only waits for tasks posted before it
  2. runs_after_deps      a task runs only when everything it waits for is done
  3. held_iff_active      a task has exactly one holder while claimed or running, none otherwise
  4. locks_never_overlap  two holders never write in the same place (or one inside the other)
  5. step_edges           a task's status only moves along the arrows of `Edge`
  6. done_is_final        a finished task stays finished
Kernel/Audit.lean fails the build if any of them uses `sorry`.
-/
import Kernel.Model

namespace Kernel

/-- The only moves a task's status can make. -/
inductive Edge : Status → Status → Prop
  | claim         : Edge .todo .claimed
  | handoff       : Edge .claimed .claimed
  | release       : Edge .claimed .todo
  | giveUp        : Edge .running .todo
  | start         : Edge .claimed .running
  | finishOk      : Edge .running .done
  | finishFail    : Edge .running .failed
  | retry         : Edge .failed .todo
  | cancelTodo    : Edge .todo .cancelled
  | cancelClaimed : Edge .claimed .cancelled
  | cancelRunning : Edge .running .cancelled
  | cancelFailed  : Edge .failed .cancelled

/-- What holds in every state the kernel can reach. -/
structure Inv (s : State) : Prop where
  depsBefore : ∀ (i : Nat) (t : Task), s.tasks[i]? = some t → ∀ d ∈ t.deps, d < i
  owned : ∀ (i : Nat) (t : Task), s.tasks[i]? = some t →
    (t.owner.isSome = true ↔ (t.status = .claimed ∨ t.status = .running))
  ready : ∀ (i : Nat) (t : Task), s.tasks[i]? = some t → (t.status = .running ∨ t.status = .done) →
    ∀ d ∈ t.deps, s.statusOf d = some .done
  disjoint : s.locks.Pairwise fun a b => overlaps a.path b.path = false

/-! ### Small facts about the helpers -/

theorem withTask_ok {s : State} {i : Nat} {k : Task → Except Err State} {s' : State}
    (h : withTask s i k = .ok s') : ∃ t, s.tasks[i]? = some t ∧ k t = .ok s' := by
  unfold withTask at h
  split at h
  · cases h
  · next t ht => exact ⟨t, ht, h⟩

theorem need_ok {c : Prop} [Decidable c] {e : Err} {k : Except Err State} {s' : State}
    (h : need c e k = .ok s') : c ∧ k = .ok s' := by
  unfold need at h
  split at h
  · next hc => exact ⟨hc, h⟩
  · cases h

theorem lt_of_some {l : List Task} {i : Nat} {t : Task} (h : l[i]? = some t) : i < l.length :=
  (List.getElem?_eq_some_iff.mp h).1

theorem lt_of_statusOf {s : State} {d : Nat} {st : Status} (h : s.statusOf d = some st) :
    d < s.tasks.length := by
  unfold State.statusOf at h
  cases hd : s.tasks[d]? with
  | none => rw [hd] at h; simp at h
  | some t => exact lt_of_some hd

theorem getElem?_put {s : State} {i j : Nat} {t0 t : Task} (h0 : s.tasks[i]? = some t0) :
    (s.put i t).tasks[j]? = if j = i then some t else s.tasks[j]? := by
  have hi := lt_of_some h0
  unfold State.put
  rw [List.getElem?_set]
  by_cases hj : j = i
  · subst hj; simp [hi]
  · simp [hj, Ne.symm hj]

theorem statusOf_put {s : State} {i j : Nat} {t0 t : Task} (h0 : s.tasks[i]? = some t0) :
    (s.put i t).statusOf j = if j = i then some t.status else s.statusOf j := by
  unfold State.statusOf
  rw [getElem?_put h0]
  by_cases hj : j = i <;> simp [hj]

/-! ### Each kind of move keeps the invariant -/

/-- Changing one task keeps everything, provided the task was not done, keeps its deps, has a
holder exactly when active, and only becomes running or done with its deps done. -/
theorem inv_put {s : State} {i : Nat} {t0 t : Task} (hs : Inv s) (h0 : s.tasks[i]? = some t0)
    (hnd : t0.status ≠ .done) (hdeps : t.deps = t0.deps)
    (hown : t.owner.isSome = true ↔ (t.status = .claimed ∨ t.status = .running))
    (hready : (t.status = .running ∨ t.status = .done) → ∀ d ∈ t.deps, s.statusOf d = some .done) :
    Inv (s.put i t) := by
  have hst : ∀ d, d ≠ i → (s.put i t).statusOf d = s.statusOf d := by
    intro d hd
    rw [statusOf_put h0]
    simp [hd]
  constructor
  · intro j u hu d hd
    rw [getElem?_put h0] at hu
    by_cases hj : j = i
    · simp only [hj, ite_true, Option.some.injEq] at hu
      subst hu
      rw [hdeps] at hd
      rw [hj]
      exact hs.depsBefore i t0 h0 d hd
    · simp only [hj, ite_false] at hu
      exact hs.depsBefore j u hu d hd
  · intro j u hu
    rw [getElem?_put h0] at hu
    by_cases hj : j = i
    · simp only [hj, ite_true, Option.some.injEq] at hu
      subst hu
      exact hown
    · simp only [hj, ite_false] at hu
      exact hs.owned j u hu
  · intro j u hu hsu d hd
    rw [getElem?_put h0] at hu
    by_cases hj : j = i
    · simp only [hj, ite_true, Option.some.injEq] at hu
      subst hu
      have hdi : d < i := by
        rw [hdeps] at hd
        exact hs.depsBefore i t0 h0 d hd
      rw [hst d (Nat.ne_of_lt hdi)]
      exact hready hsu d hd
    · simp only [hj, ite_false] at hu
      have hd' := hs.ready j u hu hsu d hd
      have hdi : d ≠ i := by
        intro hdi
        rw [hdi] at hd'
        unfold State.statusOf at hd'
        rw [h0] at hd'
        simp only [Option.map_some, Option.some.injEq] at hd'
        exact hnd hd'
      rw [hst d hdi]
      exact hd'
  · exact hs.disjoint

theorem getElem?_post {l : List Task} {n : Task} {j : Nat} :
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

theorem inv_post {s : State} {deps : List Nat} (hs : Inv s)
    (hd : (deps.all (· < s.tasks.length)) = true) :
    Inv { s with tasks := s.tasks ++ [{ deps, status := .todo, owner := none }] } := by
  have hold : ∀ j, j < s.tasks.length →
      (s.tasks ++ [({ deps, status := .todo, owner := none } : Task)])[j]? = s.tasks[j]? :=
    fun j hj => List.getElem?_append_left hj
  have hstat : ∀ d, d < s.tasks.length →
      State.statusOf { s with tasks := s.tasks ++ [{ deps, status := .todo, owner := none }] } d
        = s.statusOf d := by
    intro d hdl
    unfold State.statusOf
    rw [hold d hdl]
  constructor
  · intro j u hu x hx
    rw [getElem?_post] at hu
    split at hu
    · exact hs.depsBefore j u hu x hx
    · split at hu
      · next hj =>
        simp only [Option.some.injEq] at hu
        subst hu
        have := List.all_eq_true.mp hd x hx
        rw [hj]
        simpa using this
      · cases hu
  · intro j u hu
    rw [getElem?_post] at hu
    split at hu
    · exact hs.owned j u hu
    · split at hu
      · simp only [Option.some.injEq] at hu
        subst hu
        simp
      · cases hu
  · intro j u hu hsu x hx
    rw [getElem?_post] at hu
    split at hu
    · have hx' := hs.ready j u hu hsu x hx
      rw [hstat x (lt_of_statusOf hx')]
      exact hx'
    · split at hu
      · simp only [Option.some.injEq] at hu
        subst hu
        simp at hsu
      · cases hu
  · exact hs.disjoint

theorem inv_locks {s : State} {ls : List Lock} (hs : Inv s)
    (hl : ls.Pairwise fun a b => overlaps a.path b.path = false) : Inv { s with locks := ls } :=
  ⟨hs.depsBefore, hs.owned, hs.ready, hl⟩

/-- Every accepted move keeps the invariant. -/
theorem step_inv {s s' : State} {c : Cmd} (hs : Inv s) (h : step s c = .ok s') : Inv s' := by
  cases c with
  | post a deps =>
    obtain ⟨hd, h⟩ := need_ok h
    cases h
    exact inv_post hs hd
  | claim a i =>
    obtain ⟨t, ht, h⟩ := withTask_ok h
    obtain ⟨h1, h⟩ := need_ok h
    cases h
    exact inv_put hs ht (by simp [h1]) rfl (by simp) (by simp)
  | handoff a i b =>
    obtain ⟨t, ht, h⟩ := withTask_ok h
    obtain ⟨h1, h⟩ := need_ok h
    obtain ⟨_, h⟩ := need_ok h
    cases h
    exact inv_put hs ht (by simp [h1]) rfl (by simp [h1]) (by simp [h1])
  | release a i =>
    obtain ⟨t, ht, h⟩ := withTask_ok h
    obtain ⟨h1, h⟩ := need_ok h
    obtain ⟨_, h⟩ := need_ok h
    cases h
    exact inv_put hs ht (by rcases h1 with h1 | h1 <;> simp [h1]) rfl (by simp) (by simp)
  | start a i =>
    obtain ⟨t, ht, h⟩ := withTask_ok h
    obtain ⟨h1, h⟩ := need_ok h
    obtain ⟨h2, h⟩ := need_ok h
    obtain ⟨h3, h⟩ := need_ok h
    cases h
    refine inv_put hs ht (by simp [h1]) rfl (by simp [h2]) ?_
    intro _ d hd
    unfold State.depsDone at h3
    have := List.all_eq_true.mp h3 d hd
    simpa using this
  | finish a i ok =>
    obtain ⟨t, ht, h⟩ := withTask_ok h
    obtain ⟨h1, h⟩ := need_ok h
    obtain ⟨_, h⟩ := need_ok h
    cases h
    exact inv_put hs ht (by simp [h1]) rfl (by cases ok <;> simp)
      (fun _ d hd => hs.ready i t ht (Or.inl h1) d hd)
  | retry a i =>
    obtain ⟨t, ht, h⟩ := withTask_ok h
    obtain ⟨h1, h⟩ := need_ok h
    cases h
    exact inv_put hs ht (by simp [h1]) rfl (by simp) (by simp)
  | cancel a i =>
    obtain ⟨t, ht, h⟩ := withTask_ok h
    obtain ⟨h1, h⟩ := need_ok h
    cases h
    exact inv_put hs ht (by rcases h1 with h1 | h1 | ⟨h1 | h1, _⟩ <;> simp [h1]) rfl (by simp) (by simp)
  | lock a p =>
    obtain ⟨h1, h⟩ := need_ok h
    cases h
    refine inv_locks hs (List.pairwise_cons.mpr ⟨?_, hs.disjoint⟩)
    intro b hb
    have := List.any_eq_false.mp h1 b hb
    simp only [Bool.or_eq_true, not_or, Bool.not_eq_true] at this
    exact this.2
  | unlock a p =>
    obtain ⟨_, h⟩ := need_ok h
    cases h
    exact inv_locks hs (List.Pairwise.sublist (List.filter_sublist) hs.disjoint)

/-! ### Each move follows the arrows -/

theorem edge_put {s : State} {i : Nat} {t0 t : Task} (h0 : s.tasks[i]? = some t0)
    (he : Edge t0.status t.status) :
    ∀ (j : Nat) (u : Task), s.tasks[j]? = some u →
      ∃ u' : Task, (s.put i t).tasks[j]? = some u' ∧ (u'.status = u.status ∨ Edge u.status u'.status) := by
  intro j u hu
  rw [getElem?_put h0]
  by_cases hj : j = i
  · rw [hj, h0] at hu
    simp only [Option.some.injEq] at hu
    subst hu
    exact ⟨t, by simp [hj], Or.inr he⟩
  · exact ⟨u, by simp [hj, hu], Or.inl rfl⟩

/-- 5. An accepted move changes a task's status only along an arrow of `Edge` (or not at all). -/
theorem step_edges {s s' : State} {c : Cmd} (h : step s c = .ok s') :
    ∀ (j : Nat) (u : Task), s.tasks[j]? = some u →
      ∃ u' : Task, s'.tasks[j]? = some u' ∧ (u'.status = u.status ∨ Edge u.status u'.status) := by
  cases c with
  | post a deps =>
    obtain ⟨_, h⟩ := need_ok h
    cases h
    intro j u hu
    exact ⟨u, by show (s.tasks ++ _)[j]? = some u; rw [List.getElem?_append_left (lt_of_some hu)]; exact hu, Or.inl rfl⟩
  | claim a i =>
    obtain ⟨t, ht, h⟩ := withTask_ok h
    obtain ⟨h1, h⟩ := need_ok h
    cases h
    exact edge_put ht (by rw [h1]; exact .claim)
  | handoff a i b =>
    obtain ⟨t, ht, h⟩ := withTask_ok h
    obtain ⟨h1, h⟩ := need_ok h
    obtain ⟨_, h⟩ := need_ok h
    cases h
    exact edge_put ht (by rw [h1]; exact .handoff)
  | release a i =>
    obtain ⟨t, ht, h⟩ := withTask_ok h
    obtain ⟨h1, h⟩ := need_ok h
    obtain ⟨_, h⟩ := need_ok h
    cases h
    rcases h1 with h1 | h1
    · exact edge_put ht (by rw [h1]; exact .release)
    · exact edge_put ht (by rw [h1]; exact .giveUp)
  | start a i =>
    obtain ⟨t, ht, h⟩ := withTask_ok h
    obtain ⟨h1, h⟩ := need_ok h
    obtain ⟨_, h⟩ := need_ok h
    obtain ⟨_, h⟩ := need_ok h
    cases h
    exact edge_put ht (by rw [h1]; exact .start)
  | finish a i ok =>
    obtain ⟨t, ht, h⟩ := withTask_ok h
    obtain ⟨h1, h⟩ := need_ok h
    obtain ⟨_, h⟩ := need_ok h
    cases h
    cases ok
    · exact edge_put ht (by rw [h1]; exact .finishFail)
    · exact edge_put ht (by rw [h1]; exact .finishOk)
  | retry a i =>
    obtain ⟨t, ht, h⟩ := withTask_ok h
    obtain ⟨h1, h⟩ := need_ok h
    cases h
    exact edge_put ht (by rw [h1]; exact .retry)
  | cancel a i =>
    obtain ⟨t, ht, h⟩ := withTask_ok h
    obtain ⟨h1, h⟩ := need_ok h
    cases h
    rcases h1 with h1 | h1 | ⟨h1 | h1, _⟩
    · exact edge_put ht (by rw [h1]; exact .cancelTodo)
    · exact edge_put ht (by rw [h1]; exact .cancelFailed)
    · exact edge_put ht (by rw [h1]; exact .cancelClaimed)
    · exact edge_put ht (by rw [h1]; exact .cancelRunning)
  | lock a p =>
    obtain ⟨_, h⟩ := need_ok h
    cases h
    intro j u hu
    exact ⟨u, hu, Or.inl rfl⟩
  | unlock a p =>
    obtain ⟨_, h⟩ := need_ok h
    cases h
    intro j u hu
    exact ⟨u, hu, Or.inl rfl⟩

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

theorem reachable_inv {s : State} (h : Reachable s) : Inv s := by
  induction h with
  | init => exact inv_init
  | next c _ ih => exact exec_inv ih c

/-! ### The headline theorems -/

/-- 1. No cycles: a task only waits for tasks posted before it. -/
theorem deps_point_back {s : State} {i : Nat} {t : Task} (h : Reachable s)
    (ht : s.tasks[i]? = some t) : ∀ d ∈ t.deps, d < i :=
  (reachable_inv h).depsBefore i t ht

/-- 2. A task runs only when everything it waits for is done. -/
theorem runs_after_deps {s : State} {i : Nat} {t : Task} (h : Reachable s)
    (ht : s.tasks[i]? = some t) (hr : t.status = .running) :
    ∀ d ∈ t.deps, s.statusOf d = some .done :=
  (reachable_inv h).ready i t ht (Or.inl hr)

/-- 3. A task has a holder exactly while it is claimed or running (and it is one agent: `owner`). -/
theorem held_iff_active {s : State} {i : Nat} {t : Task} (h : Reachable s)
    (ht : s.tasks[i]? = some t) :
    t.owner.isSome = true ↔ (t.status = .claimed ∨ t.status = .running) :=
  (reachable_inv h).owned i t ht

/-- 4. No two locks ever clash: never the same place, never one inside the other. -/
theorem locks_never_overlap {s : State} (h : Reachable s) :
    s.locks.Pairwise fun a b => overlaps a.path b.path = false :=
  (reachable_inv h).disjoint

/-- 6. A finished task stays finished. -/
theorem done_is_final {s s' : State} {c : Cmd} {i : Nat} {t : Task} (h : step s c = .ok s')
    (ht : s.tasks[i]? = some t) (hd : t.status = .done) :
    ∃ t', s'.tasks[i]? = some t' ∧ t'.status = .done := by
  obtain ⟨t', ht', hor⟩ := step_edges h i t ht
  rcases hor with heq | he
  · exact ⟨t', ht', heq.trans hd⟩
  · rw [hd] at he
    cases he

end Kernel
