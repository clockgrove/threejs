import {
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  MP4,
  Mp4OutputFormat,
  OGG,
  Output,
  WEBM,
} from "mediabunny";
import { type Kind, LIMIT_MIB } from "./world.js";

/** A file the player chose or made, still only in this page. */
export interface Chosen {
  readonly kind: Kind;
  /** The whole file as a `data:` address, the one form every chat app lets a page show. */
  readonly url: string;
}

/** Why a file can't be sent, in words for the player. */
export class Unfit extends Error {}

const PHOTO_NAME = /\.(?:hei[cf]|jpe?g|png|webp)$/iu;

function kindOf({ type, name }: { type: string; name?: string }): Kind {
  if (type.startsWith("image/")) return "photo";
  if (type.startsWith("audio/")) return "sound";
  // Some devices name no type.
  if (type === "" && PHOTO_NAME.test(name ?? "")) return "photo";
  if (type === "" && /\.m4a$/iu.test(name ?? "")) return "sound";
  throw new Unfit("That file is not a photo or a sound recording. Choose another one.");
}

export async function choose(file: Blob & { name?: string }): Promise<Chosen> {
  const kind = kindOf(file);
  if (file.size === 0) throw new Unfit("That file is empty. Choose another one.");
  if (file.size > LIMIT_MIB[kind] * 1024 * 1024)
    throw new Unfit(
      `That ${NAMES[kind]} is too large. The world takes at most ${LIMIT_MIB[kind]} MB.`,
    );
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Unfit("That file couldn't be read. Choose another one."));
    reader.readAsDataURL(file);
  });
  return { kind, url };
}

export const NAMES: Record<Kind, string> = { photo: "photo", sound: "recording" };

/** The file's bytes in base64, as the world's tools take them. */
export const base64Of = ({ url }: Chosen) => url.slice(url.indexOf(",") + 1);

/**
 * A browser's recording (WebM, Ogg or a fragmented MP4) as the plain M4A a world's media desk takes.
 * The sound itself is copied, not encoded again.
 */
export async function toM4a(recording: Blob): Promise<Blob> {
  const target = new BufferTarget();
  const conversion = await Conversion.init({
    input: new Input({ source: new BlobSource(recording), formats: [MP4, WEBM, OGG] }),
    output: new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target }),
    tags: {},
  });
  if (!conversion.isValid) throw new Unfit("This device's recording couldn't be read.");
  await conversion.execute();
  return new Blob([target.buffer!], { type: "audio/mp4" });
}
