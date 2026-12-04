// W3C Verifiable Credentials 2.0 secured with the Data Integrity `bbs-2023` cryptosuite.
//
// Unlike src/credential-raw.js (raw BBS messages "age:25"), here the whole credential is
// signed: it is canonicalized with RDFC-1.0 into N-Quads, the mandatory statements are
// hashed into the BBS header, and every other statement becomes one BBS message.
// Libraries: @digitalbazaar/bbs-2023-cryptosuite + @digitalbazaar/data-integrity +
// jsonld-signatures (the same BBS implementation, @digitalbazaar/bbs-signatures, underneath).
//
// Privacy notes (consequences of the bbs-2023 selection algorithm):
// * Any non-blank-node `id` on an object you disclose from is ALWAYS disclosed. A credential
//   `id` or a `credentialSubject.id` would therefore appear in every presentation and make
//   presentations linkable. Both are optional here and omitted by default.
// * `type` values of traversed objects are always disclosed (here: VerifiableCredential,
//   IdentityCredential).
// * The derived proof copies the base proof's options. A `created` timestamp would be the
//   same in every presentation of a credential (a correlation handle), so it is omitted.
import jsigs from 'jsonld-signatures';
import { DataIntegrityProof } from '@digitalbazaar/data-integrity';
import {
  createSignCryptosuite,
  createDiscloseCryptosuite,
  createVerifyCryptosuite
} from '@digitalbazaar/bbs-2023-cryptosuite';
import { issuerSigner, toBytes } from './bbs.js';
import { createDocumentLoader, VC_V2_CONTEXT, IDM_CONTEXT } from './documentLoader.js';

const { purposes: { AssertionProofPurpose } } = jsigs;

export const CRYPTOSUITE = 'bbs-2023';
/** Statements the holder can never hide. The issuer is needed to find the key. */
export const DEFAULT_MANDATORY_POINTERS = ['/issuer'];

// RFC 6901 escaping for attribute names used in JSON pointers
const pointerFor = (key) => `/credentialSubject/${String(key).replace(/~/g, '~0').replace(/\//g, '~1')}`;

/**
 * Issuer side.
 * @param {object} p
 * @param {string} p.issuerDid - e.g. did:arweave:<wallet>
 * @param {{secretKey: Uint8Array, publicKey: Uint8Array}} p.issuerKeys - from generateIssuerKeys()
 * @param {object} p.subject - attributes, e.g. { name: 'Alice', age: '25' }. Avoid `id` (see top).
 * @param {string} [p.credentialId] - optional; if set it is revealed in EVERY presentation.
 * @param {string} [p.validFrom] - optional ISO date-time; made mandatory when present.
 * @param {string[]} [p.mandatoryPointers]
 * @param {object[]} [p.contexts] - inline JSON-LD contexts defining the subject's terms
 *   (default: IDM_CONTEXT, which defines `age`; `name` comes from VC 2.0).
 */
export async function issueCredential({
  issuerDid, issuerKeys, subject, credentialId, validFrom,
  mandatoryPointers = DEFAULT_MANDATORY_POINTERS, contexts = [IDM_CONTEXT]
}) {
  const unsigned = {
    '@context': [VC_V2_CONTEXT, ...contexts],
    type: ['VerifiableCredential', 'IdentityCredential'],
    issuer: issuerDid,
    credentialSubject: { ...subject }
  };
  if (credentialId) unsigned.id = credentialId;
  const pointers = [...mandatoryPointers];
  if (validFrom) {
    unsigned.validFrom = validFrom;
    if (!pointers.includes('/validFrom')) pointers.push('/validFrom');
  }

  const signer = await issuerSigner({ issuerDid, keys: issuerKeys });
  const suite = new DataIntegrityProof({
    signer,
    date: null, // no proof.created: it would be copied into every presentation (see top)
    cryptosuite: createSignCryptosuite({ mandatoryPointers: pointers })
  });
  return jsigs.sign(unsigned, {
    suite,
    purpose: new AssertionProofPurpose(),
    documentLoader: createDocumentLoader()
  });
}

/**
 * Holder side: derive a zero-knowledge "derived credential" that discloses only the
 * mandatory statements plus `revealKeys` of credentialSubject. The verifier's nonce is
 * bound as the BBS presentation header (replay protection).
 * The result is itself a W3C VC with a bbs-2023 DataIntegrityProof; wrap it in a
 * VerifiablePresentation if your protocol needs one.
 */
export async function createPresentation({ credential, revealKeys, nonce }) {
  if (!nonce) throw new Error('nonce is required');
  const subject = credential?.credentialSubject ?? {};
  const selectivePointers = revealKeys.map((k) => {
    if (k === 'id' || !Object.hasOwn(subject, k)) throw new Error(`Unknown attribute: ${k}`);
    return pointerFor(k);
  });
  const suite = new DataIntegrityProof({
    cryptosuite: createDiscloseCryptosuite({ selectivePointers, presentationHeader: toBytes(nonce) })
  });
  return jsigs.derive(credential, {
    suite,
    purpose: new AssertionProofPurpose(),
    documentLoader: createDocumentLoader()
  });
}

/** Attributes disclosed in a derived credential (convenience for callers/tests). */
export const disclosedAttributes = (presentation) => {
  const { id, type, ...rest } = presentation?.credentialSubject ?? {};
  return rest;
};

/**
 * Verifier side. `didDocument` is the issuer's DID document (resolved via the gateway
 * quorum); `nonce` MUST be the one the verifier sent. Returns true/false.
 * Pass `{ details: true }` to get the full jsonld-signatures result instead.
 */
export async function verifyPresentation({ presentation, didDocument, nonce, details = false }) {
  if (!nonce) throw new Error('nonce is required');
  const fail = (reason) => (details ? { verified: false, error: new Error(reason) } : false);

  // Bind the claimed issuer to the key that signed and to the resolved DID document.
  const proof = presentation?.proof;
  if (Array.isArray(proof) || proof?.type !== 'DataIntegrityProof' || proof?.cryptosuite !== CRYPTOSUITE) {
    return fail('expected exactly one bbs-2023 DataIntegrityProof');
  }
  const issuer = typeof presentation.issuer === 'object' ? presentation.issuer?.id : presentation.issuer;
  if (typeof proof.verificationMethod !== 'string' || proof.verificationMethod.split('#')[0] !== issuer) {
    return fail('verificationMethod is not controlled by the issuer');
  }
  if (didDocument?.id !== issuer) return fail('DID document does not match the issuer');

  const suite = new DataIntegrityProof({
    cryptosuite: createVerifyCryptosuite({ expectedPresentationHeader: toBytes(nonce) })
  });
  const result = await jsigs.verify(presentation, {
    suite,
    purpose: new AssertionProofPurpose(),
    documentLoader: createDocumentLoader({ didDocuments: [didDocument] })
  });
  return details ? result : result.verified === true;
}
