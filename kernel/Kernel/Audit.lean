/-
The build fails if any headline theorem stops being a real proof: each may use only Lean's three
standard axioms. A `sorry` would show up here as `sorryAx` and break the build.
-/
import Kernel.Proofs

/-- info: 'Kernel.deps_point_back' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.deps_point_back

/-- info: 'Kernel.runs_after_deps' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.runs_after_deps

/-- info: 'Kernel.held_iff_active' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.held_iff_active

/-- info: 'Kernel.locks_never_overlap' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.locks_never_overlap

/-- info: 'Kernel.step_edges' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.step_edges

/-- info: 'Kernel.done_is_final' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.done_is_final
