// W3C VC 2.0 + Data Integrity bbs-2023 (src/credential.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateIssuerKeys } from '../../src/bbs.js';
import { buildDidDocument } from '../../src/did.js';
import {
  issueCredential, createPresentation, verifyPresentation, disclosedAttributes, CRYPTOSUITE
} from '../../src/credential.js';

const WALLET = 'TEST_WALLET_ADDRESS';
const issuerDid = `did:arweave:${WALLET}`;
const subject = { name: 'Alice', age: '25' };
const clone = (o) => structuredClone(o);

async function setup(extra = {}) {
  const issuerKeys = await generateIssuerKeys();
  const didDocument = buildDidDocument({ walletAddress: WALLET, publicKey: issuerKeys.publicKey });
  const credential = await issueCredential({ issuerDid, issuerKeys, subject, ...extra });
  return { issuerKeys, didDocument, credential };
}

test('issued credential is a VC 2.0 with one bbs-2023 DataIntegrityProof', async () => {
  const { credential } = await setup();
  assert.equal(credential['@context'][0], 'https://www.w3.org/ns/credentials/v2');
  assert.equal(credential.proof.type, 'DataIntegrityProof');
  assert.equal(credential.proof.cryptosuite, CRYPTOSUITE);
  assert.equal(credential.proof.verificationMethod, `${issuerDid}#keys-1`);
  assert.equal(credential.proof.proofPurpose, 'assertionMethod');
  assert.ok(credential.proof.proofValue.startsWith('u')); // base64url-no-pad multibase
});

test('selective disclosure: reveal only age, verifier accepts', async () => {
  const { credential, didDocument } = await setup();
  const presentation = await createPresentation({ credential, revealKeys: ['age'], nonce: 'n-1' });
  assert.deepEqual(disclosedAttributes(presentation), { age: '25' });
  assert.equal(JSON.stringify(presentation).includes('Alice'), false);
  assert.equal(presentation.issuer, issuerDid); // mandatory
  assert.equal(await verifyPresentation({ presentation, didDocument, nonce: 'n-1' }), true);
});

test('reveal multiple attributes', async () => {
  const { credential, didDocument } = await setup();
  const presentation = await createPresentation({ credential, revealKeys: ['name', 'age'], nonce: 'n-2' });
  assert.deepEqual(disclosedAttributes(presentation), subject);
  assert.equal(await verifyPresentation({ presentation, didDocument, nonce: 'n-2' }), true);
});

test('reveal nothing but the mandatory statements', async () => {
  const { credential, didDocument } = await setup();
  const presentation = await createPresentation({ credential, revealKeys: [], nonce: 'n-0' });
  assert.deepEqual(disclosedAttributes(presentation), {});
  assert.equal(await verifyPresentation({ presentation, didDocument, nonce: 'n-0' }), true);
});

test('negative: wrong nonce (replay) is rejected', async () => {
  const { credential, didDocument } = await setup();
  const presentation = await createPresentation({ credential, revealKeys: ['age'], nonce: 'n-3' });
  assert.equal(await verifyPresentation({ presentation, didDocument, nonce: 'other' }), false);
});

test('negative: tampered revealed value is rejected', async () => {
  const { credential, didDocument } = await setup();
  const presentation = await createPresentation({ credential, revealKeys: ['age'], nonce: 'n-4' });
  const forged = clone(presentation);
  forged.credentialSubject.age = '99';
  assert.equal(await verifyPresentation({ presentation: forged, didDocument, nonce: 'n-4' }), false);
});

test('negative: adding an undisclosed attribute back is rejected', async () => {
  const { credential, didDocument } = await setup();
  const presentation = await createPresentation({ credential, revealKeys: ['age'], nonce: 'n-4b' });
  const forged = clone(presentation);
  forged.credentialSubject.name = 'Mallory';
  assert.equal(await verifyPresentation({ presentation: forged, didDocument, nonce: 'n-4b' }), false);
});

