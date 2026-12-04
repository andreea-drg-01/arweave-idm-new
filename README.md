# arweave-idm

Research prototype accompanying *"Towards an Identity Management Solution on Arweave"*
(Dragnoiu & Olimid). It implements the paper's three-phase flow with an up-to-date BBS library,
issues **W3C Verifiable Credentials 2.0 secured with the Data Integrity `bbs-2023` cryptosuite**,
and adds tests and measurement tooling.

| Phase | What | Where |
|---|---|---|
| 1 Setup | Issuer BBS key pair, DID document, store on Arweave, ArNS mapping | `src/bbs.js`, `src/did.js`, `src/arweave.js`, `src/arns.js` |
| 2 Credentials | W3C VC 2.0 + `bbs-2023` Data Integrity proof, zero-knowledge selective disclosure | `src/credential.js`, `src/documentLoader.js` |
| 3 Verification | ArNS → gateway **quorum** → DID doc → key → proof check | `src/resolve.js` |
| Extra | Revocation status list (bitstring) | `src/status.js` |
| Baseline | Raw BBS over `key:value` messages (previous format, kept for comparison) | `src/credential-raw.js` |

## Status

| Component | State |
|---|---|
| Unit tests (`bbs-2023` credentials, raw BBS baseline, DID document, status list, gateway quorum, verifier path for both formats) | **33/33 pass** (Node v24.22.1, Windows 11) |
| End-to-end test on ArLocal (`npm run test:e2e`) | **fails** on Node v24.22.1 / Windows 11 (x64): ArLocal cannot start, its native `sqlite3` binding is missing (`Could not locate the bindings file`); not resolved, see point 4 |
| Cryptographic benchmark, raw BBS (`bench/crypto.js`) | done; results in `results/published/`, figures in `figures/` |
| Credential benchmark, `bbs-2023` (`bench/vc.js`) | done (100 iterations); results in `results/published/` |
| Mainnet: cost, gateway latency, DID publication (Turbo), end-to-end verification in both formats | done; results in `results/published/` |
| Mainnet: ArNS mapping (`04-arns-update.js`) | **not yet run** (see point 2); latency and verification were measured by transaction id |

Known points:
1. `@digitalbazaar/bbs-signatures` **3.1.0** uses `disclosedMessages` (not `messages`) in `verifyProof`; this is handled in `src/bbs.js`, the single place to adapt to library changes.
2. **ArNS signer.** The ar.io docs now describe Solana-based wallets/ANTs for some flows and mark `setRecord` as deprecated. `scripts/mainnet/04-arns-update.js` uses the legacy `ArweaveSigner(jwk)` and must be adapted to the network/ANT you actually own. `src/arns.js` already prefers `setBaseNameRecord`.
3. `@ar.io/sdk` is **not** listed in `package.json`: it pulls a dependency from a git URL (`avsc`) that npm may refuse (`EALLOWGIT`). It is only needed by `scripts/mainnet/04-arns-update.js` and `src/arns.js`; install it separately if you use ArNS (`npm install @ar.io/sdk --allow-git=all`, after reviewing what it fetches).
4. `arlocal` has the same git-dependency issue (`npm install -D arlocal --allow-git=all`). After installing it, all three e2e tests fail at start-up with
   `Error: Knex: run $ npm install sqlite3 --save  Could not locate the bindings file` (Node v24.22.1, Windows 11 x64, bindings searched under `node_modules\sqlite3\...`, including `lib\binding\node-v137-win32-x64`).
   The unit tests do not depend on ArLocal and pass. Untested ideas: `npm rebuild sqlite3`, or running the e2e tests under a Node LTS release (note that the published benchmark ran on Node v24.22.1).
   Consequence: publishing, **key rotation** and status-list publication are implemented but **not validated end to end**.
5. **Mainnet results by format.** `e2e-verify-2026-11-16*` used the raw format. The back-to-back comparison of 3 December
   (`e2e-verify-raw-*` and `e2e-verify-bbs-2023-*`, 30 runs each, same DID document) gives a median verifier time of
   354 ms (raw) vs. 443 ms (`bbs-2023`), i.e. +25 %; proof derivation 101 ms vs. 179 ms.

## Setup

```bash
node -v        # >= 20
npm install
npm test       # unit tests + e2e on ArLocal (starts a local Arweave-like node on :1985)
npm run bench:crypto   # raw BBS primitives
npm run bench:vc       # whole bbs-2023 credentials (canonicalization included)
```

## Library change vs. the paper

