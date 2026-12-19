/-
The rules of the world the agents work in: tasks, what they wait for, who holds them, and which
resources are taken.

The kernel is a referee, not a manager. It never decides who does what and it never waits: each
command is one atomic step that is accepted or refused at once. LLM calls, tools and git all run
outside, in the app; the kernel only records what they claim to have done and refuses what breaks a
rule. Kernel/Proofs/ proves both sides: nothing bad is allowed (safety, no deadlock) and nothing
independent is held back (parallel moves, moves that commute).

Everything here is pure: `step` takes a state and a command and gives the next state or a reason
for refusing. Main.lean runs exactly this `step`.
-/
import Kernel.Lab

namespace Kernel

/-- Where a task is in its life. `done` and `cancelled` are final. -/
inductive Status where
  | todo       -- posted, nobody holds it
  | claimed    -- an agent took it and has not started
  | running    -- its agent is working on it
  | blocked    -- its agent paused it to wait for something (await)
  | done       -- finished well
  | failed     -- finished badly (can be retried)
  | cancelled  -- given up for good
  deriving DecidableEq, Repr, Inhabited

/-- What a dependency waits for. Only what is really needed: an artifact or a merge can be waited
for without waiting for the whole task, and a soft dependency never waits at all. -/
inductive Kind where
  | hard                       -- the other task is done
  | artifact (name : String)   -- the other task has published this (it may still be running)
  | merge                      -- the other task's work has been merged
  | soft                       -- nice to have: recorded, never waited for
  deriving DecidableEq, Repr

structure Dep where
  on   : Nat
  kind : Kind
  deriving DecidableEq, Repr

/-- Does this dependency make the task wait? -/
def Dep.blocking (d : Dep) : Bool := d.kind != .soft

/-- Shared: many may hold it at once (reading). Exclusive: only one (writing). -/
inductive Mode where
  | shared
  | exclusive
  deriving DecidableEq, Repr

/-- A resource key supplied by the app. RAID uses `fs:<absolute path>` for its worktrees. Swarm uses
`fs:<repository-relative path>` shared by all agents in the run. Other keys include `merge:<repository>`
and `mcp:<server>`. The kernel compares the supplied keys without resolving them on disk. -/
structure Res where
  key  : String
  mode : Mode
  deriving DecidableEq, Repr

/-- A resource held by a task (not by an agent: the work holds it, and loses it when the work ends). -/
structure Lock where
  res  : Res
  task : Nat
  deriving DecidableEq, Repr

structure Task where
  deps      : List Dep
  status    : Status
  /-- the agent holding it (only while claimed, running or blocked) -/
  owner     : Option String
  /-- goes up on every claim and handoff; moves carry it, and an old one is refused (fencing) -/
  epoch     : Nat
  /-- the holder's lease runs out at this time (the app's clock, see `tick`) -/
  lease     : Nat
  /-- how many times it has been claimed, at most `cap` -/
  attempts  : Nat
  cap       : Nat
  /-- what it has published so far (never removed) -/
  artifacts : List String
  /-- its work has been merged (only once done) -/
  merged    : Bool
  /-- bookkeeping for the proofs: everything it waits for has a smaller rank -/
  rank      : Nat
  /-- the resources it asked for and did not get yet (empty: it is not waiting for any) -/
  wants     : List Res
  deriving Repr, Inhabited

structure State where
  /-- a task's id is its position -/
  tasks : List Task := []
  locks : List Lock := []
  /-- the app's clock (only moves forward) -/
  now   : Nat := 0
  /-- LAB mode state (v0.5.0); empty (`contract := none`) when unused -/
  lab   : LabState := {}
  deriving Repr

