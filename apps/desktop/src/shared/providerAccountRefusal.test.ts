import { describe, expect, it } from "vitest";
import { classifyProviderAccountRefusal } from "./providerAccountRefusal";

describe("classifyProviderAccountRefusal", () => {
  it.each([
    // A usage limit keeps its own card and reset time, even when it offers an upgrade.
    ["a usage limit that offers an upgrade to the plan", "You've hit your usage limit. Upgrade to your plan or try again later.", null],
    ["a usage limit that names a tier to upgrade to", "You've hit your usage limit. Upgrade to Pro or try again later.", null],
    // A real plan refusal: signing in again does not help.
    ["a provider plan that does not include the product", "The subscription does not have access to Kimi Code.", "plan"],
    ["a plan_required error from the provider", "plan_required", "plan"],
    ["a 402 Payment Required from Grok", "API error (status 402 Payment Required): personal-team-blocked:spending-limit", "plan"],
    ["an account that ran out of credits", "You have run out of credits or need a Grok subscription.", "plan"],
    ["a provider asking to add credits", "Your balance is empty. Add credits to continue.", "plan"],
    ["Google refusing Antigravity's Code Assist access", "<HttpError 403 when requesting https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist?alt=json returned \"Forbidden\">", "plan"],
  ])("reads %s as the verdict %j", (_label, text, expected) => {
    expect(classifyProviderAccountRefusal(text)).toBe(expected);
  });
});
