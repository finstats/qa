//! qa-load: many clients at once against one finstats.
//!
//!   qa-load storm <base> <token> <seconds> <ack file> <episodes>   the torture stage's writes under a kill -9
//!   qa-load http <base> <token> <people> <seconds> <path>…         the capacity stages' people using the web app
mod people;
mod storm;

use std::process::ExitCode;

const USAGE: &str = "usage: qa-load storm <base> <token> <seconds> <ack file> <episode ids, comma-separated>
       qa-load http <base> <token> <people> <seconds> <path> [<path> …]";

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let number = |s: &str| s.parse::<u64>().map_err(|_| format!("not a whole number: {s}"));
    let done = match args.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        ["storm", base, token, seconds, acks, episodes] => match number(seconds) {
            Ok(s) => storm::run(base, token, s, acks, episodes).await,
            Err(e) => Err(e),
        },
        ["http", base, token, people, seconds, paths @ ..] if !paths.is_empty() => match (number(people), number(seconds)) {
            (Ok(n), Ok(s)) => people::run(base, token, n as usize, s, &args[5..]).await,
            (Err(e), _) | (_, Err(e)) => Err(e),
        },
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            eprintln!("qa-load: {why}");
            ExitCode::FAILURE
        }
    }
}
