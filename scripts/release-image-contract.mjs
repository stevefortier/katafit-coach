// PR-only regression against the actual release export; no daemon writes.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseManifest } from "../dist/release/manifest.js";
import { readNativeArchive } from "../dist/release/native-identity.js";

const root = process.argv[2];
const manifest = parseManifest(JSON.parse(await readFile(join(root, "manifest.json"), "utf8")));
const archive = join(root, manifest.artifacts[1].name);
const read = (m) => readNativeArchive(archive, m);
const proof = await read(manifest);
assert.equal(proof.identity?.publishedImage ?? proof.configDigest, manifest.image);
// Change only the expected config identity, keeping every archive byte intact.
const mismatch = manifest.image.slice(0, -1) + (manifest.image.endsWith("0") ? "1" : "0");
await assert.rejects(read({ ...manifest, image: mismatch }), { message: "RELEASE_IMAGE_IDENTITY_REJECTED" });
console.log("Actual release archive accepted; mismatched immutable image rejected");
