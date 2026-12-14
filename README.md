# FrameMesh

P2P render farm for Blender Cycles where every frame is paid through Fiber on CKB Pudge Testnet.

## Quick start (dev)

```sh
npm ci
npm run build
npm test
```

## Run it

Node 22.18+ is required; Blender 4.5 LTS only for the local stand and the add-on test.

```sh
# Replay in the browser, no backend: a recorded job with real ciphertext, preimages and verification
npm run dev -w @framemesh/web        # open http://localhost:5173/?mode=replay  (add &speed=20 to fast-forward)

# Local stand without coins: the real coordinator, three real workers with Blender, a simulated Fiber network
BLENDER_BIN=/path/to/blender node apps/coordinator/scripts/dev-stand.ts

# Tests
npx playwright install chromium      # once
npx playwright test                  # browser scenarios on the recorded job
E2E_BASE_URL=http://127.0.0.1:<coordinator port> npm run test:e2e    # live scenarios against a stand (API)
E2E_BASE_URL=http://127.0.0.1:<studio port> npx playwright test e2e/ac-23.spec.ts e2e/ac-24.spec.ts --workers=1   # live scenarios in the Studio
npm run metrics                      # p50/p95 table of the recorded run
```

The Blender add-on is `addon/framemesh_addon.py` (Edit → Preferences → Add-ons → Install from Disk); the Studio
serves the same file at `/framemesh_addon.py`. What is real and what is simulated is listed on the `/guide` page.