test('negative: DID document with a different key is rejected (replaced DID document)', async () => {
  const { credential } = await setup();
  const attacker = await generateIssuerKeys();
  const evilDoc = buildDidDocument({ walletAddress: WALLET, publicKey: attacker.publicKey });
  const presentation = await createPresentation({ credential, revealKeys: ['age'], nonce: 'n-5' });
  assert.equal(await verifyPresentation({ presentation, didDocument: evilDoc, nonce: 'n-5' }), false);
});

test('negative: forged issuer field is rejected', async () => {
  const { credential, didDocument, issuerKeys } = await setup();
  const presentation = await createPresentation({ credential, revealKeys: ['age'], nonce: 'n-6' });
  // issuer changed, proof still points at the real key
  const forged = clone(presentation);
  forged.issuer = 'did:arweave:SOMEONE_ELSE';
  assert.equal(await verifyPresentation({ presentation: forged, didDocument, nonce: 'n-6' }), false);
  // issuer AND verificationMethod changed consistently, attacker DID document with the real key:
  // the issuer is a mandatory statement, so the BBS header no longer matches
  const forged2 = clone(forged);
  forged2.proof.verificationMethod = 'did:arweave:SOMEONE_ELSE#keys-1';
  const otherDoc = buildDidDocument({ walletAddress: 'SOMEONE_ELSE', publicKey: issuerKeys.publicKey });
  assert.equal(await verifyPresentation({ presentation: forged2, didDocument: otherDoc, nonce: 'n-6' }), false);
});

test('negative: key not authorised for assertionMethod is rejected', async () => {
  const { credential, didDocument } = await setup();
  const presentation = await createPresentation({ credential, revealKeys: ['age'], nonce: 'n-7' });
  const doc = clone(didDocument);
  doc.assertionMethod = [];
  assert.equal(await verifyPresentation({ presentation, didDocument: doc, nonce: 'n-7' }), false);
});

test('negative: the base (issuer) credential is not accepted as a presentation', async () => {
  const { credential, didDocument } = await setup();
  assert.equal(await verifyPresentation({ presentation: credential, didDocument, nonce: 'n-8' }), false);
});

test('unlinkability smoke test: two presentations of one credential have different proofs', async () => {
  const { credential } = await setup();
  const mk = (nonce) => createPresentation({ credential, revealKeys: ['age'], nonce });
  const [a, b] = await Promise.all([mk('x'), mk('x')]);
  assert.notEqual(a.proof.proofValue, b.proof.proofValue);
  assert.equal(a.proof.created, undefined); // no shared timestamp across presentations
});

test('privacy: credential id and credentialSubject.id are disclosed in every presentation', async () => {
  // Documents a property of bbs-2023 selection, not a bug: avoid these ids for unlinkability.
  const { credential, issuerKeys } = await setup({ credentialId: 'urn:uuid:1' });
  const p1 = await createPresentation({ credential, revealKeys: ['age'], nonce: 'x' });
  assert.equal(p1.id, 'urn:uuid:1');
  const c2 = await issueCredential({ issuerDid, issuerKeys, subject: { id: 'did:key:zHolder', ...subject } });
  const p2 = await createPresentation({ credential: c2, revealKeys: ['age'], nonce: 'x' });
  assert.equal(p2.credentialSubject.id, 'did:key:zHolder');
});

test('unknown attribute name throws; nonce is required', async () => {
  const { credential, didDocument } = await setup();
  await assert.rejects(createPresentation({ credential, revealKeys: ['ssn'], nonce: 'n' }), /Unknown attribute/);
  await assert.rejects(createPresentation({ credential, revealKeys: ['age'] }), /nonce/);
  const presentation = await createPresentation({ credential, revealKeys: ['age'], nonce: 'n' });
  await assert.rejects(verifyPresentation({ presentation, didDocument }), /nonce/);
});
