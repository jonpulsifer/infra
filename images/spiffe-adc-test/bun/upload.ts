import { Storage } from "@google-cloud/storage";

const bucket = process.env.BUCKET!;
const node = process.env.NODE_NAME!;
const storage = new Storage({ projectId: process.env.GCP_PROJECT });
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
const name = `uploads/${stamp}-${node}-bun.txt`;
await storage.bucket(bucket).file(name).save(
  `Uploaded by Bun @google-cloud/storage from ${node} through spiffe-adc with no key file and no sidecar.\n`,
  { resumable: false, contentType: "text/plain" },
);
console.log(`Uploaded gs://${bucket}/${name}`);
