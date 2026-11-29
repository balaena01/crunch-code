/-
The rules of the world the agents work in: tasks, who holds them, and which folders are taken.

The kernel is not a manager. It never decides who does what; the agents do (post a task, claim it,
hand it to someone else, give it up). The kernel only refuses moves that break the rules, the way
physics refuses to let two bodies stand in one place. Kernel/Proofs.lean proves that whatever
commands arrive, in whatever order, the rules hold.

Everything here is pure: `step` takes a state and a command and gives the next state or a reason
for refusing. Main.lean runs exactly this `step`; nothing else touches the state.
-/
namespace Kernel

/-- Where a task is in its life. `done` and `cancelled` are final. -/
inductive Status where
  | todo       -- posted, nobody holds it
  | claimed    -- an agent took it and has not started
  | running    -- its agent is working on it
  | done       -- finished well
  | failed     -- finished badly (can be retried)
  | cancelled  -- given up for good
  deriving DecidableEq, Repr, Inhabited

structure Task where
  /-- tasks that must be done before this one runs (always ones posted earlier) -/
  deps   : List Nat
  status : Status
  /-- the agent holding it (only while claimed or running) -/
  owner  : Option String
  deriving Repr, Inhabited

/-- A folder or file an agent is writing in. -/
structure Lock where
  path   : String
  holder : String
  deriving DecidableEq, Repr

structure State where
  /-- a task's id is its position -/
  tasks : List Task := []
  locks : List Lock := []
  deriving Repr

inductive Err where
  | noTask       -- no task with that id
  | badState     -- the task is not in a state where that move is allowed
  | notOwner     -- only the agent holding the task may do that
  | depUnknown   -- a task can only wait for tasks that already exist
  | depsNotDone  -- a task runs only after everything it waits for is done
  | lockHeld     -- someone is already writing there (or above, or below)
  | notHeld      -- that agent does not hold that lock
  deriving DecidableEq, Repr

/-- What an agent can do. The first argument is always the agent doing it. -/
inductive Cmd where
  | post    (agent : String) (deps : List Nat)          -- put a new task on the board
  | claim   (agent : String) (id : Nat)                 -- take a task nobody holds
  | handoff (agent : String) (id : Nat) (to : String)   -- pass a claimed task to another agent
  | release (agent : String) (id : Nat)                 -- give a claimed or running task back
  | start   (agent : String) (id : Nat)                 -- begin work on a claimed task
  | finish  (agent : String) (id : Nat) (ok : Bool)     -- end work: done or failed
  | retry   (agent : String) (id : Nat)                 -- put a failed task back on the board
  | cancel  (agent : String) (id : Nat)                 -- give a task up for good
  | lock    (agent : String) (path : String)            -- start writing in a folder or file
  | unlock  (agent : String) (path : String)            -- stop writing there
  deriving Repr

def State.statusOf (s : State) (i : Nat) : Option Status := s.tasks[i]?.map Task.status

def State.depsDone (s : State) (t : Task) : Bool :=
  t.deps.all fun d => decide (s.statusOf d = some .done)

def State.put (s : State) (i : Nat) (t : Task) : State := { s with tasks := s.tasks.set i t }

/-- `b` is inside folder `a` (paths are normalised by the caller: forward slashes, no trailing one). -/
def under (a b : String) : Bool := b.startsWith (a ++ "/")

/-- Two paths clash when they are the same or one is inside the other. -/
def overlaps (a b : String) : Bool := a == b || under a b || under b a

/-- Run `k` on task `i`, or refuse when there is no such task. -/
def withTask (s : State) (i : Nat) (k : Task → Except Err State) : Except Err State :=
  match s.tasks[i]? with
  | none => .error .noTask
  | some t => k t

/-- Go on only when `c` holds; otherwise refuse with `e`. -/
def need (c : Prop) [Decidable c] (e : Err) (k : Except Err State) : Except Err State :=
  if c then k else .error e

/-- One move. -/
def step (s : State) : Cmd → Except Err State
  | .post _ deps =>
    need (deps.all (· < s.tasks.length) = true) .depUnknown <|
      .ok { s with tasks := s.tasks ++ [{ deps, status := .todo, owner := none }] }
  | .claim a i => withTask s i fun t =>
    need (t.status = .todo) .badState <|
      .ok (s.put i { t with status := .claimed, owner := some a })
  | .handoff a i b => withTask s i fun t =>
    need (t.status = .claimed) .badState <|
    need (t.owner = some a) .notOwner <|
      .ok (s.put i { t with owner := some b })
  | .release a i => withTask s i fun t =>
    need (t.status = .claimed ∨ t.status = .running) .badState <|
    need (t.owner = some a) .notOwner <|
      .ok (s.put i { t with status := .todo, owner := none })
  | .start a i => withTask s i fun t =>
    need (t.status = .claimed) .badState <|
    need (t.owner = some a) .notOwner <|
    need (s.depsDone t = true) .depsNotDone <|
      .ok (s.put i { t with status := .running })
  | .finish a i ok => withTask s i fun t =>
    need (t.status = .running) .badState <|
    need (t.owner = some a) .notOwner <|
      .ok (s.put i { t with status := if ok then .done else .failed, owner := none })
  | .retry _ i => withTask s i fun t =>
    need (t.status = .failed) .badState <|
      .ok (s.put i { t with status := .todo, owner := none })
  | .cancel a i => withTask s i fun t =>
    need (t.status = .todo ∨ t.status = .failed ∨
          ((t.status = .claimed ∨ t.status = .running) ∧ t.owner = some a)) .badState <|
      .ok (s.put i { t with status := .cancelled, owner := none })
  | .lock a p =>
    need ((s.locks.any fun l => overlaps l.path p || overlaps p l.path) = false) .lockHeld <|
      .ok { s with locks := ⟨p, a⟩ :: s.locks }
  | .unlock a p =>
    need (s.locks.contains ⟨p, a⟩ = true) .notHeld <|
      .ok { s with locks := s.locks.filter fun l => l != ⟨p, a⟩ }

/-- What the running kernel does with a command: the next state, or the same state when refused. -/
def exec (s : State) (c : Cmd) : State :=
  match step s c with
  | .ok s' => s'
  | .error _ => s

end Kernel
