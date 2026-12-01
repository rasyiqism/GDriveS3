# S3 Client Integrations

GDriveS3 listens for AWS S3 traffic on port `9000` (`http://localhost:9000` locally, or `https://s3.yourdomain.com` in production) using **Path-Style** addressing (`forcePathStyle: true`) and **AWS Signature V4**.

---

## AWS CLI

```bash
export AWS_ACCESS_KEY_ID="GDS3_YOUR_ACCESS_KEY_ID"
export AWS_SECRET_ACCESS_KEY="GDS3_YOUR_SECRET_KEY"

# Create bucket
aws s3 mb s3://my-bucket --endpoint-url http://localhost:9000

# Upload a file
aws s3 cp ./backup.tar.gz s3://my-bucket/backup.tar.gz --endpoint-url http://localhost:9000

# Sync a directory
aws s3 sync ./photos s3://my-bucket/photos --endpoint-url http://localhost:9000

# List objects
aws s3 ls s3://my-bucket/ --endpoint-url http://localhost:9000
```

---

## rclone (`rclone.conf`)

```ini
[gdrives3]
type = s3
provider = Other
env_auth = false
access_key_id = GDS3_YOUR_ACCESS_KEY_ID
secret_access_key = GDS3_YOUR_SECRET_KEY
endpoint = http://localhost:9000
force_path_style = true
```

```bash
rclone lsd gdrives3:
rclone copy ./archives gdrives3:my-bucket/archives
```

---

## Node.js (`@aws-sdk/client-s3`)

```ts
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";

const s3 = new S3Client({
  endpoint: "http://localhost:9000",
  region: "us-east-1",
  credentials: {
    accessKeyId: "GDS3_YOUR_ACCESS_KEY_ID",
    secretAccessKey: "GDS3_YOUR_SECRET_KEY",
  },
  forcePathStyle: true,
});

await s3.send(
  new PutObjectCommand({
    Bucket: "my-bucket",
    Key: "hello.json",
    Body: JSON.stringify({ hello: "world" }),
    ContentType: "application/json",
    Metadata: { env: "prod" },
  })
);

const obj = await s3.send(
  new GetObjectCommand({
    Bucket: "my-bucket",
    Key: "hello.json",
  })
);
console.log(await obj.Body?.transformToString());
```

---

## Python (`boto3`)

```python
import boto3
from botocore.config import Config

s3 = boto3.client(
    "s3",
    endpoint_url="http://localhost:9000",
    aws_access_key_id="GDS3_YOUR_ACCESS_KEY_ID",
    aws_secret_access_key="GDS3_YOUR_SECRET_KEY",
    region_name="us-east-1",
    config=Config(s3={"addressing_style": "path"}),
)

for b in s3.list_buckets()["Buckets"]:
    print(b["Name"])

s3.upload_file("report.pdf", "my-bucket", "docs/report.pdf")
```
