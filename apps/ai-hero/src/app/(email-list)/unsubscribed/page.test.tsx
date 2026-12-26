import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyKitPreferenceLinkLocally: vi.fn(),
  acceptKitLinkPreferenceChange: vi.fn(),
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@/components/layout-client", () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/server/logger", () => ({ log: mocks.log }));
vi.mock("@/lib/email-preferences", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/email-preferences")
  >("@/lib/email-preferences");
  return {
    ...actual,
    verifyKitPreferenceLinkLocally: mocks.verifyKitPreferenceLinkLocally,
    acceptKitLinkPreferenceChange: mocks.acceptKitLinkPreferenceChange,
  };
});

import { unsubscribeAction } from "./actions";
import Unsubscribed from "./page";
import { UnsubscribeForm } from "./unsubscribe-form";

const identity = { ck_subscriber_id: "123", sh_kit: "abc" };

const render = (params: Record<string, string>) =>
  Unsubscribed({ searchParams: Promise.resolve(params) });

const findForm = (node: any): any => {
  if (!node || typeof node !== "object") return undefined;
  if (node.type === UnsubscribeForm) return node;
  const children = node.props?.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = findForm(child);
    if (found) return found;
  }
  return undefined;
};

function expectNoWrites() {
  expect(mocks.acceptKitLinkPreferenceChange).not.toHaveBeenCalled();
}

describe("/unsubscribed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyKitPreferenceLinkLocally.mockResolvedValue({
      status: "verified",
    });
    mocks.acceptKitLinkPreferenceChange.mockResolvedValue({
      status: "accepted",
    });
  });

  it.each(["cohorts", "cohort-004", "ohort-004", "ai-skills", "newsletter"])(
    "a %s link asks before it claims anything, and writes nothing",
    async (preference) => {
      const page = await render({ preference, ...identity });
      expect(renderToStaticMarkup(findForm(page))).toContain(
        "Stop all marketing emails from AI Hero?",
      );
      expectNoWrites();
      expect(mocks.log.warn).not.toHaveBeenCalled();

      const incomplete = await render({ preference, userId: "u1" });
      expect(renderToStaticMarkup(incomplete)).toContain(
        "Sign in to manage your email preferences",
      );
      expectNoWrites();
    },
  );

  it("an unknown preference makes no write, logs it, and offers preferences", async () => {
    const result = (await render({ preference: "foo", ...identity })) as any;
    const local = (await render({ preference: "foo", userId: "u1" })) as any;

    expectNoWrites();
    expect(mocks.log.warn).toHaveBeenCalledWith(
      "email-preferences.unknown_preference",
      expect.objectContaining({ preference: "foo" }),
    );
    expect(result.props.managePreferencesHref).toBe(
      "/preferences?ck_subscriber_id=123&sh_kit=abc",
    );
    expect(local.props.managePreferencesHref).toBe("/preferences");
  });

  it("truncates a long unknown preference in the log", async () => {
    await render({ preference: "x".repeat(500), ...identity });

    expectNoWrites();
    expect(mocks.log.warn).toHaveBeenCalledWith(
      "email-preferences.unknown_preference",
      expect.objectContaining({ preference: "x".repeat(100) }),
    );
  });

  it("GET with a valid Kit identity writes nothing and renders the confirm form", async () => {
    const result = await render({ preference: "newsletter", ...identity });

    expectNoWrites();
    expect(mocks.verifyKitPreferenceLinkLocally).toHaveBeenCalledTimes(1);
    const form = findForm(result);
    expect(form?.props.hiddenFields).toEqual({
      preference: "newsletter",
      ck_subscriber_id: "123",
      sh_kit: "abc",
    });
    expect(form?.props.managePreferencesHref).toBe(
      "/preferences?ck_subscriber_id=123&sh_kit=abc",
    );
  });

  it.each<Record<string, string>>([
    { userId: "u1" },
    { ck_subscriber_id: "123" },
    { sh_kit: "abc" },
    {},
  ])("GET without a complete Kit pair offers the sign-in link (%j)", async (params) => {
    const result = await render(params);

    expectNoWrites();
    expect(mocks.verifyKitPreferenceLinkLocally).not.toHaveBeenCalled();
    expect(findForm(result)).toBeUndefined();
    expect(renderToStaticMarkup(result)).toContain(
      '<a href="/preferences">Sign in to manage your email preferences</a>',
    );
  });

  it("GET redirects home on a bad Kit signature, with no writes", async () => {
    mocks.verifyKitPreferenceLinkLocally.mockResolvedValue({
      status: "invalid",
      reason: "hash-mismatch",
    });
    await expect(
      render({ preference: "newsletter", ...identity }),
    ).rejects.toThrow("redirect:/");
    expectNoWrites();
  });
});

describe("unsubscribeAction (POST)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyKitPreferenceLinkLocally.mockResolvedValue({
      status: "verified",
    });
    mocks.acceptKitLinkPreferenceChange.mockResolvedValue({
      status: "accepted",
    });
  });

  const post = (fields: Record<string, string>) => {
    const formData = new FormData();
    for (const [k, v] of Object.entries(fields)) formData.set(k, v);
    return unsubscribeAction({ status: "idle" }, formData);
  };

  it.each([
    ["newsletter", "newsletter"],
    ["ai-skills", "ai-skills"],
    ["cohort-004", "newsletter"],
    ["ohort-004", "newsletter"],
  ])("a press on a %s link records a stop", async (preference, key) => {
    const state = await post({ preference, ...identity });

    expect(state).toEqual({ status: "done" });
    expect(mocks.verifyKitPreferenceLinkLocally).toHaveBeenCalledTimes(1);
    expect(mocks.acceptKitLinkPreferenceChange).toHaveBeenCalledWith(
      expect.objectContaining({
        subscriberId: "123",
        preference: expect.objectContaining({ key }),
        subscribed: false,
      }),
    );
  });

  it.each<Record<string, string>>([
    { userId: "u1" },
    { ck_subscriber_id: "123" },
    { sh_kit: "abc" },
    {},
  ])("redirects to preferences and writes nothing without a complete Kit pair (%j)", async (fields) => {
    await expect(post(fields)).rejects.toThrow(/^redirect:\/preferences$/);
    expectNoWrites();
    expect(mocks.verifyKitPreferenceLinkLocally).not.toHaveBeenCalled();
  });

  it.each(["foo", "cohort-005"])(
    "redirects home and writes nothing for the %s preference",
    async (preference) => {
      await expect(post({ preference, ...identity })).rejects.toThrow(
        /^redirect:\/$/,
      );
      await expect(post({ preference, userId: "u1" })).rejects.toThrow(
        /^redirect:\/$/,
      );
      expectNoWrites();
      expect(mocks.verifyKitPreferenceLinkLocally).not.toHaveBeenCalled();
    },
  );

  it("redirects home on a bad Kit signature, with no writes", async () => {
    mocks.verifyKitPreferenceLinkLocally.mockResolvedValue({
      status: "invalid",
      reason: "hash-mismatch",
    });
    mocks.acceptKitLinkPreferenceChange.mockResolvedValue({
      status: "rejected",
      reason: "invalid-link",
    });
    await expect(
      post({ preference: "newsletter", ...identity }),
    ).rejects.toThrow(/^redirect:\/$/);
  });
});
