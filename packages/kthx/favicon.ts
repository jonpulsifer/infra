export const FAVICON_PATH = '/favicon.ico';

export const FAVICON = {
  bytes: Uint8Array.from(
    atob(
      'AAABAAEAICAAAAEAIADQAAAAFgAAAIlQTkcNChoKAAAADUlIRFIAAAAgAAAAIAgCAAAA/BjtowAAAJdJREFUeNpj4GUXoyliGLVg1ILhY4EMl0KkhEebchoQARlALtUsAJq1RKvyv/1WNAQUJMYaAhZYCZl8sFmNaToEAaWACsi3AOhAPKbD7cDvD3wWYA0ZrGFFjgVAdxFjOgTh8QROC4BJhXgLgIpJtgCYHIm3AKh48FlA8yCieSTTPJnSI6PRvKigR2FHj+J6tMoctWD4WwAAHXTjlJaX5F4AAAAASUVORK5CYII=',
    ),
    (character) => character.charCodeAt(0),
  ),
  type: 'image/x-icon',
};

export const FAVICON_DIGEST = `sha256:${new Bun.CryptoHasher('sha256').update(FAVICON.bytes).digest('hex')}`;
