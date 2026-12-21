import { d } from 'typegpu';
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';

const modelAssetPath =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

async function loadLandmarker() {
  const fileset = await FilesetResolver.forVisionTasks(
    'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm',
  );
  return FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath, delegate: 'GPU' },
    outputFaceBlendshapes: true,
    runningMode: 'VIDEO',
  });
}

export class FaceCamera {
  #status = document.querySelector('output') as HTMLOutputElement;
  #landmarker?: FaceLandmarker;
  #stream?: MediaStream;
  #frame = 0;
  #session = 0;
  face?: { oval: d.v4f; yaw: number; pitch: number; puff: boolean };

  constructor(readonly video: HTMLVideoElement) {}

  async start() {
    const session = ++this.#session;
    this.#status.value = 'Starting camera…';
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      if (session !== this.#session) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        return;
      }
      this.#stream = stream;
      stream.getVideoTracks()[0].onended = () => this.stop('Camera disconnected.');
      this.video.srcObject = stream;
      await this.video.play();
      if (session !== this.#session) {
        return;
      }
      this.#status.value = 'Loading face tracking…';
      const landmarker = await loadLandmarker();
      if (session !== this.#session) {
        landmarker.close();
        return;
      }
      this.#landmarker = landmarker;
      this.#frame = this.video.requestVideoFrameCallback(this.#detect);
    } catch (error) {
      if (session === this.#session) {
        this.stop('Camera unavailable. Press and hold to puff up.');
        console.error(error);
      }
    }
  }

  #detect = (timestamp: number) => {
    const detector = this.#landmarker;
    if (!detector) {
      return;
    }
    const result = detector.detectForVideo(this.video, timestamp);
    const points = result.faceLandmarks[0];
    const status = points ? '' : 'Move your face into view.';
    if (this.#status.value !== status) {
      this.#status.value = status;
    }
    if (points) {
      const oval = d.vec4f(1, 1, 0, 0);
      for (const { start } of FaceLandmarker.FACE_LANDMARKS_FACE_OVAL) {
        const { x, y } = points[start];
        oval.x = Math.min(oval.x, x);
        oval.y = Math.min(oval.y, y);
        oval.z = Math.max(oval.z, x);
        oval.w = Math.max(oval.w, y);
      }
      // Estimate head rotation from the nose's offset within the face.
      const nose = points[4];
      const pucker = result.faceBlendshapes[0]?.categories.find(
        (c) => c.categoryName === 'mouthPucker',
      );
      this.face = {
        oval,
        yaw: ((oval.x + oval.z) / 2 - nose.x) * 10,
        pitch: (nose.y - (oval.y + oval.w) / 2) * 10,
        puff: (pucker?.score ?? 0) > 0.5,
      };
    } else {
      this.face = undefined;
    }
    this.#frame = this.video.requestVideoFrameCallback(this.#detect);
  };

  stop(message = '') {
    this.#session++;
    this.#status.value = message;
    this.video.cancelVideoFrameCallback?.(this.#frame);
    for (const track of this.#stream?.getTracks() ?? []) {
      track.stop();
    }
    this.video.srcObject = null;
    this.#stream = undefined;
    this.#landmarker?.close();
    this.#landmarker = undefined;
    this.face = undefined;
  }
}
