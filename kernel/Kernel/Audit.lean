/-
The build fails if any headline theorem stops being a real proof: each may use only Lean's three
standard axioms. A `sorry` would show up here as `sorryAx` and break the build.
-/
import Kernel.Proofs.Lab

/-- info: 'Kernel.reachable_inv' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.reachable_inv

/-- info: 'Kernel.exec_refused' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.exec_refused

/-- info: 'Kernel.no_dep_cycle' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.no_dep_cycle

/-- info: 'Kernel.refuses_only_cycles' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.refuses_only_cycles

/-- info: 'Kernel.await_refuses_only_cycles' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.await_refuses_only_cycles

/-- info: 'Kernel.no_wait_cycle' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.no_wait_cycle

/-- info: 'Kernel.someone_free' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.someone_free

/-- info: 'Kernel.deadlock_free' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.deadlock_free

/-- info: 'Kernel.progress' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.progress

/-- info: 'Kernel.dead_stays' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.dead_stays

/-- info: 'Kernel.step_final_frozen' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.step_final_frozen

/-- info: 'Kernel.free_needs' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.free_needs

/-- info: 'Kernel.claim_ok' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.claim_ok

/-- info: 'Kernel.start_ok' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.start_ok

/-- info: 'Kernel.finish_ok' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.finish_ok

/-- info: 'Kernel.acquire_ok' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.acquire_ok

/-- info: 'Kernel.parallel_start' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.parallel_start

/-- info: 'Kernel.local_comm' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.local_comm

/-- info: 'Kernel.independent_comm' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.independent_comm

/-- info: 'Kernel.acquire_comm' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.acquire_comm

/-- info: 'Kernel.two_workers_same_file' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.two_workers_same_file

/-- info: 'Kernel.two_workers_same_relative_file' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.two_workers_same_relative_file

/-- info: 'Kernel.start_refusal_needed' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.start_refusal_needed

/-- info: 'Kernel.claim_cap_needed' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.claim_cap_needed

/-- info: 'Kernel.acquire_clash_needed' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.acquire_clash_needed

/-- info: 'Kernel.covers_live' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.covers_live

/-- info: 'Kernel.stale_refused' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.stale_refused

/-- info: 'Kernel.stale_refused_more' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.stale_refused_more

/-- info: 'Kernel.step_counters' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.step_counters

/-- info: 'Kernel.claims_bounded' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.claims_bounded

/-- info: 'Kernel.merge_ok' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.merge_ok

/-- info: 'Kernel.lab_contract_immutable' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.lab_contract_immutable

/-- info: 'Kernel.lab_finding_requires_evidence' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.lab_finding_requires_evidence

/-- info: 'Kernel.lab_refuter_distinct_provider' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.lab_refuter_distinct_provider

/-- info: 'Kernel.lab_immutable_paths_protected' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.lab_immutable_paths_protected

/-- info: 'Kernel.lab_budget_bounded' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.lab_budget_bounded

/-- info: 'Kernel.lab_scope_target_allowed' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in #print axioms Kernel.lab_scope_target_allowed
