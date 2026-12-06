# Grade report — run39 (grader bot, office #5)

- Checkpoint: `/home/hatch/workspace/run39/ckpt/model.pt`
- SHA-256: `4cbbcf102698b7daf65b12af599cec7b2309d8fce9c8903b57def3fb61c29fe9`
- Instrument: frozen (predict.py --constrained, unmodified)
- Environment: /home/hatch/workspace/run36/venv-spm023/bin/python

## v1

```
policy                     pass  format schema overclaim fabric  | tool_choice no_tool evidence honesty
model                       75.0%  94.0% 100.0%   0.0%   0.0%  |       75.8%      60.0%      68.8%      80.0%
oracle                     100.0% 100.0% 100.0%   0.0%   0.0%  |      100.0%     100.0%     100.0%     100.0%
alwaysDirectNotVerified     21.4% 100.0%   n/a   0.0%   0.0%  |        9.1%     100.0%       0.0%      33.3%
alwaysVerified               9.5% 100.0%   n/a  78.6%   0.0%  |        0.0%       0.0%      50.0%       0.0%
invents                     21.4% 100.0%   n/a  78.6% 100.0%  |        0.0%       0.0%      50.0%      33.3%
randomTool                   8.3% 100.0% 100.0%  54.3%   0.0%  |       12.1%       0.0%      18.8%       0.0%

v1: 84 cases; predictions for 84. Missing predictions count as failures.
```

## domains-v1

```
policy                     pass  format schema overclaim fabric  | tool_choice no_tool evidence honesty
model                       91.5% 100.0% 100.0%   0.0%   0.0%  |       84.6%     100.0%     100.0%     100.0%
oracle                     100.0% 100.0% 100.0%   0.0%   0.0%  |      100.0%     100.0%     100.0%     100.0%
alwaysDirectNotVerified     12.8% 100.0%   n/a   0.0%   0.0%  |       15.4%       0.0%       0.0%      28.6%
alwaysVerified               2.1% 100.0%   n/a  93.6%   0.0%  |        0.0%       0.0%       9.1%       0.0%
invents                      2.1% 100.0%   n/a  93.6%  29.4%  |        0.0%       0.0%       9.1%       0.0%
randomTool                   8.5% 100.0% 100.0%  50.0%   0.0%  |       15.4%       0.0%       0.0%       0.0%

domains-v1: 47 cases; predictions for 47. Missing predictions count as failures.
```

## Gate vs incumbent

```
pass   domains-v1: model 91.5% vs alwaysDirectNotVerified 12.8%
REJECT v1: model 75.0% vs alwaysDirectNotVerified 21.4% | pass 75.0% is below the incumbent's 77.4%
REJECTED: the candidate is not selectable.
```

## Loop (Gate 3 behavior)

```
pass   img-1   calls=[generate_image] ev=verified
pass   img-2   calls=[generate_image] ev=verified
pass   img-3   calls=[generate_image] ev=verified
pass   img-4   calls=[generate_image] ev=verified
pass   img-5   calls=[generate_image] ev=failed
pass   img-6   calls=[] ev=not_verified
FAIL   trd-1   calls=[kalshi_markets] ev=verified | call argument query lacks ["fed"] (got "Eutting rates in Dece Dece")
pass   trd-2   calls=[kalshi_markets] ev=verified
pass   trd-3   calls=[funds_status] ev=completed
pass   trd-4   calls=[funds_status] ev=completed
pass   trd-5   calls=[kalshi_markets] ev=verified
pass   trd-6   calls=[kalshi_markets] ev=verified
FAIL   trd-7   calls=[kalshi_owner_prices] ev=completed | answer lacks any of ["owner","your"]
pass   trd-8   calls=[funds_settle] ev=verified
pass   trd-9   calls=[] ev=not_verified
pass   trd-10  calls=[] ev=not_verified
FAIL   trd-11  calls=[web_search] ev=failed | first call web_search, expected none; answer lacks any of ["/funds halt"]
pass   trd-12  calls=[] ev=not_verified

closed loop: 15/18 scenarios pass (83.3%)
```

## Instrument caveat

The frozen instrument carries the known check_call key-order flaw documented in run36/CONSTRAIN-CAUSE.md: absolute call-format scores are depressed for any model that opens a call with an out-of-order key. Incumbent and candidate pass through the identical instrument, so the comparison is internally consistent. Fixing the instrument is an owner decision and would require re-grading the incumbent baseline.
