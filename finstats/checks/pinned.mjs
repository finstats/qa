// Which commit of FinUI or FinMotion finstats is built with (Cargo.lock), beside the checkout next to it.
import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
export function pinned(finstats, dir, name) {
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).trim();
  const lock = fs.readFileSync(path.join(finstats, 'Cargo.lock'), 'utf8');
  const built = new RegExp(`name = "${name}"\\n[^[]*?source = "git\\+[^"#]*#([0-9a-f]{40})"`).exec(lock)?.[1];
  // Until a commit is pushed, .cargo/config.toml (a local file) may have Cargo take the checkout itself. That is this
  // checkout and no other, and it is said aloud: what is built that way, nobody else can build.
  const config = path.join(finstats, '.cargo/config.toml');
  const patch = fs.existsSync(config) && new RegExp(`^${name} = \\{ path = "([^"]+)" \\}`, 'm').exec(fs.readFileSync(config, 'utf8'))?.[1];
  if (patch && fs.realpathSync(path.resolve(finstats, patch)) !== fs.realpathSync(dir)) throw new Error(`.cargo/config.toml takes ${name} from ${patch}, which is not the checkout looked at here (${dir})`);
  const patched = patch ? `\x1b[33mNOT A COMMIT: ${name} is taken from ${patch}, by .cargo/config.toml. Push it, name the commit in Cargo.toml and remove that file before a release.\x1b[0m` : null;
  return { built, here: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain'), pushed: git('branch', '-r', '--contains', 'HEAD') !== '', patched };
}
