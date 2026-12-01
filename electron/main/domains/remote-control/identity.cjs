/**
 * Host long-term Ed25519 signing identity & X25519 static Noise identity.
 * Both private keys are generated once on first enable and persisted via safeStorage.
 */

const {
  base64UrlDecode,
  base64UrlEncode,
  derivePublicId,
  formatFingerprint,
  generateEd25519Keypair,
  generateX25519Keypair,
} = require('@pi-studio/remote-protocol');

const HOST_SIG_KEY = 'remote_control.host_sig_priv';
const HOST_STATIC_KEY = 'remote_control.host_static_priv';

function createIdentityManager(store) {
  let cached = null;

  async function loadOrCreate() {
    if (cached) return cached;
    const savedSig = await store.readSecret(HOST_SIG_KEY);
    const savedStatic = await store.readSecret(HOST_STATIC_KEY);
    if (savedSig?.priv && savedSig?.pub && savedStatic?.priv && savedStatic?.pub) {
      const sigPriv = base64UrlDecode(savedSig.priv);
      const sigPub = base64UrlDecode(savedSig.pub);
      const staticPriv = base64UrlDecode(savedStatic.priv);
      const staticPub = base64UrlDecode(savedStatic.pub);
      cached = {
        hostSig: { privateKey: sigPriv, publicKey: sigPub },
        hostStatic: { privateKey: staticPriv, publicKey: staticPub },
        hostId: derivePublicId(sigPub),
        fingerprint: formatFingerprint(staticPub),
        sigPubB64: savedSig.pub,
        staticPubB64: savedStatic.pub,
      };
      return cached;
    }
    return rotate();
  }

  async function rotate() {
    const hostSig = generateEd25519Keypair();
    const hostStatic = generateX25519Keypair();
    const sigPubB64 = base64UrlEncode(hostSig.publicKey);
    const staticPubB64 = base64UrlEncode(hostStatic.publicKey);
    await store.writeSecret(HOST_SIG_KEY, {
      priv: base64UrlEncode(hostSig.privateKey),
      pub: sigPubB64,
    });
    await store.writeSecret(HOST_STATIC_KEY, {
      priv: base64UrlEncode(hostStatic.privateKey),
      pub: staticPubB64,
    });
    cached = {
      hostSig,
      hostStatic,
      hostId: derivePublicId(hostSig.publicKey),
      fingerprint: formatFingerprint(hostStatic.publicKey),
      sigPubB64,
      staticPubB64,
    };
    return cached;
  }

  function clearCache() {
    cached = null;
  }

  return {
    loadOrCreate,
    rotate,
    clearCache,
  };
}

module.exports = { createIdentityManager };
