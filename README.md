# PNG Squeeze — smallest lossless screenshot PNGs

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/vhigor/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/vhigor/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

Entry for the make.fun bounty "Squeeze screenshots into the smallest PNG" (https://make.fun/bounty/png-squeeze-01-run-20261127).

`main.ts` (Node 22, built-in modules only) re-encodes each 1280×720 screenshot losslessly: it decodes the PNG to RGBA, builds every colour representation that stays pixel-exact (palette with tRNS, grey, grey+alpha, RGB, RGB+tRNS, RGBA), filters each representation with all five fixed PNG filters plus two per-row adaptive choices (minimum sum of absolute differences and maximum row entropy), deflates at zlib level 9, and keeps the smallest complete file. The output is a pure function of the input bytes, so two runs produce identical files.

Local run on the kit practice set:

```
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```
