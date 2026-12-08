//! Shared data structures for `crunch-guard` parsing, evaluation, and NDJSON serialization.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Word {
    pub text: String,
    pub alt: String,
    #[serde(default)]
    pub quoted: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub subs: Vec<String>,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub blocks: usize,
}

fn is_zero(v: &usize) -> bool {
    *v == 0
}

fn is_false(v: &bool) -> bool {
    !*v
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Redirect {
    pub word: Word,
    pub mode: String,
    #[serde(default)]
    pub fd: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Unit {
    #[serde(default)]
    pub progs: Vec<String>,
    #[serde(default)]
    pub prog: String,
    #[serde(default)]
    pub first: String,
    #[serde(default, rename = "firstQuoted")]
    pub first_quoted: bool,
    #[serde(default)]
    pub args: Vec<Word>,
    #[serde(default)]
    pub redirects: Vec<Redirect>,
    #[serde(default)]
    pub src: String,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub via: Vec<String>,
    #[serde(default)]
    pub piped: bool,
    #[serde(default, rename = "pipeFrom")]
    pub pipe_from: Vec<String>,
    #[serde(default, rename = "callOp")]
    pub call_op: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub assign: bool,
    #[serde(default, rename = "funcDecl", skip_serializing_if = "is_false")]
    pub func_decl: bool,
    #[serde(default, rename = "gitVals", skip_serializing_if = "BTreeMap::is_empty")]
    pub git_vals: BTreeMap<usize, String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Opaque {
    pub text: String,
    #[serde(default)]
    pub via: Vec<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub line: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub code: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub heredoc: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prog: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<Unit>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AssignVal {
    pub text: String,
    pub alt: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Assign {
    pub names: Vec<String>,
    pub vals: Vec<Option<AssignVal>>,
    pub src: String,
    pub dialect: String,
    pub sure: bool,
    #[serde(default)]
    pub chain: Option<usize>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub ps: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub block: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ParsedCommand {
    pub units: Vec<Unit>,
    pub opaque: Vec<Opaque>,
    pub assigns: Vec<Assign>,
    pub funcs: Vec<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub deno_ast_valid: bool,
}

impl ParsedCommand {
    pub fn funcs_set(&self) -> HashSet<String> {
        self.funcs.iter().cloned().collect()
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Operation {
    pub kind: String,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub dialect: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default)]
    pub vars: HashMap<String, String>,
    #[serde(default, rename = "skipsKeys")]
    pub skips_keys: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ProhibitionItem {
    pub id: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub builtin: bool,
    #[serde(default)]
    pub commands: Vec<String>,
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default)]
    pub reads: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HitUnit {
    pub text: String,
    pub via: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProhibitionHit {
    pub id: String,
    pub text: String,
    pub builtin: bool,
    pub kind: String,
    pub pattern: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<HitUnit>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub opaque: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub reads: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FenceResult {
    pub paths: Vec<String>,
    pub why: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillsHit {
    pub paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KeyHit {
    pub word: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub holder: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EvaluateRequest {
    pub op: Operation,
    #[serde(default)]
    pub items: Vec<ProhibitionItem>,
    #[serde(default)]
    pub root: Option<String>,
    #[serde(default)]
    pub home: Option<String>,
    #[serde(default)]
    pub fence_dirs: Vec<String>,
    #[serde(default)]
    pub check_skills: bool,
    #[serde(default)]
    pub check_keys: bool,
    #[serde(default)]
    pub data_dir: Option<String>,
    #[serde(default)]
    pub skills_dir: Option<String>,
    #[serde(default)]
    pub links_root: Option<String>,
    #[serde(default)]
    pub off_limits: Vec<String>,
    #[serde(default)]
    pub off_limits_except: Vec<String>,
    #[serde(default)]
    pub home_dir: Option<String>,
    #[serde(default)]
    pub platform: Option<String>,
    #[serde(default)]
    pub follow_vars: bool,
    #[serde(default)]
    pub include_parsed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EvaluateResult {
    pub prohibitions: Vec<ProhibitionHit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fence: Option<FenceResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skills: Option<SkillsHit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keys: Option<KeyHit>,
    #[serde(default)]
    pub deno_ast_valid: bool,
    #[serde(default)]
    pub timing_us: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parsed: Option<ParsedCommand>,
}
