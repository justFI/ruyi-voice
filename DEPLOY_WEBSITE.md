# Deploying the Ruyi (如意) Website on a Free Domain

The `website/` folder is 100% static HTML/CSS/JS — you can publish it for free in under 2 minutes:

## Option 1: Cloudflare Pages (`*.pages.dev`, Recommended — Global CDN)
```sh
npx wrangler pages deploy website --project-name ruyi-app
```
Gives you an instant global HTTPS URL like `https://ruyi-app.pages.dev` (and lets you attach a custom domain for free later).

## Option 2: GitHub Pages (`*.github.io`)
1. Push this repo to your own GitHub repository.
2. Open **Settings → Pages → Source: GitHub Actions** (or copy `website/` to a `gh-pages` branch).
3. Your site goes live at `https://<your-username>.github.io/<repo-name>/`.

## Option 3: Vercel (`*.vercel.app`)
```sh
npx vercel website --prod
```

## Connecting Real Download Links
Upload your signed installers (`Ruyi-0.6.3-mac-arm64.dmg`, `Ruyi-0.6.3-mac-x64.dmg`, `Ruyi-0.6.3-win-x64-Setup.exe`, `Ruyi-0.6.3-linux-x64.AppImage`) to your GitHub Releases, then replace the `href="#download-guide"` attributes in `website/index.html` with your release URLs.
