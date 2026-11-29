-- crunch-kernel: reads one request per line on stdin, answers one JSON line on stdout (Kernel/Protocol.lean).
import Kernel

open Kernel

/-- The line without its line ending (LF or CR LF). -/
def stripEol (s : String) : String :=
  String.ofList (s.toList.reverse.dropWhile (fun c => c = '\n' || c = '\r')).reverse

partial def loop (stdin stdout : IO.FS.Stream) (s : State) : IO Unit := do
  let line ← stdin.getLine
  if line.isEmpty then return -- end of input: the app closed us
  let (s', out) := handle s (stripEol line)
  stdout.putStrLn out
  stdout.flush
  loop stdin stdout s'

def main : IO Unit := do
  loop (← IO.getStdin) (← IO.getStdout) {}
