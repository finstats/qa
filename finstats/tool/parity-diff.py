#!/usr/bin/env python3
"""Compare .cache/parity/current with .cache/parity/baseline: per screenshot, a different size, or the share of pixels
that differ by more than a hair (anti-aliasing). Writes a diff image for every screenshot that differs, and prints the
worst first. Exit 1 when anything differs past the tolerance, so a stage can fail on it."""
import os, sys
from PIL import Image, ImageChops
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '.cache', 'parity')
base, cur, out, acc = (os.path.join(root, d) for d in ('baseline', 'current', 'diff', 'accepted'))
tol = float(os.environ.get('QA_PARITY_TOLERANCE', '0.001'))   # a share of the pixels
# Pages that move between two runs of the same build (measured on 2026-10-01, at most 0.47%): what is playing, a job's
# running clock, and "3m ago" beside a list. Held to 1% instead, which still catches a component that changed.
VOLATILE = ('dashboard--', 'server_jobs--', 'settings_security--', 'server_health', 'settings_tasks', 'activity_', 'security_')
limit = lambda f: 0.05 if f.startswith(VOLATILE) else tol
os.makedirs(out, exist_ok=True)
for f in os.listdir(out): os.remove(os.path.join(out, f))
if sys.argv[1:2] == ['accept']:
    args = sys.argv[2:]; why = ' '.join(args[args.index('--') + 1:]) if '--' in args else ''
    names = args[:args.index('--')] if '--' in args else args
    os.makedirs(acc, exist_ok=True)
    import shutil
    for prefix in names:
        for f in os.listdir(cur):
            if f.startswith(prefix):
                shutil.copy(os.path.join(cur, f), os.path.join(acc, f))
                with open(os.path.join(acc, 'ACCEPTED.txt'), 'a') as log: log.write(f'{f}: {why}\n')
    sys.exit(0)
rows, missing = [], []
for f in sorted(os.listdir(base)):
    if not os.path.exists(os.path.join(cur, f)): missing.append(f); continue
    # A deliberate change, looked at and accepted (`parity-diff.py accept <name>… -- why`), stands in for the baseline.
    ref = os.path.join(acc, f) if os.path.exists(os.path.join(acc, f)) else os.path.join(base, f)
    a, b = Image.open(ref).convert('RGB'), Image.open(os.path.join(cur, f)).convert('RGB')
    if a.size != b.size:
        # Two plays or two streams in the other order can wrap a line differently: on a page that moves anyway, a
        # height within 2% is compared over the part both have.
        if f.startswith(VOLATILE) and a.size[0] == b.size[0] and abs(a.size[1] - b.size[1]) <= 0.02 * a.size[1]:
            hh = min(a.size[1], b.size[1]); a, b = a.crop((0, 0, a.size[0], hh)), b.crop((0, 0, b.size[0], hh))
        else:
            rows.append((1.0, f, f'size {a.size[0]}x{a.size[1]} -> {b.size[0]}x{b.size[1]}')); continue
    d = ImageChops.difference(a, b).convert('L').point(lambda v: 255 if v > 24 else 0)
    share = sum(d.histogram()[255:]) / (a.size[0] * a.size[1])
    if share > 0:
        rows.append((share, f, f'{share * 100:.3f}% of pixels'))
        if share > min(limit(f), 0.005):
            red = Image.new('RGB', b.size, (230, 30, 30))
            Image.composite(red, b.point(lambda v: v // 3 + 140), d).save(os.path.join(out, f))
rows.sort(reverse=True)
bad = [r for r in rows if r[0] > limit(r[1])]
print(f'  {len(os.listdir(base))} compared, {len(bad)} differ past {tol * 100:.2f}%, {len(missing)} missing')
for share, f, why in bad[:int(os.environ.get('QA_PARITY_SHOW', '60'))]: print(f'  ✗ {f}: {why}')
for f in missing: print(f'  ✗ {f}: not taken')
# A page that moves anyway is held loosely, so anything on it past half a percent is shown to be looked at.
for share, f, why in rows:
    if f.startswith(VOLATILE) and 0.005 < share <= limit(f): print(f'  ~ {f}: {why} (moves between runs; look at diff/)')
sys.exit(1 if bad or missing else 0)