inductive Err where
  | noTask         -- no task with that id
  | badState       -- the task is not in a state where that move is allowed
  | notOwner       -- only the agent holding the task may do that
  | stale          -- the epoch is old: someone else holds the task now (or the lease ran out)
  | depUnknown     -- it can only wait for a task that exists, and not for itself
  | wouldCycle     -- waiting for that would make a circle of tasks waiting for each other
  | depsNotMet     -- something it waits for is not there yet
  | capReached     -- claimed as many times as allowed
  | holdsLocks     -- resources are taken all at once: give back what you hold first
  | notHeld        -- that task does not hold that resource
  | notMerger      -- merging needs a running task holding the merge resource exclusively
  | badRequest     -- the request itself makes no sense (an empty list, a soft await, …)
  | notExpired     -- the lease has not run out
  | expired        -- the lease has run out and cannot be renewed
  | internal       -- the kernel could not finish its own check (never expected)
  | noContract     -- a LAB move arrived before `lab_init` locked a contract
  | contractLocked -- `lab_init` was already accepted for this kernel instance (L1)
  | genLimit       -- requested LAB generation exceeds `maxGen` (L5)
  | budgetExceeded -- LAB branch count or cost budget would be exceeded (L5)
  | scopeDenied    -- target origin or HTTP method is outside the locked Scope Contract (L6)
  | rateLimit      -- target request count in the sliding window reached `maxRate` (L5)
  | evalTampered   -- evidence `evalDigest` does not match the locked contract's digest (L2/L4)
  | sameProvider   -- refuter provider matches origin provider when distinct providers are required (L3)
  | unverified     -- finding promotion lacks passing evidence or passing refutation (L2)
  | immutablePath  -- exclusive lock overlaps a protected immutable key of the locked LAB contract (L4)
  | duplicateId    -- branch, evidence, refutation, or finding id is already recorded
  | unknownBranch  -- evidence or refutation references a branch that was never opened
  deriving DecidableEq, Repr

/-- What an agent can do. The first argument is always the agent doing it. -/
inductive Cmd where
  | post    (agent : String) (deps : List Dep) (cap : Nat)         -- put a new task on the board
  | addDep  (agent : String) (id : Nat) (dep : Dep)                 -- make a task wait for one more thing
  | claim   (agent : String) (id : Nat) (lease : Nat)               -- take a task nobody holds
  | handoff (agent : String) (id epoch : Nat) (to : String)         -- pass a held task to another agent
  | release (agent : String) (id epoch : Nat)                       -- give a held task back
  | start   (agent : String) (id epoch : Nat)                       -- begin work
  | await   (agent : String) (id epoch : Nat) (dep : Dep)           -- pause to wait for something
  | resume  (agent : String) (id epoch : Nat)                       -- go on after waiting
  | publish (agent : String) (id epoch : Nat) (name : String)       -- make an artifact available
  | finish  (agent : String) (id epoch : Nat) (ok : Bool)           -- end work: done or failed
  | renew   (agent : String) (id epoch : Nat) (lease : Nat)         -- extend the lease
  | retry   (agent : String) (id : Nat)                             -- put a failed task back
  | cancel  (agent : String) (id : Nat)                             -- give a task up for good
  | expire  (agent : String) (id : Nat)                             -- take back a task whose lease ran out
  | acquire (agent : String) (id epoch : Nat) (rs : List Res)       -- take resources, all at once
  | unlock  (agent : String) (id epoch : Nat) (key : String)        -- give one resource back
  | merge   (agent : String) (id epoch : Nat) (key : String) (target : Nat) -- mark a done task merged
  | tick    (now : Nat)                                             -- the app's clock moves on
  | labInit           (contract : LabContract)
  | labBranchOpen     (gen : Nat) (branchId provider : String) (cost : Nat)
  | labCheckTarget    (origin method : String) (now : Nat)
  | labRecordEvidence (evidId branchId : String) (ok : Bool) (evalDigest : String)
  | labRecordRefute   (refId evidId originProv refuterProv : String) (passed : Bool)
  | labPromoteFinding (findId evidId refId : String)
  deriving Repr

/-! ### Reading the state -/

def State.statusOf (s : State) (i : Nat) : Option Status := s.tasks[i]?.map Task.status

def State.rankOf (s : State) (i : Nat) : Nat := (s.tasks[i]?.map Task.rank).getD 0

/-- Is this dependency there yet? -/
def State.met (s : State) (d : Dep) : Bool :=
  match d.kind with
  | .hard => decide (s.statusOf d.on = some .done)
  | .artifact n => (s.tasks[d.on]?.map fun u => u.artifacts.contains n).getD false
  | .merge => (s.tasks[d.on]?.map Task.merged).getD false
  | .soft => true

