// READ-ONLY on the network. Full verifier path on mainnet, repeated N times, with a per-step breakdown:
//   issue (local) -> derive proof (local) -> resolve issuer DID via gateway quorum -> verify.
// Needs results/issuer-keys.json written by 03-publish-did.js, and either --name (ArNS) or --tx.
//   node scripts/mainnet/05-e2e-verify.js --name myissuer [--runs 30] [--min-agree 2] [--gateways a,b,c] [--format bbs-2023|raw]
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { gatewaysFrom, ms } from './_common.js';
import { fromB64 } from '../../src/bbs.js';
import * as bbs2023 from '../../src/credential.js';
import * as raw from '../../src/credential-raw.js';
import { verifyViaArweave } from '../../src/resolve.js';
import { summarize, writeResults } from '../../src/measure.js';

const { values } = parseArgs({
  options: {
    name: { type: 'string' }, tx: { type: 'string' }, runs: { type: 'string', default: '30' },
    'min-agree': { type: 'string', default: '2' }, gateways: { type: 'string' }, keys: { type: 'string', default: 'results/issuer-keys.json' },
    format: { type: 'string', default: 'bbs-2023' }
  }
});
const gateways = gatewaysFrom(values.gateways);
const k = JSON.parse(readFileSync(values.keys, 'utf8'));
const target = values.name ? { arnsName: values.name } : { txId: values.tx ?? k.txId };
const issuerKeys = { publicKey: fromB64(k.publicKey), secretKey: fromB64(k.secretKey) };

const format = values.format;
if (!['bbs-2023', 'raw'].includes(format)) throw new Error('--format must be bbs-2023 or raw');
const lib = format === 'raw' ? raw : bbs2023;
const credential = format === 'raw'
  ? await raw.issueCredential({
    issuerDid: k.did, issuerKeys, subject: { id: 'did:key:zEphemeralHolder', name: 'Alice', age: '25' }, credentialId: 'urn:uuid:mainnet-test'
  })
  // bbs-2023: no credential id / subject id, they would be disclosed in every presentation
  : await bbs2023.issueCredential({ issuerDid: k.did, issuerKeys, subject: { name: 'Alice', age: '25' } });

const rows = [];
for (let i = 0; i < Number(values.runs); i++) {
  const nonce = `nonce-${i}-${Date.now()}`;
  const tp0 = performance.now();
  const presentation = await lib.createPresentation({ credential, issuerPublicKey: issuerKeys.publicKey, revealKeys: ['age'], nonce });
  const prove = performance.now() - tp0;
  try {
    const r = await verifyViaArweave({ presentation, nonce, target, gateways, minAgree: Number(values['min-agree']), format });
    rows.push({ run: i + 1, ok: r.verified, prove_ms: ms(prove), resolve_ms: ms(r.timingsMs.resolve), verify_ms: ms(r.timingsMs.verify), total_ms: ms(r.timingsMs.total), agreeing: r.resolution.agreeing.length });
  } catch (e) {
    rows.push({ run: i + 1, ok: false, prove_ms: ms(prove), error: String(e.message).slice(0, 200) });
  }
}
const okRows = rows.filter((r) => r.ok);
const sum = (f) => (okRows.length ? { median: ms(summarize(okRows.map((r) => r[f])).median), p95: ms(summarize(okRows.map((r) => r[f])).p95) } : {});
console.table({ prove_ms: sum('prove_ms'), resolve_ms: sum('resolve_ms'), verify_ms: sum('verify_ms'), total_ms: sum('total_ms') });
console.log(`${okRows.length}/${rows.length} successful. Saved:`, writeResults(`e2e-verify-${format}`, rows, { gateways, target, format }) + '.csv');
