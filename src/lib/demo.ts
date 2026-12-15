import { analyze } from "../engine/analyze";
import { reconcile } from "../engine/reconcile";
import { listHistory, newId, toggleDone, upsertHistory } from "./storage";

export interface Demo { username: string; password: string; label: string; color: string }

/** Two mock sign-ins so anyone can try the app without creating an account. */
export const DEMOS: Demo[] = [
  { username: "demo_freelancer", password: "demo-pass-123", label: "Freelancer", color: "#f26430" },
  { username: "demo_studio", password: "demo-pass-123", label: "Web designer", color: "#9d7fea" },
];

interface Sample { msg: string; replies?: string[]; done?: boolean; daysAgo: number }

/** Sample briefs, so a demo account has some history the first time it is opened. */
const SAMPLES: Record<string, Sample[]> = {
  demo_freelancer: [
    { msg: "Hi, I need a short film on the theme of nature. Need it by end of day. Budget is flexible.", replies: ["It should be around 2 minutes and we will post it on Instagram."], daysAgo: 1 },
    { msg: "I need a poster for our college fest, deadline is today.", daysAgo: 0 },
    { msg: "Build a modern website quickly", daysAgo: 1 },
  ],
  demo_studio: [
    { msg: "I need an online store for my 3 products, under 4 pages, Razorpay please. My logo is ready. Budget by Friday. Call +91 98765 43210.", done: true, daysAgo: 4 },
    { msg: "Jaldi chahiye ek simple logo, modern sa", daysAgo: 1 },
    { msg: "Please design a landing page for my bakery. I need it by tomorrow.", daysAgo: 0 },
  ],
};

const DAY = 86_400_000;

export function seedDemo(user: string) {
  const samples = SAMPLES[user.toLowerCase()];
  if (!samples || listHistory(user).length > 0) return;
  samples.forEach((s) => {
    const id = newId();
    let at = Date.now() - s.daysAgo * DAY;
    let session = analyze(s.msg);
    upsertHistory(user, id, session, at);
    (s.replies ?? []).forEach((r) => {
      at += 3 * 3_600_000;
      session = reconcile(session, r).session;
      upsertHistory(user, id, session, at);
    });
    if (s.done) toggleDone(user, id);
  });
}