| Paper | This repo |
|---|---|
| `@mattrglobal/bbs-signatures` (BBS+ over Ursa, pre-standard) | `@digitalbazaar/bbs-signatures` 3.1.0 (IETF CFRG BBS draft, ciphersuite `BLS12-381-SHA-256`) |
| `Bls12381G2Key2020`, `BbsBlsSignature2020` | `Multikey` (multibase, multicodec `0xeb01`) + `DataIntegrityProof` with cryptosuite **`bbs-2023`** (W3C *Data Integrity BBS Cryptosuites v1.0*) |
| every participant generates BBS keys | **only the issuer** has a BBS key pair |
| presentation reveals via `blsCreateProof` | `deriveProof` with the verifier nonce as *presentation header* |
| single gateway (`ar-io.dev`) | N gateways, `minAgree` quorum on the returned document |

## Credential format (`bbs-2023`)

`src/credential.js` issues a W3C VC 2.0:

```json
{
  "@context": ["https://www.w3.org/ns/credentials/v2", { "@protected": true, "IdentityCredential": "urn:arweave-idm:vocab#IdentityCredential", "age": "urn:arweave-idm:vocab#age" }],
  "type": ["VerifiableCredential", "IdentityCredential"],
  "issuer": "did:arweave:<wallet>",
  "credentialSubject": { "name": "Alice", "age": "25" },
  "proof": { "type": "DataIntegrityProof", "cryptosuite": "bbs-2023", "verificationMethod": "did:arweave:<wallet>#keys-1", "proofPurpose": "assertionMethod", "proofValue": "u..." }
}
```

* **Signing.** The credential is canonicalized with RDFC-1.0 into N-Quads. Statements selected by the
  mandatory pointers (default `/issuer`) are hashed into the BBS header; every other statement is one BBS message.
* **Presentation.** `createPresentation({ credential, revealKeys, nonce })` derives a credential that
  contains only the mandatory statements and the chosen `credentialSubject` attributes. The verifier's
  nonce is bound as the BBS *presentation header*.
* **Verification.** `verifyPresentation({ presentation, didDocument, nonce })` uses `jsonld-signatures`
  with an **offline** document loader (`src/documentLoader.js`): contexts come from pinned npm packages,
  and the issuer DID document is the one resolved through the gateway quorum. The key must be listed in
  `assertionMethod`, and `proof.verificationMethod` must belong to `issuer`.
* **Interoperability.** Because this is the standard cryptosuite, any conforming `bbs-2023` verifier can
  check these credentials, provided it can resolve `did:arweave` (or is given the DID document).

Privacy rules that follow from the `bbs-2023` selection algorithm (enforced or documented in the code):
* A non-blank-node `id` on any object you disclose from is **always disclosed**. A credential `id` or a
  `credentialSubject.id` would appear in every presentation and make them linkable; both are optional
  and omitted by default (a test documents this behaviour).
* `type` values are always disclosed.
* No `proof.created` is set: the derived proof copies the base proof's options, so a timestamp would be
  identical across presentations.

The previous raw format (`src/credential-raw.js`, proof type `BbsAttributeSignature`) is kept as a baseline:
`bench/crypto.js` measures it, and `verifyViaArweave(..., { format: 'raw' })` still accepts it.

## Tests

* `test/unit/credential.test.js` — `bbs-2023`: VC shape, selective disclosure, mandatory-only disclosure,
  negative cases (wrong nonce, tampered value, re-added hidden attribute, other issuer key, forged issuer,
  key not in `assertionMethod`, base credential presented as a derived one), unlinkability smoke test,
  disclosure of ids.
* `test/unit/` (other files) — raw BBS baseline (same cases), DID document/multikey, status list, gateway
  quorum with stubbed gateways (including an attacker-controlled gateway set), verifier path for both formats.
* `test/e2e/arlocal.test.js` — publish DID doc to ArLocal, resolve, verify, **key rotation**
  (new tx + pointer update; old tx remains retrievable), status list round-trip.
  ArLocal has no ArNS layer: a `Map` stands in for the name → tx pointer.

## Measurements

All scripts write `results/<name>-<timestamp>.csv` and `.json` (with Node/CPU/OS metadata).

### A. Cryptography (local, no network)
```bash
npm run bench:crypto -- --iters 100 --sizes 2,4,8,16,32,64
```
Columns: sign / deriveProof / verifyProof time (mean, median, p95, sd, min, max) vs. number of signed
messages and number of disclosed messages; signature and proof sizes in bytes.

Every round runs **all** configurations once in random order (interleaved), so slow drift of the CPU
frequency (thermal/power state on a laptop) affects all configurations equally. A first version that
ran each configuration back to back produced size-dependent artefacts and was discarded.

**Reference run** (`results/published/crypto-2026-11-16T13-52-45-278Z.{csv,json}`): Intel Core i7-9750H
@ 2.60 GHz, 15.9 GB RAM, Windows 11 (10.0.26200), Node.js v24.22.1, `@digitalbazaar/bbs-signatures` 3.1.0,
ciphersuite BLS12-381-SHA-256, 100 iterations after 10 warm-up rounds, single thread, pure JavaScript.
Median (p95) in ms, proof with one attribute disclosed:

