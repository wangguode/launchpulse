# LaunchPulse · Directory distribution, buyer radar, and channel attribution

[Open the homepage](https://pulse.statementflow.win/) · [Build a channel link](https://pulse.statementflow.win/tools/channel-links) · [Explore the sample console](https://pulse.statementflow.win/dashboard?sample=1) · [Sample report](https://pulse.statementflow.win/report?id=demo-acmeflow)

LaunchPulse is a post-launch workspace for indie founders and lean B2B teams. Calibrate a Brand Kit, pace 100+ directory submissions, watch buyer-intent threads, and attribute tagged channel URLs plus `/r/<code>` shortlinks to a public report.

Free tools sit on the same story:

- [Channel link builder](https://pulse.statementflow.win/tools/channel-links) adds UTM tags in the browser. Direct tagged URLs do **not** record clicks inside LaunchPulse. Tracked `/r/<code>` shortlinks do.
- [30-day sample report](https://pulse.statementflow.win/report?id=demo-acmeflow) uses simulated figures, not customer results.
- [Directory finder](https://pulse.statementflow.win/tools/directory-finder), [AEO checker](https://pulse.statementflow.win/tools/aeo-checker), and [`/llms.txt` generator](https://pulse.statementflow.win/tools/llms-txt-generator) help founders inspect launch readiness before paying.

Homepage, sandbox, and report numbers such as sample revenue or click totals are labeled sample data.

[生成渠道链接](https://pulse.statementflow.win/tools/channel-links) · [查看模拟报表](https://pulse.statementflow.win/report?id=demo-acmeflow)。带 UTM 的直链不会产生平台短链点击记录；`/r/<code>` 追踪短链才会写入 LaunchPulse 报表。报表与沙盒中的数字均为示例数据。

## Pricing

- Launch Starter: $39 one-time self-serve kit — 100+ direct Submit URLs, Brand Copy Pack, HTTP 200 verification. Manual DFY is not included.
- Growth Command Pro: $29/month — 3-wave pacing, buyer radar, reply studio, and public attribution reports.
- Done-For-You Concierge: $299 one-time — human Brand Kit polish and manual directory submission.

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
