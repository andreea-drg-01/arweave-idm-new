// Offline JSON-LD document loader for the W3C bbs-2023 credentials.
//
// bbs-2023 canonicalizes the credential (RDFC-1.0), so every @context URL in a credential,
// DID document or verification method must be resolvable. This loader NEVER goes to the
// network: contexts come from pinned npm packages, and DID documents are supplied by the
// caller (the verifier gets them through the Arweave gateway quorum in src/resolve.js).
// Anything else is refused, so a credential cannot make the verifier fetch arbitrary URLs.
import { contexts as vcContexts } from '@digitalbazaar/credentials-context';
import multikeyContext from '@digitalbazaar/multikey-context';
import didContext from 'did-context';

export const VC_V2_CONTEXT = 'https://www.w3.org/ns/credentials/v2';
export const MULTIKEY_CONTEXT = multikeyContext.CONTEXT_URL; // https://w3id.org/security/multikey/v1
export const DID_V1_CONTEXT = didContext.CONTEXT_URL; // https://www.w3.org/ns/did/v1

/**
 * Vocabulary for the attributes this prototype issues. It is embedded in each credential
 * (an inline context object), so verifiers do not need to fetch it.
 * `name` is NOT redefined: the VC 2.0 context already maps it to https://schema.org/name
 * as a protected term. Since VC 2.0 has no @vocab any more, every other term must be
 * defined here, otherwise signing fails in JSON-LD safe mode.
 * The URN namespace is a placeholder; a deployment should use an IRI it controls.
 */
export const IDM_VOCAB = 'urn:arweave-idm:vocab#';
export const IDM_CONTEXT = {
  '@protected': true,
  IdentityCredential: `${IDM_VOCAB}IdentityCredential`,
  age: `${IDM_VOCAB}age`
};

const STATIC = new Map([...vcContexts, ...multikeyContext.contexts, ...didContext.contexts]);

const result = (url, document) => ({ contextUrl: null, documentUrl: url, document });

/**
 * @param {object} [options]
 * @param {object[]} [options.didDocuments] - DID documents the loader may return
 *   (e.g. the issuer document resolved via the gateway quorum). A verification method id
 *   `did:...#keys-1` is answered from the matching DID document.
 * @returns {(url: string) => Promise<{contextUrl: null, documentUrl: string, document: object}>}
 */
export function createDocumentLoader({ didDocuments = [] } = {}) {
  const dids = new Map(didDocuments.map((d) => [d.id, d]));
  return async function documentLoader(url) {
    if (STATIC.has(url)) return result(url, STATIC.get(url));

    const [base, fragment] = url.split('#');
    const doc = dids.get(base);
    if (doc && fragment === undefined) return result(url, doc);
    if (doc) {
      const vm = (doc.verificationMethod ?? []).find((v) => v.id === url);
      if (vm) return result(url, { '@context': doc['@context'], ...vm });
    }
    throw new Error(`documentLoader: "${url}" is not available offline (unknown context or DID).`);
  };
}