def State.depsMet (s : State) (t : Task) : Bool := t.deps.all s.met

def held (st : Status) : Bool := st == .claimed || st == .running || st == .blocked

/-- Does task `i` hold any resource? -/
def State.holds (s : State) (i : Nat) : Bool := s.locks.any fun l => l.task == i

/-- Resources held by a running task at the specified epoch while its lease is still live. -/
def State.heldResources (s : State) (i e : Nat) : List Res :=
  match s.tasks[i]? with
  | some t =>
    if t.status = .running ∧ t.epoch = e ∧ s.now ≤ t.lease then
      (s.locks.filter fun l => l.task == i).map Lock.res
    else []
  | none => []

/-- Whether the task may write the key, including descendants of an exclusive folder key.
Always false when `p` overlaps an immutable key of a locked LAB contract (L4). -/
def State.covers (s : State) (i e : Nat) (p : String) : Bool :=
  !(s.lab.isImmutable p) &&
  (s.heldResources i e).any fun r => r.mode == .exclusive && (r.key == p || under r.key p)

/-- Whether any exclusive resource in `rs` overlaps an immutable key of a locked LAB contract (L4). -/
def State.blocksImmutable (s : State) (rs : List Res) : Bool :=
  rs.any fun r => r.mode == .exclusive && s.lab.isImmutable r.key

/-- Two requests for overlapping resources clash unless both only read. -/
def clashRes (a b : Res) : Bool :=
  overlaps a.key b.key && (a.mode == .exclusive || b.mode == .exclusive)

/-- Two held locks clash: different tasks, clashing resources. -/
def clash (a b : Lock) : Bool := a.task != b.task && clashRes a.res b.res

/-- Would task `i` asking for `rs` clash with what others hold? -/
def State.busy (s : State) (i : Nat) (rs : List Res) : Bool :=
  rs.any fun r => s.locks.any fun l => l.task != i && clashRes r l.res

/-! ### Changing one task -/

/-- Replace task `i`; with `drop`, it also gives back every resource it holds. -/
def State.upd (s : State) (i : Nat) (t : Task) (drop : Bool) : State :=
  { s with tasks := s.tasks.set i t,
           locks := if drop then s.locks.filter (fun l => l.task != i) else s.locks }

/-- The moves that change only their own task (and maybe give back its resources). -/
def Cmd.target : Cmd → Option Nat
  | .claim _ i _ | .handoff _ i _ _ | .release _ i _ | .start _ i _ | .resume _ i _
  | .publish _ i _ _ | .finish _ i _ _ | .renew _ i _ _ | .retry _ i | .cancel _ i
  | .expire _ i => some i
  | .merge _ _ _ _ j => some j
  | _ => none

/-- Does the move give back its task's resources? -/
def Cmd.drops : Cmd → Bool
  | .release .. | .finish .. | .cancel .. | .expire .. => true
  | _ => false

/-- What a one-task move makes of its task. It depends only on the task itself and the clock. -/
def Cmd.eff (c : Cmd) (t : Task) (now : Nat) : Task :=
  match c with
  | .claim a _ n => { t with status := .claimed, owner := some a, epoch := t.epoch + 1,
                             attempts := t.attempts + 1, lease := now + n, wants := [] }
  | .handoff _ _ _ b => { t with owner := some b, epoch := t.epoch + 1 }
  | .release .. => { t with status := .todo, owner := none, wants := [] }
  | .start .. => { t with status := .running }
  | .resume .. => { t with status := .running }
  | .publish _ _ _ n => { t with artifacts := if t.artifacts.contains n then t.artifacts else n :: t.artifacts }
  | .finish _ _ _ ok => { t with status := if ok then .done else .failed, owner := none, wants := [] }
  | .renew _ _ _ n => { t with lease := now + n }
  | .retry .. => { t with status := .todo }
  | .cancel .. => { t with status := .cancelled, owner := none, wants := [] }
  | .expire .. => { t with status := .todo, owner := none, wants := [] }
  | .merge .. => { t with merged := true }
  | _ => t

