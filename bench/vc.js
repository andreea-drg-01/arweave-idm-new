// Benchmark of the W3C bbs-2023 credential path (src/credential.js), INTERLEAVED like bench/crypto.js.
//   node bench/vc.js [--iters 50] [--warmup 5] [--sizes 2,4,8,16,32,64]
// Output: results/vc-<timestamp>.csv / .json  (+ summary table on stdout)
//
// Compared with bench/crypto.js (raw BBS on "key:value" messages), each operation here also
// includes JSON-LD expansion, RDFC-1.0 canonicalization, HMAC relabelling of blank nodes and
// CBOR encoding of the proof value. The difference between the two benchmarks is the cost of
// W3C conformance. Sizes are the JSON length of the issued / derived credential and of the
// decoded proofValue.
import { parseArgs } from 'node:util';
import { generateIssuerKeys } from '../src/bbs.js';
import { buildDidDocument } from '../src/did.js';
import { issueCredential, createPresentation, verifyPresentation, CRYPTOSUITE } from '../src/credential.js';
import { IDM_CONTEXT } from '../src/documentLoader.js';
import { summarize, writeResults } from '../src/measure.js';

const { values } = parseArgs({
  options: {
    iters: { type: 'string', default: '50' },
    warmup: { type: 'string', default: '5' },
    sizes: { type: 'string', default: '2,4,8,16,32,64' }
  }
});
const ITERS = Number(values.iters);
const WARMUP = Number(values.warmup);
const SIZES = values.sizes.split(',').map(Number);
const MAX = Math.max(...SIZES);

const WALLET = 'BENCH_WALLET';
const issuerDid = `did:arweave:${WALLET}`;
const issuerKeys = await generateIssuerKeys();
const didDocument = buildDidDocument({ walletAddress: WALLET, publicKey: issuerKeys.publicKey });
const nonce = 'verifier-nonce';

// attr0..attrN-1 need term definitions (VC 2.0 has no @vocab)
const benchContext = Object.fromEntries(
  Array.from({ length: MAX }, (_, i) => [`attr${i}`, `urn:arweave-idm:bench#attr${i}`])
);
const contexts = [IDM_CONTEXT, { '@protected': true, ...benchContext }];
const proofBytes = (vc) => Buffer.from(vc.proof.proofValue.slice(1), 'base64url').length; // 'u' multibase

const tasks = [];
for (const L of SIZES) {
  const subject = Object.fromEntries(Array.from({ length: L }, (_, i) => [`attr${i}`, `value-${i}`]));
  const issue = () => issueCredential({ issuerDid, issuerKeys, subject, contexts });
  const credential = await issue();
  tasks.push({
    op: 'issue', attributes: L, disclosed: '', proof_bytes: proofBytes(credential),
    json_bytes: JSON.stringify(credential).length, times: [], fn: issue
  });

  const reveals = [...new Set([1, Math.max(1, Math.floor(L / 2)), L])].filter((d) => d <= L);
  for (const d of reveals) {
    const revealKeys = Array.from({ length: d }, (_, i) => `attr${i}`);
    const derive = () => createPresentation({ credential, revealKeys, nonce });
    const presentation = await derive();
    const verify = () => verifyPresentation({ presentation, didDocument, nonce });
    if (!(await verify())) throw new Error(`verification failed for ${L} attributes / ${d} disclosed`);
    const sizes = { proof_bytes: proofBytes(presentation), json_bytes: JSON.stringify(presentation).length };
    tasks.push({ op: 'derive', attributes: L, disclosed: d, ...sizes, times: [], fn: derive });
    tasks.push({ op: 'verify', attributes: L, disclosed: d, ...sizes, times: [], fn: verify });
  }
}

function shuffled(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const total = WARMUP + ITERS;
const tStart = performance.now();
console.log(`${tasks.length} configurations x ${total} rounds (${WARMUP} warm-up). Progress every 5 rounds.`);
for (let round = 0; round < total; round++) {
  for (const t of shuffled(tasks)) {
    const t0 = performance.now();
    await t.fn();
    const ms = performance.now() - t0;
    if (round >= WARMUP) t.times.push(ms);
  }
  if ((round + 1) % 5 === 0 || round + 1 === total) {
    const el = (performance.now() - tStart) / 1000;
    const eta = (el / (round + 1)) * (total - round - 1);
    console.log(`round ${round + 1}/${total}  elapsed ${(el / 60).toFixed(1)} min  ETA ${(eta / 60).toFixed(1)} min`);
  }
}

const r3 = (x) => +x.toFixed(3);
const order = ['issue', 'derive', 'verify'];
const rows = tasks.map((t) => {
  const s = summarize(t.times);
  return {
    op: t.op, attributes: t.attributes, disclosed: t.disclosed, n: s.n,
    mean_ms: r3(s.mean), median_ms: r3(s.median), p95_ms: r3(s.p95), sd_ms: r3(s.sd), min_ms: r3(s.min), max_ms: r3(s.max),
    proof_bytes: t.proof_bytes, json_bytes: t.json_bytes
  };
}).sort((a, b) => a.attributes - b.attributes || order.indexOf(a.op) - order.indexOf(b.op) || Number(a.disclosed || 0) - Number(b.disclosed || 0));

const base = writeResults('vc', rows, { cryptosuite: CRYPTOSUITE, iters: ITERS, warmup: WARMUP, order: 'interleaved-random' });
console.table(rows.map(({ op, attributes, disclosed, median_ms, p95_ms, proof_bytes, json_bytes }) => ({ op, attributes, disclosed, median_ms, p95_ms, proof_bytes, json_bytes })));
console.log(`Saved: ${base}.csv / .json`);