| Attributes L | Sign | Derive proof | Verify proof | Proof size |
|---:|---:|---:|---:|---:|
| 2 | 28 (33) | 63 (75) | 86 (100) | 304 B |
| 4 | 43 (49) | 85 (100) | 100 (104) | 368 B |
| 8 | 72 (82) | 129 (143) | 130 (136) | 496 B |
| 16 | 131 (136) | 218 (227) | 188 (204) | 752 B |
| 32 | 250 (263) | 397 (434) | 308 (333) | 1264 B |
| 64 | 489 (537) | 755 (805) | 544 (631) | 2288 B |

Observations (least-squares fits on the medians, see `figures/fits.txt`):
* The signature is always **80 bytes**; the proof is **272 + 32·U bytes** (U = undisclosed attributes), exact for all measured points.
* Sign ≈ 12.7 + 7.44·L ms and verify ≈ 70.5 + 7.40·L ms (R² > 0.9999). Verification time depends on L, not on how many attributes are disclosed (spread across disclosure counts ≤ 0.8 %).
* Proof derivation costs ≈ 518 + 3.76·U ms at L = 64: disclosing more attributes makes it cheaper.
* Figures and the LaTeX table are regenerated with
  `python bench/plot_crypto.py results/published/<file>.csv figures/` (needs `matplotlib`, `numpy`, `pandas`).

These numbers are from one machine and one library; the absolute values will differ elsewhere.

### A2. Whole credentials, `bbs-2023` (local, no network)
```bash
npm run bench:vc -- --iters 50 --sizes 2,4,8,16,32,64
```
Same interleaved method as A, but each operation is the full `issueCredential` / `createPresentation` /
`verifyPresentation` call, so JSON-LD expansion, RDFC-1.0 canonicalization, HMAC blank-node relabelling and
CBOR encoding are included. Comparing A and A2 gives the cost of W3C conformance. Also records the size of
the decoded `proofValue` and of the credential JSON.

### B. Arweave mainnet (run on **your** machine)
Order matters. Everything except 03/04 is read-only.

```bash
# 1. Cost of the artifacts (no wallet). Pass today's AR/USD rate yourself.
npm run mainnet:cost -- --ar-usd 5.00

# 2. Publish one issuer DID document (spends a few cents of AR). Dry-run first:
WALLET_PATH=./wallet.json npm run mainnet:publish-did            # dry run
WALLET_PATH=./wallet.json npm run mainnet:publish-did -- --execute
#    -> post time, first-seen, first confirmation, per-gateway availability; writes results/issuer-keys.json

# 3. Map an ArNS name you own (see the ArNS caveat above):
WALLET_PATH=./wallet.json npm run mainnet:arns -- --name myissuer --process <ANT_ID> --tx <TXID> --execute

# 4. Gateway latency by tx id and by ArNS name:
npm run mainnet:latency -- --tx <TXID> --name myissuer --runs 30

# 5. Full verifier path (resolve via quorum + verify) with per-step timings:
npm run mainnet:verify -- --name myissuer --runs 30                    # bbs-2023 (default)
npm run mainnet:verify -- --name myissuer --runs 30 --format raw       # previous raw format
```

Use a **dedicated, low-balance wallet**. Wallet files and `results/issuer-keys.json` are git-ignored;
never commit them. Publishing is **permanent**: the DID document you publish can never be erased.

### Suggested protocol for the paper
Run A on 2–3 machines; run B at different times of day (≥ 30 runs each), report median/p95 and the
environment block from the `.json` files; state the AR/USD rate and date used for cost.

## Limitations (also candidate content for the paper)

* **Custom vocabulary.** `age` and `IdentityCredential` are defined in an inline context under a placeholder
  URN namespace (`urn:arweave-idm:vocab#`). A deployment should use IRIs it controls (or an existing vocabulary).
* **Only flat attributes.** `revealKeys` selects top-level `credentialSubject` properties; nested claims need
  explicit JSON pointers.
* **No holder binding.** The nonce prevents replay but not transfer of a credential to another holder.
  Needs a holder secret or BBS pseudonyms.
* **Exact values only.** BBS reveals `age:25`, not "over 18". Predicates need issuer-defined claims or a zk-SNARK variant.
* **Revocation** is only the data structure (`src/status.js`); privately proving the index is not implemented.
* **ArNS trust.** Control of the ANT decides what a name resolves to; the quorum mitigates gateways, not a compromised ANT key.
* Holder DIDs are intentionally **not** published on Arweave (permanent, linkable); use ephemeral `did:key`.

See `docs/did-arweave-spec.md` for the DID method draft.

## Acknowledgements
This list was developed as part of the [PATTERN](https://chistera-pattern.github.io/) research project.

This work was supported by a grant of the Ministry of Research, Innovation and Digitalization, CNCS/CCCDI - UEFISCDI, project number ERANET-CHISTERA-IV-PATTERN, within PNCDI IV. [PATTERN (UB)](https://sites.google.com/unibuc.ro/patternub)
