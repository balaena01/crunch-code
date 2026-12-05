/-
The kernel's wire format. One request per line, fields separated by tabs; one JSON answer per line.
Every move goes through `step` (Kernel/Model.lean); a refused move leaves the state as it was.

  hello                                   → {"ok":true,"kernel":"crunch-kernel","version":…,"theorems":[…]}
  dump                                    → {"ok":true,"now":N,"tasks":[…],"locks":[…]}
  post    AGENT CAP DEP…                  → {"ok":true,"id":N}
  adddep  AGENT ID DEP
  claim   AGENT ID LEASE                  → {"ok":true,"epoch":E}
  handoff AGENT ID EPOCH TO               → {"ok":true,"epoch":E}
  release AGENT ID EPOCH
  start   AGENT ID EPOCH
  await   AGENT ID EPOCH DEP
  resume  AGENT ID EPOCH
  publish AGENT ID EPOCH NAME
  finish  AGENT ID EPOCH ok|fail
  renew   AGENT ID EPOCH LEASE
  retry   AGENT ID
  cancel  AGENT ID
  expire  AGENT ID
  acquire AGENT ID EPOCH RES…             → {"ok":true,"granted":true|false}
  unlock  AGENT ID EPOCH KEY
  merge   AGENT ID EPOCH KEY TARGET
  tick    NOW
  covers  ID EPOCH PATH                   → {"ok":true,"covers":true|false}   (read-only: may task ID at
                                            EPOCH write PATH under a live exclusive lock?)
  held    ID EPOCH                        → {"ok":true,"held":[…]} (read-only: live resource keys and modes)
  anything refused                        → {"ok":false,"error":"depsNotMet"}

  DEP: hard:N · art:N:NAME · merge:N · soft:N        RES: x:KEY (exclusive) · s:KEY (shared)
-/
import Kernel.Model

namespace Kernel

def version : String := "0.4.0"

/-- The headline theorems (Kernel/Proofs/), checked by Kernel/Audit.lean. -/
def theorems : List String :=
  ["reachable_inv", "exec_refused", "no_dep_cycle", "refuses_only_cycles", "await_refuses_only_cycles",
   "no_wait_cycle", "someone_free", "deadlock_free", "progress", "dead_stays", "step_final_frozen",
   "free_needs", "claim_ok", "start_ok", "finish_ok", "acquire_ok", "parallel_start", "local_comm",
   "independent_comm", "acquire_comm", "two_workers_same_file", "two_workers_same_relative_file",
   "start_refusal_needed", "claim_cap_needed", "acquire_clash_needed", "covers_live", "stale_refused",
   "stale_refused_more", "step_counters", "claims_bounded", "merge_ok"]

inductive Req where
  | hello
  | dump
  | covers (i e : Nat) (path : String)
  | held (i e : Nat)
  | move (c : Cmd)

def hex4 (n : Nat) : String :=
  let d := Nat.toDigits 16 n
  String.ofList (List.replicate (4 - d.length) '0' ++ d)

def jsonStr (s : String) : String :=
  "\"" ++ s.foldl (fun acc c => acc ++ esc c) "" ++ "\""
where
  esc (c : Char) : String :=
    if c = '"' then "\\\""
    else if c = '\\' then "\\\\"
    else if c = '\n' then "\\n"
    else if c = '\r' then "\\r"
    else if c = '\t' then "\\t"
    else if c.toNat < 0x20 then "\\u" ++ hex4 c.toNat
    else c.toString

def jsonList (xs : List String) : String := "[" ++ ",".intercalate xs ++ "]"

def jsonBool (b : Bool) : String := if b then "true" else "false"

def Status.name : Status → String
  | .todo => "todo"
  | .claimed => "claimed"
  | .running => "running"
  | .blocked => "blocked"
  | .done => "done"
  | .failed => "failed"
  | .cancelled => "cancelled"

