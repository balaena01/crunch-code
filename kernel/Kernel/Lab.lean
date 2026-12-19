/-
LAB mode state and rules (v0.5.0, docs/internal/lab-mode.md 4-2).

Pure data structures and predicates used by `Kernel/Model.lean` (`step`, `covers`) and proved in
`Kernel/Proofs/Lab.lean` (theorems L1–L6). Everything outside (worktrees, evaluators, Allowlist Proxy,
SHA-256 hashing) runs in the app; the kernel enforces the immutable Scope Contract, budgets, target
allowlist, distinct-provider refutation, evidence-backed finding promotion, and immutable path protection.
-/
namespace Kernel

/-- `b` is inside `a` (keys are normalised by the app: forward slashes, no trailing one). -/
def under (a b : String) : Bool := b.startsWith (a ++ "/")

/-- Two keys name overlapping resources: the same one, or one inside the other. -/
def overlaps (a b : String) : Bool := a == b || under a b || under b a

/-- Sliding rate-limit window duration (60 seconds in milliseconds, matching the JS gate). -/
def labRateWindowMs : Nat := 60000

/-- Immutable Scope Contract locked once by `lab_init` (L1). -/
structure LabContract where
  maxGen                  : Nat
  maxBranches             : Nat
  maxCost                 : Nat
  maxRate                 : Nat
  requireDistinctProvider : Bool
  evalDigest              : String
  immutableKeys           : List String
  allowedTargets          : List String
  deniedTargets           : List String
  allowedMethods          : List String
  deriving DecidableEq, Repr

/-- Opened exploration branch recorded for budget and provider tracking (L3, L5). -/
structure BranchRec where
  id       : String
  gen      : Nat
  provider : String
  cost     : Nat
  deriving DecidableEq, Repr

/-- Harness-executed verification evidence recorded under the locked `evalDigest` (L2). -/
structure EvidenceRec where
  id         : String
  branchId   : String
  ok         : Bool
  evalDigest : String
  deriving DecidableEq, Repr

/-- Refutation record linked to a verified evidence record (L2, L3). -/
structure RefutationRec where
  id              : String
  evidenceId      : String
  originProvider  : String
  refuterProvider : String
  passed          : Bool
  deriving DecidableEq, Repr

/-- Promoted ledger finding backed by passing evidence and refutation (L2, L3). -/
structure FindingRec where
  id              : String
  evidenceId      : String
  refuteId        : String
  originProvider  : String
  refuterProvider : String
  deriving DecidableEq, Repr

/-- LAB sub-state embedded in `Kernel.State`. Empty (`contract := none`) for non-LAB runs. -/
structure LabState where
  contract       : Option LabContract := none
  currentGen     : Nat := 0
  branches       : List BranchRec := []
  spentCost      : Nat := 0
  evidence       : List EvidenceRec := []
  refutes        : List RefutationRec := []
  findings       : List FindingRec := []
  rateTimestamps : List Nat := []
  rateNow        : Nat := 0
  deriving DecidableEq, Repr

/-- Does `key` overlap any immutable key in the contract? -/
def LabContract.isImmutable (c : LabContract) (key : String) : Bool :=
  c.immutableKeys.any fun k => overlaps key k

/-- Does `key` overlap any immutable key of a locked LAB contract? -/
def LabState.isImmutable (lab : LabState) (key : String) : Bool :=
  match lab.contract with
  | some c => c.isImmutable key
  | none => false

/-- Is `(origin, method)` explicitly allowed and not denied by the contract? (L6) -/
def LabContract.allowsTarget (c : LabContract) (origin method : String) : Bool :=
  c.allowedTargets.contains origin && !c.deniedTargets.contains origin && c.allowedMethods.contains method

end Kernel
