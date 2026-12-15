use crunch_guard::{skills::{skills_home_write, SkillsConfig}, types::Operation};
use std::{env, io::{self, BufRead}};

fn main() {
    let home = env::args().nth(1).unwrap();
    let data = format!("{home}/.crunch-code");
    let cfg = SkillsConfig {
        skills_dir: format!("{data}/skills"),
        links_root: format!("{data}/skill-links"),
        data_dir: data, home_dir: home.clone(), is_win: cfg!(windows),
    };
    for line in io::stdin().lock().lines() {
        let line = line.unwrap();
        let (kind, input) = line.split_once('\t').unwrap();
        let mut op = Operation {
            cwd: Some(format!("{home}/repo")), dialect: Some("pwsh".into()),
            kind: kind.into(), ..Default::default()
        };
        if kind == "write" {
            op.paths.push(input.into());
        } else {
            op.command = Some(input.into());
        }
        println!("{}", skills_home_write(&op, None, &cfg).is_some());
    }
}
