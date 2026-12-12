<!-- Draft replacement for the "Native Windows proof" block in PR #217760 body.
     Apply after the service-activated run (48927204865) lands, so the
     "Not exercised" paragraph is replaced by the scheduled-task evidence. -->

Native Windows proof — the shipped updater, two hops, real NTFS reparse points. `windows-latest`
(Node 24, win32 x64), asserting `LinkType -eq Junction` before anything runs. Hop 1 starts from the
published stable tag and pins the candidate with `--sha`; hop 2 runs the *serving* release's own
`openclaw.mjs`, so the second publish goes through the arm's store. Both releases stay in one state
directory, and the junction layout under test comes from the real `pnpm install` + `pnpm build` the
updater performs inside the release.

| Release | Store that published it | Links | Into `.staging-*` | Missing targets | `@lancedb/lancedb` load |
| --- | --- | --- | --- | --- | --- |
| T+1 | installed stable (bare rename) | 6898 | **321** | 0 | exit 3 `LOAD_FAILED Cannot find module …` |
| T+2 (this PR) | candidate `b1db9ca` (collect-before-rename) | 6900 | **0** | 0 | exit 0 `LOADED keys=53` |
| T+2 (control) | `2986368` (`rebaseStagingLinks` reduced to a no-op) | 6900 | **321** | 0 | exit 3 |

```text
# fixed arm  https://github.com/SunnyShu0925/oc-winproof/actions/runs/48923797833
SETTLED=True   SETTLED2=True   HOP2_RAN_HOP1_RELEASE=True
HOP1_BUILDID=2026.12.7-b1db9ca05968-2026-12-12T03-21-03.588Z
SUMMARY total=6898 into_staging=321 missing=0 external=44 inside=6533   # T+1
SUMMARY total=6900 into_staging=0   missing=0 external=44 inside=6856   # T+2
T1 LOAD_EXIT=3   T2 LOAD_EXIT=0  LOADED keys=53

# control arm https://github.com/SunnyShu0925/oc-winproof/actions/runs/48923806957
SUMMARY total=6898 into_staging=321 missing=0 external=44 inside=6533   # T+1, identical
SUMMARY total=6900 into_staging=321 missing=0 external=44 inside=6535   # T+2 stays broken
T1 LOAD_EXIT=3   T2 LOAD_EXIT=3
```

Review-requested chain case, driven on native Windows through the candidate's own `publishStaging`:
`aa-outer -> staging/zz-inner -> staging/package`, named so the outer link is visited before its inner
hop in a `readdir` walk. Published twice over one prefix, and each hop asserts the link kind through
PowerShell (`LinkType` must read `Junction`), traversability through the link, and that the payload is
still readable through `aa-outer`.

```text
# fixed arm (candidate store), harness over the published release
hop1 chain aa-outer LinkType=Junction        hop1 chain zz-inner LinkType=Junction
hop1 chain aa-outer rebased out of staging   hop1 chain zz-inner rebased out of staging
hop2 chain aa-outer LinkType=Junction        hop2 chain zz-inner LinkType=Junction
hop2 chain aa-outer rebased out of staging   hop2 chain zz-inner rebased out of staging
RESULT: PASS (exit 0)

# control arm (rebaseStagingLinks no-op), same fixture
FAIL hop1 chain zz-inner rebased out of staging
FAIL hop1 chain aa-outer rebased out of staging
FAIL hop1 chain aa-outer is a directory through the link
FAIL hop1 chain payload through aa-outer (ENOENT)
FAIL hop2 chain zz-inner rebased out of staging
FAIL hop2 chain aa-outer rebased out of staging
FAIL hop2 chain aa-outer is a directory through the link
FAIL hop2 chain payload through aa-outer (ENOENT)
RESULT: FAIL (18 checks, exit 1)
```

<!-- SERVICE BLOCK: fill from run 48927204865. Replaces the current
     "Not exercised: the service-rebind branch …" paragraph. Facts already
     established by probe run 48926150121 on windows-latest, canonical account
     home, openclaw@2026.12.10:
       gateway install EXIT=0 (--port/--token/--json; custom state dir is refused)
       task "OpenClaw Gateway" LogonType=S4U, action
         cmd.exe /d /s /c C:\Users\runneradmin\.openclaw\gateway.cmd
       gateway start EXIT=0, task state Running
       gateway children in session 0
       /healthz 200 {"ok":true,"status":"live"}
       /readyz 200 {"ready":true,"coreReady":true}
       schtasks /Run EXIT=0, task stays Running
     Plus from run 48927204865: T -> T+1 -> T+2 trial outcomes, serving build
     identity, native service definition XML at each stage, schema inventory,
     seeded MEMORY.md hash unchanged, and the chain fixture re-run against the
     published dist chunk (store-DPLZv2co.mjs -> store-DTShLeFy.mjs exports
     allocateStaging/publishStaging by name, verified importable). -->