def Err.name : Err → String
  | .noTask => "noTask"
  | .badState => "badState"
  | .notOwner => "notOwner"
  | .stale => "stale"
  | .depUnknown => "depUnknown"
  | .wouldCycle => "wouldCycle"
  | .depsNotMet => "depsNotMet"
  | .capReached => "capReached"
  | .holdsLocks => "holdsLocks"
  | .notHeld => "notHeld"
  | .notMerger => "notMerger"
  | .badRequest => "badRequest"
  | .notExpired => "notExpired"
  | .expired => "expired"
  | .internal => "internal"

def okName (s : String) : Bool := !s.isEmpty

def parseDep (s : String) : Option Dep :=
  match s.splitOn ":" with
  | ["hard", n] => n.toNat?.map fun i => ⟨i, .hard⟩
  | ["merge", n] => n.toNat?.map fun i => ⟨i, .merge⟩
  | ["soft", n] => n.toNat?.map fun i => ⟨i, .soft⟩
  | "art" :: n :: rest =>
    let name := ":".intercalate rest
    if name.isEmpty then none else n.toNat?.map fun i => ⟨i, .artifact name⟩
  | _ => none

def parseRes (s : String) : Option Res :=
  match s.splitOn ":" with
  | "x" :: rest => let k := ":".intercalate rest; if k.isEmpty then none else some ⟨k, .exclusive⟩
  | "s" :: rest => let k := ":".intercalate rest; if k.isEmpty then none else some ⟨k, .shared⟩
  | _ => none

def parse (line : String) : Option Req :=
  match line.splitOn "\t" with
  | ["hello"] => some .hello
  | ["dump"] => some .dump
  | "post" :: a :: cap :: deps =>
    if okName a then do
      let c ← cap.toNat?
      let ds ← deps.mapM parseDep
      pure (.move (.post a ds c))
    else none
  | ["adddep", a, i, d] =>
    if okName a then do pure (.move (.addDep a (← i.toNat?) (← parseDep d))) else none
  | ["claim", a, i, n] =>
    if okName a then do pure (.move (.claim a (← i.toNat?) (← n.toNat?))) else none
  | ["handoff", a, i, e, b] =>
    if okName a && okName b then do pure (.move (.handoff a (← i.toNat?) (← e.toNat?) b)) else none
  | ["release", a, i, e] => if okName a then do pure (.move (.release a (← i.toNat?) (← e.toNat?))) else none
  | ["start", a, i, e] => if okName a then do pure (.move (.start a (← i.toNat?) (← e.toNat?))) else none
  | ["await", a, i, e, d] =>
    if okName a then do pure (.move (.await a (← i.toNat?) (← e.toNat?) (← parseDep d))) else none
  | ["resume", a, i, e] => if okName a then do pure (.move (.resume a (← i.toNat?) (← e.toNat?))) else none
  | ["publish", a, i, e, n] =>
    if okName a && okName n then do pure (.move (.publish a (← i.toNat?) (← e.toNat?) n)) else none
  | ["finish", a, i, e, r] =>
    if okName a && (r == "ok" || r == "fail") then
      do pure (.move (.finish a (← i.toNat?) (← e.toNat?) (r == "ok")))
    else none
  | ["renew", a, i, e, n] =>
    if okName a then do pure (.move (.renew a (← i.toNat?) (← e.toNat?) (← n.toNat?))) else none
  | ["retry", a, i] => if okName a then do pure (.move (.retry a (← i.toNat?))) else none
  | ["cancel", a, i] => if okName a then do pure (.move (.cancel a (← i.toNat?))) else none
  | ["expire", a, i] => if okName a then do pure (.move (.expire a (← i.toNat?))) else none
  | "acquire" :: a :: i :: e :: rs =>
    if okName a then do
      pure (.move (.acquire a (← i.toNat?) (← e.toNat?) (← rs.mapM parseRes)))
    else none
  | ["unlock", a, i, e, k] =>
    if okName a && okName k then do pure (.move (.unlock a (← i.toNat?) (← e.toNat?) k)) else none
  | ["merge", a, i, e, k, j] =>
    if okName a && okName k then do pure (.move (.merge a (← i.toNat?) (← e.toNat?) k (← j.toNat?))) else none
  | ["tick", n] => do pure (.move (.tick (← n.toNat?)))
  | ["covers", i, e, p] => if okName p then do pure (.covers (← i.toNat?) (← e.toNat?) p) else none
  | ["held", i, e] => do pure (.held (← i.toNat?) (← e.toNat?))
  | _ => none

