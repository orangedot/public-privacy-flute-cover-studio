# R2 Bucket Lifecycle & CORS Configuration

## 1. Create the R2 Bucket
```bash
npx wrangler r2 bucket create flute-chain-media
```

## 2. Configure 60-Day Expiry for Unpinned Room Blobs
Apply a lifecycle rule to expire objects under `rooms/` after 60 days:

```bash
npx wrangler r2 bucket lifecycle add flute-chain-media \
  --name expire-unpinned-room-blobs \
  --prefix rooms/ \
  --expire-days 60
```

## 3. Configure R2 Bucket CORS (Required for Presigned Direct Browser Uploads/Downloads)
Save the following JSON as `r2-cors.json` and apply it via `wrangler r2 bucket cors put flute-chain-media --file r2-cors.json`:

```json
[
  {
    "AllowedOrigins": ["https://your-pages-domain.pages.dev", "http://localhost:5173"],
    "AllowedMethods": ["GET", "HEAD", "PUT"],
    "AllowedHeaders": ["Content-Type", "Range", "Authorization"],
    "ExposeHeaders": ["ETag", "Content-Length", "Content-Range", "Accept-Ranges"],
    "MaxAgeSeconds": 3600
  }
]
```

## 4. Optional Presigned S3 Credentials (aws4fetch)
If you want the Worker to return direct R2 presigned URLs instead of streaming through the Worker:

```bash
npx wrangler secret put CLOUDFLARE_ACCOUNT_ID
npx wrangler secret put R2_ACCESS_KEY_ID
npx wrangler secret put R2_SECRET_ACCESS_KEY
```

When those secrets are absent, `/api/rooms/:roomId/blobs/:sha256` streams directly to/from the `MEDIA_BUCKET` binding with full Range support and capability authentication.
