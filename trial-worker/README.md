# Ruyi 10-Minute Free Trial Relay (Cloudflare Workers)

This lightweight Cloudflare Worker lets new Ruyi users immediately experience **10 minutes of DeepSeek Flash vision + ASR + TTS** without ever embedding your `DEEPSEEK_API_KEY` inside the desktop installer.

## Free Deployment (3 Steps)

1. Install & log in to Wrangler (uses Cloudflare's free tier + free `*.workers.dev` URL):
   ```sh
   npx wrangler login
   ```
2. Create the free KV namespace and paste its `id` into `wrangler.toml`:
   ```sh
   npx wrangler kv namespace create TRIAL_KV
   ```
3. Store your DeepSeek API key securely as a server secret and deploy:
   ```sh
   npx wrangler secret put DEEPSEEK_API_KEY
   npx wrangler deploy
   ```

After deployment, Cloudflare prints your free URL (for example `https://ruyi-trial.<your-subdomain>.workers.dev`). Set that URL in Ruyi (`RUYI_TRIAL_URL` or Settings → Free Trial Relay URL) to activate instant 10-minute trials globally!