def depJson (d : Dep) : String :=
  let kind := match d.kind with
    | .hard => "\"hard\""
    | .artifact n => "\"art\",\"name\":" ++ jsonStr n
    | .merge => "\"merge\""
    | .soft => "\"soft\""
  "{\"on\":" ++ toString d.on ++ ",\"kind\":" ++ kind ++ "}"

def resJson (r : Res) : String :=
  "{\"key\":" ++ jsonStr r.key ++ ",\"mode\":" ++ (if r.mode == .exclusive then "\"x\"" else "\"s\"") ++ "}"

def taskJson (i : Nat) (t : Task) : String :=
  "{\"id\":" ++ toString i ++ ",\"status\":" ++ jsonStr t.status.name ++
  ",\"owner\":" ++ (match t.owner with | some o => jsonStr o | none => "null") ++
  ",\"epoch\":" ++ toString t.epoch ++ ",\"lease\":" ++ toString t.lease ++
  ",\"attempts\":" ++ toString t.attempts ++ ",\"cap\":" ++ toString t.cap ++
  ",\"rank\":" ++ toString t.rank ++ ",\"merged\":" ++ jsonBool t.merged ++
  ",\"artifacts\":" ++ jsonList (t.artifacts.map jsonStr) ++
  ",\"wants\":" ++ jsonList (t.wants.map resJson) ++
  ",\"deps\":" ++ jsonList (t.deps.map depJson) ++ "}"

def lockJson (l : Lock) : String :=
  "{\"key\":" ++ jsonStr l.res.key ++ ",\"mode\":" ++ (if l.res.mode == .exclusive then "\"x\"" else "\"s\"") ++
  ",\"task\":" ++ toString l.task ++ "}"

def dumpJson (s : State) : String :=
  "{\"ok\":true,\"now\":" ++ toString s.now ++ ",\"tasks\":" ++ jsonList (s.tasks.mapIdx taskJson) ++
  ",\"locks\":" ++ jsonList (s.locks.map lockJson) ++ "}"

def epochOf (s : State) (i : Nat) : String := toString ((s.tasks[i]?.map Task.epoch).getD 0)

/-- One line in, the next state and one line out. Moves go through `step` and nothing else. -/
def handle (s : State) (line : String) : State × String :=
  match parse line with
  | none => (s, "{\"ok\":false,\"error\":\"parse\"}")
  | some .hello =>
    (s, "{\"ok\":true,\"kernel\":\"crunch-kernel\",\"version\":" ++ jsonStr version ++
      ",\"theorems\":" ++ jsonList (theorems.map jsonStr) ++ "}")
  | some .dump => (s, dumpJson s)
  | some (.covers i e p) => (s, "{\"ok\":true,\"covers\":" ++ jsonBool (s.covers i e p) ++ "}")
  | some (.held i e) => (s, "{\"ok\":true,\"held\":" ++ jsonList ((s.heldResources i e).map resJson) ++ "}")
  | some (.move c) =>
    match step s c with
    | .ok s' =>
      let extra := match c with
        | .post .. => ",\"id\":" ++ toString (s'.tasks.length - 1)
        | .claim _ i _ => ",\"epoch\":" ++ epochOf s' i
        | .handoff _ i _ _ => ",\"epoch\":" ++ epochOf s' i
        | .acquire _ i _ _ => ",\"granted\":" ++ jsonBool ((s'.tasks[i]?.map fun t => t.wants.isEmpty).getD false)
        | _ => ""
      (s', "{\"ok\":true" ++ extra ++ "}")
    | .error e => (s, "{\"ok\":false,\"error\":" ++ jsonStr e.name ++ "}")

end Kernel
