import Lake
open Lake DSL

package «crunch-kernel» where
  version := v!"0.4.0"

lean_lib Kernel

/-- The kernel program. On Windows the linker leaves out its timestamp, so the same source always gives
the same bytes (CI checks the bundled copies in kernel/bin/ against its own build). -/
@[default_target]
lean_exe «crunch-kernel» where
  root := `Main
  moreLinkArgs := if System.Platform.isWindows then #["-Wl,--no-insert-timestamp"] else #[]
