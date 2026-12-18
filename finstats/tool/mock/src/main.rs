//! qa-mock: the pretend services the QA stages point finstats at, one subcommand each. Each answers
//! what finstats asks the real service, takes runtime switches (under /qa/, or /__ on the arr mock) so
//! a stage can make it misbehave, and records what arrived so a check can prove what finstats did.
//!
//!   qa-mock jellyfin              a Jellyfin with two streams playing, a /socket, and switches to misbehave
//!   qa-mock jellyfin-breakable    a Jellyfin with a library, told at runtime to answer it wrongly
//!   qa-mock arr                   Sonarr, Radarr and Seerr under base paths
//!   qa-mock notify                a notification sink on PORT, and a mail server on PORT+1
mod arr;
mod breakable;
mod http;
mod jellyfin;
mod notify;

fn main() {
    let which = std::env::args().nth(1).unwrap_or_default();
    let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("a tokio runtime");
    match which.as_str() {
        "jellyfin" => rt.block_on(jellyfin::run()),
        "jellyfin-breakable" => rt.block_on(breakable::run()),
        "arr" => rt.block_on(arr::run()),
        "notify" => rt.block_on(notify::run()),
        _ => {
            eprintln!("usage: qa-mock jellyfin | jellyfin-breakable | arr | notify   (PORT and the rest from the environment)");
            std::process::exit(2);
        }
    }
}
