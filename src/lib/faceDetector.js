/**
 * On-device face detection for the photo attendance camera (guidance only:
 * "move the phone back so your surroundings are visible"). Nothing leaves the
 * phone; the administrator judges the photo itself.
 *
 * face-api (with TensorFlow.js, ~340 KB gzip) and the tiny face model
 * (~190 KB, self-hosted in /models) are downloaded only when the camera opens.
 * WebGL is used (CPU as fallback); the WebAssembly backend is never used, so
 * the Content-Security-Policy needs no change.
 */
let loader = null;

export function loadFaceDetector() {
  if (!loader) {
    loader = (async () => {
      const faceapi = await import('@vladmandic/face-api');
      const { tf } = faceapi;
      const webgl = await tf.setBackend('webgl').catch(() => false);
      if (!webgl) await tf.setBackend('cpu');
      await tf.ready();
      await faceapi.nets.tinyFaceDetector.loadFromUri('/models');
      const options = new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.45 });
      return {
        backend: tf.getBackend(),
        /** Faces in a <video> / <canvas>, in its own pixel coordinates. */
        async detect(input) {
          const found = await faceapi.detectAllFaces(input, options);
          return found.map((d) => ({ box: { x: d.box.x, y: d.box.y, width: d.box.width, height: d.box.height }, score: d.score }));
        },
      };
    })();
    // A failed download can be retried the next time the camera opens.
    loader.catch(() => {
      loader = null;
    });
  }
  return loader;
}
