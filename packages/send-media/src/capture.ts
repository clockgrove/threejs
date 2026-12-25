import type { McpUiHostCapabilities } from "@modelcontextprotocol/ext-apps";

export type Device = "camera" | "microphone";

/** A 5-minute recording stays far below the world's limit. */
export const LONGEST_RECORDING_S = 300;
const SOUND_BITS_PER_SECOND = 64_000;

/**
 * Whether the chat app is known to have granted `device`: it says so, or the browser's permissions
 * policy for this page does. Where neither can tell, the answer is no.
 */
export function granted(device: Device, host: McpUiHostCapabilities | undefined): boolean {
  if (!navigator.mediaDevices?.getUserMedia) return false;
  if (device === "microphone" && typeof MediaRecorder === "undefined") return false;
  const { permissionsPolicy, featurePolicy } = document as Partial<
    Record<"permissionsPolicy" | "featurePolicy", { allowsFeature(feature: string): boolean }>
  >;
  const allowed = (permissionsPolicy ?? featurePolicy)?.allowsFeature(device);
  if (allowed === false) return false;
  const declared = host?.sandbox?.permissions;
  return declared ? declared[device] !== undefined : allowed === true;
}

let open: MediaStream | undefined;
/** Counts releases, so a grant that comes after the player cancelled is given back. */
let turn = 0;

/** Turns the camera or microphone off, whichever is on. */
export function release(): void {
  turn += 1;
  for (const track of open?.getTracks() ?? []) track.stop();
  open = undefined;
}

/** Asks for the camera or microphone; undefined when the player cancelled meanwhile. */
export async function use(device: Device): Promise<MediaStream | undefined> {
  release();
  const mine = turn;
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(
      device === "camera"
        ? { video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } } }
        : { audio: true },
    );
  } catch (error) {
    if (mine !== turn) return undefined;
    throw error;
  }
  if (mine !== turn) {
    for (const track of stream.getTracks()) track.stop();
    return undefined;
  }
  open = stream;
  return stream;
}

/** The picture `video` shows now, as a JPEG. */
export async function still(video: HTMLVideoElement): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext("2d")!.drawImage(video, 0, 0);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.9));
  if (!blob) throw new Error("no picture");
  return blob;
}

/** Records `stream` until `stop`; `recording` is what was heard. */
export function record(stream: MediaStream): { stop(): void; recording: Promise<Blob> } {
  // AAC first: it is what every phone's own recorder makes. Else the browser's own choice.
  const mimeType = "audio/mp4;codecs=mp4a.40.2";
  const recorder = new MediaRecorder(stream, {
    ...(MediaRecorder.isTypeSupported(mimeType) && { mimeType }),
    audioBitsPerSecond: SOUND_BITS_PER_SECOND,
  });
  const parts: Blob[] = [];
  const recording = new Promise<Blob>((resolve, reject) => {
    recorder.ondataavailable = ({ data }) => parts.push(data);
    recorder.onerror = () => reject(new Error("the recorder failed"));
    recorder.onstop = () => resolve(new Blob(parts, { type: recorder.mimeType }));
  });
  recorder.start();
  return {
    stop: () => {
      if (recorder.state !== "inactive") recorder.stop();
    },
    recording,
  };
}