/-- Is task `m` a merger: running, held by `a` at epoch `e`, holding `key` (a `merge:` resource)
exclusively? -/
def State.merger (s : State) (m : Nat) (a : String) (e : Nat) (key : String) : Bool :=
  match s.tasks[m]? with
  | some mt => mt.status == .running && mt.owner == some a && mt.epoch == e &&
      key.startsWith "merge:" && s.locks.contains ⟨⟨key, .exclusive⟩, m⟩
  | none => false

/-- Why a one-task move is refused, or `none` when it is allowed. The holder's own moves need the
right agent and the current epoch (an old epoch is refused: `stale`). -/
def Cmd.check (c : Cmd) (s : State) (t : Task) : Option Err :=
  match c with
  | .claim _ _ _ =>
    if t.status ≠ .todo then some .badState
    else if t.attempts ≥ t.cap then some .capReached else none
  | .handoff a _ e _ | .release a _ e =>
    if held t.status = false then some .badState
    else if t.owner ≠ some a then some .notOwner
    else if t.epoch ≠ e then some .stale else none
  | .renew a _ e _ =>
    if held t.status = false then some .badState
    else if t.owner ≠ some a then some .notOwner
    else if t.epoch ≠ e then some .stale
    else if s.now > t.lease then some .expired else none
  | .start a _ e =>
    if t.status ≠ .claimed then some .badState
    else if t.owner ≠ some a then some .notOwner
    else if t.epoch ≠ e then some .stale
    else if s.depsMet t = false then some .depsNotMet else none
  | .resume a _ e =>
    if t.status ≠ .blocked then some .badState
    else if t.owner ≠ some a then some .notOwner
    else if t.epoch ≠ e then some .stale
    else if s.depsMet t = false then some .depsNotMet else none
  | .publish a _ e _ | .finish a _ e _ =>
    if t.status ≠ .running then some .badState
    else if t.owner ≠ some a then some .notOwner
    else if t.epoch ≠ e then some .stale else none
  | .retry .. => if t.status ≠ .failed then some .badState else none
  | .cancel a _ =>
    if t.status = .todo ∨ t.status = .failed then none
    else if held t.status = false then some .badState
    else if t.owner ≠ some a then some .notOwner else none
  | .expire .. =>
    if held t.status = false then some .badState
    else if s.now ≤ t.lease then some .notExpired else none
  | .merge a m e key _ =>
    if t.status ≠ .done then some .badState
    else if t.merged = true then some .badState
    else if s.merger m a e key = false then some .notMerger else none
  | _ => some .badRequest

/-- A one-task move: look at the task, check, change only it. -/
def localStep (s : State) (c : Cmd) (i : Nat) : Except Err State :=
  match s.tasks[i]? with
  | none => .error .noTask
  | some t =>
    match c.check s t with
    | some e => .error e
    | none => .ok (s.upd i (c.eff t s.now) c.drops)

/-! ### Waiting for more: dependencies added on the fly, never a circle -/

/-- One round of "who waits for someone already in `S`": the tasks waiting (blocking) on `S`. -/
def State.grow (s : State) (S : List Nat) : List Nat :=
  S ++ (List.range s.tasks.length).filter fun k =>
    !S.contains k &&
      match s.tasks[k]? with
      | some u => u.deps.any fun d => d.blocking && S.contains d.on
      | none => false

def State.growN (s : State) : Nat → List Nat → List Nat
  | 0, S => S
  | n + 1, S => s.growN n (s.grow S)

/-- Everything that (through blocking dependencies) waits for task `i`, and `i` itself. -/
def State.above (s : State) (i : Nat) : List Nat := s.growN (s.tasks.length + 1) [i]

/-- Nothing outside `S` waits for something inside it (checked, so the proofs never rely on how
`above` found it). -/
def State.closedUp (s : State) (S : List Nat) : Bool :=
  (List.range s.tasks.length).all fun k =>
    match s.tasks[k]? with
    | none => true
    | some u => u.deps.all fun d => !(d.blocking && S.contains d.on) || S.contains k

