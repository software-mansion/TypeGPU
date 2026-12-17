"""Acceptance gate of the v2 run.

usage: python3 check.py <compare.json> [--area=<regular expression searched in the repo-relative test path>] [--list]

<compare.json> is the output of `compare.ts <base> <candidate> --json`.
Every row that is not identical / equivalent / equivalent-canonical must be explained by a ledger entry.
Ledgers are the files ledger-*.json next to this script:

  { "classes": { "<class id>": "<one sentence: what changed and why it is accepted>" },
    "rows":    { "<corpus key exactly as in compare.json>": "<class id>" },
    "files":   { "<repo-relative test file>": "<class id>" }   # every non-clean row of that file, use sparingly
  }

"added" rows (tests that did not exist at the baseline) need no entry.
Exit code 0 when nothing is unexplained.
"""
import collections, glob, json, os, re, sys

args = [a for a in sys.argv[1:] if not a.startswith('--')]
opts = dict(a[2:].split('=', 1) if '=' in a else (a[2:], '1') for a in sys.argv[1:] if a.startswith('--'))
data = json.load(open(args[0]))
here = os.path.dirname(os.path.abspath(__file__))
classes, rows_l, files_l = {}, {}, {}
for p in sorted(glob.glob(os.path.join(here, 'ledger-*.json'))):
    l = json.load(open(p))
    classes.update(l.get('classes', {}))
    rows_l.update(l.get('rows', {}))
    files_l.update(l.get('files', {}))

CLEAN = {'identical', 'equivalent', 'equivalent-canonical', 'added'}
area = opts.get('area', '')
count = collections.Counter()
unexplained = []
used = collections.Counter()
for r in data['rows']:
    key = r['key']
    file = json.loads(key)[0]
    if area and not re.search(area, file):
        continue
    cat = r['category']
    if cat in CLEAN:
        count[cat] += 1
        continue
    cls = rows_l.get(key) or files_l.get(file)
    if cls is None:
        unexplained.append(r)
        count['UNEXPLAINED ' + cat] += 1
    elif cls not in classes:
        unexplained.append(r)
        count['UNKNOWN CLASS ' + cls] += 1
    else:
        used[cls] += 1
        count['accepted'] += 1

for k, v in sorted(count.items()):
    print(f'{v:6d}  {k}')
if used:
    print('\naccepted by class:')
    for k, v in used.most_common():
        print(f'{v:6d}  {k}: {classes[k]}')
if unexplained and 'list' in opts:
    print('\nunexplained:')
    for r in unexplained:
        k = json.loads(r['key'])
        print(f"- {r['category']} | {k[0]} | {k[1]} | #{k[2]}")
        if r.get('detail'):
            print('    ' + r['detail'].replace('\n', '\n    ')[:600])
sys.exit(1 if unexplained else 0)
