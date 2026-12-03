import {
  S3Client,
  HeadBucketCommand,
  CreateBucketCommand,
} from "@aws-sdk/client-s3";
import { setTimeout } from "node:timers/promises";
const client = new S3Client({
  region: process.env.AWS_REGION,
  endpoint: process.env.S3_ENDPOINT,
  forcePathStyle: true,
});
const params = { Bucket: process.env.S3_BUCKET };
for (let attempt = 1; attempt <= 45; attempt++) {
  try {
    try {
      await client.send(new HeadBucketCommand(params));
    } catch (e) {
      if (e.$metadata?.httpStatusCode !== 404) throw e;
      await client.send(new CreateBucketCommand(params));
    }
    console.log("Bucket privado disponible.");
    break;
  } catch (e) {
    if (attempt === 45) throw e;
    await setTimeout(2000);
  }
}
