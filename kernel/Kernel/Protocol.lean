/-
The kernel's wire format. One request per line, fields separated by tabs; one JSON answer per line.

  hello                         → {"ok":true,"kernel":"crunch-kernel","version":…,"theorems":[…]}
  post    AGENT DEPS            → {"ok":true,"id":N}        DEPS: comma-separated ids, may be empty
  claim   AGENT ID
  handoff AGENT ID TO
  release AGENT ID
  start   AGENT ID
  finish  AGENT ID ok|fail
  retry   AGENT ID
  cancel  AGENT ID
  lock    AGENT PATH
  unlock  AGENT PATH            → {"ok":true} or {"ok":false,"error":"depsNotDone"}
  dump                          → {"ok":true,"tasks":[…],"locks":[…]}

Every move goes through `step` (Kernel/Model.lean); a refused move leaves the state as it was.
-/
import Kernel.Model

namespace Kernel

def version : String := "0.1.0"

/-- The theorems Kernel/Proofs.lean proves (the names the app shows). -/
def theorems : List String :=
  ["deps_point_back", "runs_after_deps", "held_iff_active", "locks_never_overlap",
   "step_edges", "done_is_final"]

inductive Req where
  | hello
  | dump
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

def Status.name : Status → String
  | .todo => "todo"
  | .claimed => "claimed"
  | .running => "running"
  | .done => "done"
  | .failed => "failed"
  | .cancelled => "cancelled"

def Err.name : Err → String
  | .noTask => "noTask"
  | .badState => "badState"
  | .notOwner => "notOwner"
  | .depUnknown => "depUnknown"
  | .depsNotDone => "depsNotDone"
  | .lockHeld => "lockHeld"
  | .notHeld => "notHeld"

def parseDeps (s : String) : Option (List Nat) :=
  if s.isEmpty then some [] else (s.splitOn ",").mapM String.toNat?

def okName (s : String) : Bool := !s.isEmpty

def parse (line : String) : Option Req :=
  match line.splitOn "\t" with
  | ["hello"] => some .hello
  | ["dump"] => some .dump
  | ["post", a, ds] => if okName a then (parseDeps ds).map (fun d => .move (.post a d)) else none
  | ["claim", a, i] => if okName a then i.toNat?.map (fun n => .move (.claim a n)) else none
  | ["handoff", a, i, b] =>
    if okName a && okName b then i.toNat?.map (fun n => .move (.handoff a n b)) else none
  | ["release", a, i] => if okName a then i.toNat?.map (fun n => .move (.release a n)) else none
  | ["start", a, i] => if okName a then i.toNat?.map (fun n => .move (.start a n)) else none
  | ["finish", a, i, r] =>
    if okName a && (r == "ok" || r == "fail") then
      i.toNat?.map (fun n => .move (.finish a n (r == "ok")))
    else none
  | ["retry", a, i] => if okName a then i.toNat?.map (fun n => .move (.retry a n)) else none
  | ["cancel", a, i] => if okName a then i.toNat?.map (fun n => .move (.cancel a n)) else none
  | ["lock", a, p] => if okName a && okName p then some (.move (.lock a p)) else none
  | ["unlock", a, p] => if okName a && okName p then some (.move (.unlock a p)) else none
  | _ => none

def taskJson (i : Nat) (t : Task) : String :=
  "{\"id\":" ++ toString i ++ ",\"status\":" ++ jsonStr t.status.name ++
  ",\"owner\":" ++ (match t.owner with | some o => jsonStr o | none => "null") ++
  ",\"deps\":" ++ jsonList (t.deps.map toString) ++ "}"

def lockJson (l : Lock) : String :=
  "{\"path\":" ++ jsonStr l.path ++ ",\"holder\":" ++ jsonStr l.holder ++ "}"

def dumpJson (s : State) : String :=
  "{\"ok\":true,\"tasks\":" ++ jsonList (s.tasks.mapIdx taskJson) ++
  ",\"locks\":" ++ jsonList (s.locks.map lockJson) ++ "}"

/-- One line in, the next state and one line out. Moves go through `step` and nothing else. -/
def handle (s : State) (line : String) : State × String :=
  match parse line with
  | none => (s, "{\"ok\":false,\"error\":\"parse\"}")
  | some .hello =>
    (s, "{\"ok\":true,\"kernel\":\"crunch-kernel\",\"version\":" ++ jsonStr version ++
      ",\"theorems\":" ++ jsonList (theorems.map jsonStr) ++ "}")
  | some .dump => (s, dumpJson s)
  | some (.move c) =>
    match step s c with
    | .ok s' =>
      match c with
      | .post _ _ => (s', "{\"ok\":true,\"id\":" ++ toString (s'.tasks.length - 1) ++ "}")
      | _ => (s', "{\"ok\":true}")
    | .error e => (s, "{\"ok\":false,\"error\":" ++ jsonStr e.name ++ "}")

end Kernel
