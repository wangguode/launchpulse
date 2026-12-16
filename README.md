# LaunchPulse · From a tagged URL to a channel report

[Build a channel link](https://pulse.statementflow.win/tools/channel-links) · [Explore a 30-day sample](https://pulse.statementflow.win/report?id=demo-acmeflow) · [Dashboard](https://pulse.statementflow.win/dashboard?sample=1)

Enter a landing page, choose a channel and copy the tagged URL. A direct link adds UTM parameters; it does not pass through a LaunchPulse redirect. The sample report is a separate, simulated campaign, not a measurement of the link you just made.

[![AcmeFlow sample: trend and share by channel, illustrative figures only](./assets/launchpulse-report.png)](https://pulse.statementflow.win/report?id=demo-acmeflow)

Switch between clicks, conversions and revenue. Use **Show daily table** to inspect the 30 values behind each chart, or **Export PDF** for a printable report. Figures are examples, not customer results.

[生成渠道链接](https://pulse.statementflow.win/tools/channel-links) · [查看模拟报表](https://pulse.statementflow.win/report?id=demo-acmeflow)（可切换中文）。带 UTM 的直链不会产生平台短链点击记录，报表使用独立的模拟数据。

## More tools

   - [12-Point AEO & AI Crawler Checker](https://pulse.statementflow.win/tools/aeo-checker)
   - [`/llms.txt` Manifest Studio](https://pulse.statementflow.win/tools/llms-txt-generator)
   - [100+ SaaS Directory Finder](https://pulse.statementflow.win/tools/directory-finder)

---

## Tech Stack

- **Frontend**: Next.js 16 (App Router, Static Edge Export), React 19, Tailwind CSS v4, `motion/react` spring physics, TanStack Table v8, Recharts 3
- **Design System**: V8 5-Layer Optical Frosted Vibrancy (`Pearl Frost` & `Obsidian Vibrancy`) + Dual-Script Typography (`Plus Jakarta Sans` + `MiSans` + `JetBrains Mono`)
- **Edge Runtime & Storage**: Cloudflare Workers (`worker.ts` + `worker-v4.ts`), Cloudflare D1 SQLite, Cloudflare Workers AI, Creem Checkout & HMAC Webhook Verification

## Local Development & Deployment

```bash
npm install
npm run dev      # Local Next.js dev server
npm run build    # Static export verification
npm run deploy   # Build + deploy to Cloudflare Workers (pulse.statementflow.win)
```
