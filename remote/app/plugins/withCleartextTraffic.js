const { withAndroidManifest } = require('expo/config-plugins');

/**
 * Enables cleartext HTTP/WS traffic on Android so standalone builds can connect
 * to self-hosted `http://<public-ip>:8787` or LAN `pi-relay` instances.
 * All payloads remain end-to-end encrypted by Noise inside WebSocket frames.
 */
module.exports = function withCleartextTraffic(config) {
  return withAndroidManifest(config, (mod) => {
    const app = mod.modResults?.manifest?.application?.[0];
    if (app && app.$) {
      app.$['android:usesCleartextTraffic'] = 'true';
    }
    return mod;
  });
};
