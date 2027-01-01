---
status: done
---
# Instant What to watch
## Now
Nothing running. The Docker Ollama and its `ollama` network are gone from the server (2027-01-01): 304c47c and older do not start without `docker network create ollama`.
## Slices
- [x] 1. Working model (PR #135, merged, live ffda605) proof: P1 verify-deploy, P2 two users with `source: ollama` right after the deploy
- [x] 2. Stock of sets (PR #134, merged, live 8098522) proof: P3, P4, P5 in evidence/stock/; on the server both users had 3 model sets 91 s after the deploy, about 11 s each
- [x] 3. The dock covered Re-roll at 390 px and the status line at 1280 px (PR #136, merged, live 484ea5b) proof: evidence/dock/
- [x] 4. Random e2e failures (PR #137, merged, live 11ad937) proof: 7 of 24 runs failed before, 0 of 36 after; #136 then green at once
- [x] 5. Light theme: the featured posters on Home were blank white since 0.10.0, because `--wash` was a number for the reel and a registered colour for What to watch (the PR these docs came with) proof: evidence/posters/