/-- Raise the rank of every task in `S` by `by`. -/
def State.bump (s : State) (S : List Nat) (by_ : Nat) : State :=
  { s with tasks := s.tasks.mapIdx fun k u => if S.contains k then { u with rank := u.rank + by_ } else u }

/-- Task `i` (now `t`) also waits for `d`; `st` is its new status. For a blocking `d`, refused when
`d.on` already waits for `i` (that would be a circle); otherwise everything waiting for `i` is lifted
above `d.on`, so ranks keep going down along every wait. -/
def State.addWait (s : State) (i : Nat) (t : Task) (d : Dep) (st : Status) (drop : Bool) : Except Err State :=
  if d.on ≥ s.tasks.length ∨ d.on = i then .error .depUnknown
  else if d.blocking = false then
    .ok (s.upd i { t with deps := d :: t.deps, status := st } drop)
  else
    let S := s.above i
    if S.contains d.on then .error .wouldCycle
    else if s.closedUp S = false then .error .internal
    else
      let s' := s.bump S (s.rankOf d.on + 1 - t.rank)
      .ok (s'.upd i { t with deps := d :: t.deps, status := st, rank := t.rank + (s.rankOf d.on + 1 - t.rank) } drop)

/-- One more than the highest rank among the tasks `ds` waits for (0 when it waits for none). -/
def State.topRank (s : State) : List Dep → Nat
  | [] => 0
  | d :: ds => if d.blocking then max (s.rankOf d.on + 1) (s.topRank ds) else s.topRank ds

/-! ### One move -/

def step (s : State) : Cmd → Except Err State
  | .post _ deps cap =>
    if cap = 0 then .error .badRequest
    else if (deps.all fun d => d.on < s.tasks.length) = false then .error .depUnknown
    else
      let r := s.topRank deps
      .ok { s with tasks := s.tasks ++ [{ deps, status := .todo, owner := none, epoch := 0, lease := 0,
                                          attempts := 0, cap, artifacts := [], merged := false,
                                          rank := r, wants := [] }] }
  | .addDep a i d =>
    match s.tasks[i]? with
    | none => .error .noTask
    | some t =>
      if t.status = .todo then s.addWait i t d .todo false
      else if t.status = .claimed ∨ t.status = .blocked then
        if t.owner ≠ some a then .error .notOwner else s.addWait i t d t.status false
      else .error .badState
  | .await a i e d =>
    match s.tasks[i]? with
    | none => .error .noTask
    | some t =>
      if t.status ≠ .running then .error .badState
      else if t.owner ≠ some a then .error .notOwner
      else if t.epoch ≠ e then .error .stale
      else if d.blocking = false then .error .badRequest
      else s.addWait i { t with wants := [] } d .blocked true
  | .acquire a i e rs =>
    match s.tasks[i]? with
    | none => .error .noTask
    | some t =>
      if t.status ≠ .running then .error .badState
      else if t.owner ≠ some a then .error .notOwner
      else if t.epoch ≠ e then .error .stale
      else if rs = [] then .error .badRequest
      else if s.blocksImmutable rs = true then .error .immutablePath
      else if s.holds i = true then .error .holdsLocks
      else if s.busy i rs = true then .ok (s.upd i { t with wants := rs } false)
      else .ok { (s.upd i { t with wants := [] } false) with locks := rs.map (fun r => ⟨r, i⟩) ++ s.locks }
  | .unlock a i e key =>
    match s.tasks[i]? with
    | none => .error .noTask
    | some t =>
      if t.owner ≠ some a then .error .notOwner
      else if t.epoch ≠ e then .error .stale
      else if (s.locks.any fun l => l.task == i && l.res.key == key) = false then .error .notHeld
      else .ok { s with locks := s.locks.filter fun l => !(l.task == i && l.res.key == key) }
  | .tick n => .ok { s with now := max s.now n }
  | .labInit c =>
    if s.lab.contract.isSome then .error .contractLocked
    else if c.evalDigest.isEmpty then .error .badRequest
    else if s.locks.any fun l => l.res.mode == .exclusive && c.isImmutable l.res.key then .error .immutablePath
    else .ok { s with lab := { s.lab with contract := some c } }
  | .labBranchOpen gen branchId provider cost =>
    match s.lab.contract with
    | none => .error .noContract
    | some c =>
      if branchId.isEmpty || provider.isEmpty || gen = 0 then .error .badRequest
      else if gen > c.maxGen then .error .genLimit
      else if s.lab.branches.any fun b => b.id == branchId then .error .duplicateId
      else if s.lab.branches.length ≥ c.maxBranches then .error .budgetExceeded
      else if s.lab.spentCost + cost > c.maxCost then .error .budgetExceeded
      else .ok { s with lab := { s.lab with
        currentGen := max s.lab.currentGen gen,
        branches := ⟨branchId, gen, provider, cost⟩ :: s.lab.branches,
        spentCost := s.lab.spentCost + cost } }
  | .labCheckTarget origin method now =>
    match s.lab.contract with
    | none => .error .noContract
    | some c =>
      if origin.isEmpty || method.isEmpty then .error .badRequest
      else if c.allowsTarget origin method = false then .error .scopeDenied
      else
        let effNow := max s.lab.rateNow now
        let recent := s.lab.rateTimestamps.filter fun ts => effNow < ts + labRateWindowMs
        if recent.length ≥ c.maxRate then .error .rateLimit
        else .ok { s with lab := { s.lab with
          rateTimestamps := effNow :: recent,
          rateNow := effNow } }
  | .labRecordEvidence evidId branchId ok evalDigest =>
    match s.lab.contract with
    | none => .error .noContract
    | some c =>
      if evidId.isEmpty || branchId.isEmpty then .error .badRequest
      else if s.lab.evidence.any fun e => e.id == evidId then .error .duplicateId
      else if (s.lab.branches.any fun b => b.id == branchId) = false then .error .unknownBranch
      else if evalDigest ≠ c.evalDigest then .error .evalTampered
      else .ok { s with lab := { s.lab with
        evidence := ⟨evidId, branchId, ok, evalDigest⟩ :: s.lab.evidence } }
  | .labRecordRefute refId evidId originProv refuterProv passed =>
    match s.lab.contract with
    | none => .error .noContract
    | some c =>
      if refId.isEmpty || evidId.isEmpty || originProv.isEmpty || refuterProv.isEmpty then .error .badRequest
      else if s.lab.refutes.any fun r => r.id == refId then .error .duplicateId
      else match s.lab.evidence.find? fun e => e.id == evidId with
      | none => .error .unverified
      | some ev =>
        match s.lab.branches.find? fun b => b.id == ev.branchId with
        | none => .error .unknownBranch
        | some br =>
          if br.provider ≠ originProv then .error .badRequest
          else if c.requireDistinctProvider && originProv == refuterProv then .error .sameProvider
          else .ok { s with lab := { s.lab with
            refutes := ⟨refId, evidId, originProv, refuterProv, passed⟩ :: s.lab.refutes } }
  | .labPromoteFinding findId evidId refId =>
    match s.lab.contract with
    | none => .error .noContract
    | some c =>
      if findId.isEmpty || evidId.isEmpty || refId.isEmpty then .error .badRequest
      else if s.lab.findings.any fun f => f.id == findId then .error .duplicateId
      else match s.lab.evidence.find? fun e => e.id == evidId with
      | none => .error .unverified
      | some ev =>
        if ev.ok = false || ev.evalDigest ≠ c.evalDigest then .error .unverified
        else match s.lab.refutes.find? fun r => r.id == refId with
        | none => .error .unverified
        | some rf =>
          if rf.evidenceId ≠ evidId || rf.passed = false then .error .unverified
          else if c.requireDistinctProvider && rf.originProvider == rf.refuterProvider then .error .sameProvider
          else .ok { s with lab := { s.lab with
            findings := ⟨findId, evidId, refId, rf.originProvider, rf.refuterProvider⟩ :: s.lab.findings } }
  | c => match c.target with
    | some i => localStep s c i
    | none => .error .badRequest

/-- What the running kernel does with a command: the next state, or the same state when refused. -/
def exec (s : State) (c : Cmd) : State :=
  match step s c with
  | .ok s' => s'
  | .error _ => s

end Kernel
